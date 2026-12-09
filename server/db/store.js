import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { config } from '../config.js';

const { Pool } = pg;

/**
 * Computes cosine similarity between two equal-length numeric vectors.
 */
export function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length === 0) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

/**
 * Dual-mode storage adapter:
 * 1) Uses PostgreSQL + TimescaleDB + pgvector when DATABASE_URL is configured.
 * 2) Falls back seamlessly to a persisted JSON/in-memory store when no Postgres
 *    daemon is configured, preserving identical query semantics and vector search.
 */
export class IncidentStore {
  constructor() {
    this.pool = null;
    this.mode = 'memory';
    this.state = {
      logEvents: [],
      changeEvents: [],
      incidentClusters: [],
      knowledgeDocs: [],
      diagnosticAuditLogs: [],
    };
    this.persistQueue = Promise.resolve();
  }

  async init() {
    if (config.databaseUrl) {
      try {
        this.pool = new Pool({ connectionString: config.databaseUrl });
        await this.pool.query('SELECT 1');
        const migrationPath = path.resolve('server/db/migrations/001_timescaledb_pgvector.sql');
        const sql = await fs.readFile(migrationPath, 'utf8');
        await this.pool.query(sql);
        this.mode = 'timescaledb';
        return this.mode;
      } catch (err) {
        console.warn(`[store] PostgreSQL/TimescaleDB unavailable (${err.message}); falling back to local store.`);
        if (this.pool) {
          await this.pool.end().catch(() => {});
          this.pool = null;
        }
      }
    }

    this.mode = 'local';
    const dataPath = path.resolve(config.dataFile);
    await fs.mkdir(path.dirname(dataPath), { recursive: true });
    try {
      const raw = await fs.readFile(dataPath, 'utf8');
      const parsed = JSON.parse(raw);
      this.state = {
        logEvents: parsed.logEvents || [],
        changeEvents: parsed.changeEvents || [],
        incidentClusters: parsed.incidentClusters || [],
        knowledgeDocs: parsed.knowledgeDocs || [],
        diagnosticAuditLogs: parsed.diagnosticAuditLogs || [],
      };
    } catch {
      await this.#persistLocal();
    }
    return this.mode;
  }

