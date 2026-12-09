import crypto from 'node:crypto';
import { cosineSimilarity } from '../db/store.js';
import { generateEmbedding } from './embeddings.js';

/**
 * Strips ephemeral identifiers (UUIDs, timestamps, IPs, ports, hex pointers,
 * numeric IDs, pod suffixes, trace IDs) so noisy stack traces and logs collapse
 * cleanly into a canonical signature.
 */
export function normalizeLogSignature(message, stackTrace = '') {
  const combined = `${message || ''}\n${(stackTrace || '').split('\n').slice(0, 4).join('\n')}`;
  const collapsed = combined
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<UUID>')
    .replace(/\b[0-9a-f]{16,64}\b/gi, '<HEX>')
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/g, '<TS>')
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, '<IP>')
    .replace(/-[a-z0-9]{5,10}-[a-z0-9]{5}\b/g, '-<POD>')
    .replace(/\b(req|trace|span|corr|tx|user|order|pod)_[a-zA-Z0-9_-]+\b/gi, '<ID>')
    .replace(/:\d+:\d+/g, ':<LINE>')
    .replace(/\b\d+(?:\.\d+)?ms\b/gi, '<MS>')
    .replace(/\b\d{4,}\b/g, '<NUM>')
    .replace(/\s+/g, ' ')
    .trim();
  return collapsed.length > 320 ? `${collapsed.slice(0, 317).trimEnd()}...` : collapsed;
}

export function deriveIncidentTitle(service, message) {
  const cleanMsg = String(message || 'Unhandled Service Error')
    .replace(/\[[^\]]+\]/g, '')
    .replace(/\b[0-9a-f]{8,}\b/gi, '')
    .replace(/\b\d+ms\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  const shortMsg = cleanMsg.length > 78 ? `${cleanMsg.slice(0, 75)}...` : cleanMsg;
  return `[${service}] ${shortMsg}`;
}

export function inferSeverity(level, message, statusCode, latencyMs) {
  const lower = `${message || ''}`.toLowerCase();
  if (
    level === 'FATAL' ||
    lower.includes('oomkilled') ||
    lower.includes('pool exhausted') ||
    lower.includes('circuit breaker open') ||
    statusCode === 503 ||
    statusCode === 500
  ) {
    return 'SEV1';
  }
  if (level === 'ERROR' || (latencyMs && latencyMs > 2500) || (statusCode && statusCode >= 500)) {
    return 'SEV2';
  }
  return 'SEV3';
}

/**
 * Ingests a raw log event, normalizes its signature, assigns it to an existing
 * incident cluster (by exact normalized signature or >= 0.86 vector similarity
 * on the same service), or spawns a new incident cluster.
 */
export async function ingestAndClusterLog(store, rawLog) {
  const signature = normalizeLogSignature(rawLog.message, rawLog.stack_trace);
  const ts = rawLog.ts || new Date().toISOString();
  const isErrorLike = ['ERROR', 'FATAL', 'WARN'].includes((rawLog.level || 'ERROR').toUpperCase()) || (rawLog.status_code >= 500);

  if (!isErrorLike) {
    const saved = await store.insertLogEvent({
      ...rawLog,
      ts,
      normalized_signature: signature,
      cluster_id: null,
    });
    return { log: saved, cluster: null, isNewCluster: false };
  }

  let cluster = await store.findClusterBySignature(rawLog.service, signature);
  let isNewCluster = false;

  const logEmbedding = await generateEmbedding(
    `${rawLog.service} ${rawLog.message} ${rawLog.stack_trace || ''}`
  );

  if (!cluster) {
    // Check semantic similarity against active clusters on the same service
    const active = await store.getIncidentClusters({ service: rawLog.service });
    for (const candidate of active) {
      if (candidate.status === 'resolved' || !candidate.embedding?.length) continue;
      if (cosineSimilarity(logEmbedding, candidate.embedding) >= 0.86) {
        cluster = candidate;
        break;
      }
    }
  }

  const logId = rawLog.id || `log_${crypto.randomUUID().slice(0, 8)}`;

  if (cluster) {
    const existingLogs = await store.getLogs({ clusterId: cluster.id, limit: 200 });
    const hostSet = new Set(existingLogs.map((l) => l.host).filter(Boolean));
    if (rawLog.host) hostSet.add(rawLog.host);

    const latencies = existingLogs.map((l) => l.latency_ms).filter((n) => typeof n === 'number');
    if (typeof rawLog.latency_ms === 'number') latencies.push(rawLog.latency_ms);
    latencies.sort((a, b) => a - b);
    const p95 = latencies.length ? latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))] : cluster.p95_latency_ms;

    const sampleIds = Array.from(new Set([logId, ...(cluster.sample_log_ids || [])])).slice(0, 12);
    const nextCount = (cluster.error_count || 0) + 1;
    const upgradedSeverity =
      cluster.severity === 'SEV1' || nextCount >= 25
        ? 'SEV1'
        : inferSeverity(rawLog.level, rawLog.message, rawLog.status_code, rawLog.latency_ms);

    cluster = await store.upsertIncidentCluster({
      ...cluster,
      severity: upgradedSeverity,
      error_count: nextCount,
      affected_hosts: Math.max(cluster.affected_hosts || 1, hostSet.size || 1),
      p95_latency_ms: p95 ? Math.round(p95) : null,
      last_seen: new Date(ts) > new Date(cluster.last_seen) ? ts : cluster.last_seen,
      first_seen: new Date(ts) < new Date(cluster.first_seen) ? ts : cluster.first_seen,
      sample_log_ids: sampleIds,
    });
  } else {
    isNewCluster = true;
    cluster = await store.upsertIncidentCluster({
      id: `inc_${crypto.randomUUID().slice(0, 8)}`,
      title: deriveIncidentTitle(rawLog.service, rawLog.message),
      service: rawLog.service,
      severity: inferSeverity(rawLog.level, rawLog.message, rawLog.status_code, rawLog.latency_ms),
      status: 'active',
      normalized_signature: signature,
      error_count: 1,
      affected_hosts: 1,
      p95_latency_ms: rawLog.latency_ms ? Math.round(rawLog.latency_ms) : null,
      first_seen: ts,
      last_seen: ts,
      embedding: logEmbedding,
      sample_log_ids: [logId],
    });
  }

  const savedLog = await store.insertLogEvent({
    ...rawLog,
    id: logId,
    ts,
    normalized_signature: signature,
    cluster_id: cluster.id,
  });

  return { log: savedLog, cluster, isNewCluster };
}
