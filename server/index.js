import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import { config } from './config.js';
import { seedDatabase } from './db/seed.js';
import { IncidentStore } from './db/store.js';
import { generateCopilotAnalysis } from './services/copilot.js';
import { listDiagnosticActions, runSafeDiagnostic } from './services/diagnostics.js';
import { generateEmbedding } from './services/embeddings.js';
import { TelemetryBroker } from './services/telemetry.js';

export async function createApp({ autoSeed = true, startTicker = true } = {}) {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  const store = new IncidentStore();
  const mode = await store.init();

  if (autoSeed && (await store.isEmpty())) {
    await seedDatabase(store);
  }

  const telemetry = new TelemetryBroker(store);
  if (startTicker) {
    telemetry.start();
  } else {
    telemetry.initHistory();
  }

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      storage_mode: mode,
      llm_provider: config.llmProvider,
      sse_clients: telemetry.clients.size,
      timestamp: new Date().toISOString(),
    });
  });

  // Real-time Server-Sent Events (SSE) Telemetry & Event Stream
  app.get('/api/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    telemetry.addClient(res);

    req.on('close', () => {
      telemetry.removeClient(res);
    });
  });

  // Clustered Incidents
  app.get('/api/incidents', async (req, res) => {
    const { status, service } = req.query;
    const clusters = await store.getIncidentClusters({ status, service });
    res.json({ incidents: clusters });
  });

  app.get('/api/incidents/:id', async (req, res) => {
    const incident = await store.getIncidentById(req.params.id);
    if (!incident) return res.status(404).json({ error: 'Incident cluster not found' });

    const logs = await store.getLogs({ clusterId: incident.id, limit: 100 });
    const windowStart = new Date(new Date(incident.first_seen).getTime() - 4 * 3600 * 1000).toISOString();
    const changes = await store.getChangeEvents({ service: incident.service, afterTs: windowStart, limit: 15 });

    const vec =
      incident.embedding?.length > 0
        ? incident.embedding
        : await generateEmbedding(`${incident.service} ${incident.title}`);
    const similarDocs = await store.searchKnowledgeByVector(vec, { limit: 4 });
    const similarIncidents = await store.searchSimilarIncidents(vec, { excludeId: incident.id, limit: 3 });

    const { embedding, ...cleanIncident } = incident;
    res.json({
      incident: cleanIncident,
      logs,
      changes,
      similar_docs: similarDocs,
      similar_incidents: similarIncidents,
    });
  });

  app.patch('/api/incidents/:id/status', async (req, res) => {
    const { status } = req.body || {};
    const allowed = ['active', 'investigating', 'mitigated', 'resolved'];
    if (!allowed.includes(status)) {
      return res.status(400).json({ error: `Status must be one of: ${allowed.join(', ')}` });
    }
    const existing = await store.getIncidentById(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Incident not found' });

    const updated = await store.upsertIncidentCluster({ ...existing, status });
    telemetry.broadcast('cluster_updated', { cluster: updated, isNewCluster: false });
    res.json({ incident: updated });
  });

  // Evidence-Grounded Copilot Root Cause & Runbook Generation
  app.post('/api/incidents/:id/copilot', async (req, res) => {
    const result = await generateCopilotAnalysis(store, req.params.id);
    if (!result) return res.status(404).json({ error: 'Incident not found' });
    const updated = await store.getIncidentById(req.params.id);
    telemetry.broadcast('cluster_updated', { cluster: updated, isNewCluster: false });
    res.json(result);
  });

  // Streaming SSE Copilot Analysis
  app.get('/api/incidents/:id/copilot/stream', async (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const send = (event, data) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      send('progress', { stage: 'Gathering clustered logs, change diffs, and vector matches...' });
      const result = await generateCopilotAnalysis(store, req.params.id);
      if (!result) {
        send('error', { error: 'Incident not found' });
        return res.end();
      }

      send('hypotheses', {
        hypotheses: result.summary.hypotheses,
        evidence_bullets: result.summary.evidence_bullets,
        cited_log_ids: result.summary.cited_log_ids,
        provider: result.summary.provider,
      });

      const lines = result.summary.draft_runbook.split('\n');
      for (let i = 0; i < lines.length; i += 2) {
        const chunk = lines.slice(i, i + 2).join('\n') + (i + 2 < lines.length ? '\n' : '');
        send('runbook_chunk', { chunk });
        await new Promise((r) => setTimeout(r, 35));
      }

      send('done', { summary: result.summary });
      const updated = await store.getIncidentById(req.params.id);
      telemetry.broadcast('cluster_updated', { cluster: updated, isNewCluster: false });
      res.end();
    } catch (err) {
      send('error', { error: err.message });
      res.end();
    }
  });

  // Logs Ingestion & Querying
  app.get('/api/logs', async (req, res) => {
    const { service, clusterId, level, limit } = req.query;
    const logs = await store.getLogs({
      service,
      clusterId,
      level,
      limit: limit ? Math.min(200, Number(limit)) : 80,
    });
    res.json({ logs });
  });

  app.post('/api/logs', async (req, res) => {
    const body = req.body || {};
    if (!body.service || !body.message) {
      return res.status(400).json({ error: 'service and message are required' });
    }
    const result = await telemetry.ingestLog(body);
    res.status(201).json(result);
  });

  // Deployment & Config Change Events
  app.get('/api/changes', async (req, res) => {
    const { service, limit } = req.query;
    const changes = await store.getChangeEvents({
      service,
      limit: limit ? Math.min(100, Number(limit)) : 30,
    });
    res.json({ changes });
  });

  app.post('/api/changes', async (req, res) => {
    const body = req.body || {};
    if (!body.service || !body.summary || !body.change_type) {
      return res.status(400).json({ error: 'service, change_type, and summary are required' });
    }
    const saved = await store.insertChangeEvent({
      ...body,
      actor: body.actor || 'ci-pipeline',
    });
    telemetry.broadcast('change_event', saved);
    res.status(201).json({ change: saved });
  });

  // Semantic Search across Knowledge Base (Postmortems/Runbooks) & Past Incidents
  app.get('/api/search', async (req, res) => {
    const q = String(req.query.q || '').trim();
    const docType = req.query.type || 'all';
    if (!q) {
      const docs = await store.getKnowledgeDocs();
      const filtered = docType === 'all' ? docs : docs.filter((d) => d.doc_type === docType);
      return res.json({ query: q, knowledge_docs: filtered, similar_incidents: [] });
    }
    const vec = await generateEmbedding(q);
    const [knowledgeDocs, similarIncidents] = await Promise.all([
      store.searchKnowledgeByVector(vec, { limit: 6, docType }),
      store.searchSimilarIncidents(vec, { limit: 4 }),
    ]);
    res.json({ query: q, knowledge_docs: knowledgeDocs, similar_incidents: similarIncidents });
  });

  app.post('/api/knowledge', async (req, res) => {
    const body = req.body || {};
    if (!body.title || !body.service || !body.content) {
      return res.status(400).json({ error: 'title, service, and content are required' });
    }
    const embedding = await generateEmbedding(
      `${body.title} ${body.service} ${body.root_cause || ''} ${body.content} ${(body.tags || []).join(' ')}`
    );
    const saved = await store.insertKnowledgeDoc({
      doc_type: body.doc_type || 'runbook',
      title: body.title,
      service: body.service,
      severity: body.severity || 'SEV2',
      root_cause: body.root_cause || 'Captured from live incident copilot draft',
      resolution_steps: body.resolution_steps || [],
      tags: body.tags || [body.service],
      content: body.content,
      embedding,
    });
    const { embedding: _e, ...clean } = saved;
    res.status(201).json({ doc: clean });
  });

  // Safe Read-Only Diagnostic Actions + Audit Log
  app.get('/api/diagnostics', (_req, res) => {
    res.json({ actions: listDiagnosticActions() });
  });

  app.post('/api/diagnostics/run', async (req, res) => {
    const { actionId, targetService, incidentId, actor, parameters } = req.body || {};
    const result = await runSafeDiagnostic(store, {
      actionId,
      targetService,
      incidentId,
      actor,
      parameters,
    });
    telemetry.broadcast('diagnostic_audit', result.audit);
    if (!result.allowed) {
      return res.status(403).json({
        ...result,
        error: result.audit?.output?.error || 'Action is not in the pre-approved read-only allowlist.',
      });
    }
    res.json(result);
  });

  app.get('/api/diagnostics/audit', async (req, res) => {
    const { incidentId, limit } = req.query;
    const logs = await store.getAuditLogs({
      incidentId,
      limit: limit ? Math.min(100, Number(limit)) : 50,
    });
    res.json({ audit_logs: logs });
  });

  // Live Outage Burst Simulator (for real-time SSE demo)
  app.post('/api/simulate/burst', async (req, res) => {
    const { scenario } = req.body || {};
    const outcome = await telemetry.simulateBurst(scenario);
    res.json(outcome);
  });

  // Serve built React app in production
  const distDir = path.resolve('client/dist');
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get(/^(?!\/api).*/, (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  return { app, store, telemetry, mode };
}

const isMain =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  createApp().then(({ app, mode }) => {
    app.listen(config.port, () => {
      console.log(`[SentinelOps] API + SSE server listening on http://localhost:${config.port} (storage=${mode}, llm=${config.llmProvider})`);
    });
  });
}