  async #persistLocal() {
    if (this.mode !== 'local') return;
    const dataPath = path.resolve(config.dataFile);
    this.persistQueue = this.persistQueue.then(async () => {
      await fs.writeFile(dataPath, JSON.stringify(this.state, null, 2), 'utf8');
    });
    await this.persistQueue;
  }

  async isEmpty() {
    if (this.mode === 'timescaledb') {
      const res = await this.pool.query('SELECT COUNT(*)::int AS cnt FROM incident_clusters');
      return res.rows[0].cnt === 0;
    }
    return this.state.incidentClusters.length === 0;
  }

  async resetAll() {
    if (this.mode === 'timescaledb') {
      await this.pool.query(
        'TRUNCATE TABLE log_events, change_events, incident_clusters, knowledge_docs, diagnostic_audit_logs'
      );
      return;
    }
    this.state = {
      logEvents: [],
      changeEvents: [],
      incidentClusters: [],
      knowledgeDocs: [],
      diagnosticAuditLogs: [],
    };
    await this.#persistLocal();
  }

  async insertLogEvent(event) {
    const record = {
      id: event.id || `log_${crypto.randomUUID().slice(0, 8)}`,
      ts: event.ts || new Date().toISOString(),
      service: event.service,
      environment: event.environment || 'production',
      level: event.level || 'ERROR',
      message: event.message,
      stack_trace: event.stack_trace || null,
      normalized_signature: event.normalized_signature,
      latency_ms: event.latency_ms ?? null,
      status_code: event.status_code ?? null,
      trace_id: event.trace_id || null,
      host: event.host || null,
      metadata: event.metadata || {},
      cluster_id: event.cluster_id || null,
    };

    if (this.mode === 'timescaledb') {
      await this.pool.query(
        `INSERT INTO log_events (id, ts, service, environment, level, message, stack_trace, normalized_signature, latency_ms, status_code, trace_id, host, metadata, cluster_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         ON CONFLICT (id, ts) DO NOTHING`,
        [
          record.id,
          record.ts,
          record.service,
          record.environment,
          record.level,
          record.message,
          record.stack_trace,
          record.normalized_signature,
          record.latency_ms,
          record.status_code,
          record.trace_id,
          record.host,
          JSON.stringify(record.metadata),
          record.cluster_id,
        ]
      );
      return record;
    }

    this.state.logEvents.push(record);
    if (this.state.logEvents.length > 2000) {
      this.state.logEvents = this.state.logEvents.slice(-2000);
    }
    await this.#persistLocal();
    return record;
  }

  async getLogs({ service, clusterId, level, limit = 100 } = {}) {
    if (this.mode === 'timescaledb') {
      const clauses = [];
      const params = [];
      if (service) {
        params.push(service);
        clauses.push(`service = $${params.length}`);
      }
      if (clusterId) {
        params.push(clusterId);
        clauses.push(`cluster_id = $${params.length}`);
      }
      if (level) {
        params.push(level);
        clauses.push(`level = $${params.length}`);
      }
      params.push(limit);
      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      const res = await this.pool.query(
        `SELECT * FROM log_events ${where} ORDER BY ts DESC LIMIT $${params.length}`,
        params
      );
      return res.rows;
    }

    let rows = [...this.state.logEvents];
    if (service) rows = rows.filter((r) => r.service === service);
    if (clusterId) rows = rows.filter((r) => r.cluster_id === clusterId);
    if (level) rows = rows.filter((r) => r.level === level);
    rows.sort((a, b) => new Date(b.ts) - new Date(a.ts));
    return rows.slice(0, limit);
  }

  async getLogsByIds(ids) {
    if (!ids?.length) return [];
    if (this.mode === 'timescaledb') {
      const res = await this.pool.query('SELECT * FROM log_events WHERE id = ANY($1) ORDER BY ts DESC', [ids]);
      return res.rows;
    }
    const set = new Set(ids);
    return this.state.logEvents
      .filter((l) => set.has(l.id))
      .sort((a, b) => new Date(b.ts) - new Date(a.ts));
  }

  async insertChangeEvent(change) {
    const record = {
      id: change.id || `chg_${crypto.randomUUID().slice(0, 8)}`,
      ts: change.ts || new Date().toISOString(),
      service: change.service,
      change_type: change.change_type,
      actor: change.actor,
      commit_sha: change.commit_sha || null,
      version: change.version || null,
      summary: change.summary,
      diff: change.diff || {},
    };

    if (this.mode === 'timescaledb') {
      await this.pool.query(
        `INSERT INTO change_events (id, ts, service, change_type, actor, commit_sha, version, summary, diff)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (id) DO NOTHING`,
        [
          record.id,
          record.ts,
          record.service,
          record.change_type,
          record.actor,
          record.commit_sha,
          record.version,
          record.summary,
          JSON.stringify(record.diff),
        ]
      );
      return record;
    }

    this.state.changeEvents.push(record);
    await this.#persistLocal();
    return record;
  }

  async getChangeEvents({ service, beforeTs, afterTs, limit = 30 } = {}) {
    if (this.mode === 'timescaledb') {
      const clauses = [];
      const params = [];
      if (service) {
        params.push(service);
        clauses.push(`service = $${params.length}`);
      }
      if (afterTs) {
        params.push(afterTs);
        clauses.push(`ts >= $${params.length}`);
      }
      if (beforeTs) {
        params.push(beforeTs);
        clauses.push(`ts <= $${params.length}`);
      }
      params.push(limit);
      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      const res = await this.pool.query(
        `SELECT * FROM change_events ${where} ORDER BY ts DESC LIMIT $${params.length}`,
        params
      );
      return res.rows;
    }

    let rows = [...this.state.changeEvents];
    if (service) rows = rows.filter((c) => c.service === service);
    if (afterTs) rows = rows.filter((c) => new Date(c.ts) >= new Date(afterTs));
    if (beforeTs) rows = rows.filter((c) => new Date(c.ts) <= new Date(beforeTs));
    rows.sort((a, b) => new Date(b.ts) - new Date(a.ts));
    return rows.slice(0, limit);
  }

  async upsertIncidentCluster(cluster) {
    const now = new Date().toISOString();
    const record = {
      id: cluster.id || `inc_${crypto.randomUUID().slice(0, 8)}`,
      title: cluster.title,
      service: cluster.service,
      severity: cluster.severity || 'SEV2',
      status: cluster.status || 'active',
      normalized_signature: cluster.normalized_signature,
      error_count: cluster.error_count ?? 1,
      affected_hosts: cluster.affected_hosts ?? 1,
      p95_latency_ms: cluster.p95_latency_ms ?? null,
      first_seen: cluster.first_seen || now,
      last_seen: cluster.last_seen || now,
      embedding: cluster.embedding || [],
      sample_log_ids: cluster.sample_log_ids || [],
      copilot_summary: cluster.copilot_summary || null,
      draft_runbook: cluster.draft_runbook || null,
      created_at: cluster.created_at || now,
      updated_at: now,
    };

    if (this.mode === 'timescaledb') {
      const vecLiteral = record.embedding.length ? `[${record.embedding.join(',')}]` : null;
      await this.pool.query(
        `INSERT INTO incident_clusters
          (id, title, service, severity, status, normalized_signature, error_count, affected_hosts, p95_latency_ms, first_seen, last_seen, embedding, sample_log_ids, copilot_summary, draft_runbook, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::vector,$13,$14,$15,$16,$17)
         ON CONFLICT (id) DO UPDATE SET
          title = EXCLUDED.title,
          severity = EXCLUDED.severity,
          status = EXCLUDED.status,
          error_count = EXCLUDED.error_count,
          affected_hosts = EXCLUDED.affected_hosts,
          p95_latency_ms = EXCLUDED.p95_latency_ms,
          last_seen = EXCLUDED.last_seen,
          embedding = COALESCE(EXCLUDED.embedding, incident_clusters.embedding),
          sample_log_ids = EXCLUDED.sample_log_ids,
          copilot_summary = COALESCE(EXCLUDED.copilot_summary, incident_clusters.copilot_summary),
          draft_runbook = COALESCE(EXCLUDED.draft_runbook, incident_clusters.draft_runbook),
          updated_at = EXCLUDED.updated_at`,
        [
          record.id,
          record.title,
          record.service,
          record.severity,
          record.status,
          record.normalized_signature,
          record.error_count,
          record.affected_hosts,
          record.p95_latency_ms,
          record.first_seen,
          record.last_seen,
          vecLiteral,
          record.sample_log_ids,
          record.copilot_summary ? JSON.stringify(record.copilot_summary) : null,
          record.draft_runbook,
          record.created_at,
          record.updated_at,
        ]
      );
      return record;
    }

    const idx = this.state.incidentClusters.findIndex((c) => c.id === record.id);
    if (idx >= 0) {
      this.state.incidentClusters[idx] = { ...this.state.incidentClusters[idx], ...record };
    } else {
      this.state.incidentClusters.push(record);
    }
    await this.#persistLocal();
    return record;
  }

  async getIncidentClusters({ status, service } = {}) {
    if (this.mode === 'timescaledb') {
      const clauses = [];
      const params = [];
      if (status && status !== 'all') {
        params.push(status);
        clauses.push(`status = $${params.length}`);
      }
      if (service && service !== 'all') {
        params.push(service);
        clauses.push(`service = $${params.length}`);
      }
      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      const res = await this.pool.query(
        `SELECT id, title, service, severity, status, normalized_signature, error_count, affected_hosts, p95_latency_ms, first_seen, last_seen, sample_log_ids, copilot_summary, draft_runbook, created_at, updated_at
         FROM incident_clusters ${where} ORDER BY last_seen DESC`,
        params
      );
      return res.rows;
    }

    let rows = [...this.state.incidentClusters];
    if (status && status !== 'all') rows = rows.filter((c) => c.status === status);
    if (service && service !== 'all') rows = rows.filter((c) => c.service === service);
    rows.sort((a, b) => new Date(b.last_seen) - new Date(a.last_seen));
    return rows;
  }

  async getIncidentById(id) {
    if (this.mode === 'timescaledb') {
      const res = await this.pool.query('SELECT * FROM incident_clusters WHERE id = $1', [id]);
      return res.rows[0] || null;
    }
    return this.state.incidentClusters.find((c) => c.id === id) || null;
  }

  async findClusterBySignature(service, signature) {
    if (this.mode === 'timescaledb') {
      const res = await this.pool.query(
        `SELECT * FROM incident_clusters WHERE service = $1 AND normalized_signature = $2 AND status != 'resolved' LIMIT 1`,
        [service, signature]
      );
      return res.rows[0] || null;
    }
    return (
      this.state.incidentClusters.find(
        (c) => c.service === service && c.normalized_signature === signature && c.status !== 'resolved'
      ) || null
    );
  }

  async insertKnowledgeDoc(doc) {
    const record = {
      id: doc.id || `kb_${crypto.randomUUID().slice(0, 8)}`,
      doc_type: doc.doc_type,
      title: doc.title,
      service: doc.service,
      severity: doc.severity || 'SEV2',
      incident_date: doc.incident_date || new Date().toISOString(),
      root_cause: doc.root_cause,
      resolution_steps: doc.resolution_steps || [],
      tags: doc.tags || [],
      content: doc.content,
      embedding: doc.embedding || [],
    };

    if (this.mode === 'timescaledb') {
      const vecLiteral = `[${record.embedding.join(',')}]`;
      await this.pool.query(
        `INSERT INTO knowledge_docs (id, doc_type, title, service, severity, incident_date, root_cause, resolution_steps, tags, content, embedding)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::vector)
         ON CONFLICT (id) DO UPDATE SET
          title = EXCLUDED.title,
          root_cause = EXCLUDED.root_cause,
          resolution_steps = EXCLUDED.resolution_steps,
          content = EXCLUDED.content,
          embedding = EXCLUDED.embedding`,
        [
          record.id,
          record.doc_type,
          record.title,
          record.service,
          record.severity,
          record.incident_date,
          record.root_cause,
          record.resolution_steps,
          record.tags,
          record.content,
          vecLiteral,
        ]
      );
      return record;
    }

    const idx = this.state.knowledgeDocs.findIndex((d) => d.id === record.id);
    if (idx >= 0) this.state.knowledgeDocs[idx] = record;
    else this.state.knowledgeDocs.push(record);
    await this.#persistLocal();
    return record;
  }

  async getKnowledgeDocs() {
    if (this.mode === 'timescaledb') {
      const res = await this.pool.query(
        'SELECT id, doc_type, title, service, severity, incident_date, root_cause, resolution_steps, tags, content FROM knowledge_docs ORDER BY incident_date DESC'
      );
      return res.rows;
    }
    return this.state.knowledgeDocs.map(({ embedding, ...rest }) => rest);
  }

  async searchKnowledgeByVector(queryEmbedding, { limit = 5, docType } = {}) {
    if (this.mode === 'timescaledb') {
      const vecLiteral = `[${queryEmbedding.join(',')}]`;
      const params = [vecLiteral, limit];
      let where = '';
      if (docType && docType !== 'all') {
        params.push(docType);
        where = `WHERE doc_type = $3`;
      }
      const res = await this.pool.query(
        `SELECT id, doc_type, title, service, severity, incident_date, root_cause, resolution_steps, tags, content,
                1 - (embedding <=> $1::vector) AS similarity
         FROM knowledge_docs ${where}
         ORDER BY embedding <=> $1::vector
         LIMIT $2`,
        params
      );
      return res.rows;
    }

    let docs = this.state.knowledgeDocs;
    if (docType && docType !== 'all') {
      docs = docs.filter((d) => d.doc_type === docType);
    }
    return docs
      .map((doc) => {
        const similarity = cosineSimilarity(queryEmbedding, doc.embedding);
        const { embedding, ...rest } = doc;
        return { ...rest, similarity: Number(similarity.toFixed(4)) };
      })
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, limit);
  }

  async searchSimilarIncidents(queryEmbedding, { excludeId, limit = 4 } = {}) {
    if (this.mode === 'timescaledb') {
      const vecLiteral = `[${queryEmbedding.join(',')}]`;
      const res = await this.pool.query(
        `SELECT id, title, service, severity, status, error_count, first_seen, last_seen,
                1 - (embedding <=> $1::vector) AS similarity
         FROM incident_clusters
         WHERE embedding IS NOT NULL AND id != COALESCE($2, '')
         ORDER BY embedding <=> $1::vector
         LIMIT $3`,
        [vecLiteral, excludeId || null, limit]
      );
      return res.rows;
    }

    return this.state.incidentClusters
      .filter((c) => c.id !== excludeId && Array.isArray(c.embedding) && c.embedding.length > 0)
      .map((c) => ({
        id: c.id,
        title: c.title,
        service: c.service,
        severity: c.severity,
        status: c.status,
        error_count: c.error_count,
        first_seen: c.first_seen,
        last_seen: c.last_seen,
        similarity: Number(cosineSimilarity(queryEmbedding, c.embedding).toFixed(4)),
      }))
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, limit);
  }

  async insertAuditLog(entry) {
    const record = {
      id: entry.id || `aud_${crypto.randomUUID().slice(0, 8)}`,
      ts: entry.ts || new Date().toISOString(),
      incident_id: entry.incident_id || null,
      action_id: entry.action_id,
      action_name: entry.action_name,
      target_service: entry.target_service,
      actor: entry.actor || 'oncall-engineer',
      parameters: entry.parameters || {},
      status: entry.status || 'completed',
      duration_ms: entry.duration_ms ?? 0,
      output: entry.output || {},
    };

    if (this.mode === 'timescaledb') {
      await this.pool.query(
        `INSERT INTO diagnostic_audit_logs (id, ts, incident_id, action_id, action_name, target_service, actor, parameters, status, duration_ms, output)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          record.id,
          record.ts,
          record.incident_id,
          record.action_id,
          record.action_name,
          record.target_service,
          record.actor,
          JSON.stringify(record.parameters),
          record.status,
          record.duration_ms,
          JSON.stringify(record.output),
        ]
      );
      return record;
    }

    this.state.diagnosticAuditLogs.unshift(record);
    if (this.state.diagnosticAuditLogs.length > 500) {
      this.state.diagnosticAuditLogs = this.state.diagnosticAuditLogs.slice(0, 500);
    }
    await this.#persistLocal();
    return record;
  }

  async getAuditLogs({ incidentId, limit = 50 } = {}) {
    if (this.mode === 'timescaledb') {
      const params = [];
      let where = '';
      if (incidentId) {
        params.push(incidentId);
        where = 'WHERE incident_id = $1';
      }
      params.push(limit);
      const res = await this.pool.query(
        `SELECT * FROM diagnostic_audit_logs ${where} ORDER BY ts DESC LIMIT $${params.length}`,
        params
      );
      return res.rows;
    }

    let rows = [...this.state.diagnosticAuditLogs];
    if (incidentId) rows = rows.filter((a) => a.incident_id === incidentId);
    return rows.slice(0, limit);
  }
}
