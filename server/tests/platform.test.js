import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { config } from '../config.js';
import { createApp } from '../index.js';
import { normalizeLogSignature } from '../services/clustering.js';

let server;
let baseUrl;
let tempDataFile;

test.before(async () => {
  tempDataFile = path.join(os.tmpdir(), `sentinelops-test-${Date.now()}.json`);
  config.dataFile = tempDataFile;
  config.databaseUrl = '';
  config.llmProvider = 'local';

  const { app, telemetry } = await createApp({ autoSeed: true, startTicker: false });
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
  server._telemetry = telemetry;
});

test.after(async () => {
  server?._telemetry?.stop();
  await new Promise((resolve) => server?.close(resolve));
  await fs.unlink(tempDataFile).catch(() => {});
});

test('normalizeLogSignature collapses UUIDs, IPs, timestamps, and pod suffixes', () => {
  const sig1 = normalizeLogSignature(
    '2026-12-08T18:01:02Z Timeout talking to 10.42.18.14:5432 for req_abc12345 on checkout-api-7f9d4c-aa12x uuid 550e8400-e29b-41d4-a716-446655440000 in 5012ms'
  );
  const sig2 = normalizeLogSignature(
    '2026-12-08T18:02:19Z Timeout talking to 10.42.19.88:5432 for req_zzz99999 on checkout-api-7f9d4c-bb44z uuid 123e4567-e89b-12d3-a456-426614174000 in 4988ms'
  );
  assert.equal(sig1, sig2);
});

test('GET /api/health and seeded incidents work', async () => {
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(health.storage_mode, 'local');

  const incRes = await fetch(`${baseUrl}/api/incidents`);
  assert.equal(incRes.status, 200);
  const { incidents } = await incRes.json();
  assert.ok(incidents.length >= 4);
});

test('Log ingestion clusters matching stack traces into a single incident', async () => {
  const res1 = await fetch(`${baseUrl}/api/logs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      service: 'inventory-worker',
      level: 'ERROR',
      status_code: 500,
      latency_ms: 2100,
      host: 'inventory-worker-8a12b-pod01',
      message: 'RedisReadTimeout: Command GET sku_981234 timed out after 2000ms on 10.20.1.5:6379',
      stack_trace: 'RedisReadTimeout\n  at Cache.get (/app/cache.js:42:11)',
    }),
  });
  assert.equal(res1.status, 201);
  const d1 = await res1.json();
  assert.equal(d1.isNewCluster, true);

  const res2 = await fetch(`${baseUrl}/api/logs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      service: 'inventory-worker',
      level: 'ERROR',
      status_code: 500,
      latency_ms: 2450,
      host: 'inventory-worker-8a12b-pod02',
      message: 'RedisReadTimeout: Command GET sku_112233 timed out after 2000ms on 10.20.1.9:6379',
      stack_trace: 'RedisReadTimeout\n  at Cache.get (/app/cache.js:42:11)',
    }),
  });
  assert.equal(res2.status, 201);
  const d2 = await res2.json();
  assert.equal(d2.isNewCluster, false);
  assert.equal(d2.cluster.id, d1.cluster.id);
  assert.equal(d2.cluster.error_count, 2);
  assert.equal(d2.cluster.affected_hosts, 2);
});

test('Semantic search ranks relevant postmortems & runbooks highest', async () => {
  const res = await fetch(`${baseUrl}/api/search?q=${encodeURIComponent('JWKS kid rotation 401 invalid signature')}`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.ok(data.knowledge_docs.length > 0);
  assert.equal(data.knowledge_docs[0].id, 'kb_pm_002');
  assert.ok(data.knowledge_docs[0].similarity > 0.25);
});

test('Copilot produces evidence-grounded summary with real log IDs and change citations', async () => {
  const detailRes = await fetch(`${baseUrl}/api/incidents/inc_checkout_pool`);
  assert.equal(detailRes.status, 200);
  const detail = await detailRes.json();
  const validLogIds = new Set(detail.logs.map((l) => l.id));

  const copilotRes = await fetch(`${baseUrl}/api/incidents/inc_checkout_pool/copilot`, { method: 'POST' });
  assert.equal(copilotRes.status, 200);
  const { summary } = await copilotRes.json();

  assert.ok(summary.hypotheses.length >= 2);
  assert.ok(summary.cited_log_ids.length >= 1);
  for (const citedId of summary.cited_log_ids) {
    assert.ok(validLogIds.has(citedId), `Cited log ${citedId} must exist in cluster logs`);
  }
  assert.match(summary.draft_runbook, /Runbook:/);
  assert.equal(summary.correlated_change_id, 'chg_dep_401');
});

test('Safe diagnostics allowlist allows approved read-only checks and rejects unapproved actions with audit log', async () => {
  const okRes = await fetch(`${baseUrl}/api/diagnostics/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      actionId: 'db_pool_status',
      targetService: 'checkout-api',
      incidentId: 'inc_checkout_pool',
      actor: 'test-sre',
    }),
  });
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.allowed, true);
  assert.equal(okBody.audit.status, 'completed');

  const badRes = await fetch(`${baseUrl}/api/diagnostics/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      actionId: 'rm_rf_root',
      targetService: 'checkout-api',
      actor: 'test-sre',
    }),
  });
  assert.equal(badRes.status, 403);
  const badBody = await badRes.json();
  assert.equal(badBody.allowed, false);
  assert.equal(badBody.audit.status, 'rejected');

  const auditRes = await fetch(`${baseUrl}/api/diagnostics/audit`);
  const { audit_logs } = await auditRes.json();
  assert.ok(audit_logs.some((a) => a.action_id === 'rm_rf_root' && a.status === 'rejected'));
  assert.ok(audit_logs.some((a) => a.action_id === 'db_pool_status' && a.status === 'completed'));
});

test('SSE /api/stream delivers initial telemetry payload', async () => {
  const controller = new AbortController();
  const res = await fetch(`${baseUrl}/api/stream`, { signal: controller.signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/event-stream/);

  const reader = res.body.getReader();
  const { value } = await reader.read();
  const text = new TextDecoder().decode(value);
  assert.match(text, /event: init/);
  controller.abort();
});
