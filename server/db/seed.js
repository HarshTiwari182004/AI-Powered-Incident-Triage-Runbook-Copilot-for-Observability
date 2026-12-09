import { generateEmbedding } from '../services/embeddings.js';
import { normalizeLogSignature } from '../services/clustering.js';
import { generateCopilotAnalysis } from '../services/copilot.js';

function minsAgo(mins) {
  return new Date(Date.now() - mins * 60 * 1000).toISOString();
}

function daysAgo(days) {
  return new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();
}

export async function seedDatabase(store) {
  const knowledgeDocs = [
    {
      id: 'kb_pm_001',
      doc_type: 'postmortem',
      title: 'PM-2026-14: Checkout API PgBouncer Connection Pool Exhaustion',
      service: 'checkout-api',
      severity: 'SEV1',
      incident_date: daysAgo(18),
      root_cause:
        'A worker concurrency increase from 16 to 48 exhausted the fixed 25-connection PgBouncer transaction pool while a slow FOR UPDATE lock held connections idle-in-transaction.',
      resolution_steps: [
        'Run db_pool_status to verify waiting_clients > 20 and identify idle-in-transaction PIDs.',
        'Roll back WORKER_CONCURRENCY or raise default_pool_size to match total pod concurrency.',
        'Enforce statement_timeout=4000ms and idle_in_transaction_session_timeout=8000ms on checkout_primary.',
      ],
      tags: ['postgres', 'pgbouncer', 'pool-exhaustion', 'timeout', 'checkout-api'],
      content:
        'PgPoolAcquireTimeout Unable to acquire connection from checkout_primary pool within 5000ms. Caused by worker concurrency increase exceeding PgBouncer default_pool_size=25 and blocking FOR UPDATE transaction locks.',
    },
    {
      id: 'kb_pm_002',
      doc_type: 'postmortem',
      title: 'PM-2026-22: Auth Service 401 Storm During Asymmetric JWKS Key Rotation',
      service: 'auth-service',
      severity: 'SEV1',
      incident_date: daysAgo(31),
      root_cause:
        'Key rotation script removed the previous JWKS kid before edge gateways invalidated their 15-minute JWKS cache, causing valid JWT signatures to fail verification.',
      resolution_steps: [
        'Run feature_flag_diff to inspect active JWKS kid checksums across auth-service replicas.',
        'Re-publish the previous public key in JWKS endpoint for a 30-minute overlap window.',
        'Flush API gateway JWKS cache and verify 401 rate drops below 0.1%.',
      ],
      tags: ['jwt', 'jwks', 'auth', 'key-rotation', '401'],
      content:
        'JsonWebTokenError invalid signature kid not found in JWKS endpoint. Key rotation skew between auth-service pods and API gateway cache caused widespread 401 Unauthorized responses.',
    },
    {
      id: 'kb_rb_003',
      doc_type: 'runbook',
      title: 'RB-NET-09: Payment Gateway Upstream TLS Handshake & Certificate Triage',
      service: 'payment-gateway',
      severity: 'SEV2',
      incident_date: daysAgo(9),
      root_cause:
        'Expired mTLS leaf certificate or Envoy SNI mismatch causes upstream TLS handshakes to stall past 3000ms and trip circuit breakers.',
      resolution_steps: [
        'Run dns_tls_probe on payment-gateway port 443 to check cert_valid_days_remaining and handshake latency.',
        'Trigger cert-manager secret rotation and restart Envoy sidecars if leaf cert is expired.',
        'Monitor upstream_circuit_breakers until state returns from HALF_OPEN to CLOSED.',
      ],
      tags: ['tls', 'x509', 'certificate', 'payment-gateway', '502', 'handshake'],
      content:
        'TLS handshake timeout x509 certificate has expired or is not yet valid during upstream payment processor connection. Use dns_tls_probe and rotate cert-manager secret.',
    },
    {
      id: 'kb_rb_004',
      doc_type: 'runbook',
      title: 'RB-K8S-12: Search Indexer OOMKilled (Exit 137) Heap Spike Mitigation',
      service: 'search-indexer',
      severity: 'SEV2',
      incident_date: daysAgo(45),
      root_cause:
        'Unbounded bulk document batch size during backfill caused V8/JVM RSS to exceed container 2048Mi cgroup memory limit.',
      resolution_steps: [
        'Run k8s_pod_health to inspect OOMKilled Exit 137 restart counts and RSS vs limit.',
        'Reduce INDEX_BATCH_SIZE from 2500 to 500 via config flag and cordon failing backfill job.',
        'Verify pod RSS stabilizes below 70% of memory limit.',
      ],
      tags: ['oomkilled', 'memory', 'k8s', 'heap', 'search-indexer', 'exit137'],
      content:
        'FATAL ERROR: Reached heap limit Allocation failed JavaScript heap out of memory OOMKilled Exit 137 in search-indexer pods during large batch ingestion.',
    },
  ];

  for (const doc of knowledgeDocs) {
    const embedding = await generateEmbedding(`${doc.title} ${doc.service} ${doc.root_cause} ${doc.content} ${doc.tags.join(' ')}`);
    await store.insertKnowledgeDoc({ ...doc, embedding });
  }

  // Recent deployment & config events
  const changes = [
    {
      id: 'chg_dep_401',
      ts: minsAgo(26),
      service: 'checkout-api',
      change_type: 'deployment',
      actor: 'maya.patel',
      commit_sha: 'a84f91d',
      version: 'v2.18.9',
      summary: 'Enabled parallel cart tax calculation and bumped worker pool concurrency 16 -> 40',
      diff: { WORKER_CONCURRENCY: '16 -> 40', PG_POOL_MAX: '25 (unchanged)', TAX_PARALLEL: 'true' },
    },
    {
      id: 'chg_cfg_402',
      ts: minsAgo(41),
      service: 'auth-service',
      change_type: 'feature_flag',
      actor: 'sec-rotation-bot',
      commit_sha: '71bc02e',
      version: 'jwks-2026-12-b',
      summary: 'Rotated primary JWT signing key to kid=2026-12-b and pruned legacy kid=2026-11-a',
      diff: { ACTIVE_KID: '2026-12-b', LEGACY_KID_GRACE: 'disabled' },
    },
    {
      id: 'chg_dep_403',
      ts: minsAgo(68),
      service: 'payment-gateway',
      change_type: 'config_change',
      actor: 'sre-automation',
      commit_sha: 'c02d77b',
      version: 'tls-bundle-v19',
      summary: 'Updated upstream partner mTLS trust bundle and reduced connect timeout to 3000ms',
      diff: { PARTNER_TLS_SECRET: 'v18 -> v19', CONNECT_TIMEOUT_MS: '5000 -> 3000' },
    },
    {
      id: 'chg_inf_404',
      ts: minsAgo(115),
      service: 'search-indexer',
      change_type: 'infra_scaling',
      actor: 'carlos.ruiz',
      commit_sha: '551e84a',
      version: 'v3.4.2',
      summary: 'Triggered full catalog re-index backfill with INDEX_BATCH_SIZE=2500',
      diff: { INDEX_BATCH_SIZE: '500 -> 2500', REPLICAS: '4 -> 6' },
    },
  ];

  for (const chg of changes) {
    await store.insertChangeEvent(chg);
  }

  // Raw logs grouped into 4 realistic incident clusters
  const incidentBlueprints = [
    {
      id: 'inc_checkout_pool',
      title: '[checkout-api] PgPoolAcquireTimeout: checkout_primary pool exhausted',
      service: 'checkout-api',
      severity: 'SEV1',
      status: 'active',
      firstMins: 22,
      lastMins: 2,
      errorCount: 38,
      affectedHosts: 3,
      p95: 4980,
      logs: [
        {
          id: 'log_chk_901',
          ts: minsAgo(22),
          level: 'ERROR',
          status_code: 503,
          latency_ms: 5004,
          host: 'checkout-api-7f9d4c-aa12x',
          trace_id: 'tr_991a0f22b1',
          message: 'PgPoolAcquireTimeout: Unable to acquire connection from checkout_primary pool within 5000ms (waiting=29, active=25)',
          stack_trace:
            'PgPoolAcquireTimeout: Timeout acquiring connection\n    at Pool._acquireClient (/app/node_modules/pg-pool/index.js:184:19)\n    at CheckoutRepo.lockOrder (/app/src/repos/checkout.js:64:11)\n    at POST /v2/checkout/confirm (/app/src/routes/checkout.js:119:7)',
        },
        {
          id: 'log_chk_902',
          ts: minsAgo(14),
          level: 'ERROR',
          status_code: 503,
          latency_ms: 5019,
          host: 'checkout-api-7f9d4c-bb44z',
          trace_id: 'tr_441c8e10d9',
          message: 'PgPoolAcquireTimeout: Unable to acquire connection from checkout_primary pool within 5000ms (waiting=44, active=25)',
          stack_trace:
            'PgPoolAcquireTimeout: Timeout acquiring connection\n    at Pool._acquireClient (/app/node_modules/pg-pool/index.js:184:19)\n    at CheckoutRepo.lockOrder (/app/src/repos/checkout.js:64:11)',
        },
        {
          id: 'log_chk_903',
          ts: minsAgo(2),
          level: 'FATAL',
          status_code: 503,
          latency_ms: 5042,
          host: 'checkout-api-7f9d4c-cc88q',
          trace_id: 'tr_772d1b55f4',
          message: 'PgPoolAcquireTimeout: Unable to acquire connection from checkout_primary pool within 5000ms (waiting=51, active=25)',
          stack_trace:
            'PgPoolAcquireTimeout: Timeout acquiring connection\n    at Pool._acquireClient (/app/node_modules/pg-pool/index.js:184:19)\n    at CheckoutRepo.lockOrder (/app/src/repos/checkout.js:64:11)',
        },
      ],
    },
    {
      id: 'inc_auth_jwks',
      title: '[auth-service] JsonWebTokenError: kid=2026-11-a missing in JWKS',
      service: 'auth-service',
      severity: 'SEV1',
      status: 'investigating',
      firstMins: 38,
      lastMins: 5,
      errorCount: 64,
      affectedHosts: 4,
      p95: 312,
      logs: [
        {
          id: 'log_ath_301',
          ts: minsAgo(38),
          level: 'ERROR',
          status_code: 401,
          latency_ms: 48,
          host: 'auth-service-5c6a9d-pod01',
          trace_id: 'tr_auth_8821aa',
          message: 'JsonWebTokenError: Failed signature verification — kid="2026-11-a" not found in active JWKS set',
          stack_trace:
            'JsonWebTokenError: invalid signature\n    at verifyToken (/app/src/auth/jwt.js:92:15)\n    at AuthMiddleware.authenticate (/app/src/middleware/auth.js:41:22)',
        },
        {
          id: 'log_ath_302',
          ts: minsAgo(5),
          level: 'ERROR',
          status_code: 401,
          latency_ms: 54,
          host: 'auth-service-5c6a9d-pod02',
          trace_id: 'tr_auth_9910bc',
          message: 'JsonWebTokenError: Failed signature verification — kid="2026-11-a" not found in active JWKS set',
          stack_trace:
            'JsonWebTokenError: invalid signature\n    at verifyToken (/app/src/auth/jwt.js:92:15)\n    at AuthMiddleware.authenticate (/app/src/middleware/auth.js:41:22)',
        },
      ],
    },
    {
      id: 'inc_pay_tls',
      title: '[payment-gateway] Upstream TLS handshake timeout (x509 verify failed)',
      service: 'payment-gateway',
      severity: 'SEV2',
      status: 'active',
      firstMins: 62,
      lastMins: 9,
      errorCount: 19,
      affectedHosts: 2,
      p95: 3140,
      logs: [
        {
          id: 'log_pay_501',
          ts: minsAgo(62),
          level: 'ERROR',
          status_code: 502,
          latency_ms: 3090,
          host: 'payment-gateway-9a21f-x11k',
          trace_id: 'tr_pay_1149fa',
          message: 'UpstreamTLSHandshakeError: ETIMEDOUT / x509 certificate verification failed for acquirer-eu.partner.net:443',
          stack_trace:
            'Error: TLS handshake timeout\n    at TLSSocket.onConnectSecure (node:_tls_wrap:1659:34)\n    at AcquirerClient.authorize (/app/src/clients/acquirer.js:144:12)',
        },
        {
          id: 'log_pay_502',
          ts: minsAgo(9),
          level: 'ERROR',
          status_code: 502,
          latency_ms: 3165,
          host: 'payment-gateway-9a21f-y82m',
          trace_id: 'tr_pay_2281bc',
          message: 'UpstreamTLSHandshakeError: ETIMEDOUT / x509 certificate verification failed for acquirer-eu.partner.net:443',
          stack_trace:
            'Error: TLS handshake timeout\n    at TLSSocket.onConnectSecure (node:_tls_wrap:1659:34)\n    at AcquirerClient.authorize (/app/src/clients/acquirer.js:144:12)',
        },
      ],
    },
    {
      id: 'inc_search_oom',
      title: '[search-indexer] Container OOMKilled (Exit 137) during catalog backfill',
      service: 'search-indexer',
      severity: 'SEV2',
      status: 'mitigated',
      firstMins: 108,
      lastMins: 47,
      errorCount: 11,
      affectedHosts: 2,
      p95: 1850,
      logs: [
        {
          id: 'log_src_701',
          ts: minsAgo(108),
          level: 'FATAL',
          status_code: 500,
          latency_ms: 1920,
          host: 'search-indexer-7d9f8-xk29p',
          trace_id: 'tr_src_4401ee',
          message: 'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory (OOMKilled Exit 137)',
          stack_trace:
            'FATAL ERROR: Reached heap limit\n    at IndexWorker.flushBatch (/app/src/indexer/batch.js:128:9)\n    at processTicksAndRejections (node:internal/process/task_queues:95:5)',
        },
      ],
    },
  ];

  for (const bp of incidentBlueprints) {
    const firstLog = bp.logs[0];
    const sig = normalizeLogSignature(firstLog.message, firstLog.stack_trace);
    const embedding = await generateEmbedding(`${bp.service} ${bp.title} ${firstLog.message} ${firstLog.stack_trace}`);
    await store.upsertIncidentCluster({
      id: bp.id,
      title: bp.title,
      service: bp.service,
      severity: bp.severity,
      status: bp.status,
      normalized_signature: sig,
      error_count: bp.errorCount,
      affected_hosts: bp.affectedHosts,
      p95_latency_ms: bp.p95,
      first_seen: minsAgo(bp.firstMins),
      last_seen: minsAgo(bp.lastMins),
      embedding,
      sample_log_ids: bp.logs.map((l) => l.id),
    });

    for (const l of bp.logs) {
      await store.insertLogEvent({
        ...l,
        service: bp.service,
        normalized_signature: sig,
        cluster_id: bp.id,
      });
    }

    await generateCopilotAnalysis(store, bp.id);
  }

  // Seed one initial diagnostic audit entry
  await store.insertAuditLog({
    id: 'aud_seed_001',
    ts: minsAgo(12),
    incident_id: 'inc_checkout_pool',
    action_id: 'db_pool_status',
    action_name: 'PostgreSQL Pool & Lock Inspection',
    target_service: 'checkout-api',
    actor: 'oncall-sre@sentinelops.io',
    parameters: { maxRows: 10 },
    status: 'completed',
    duration_ms: 34,
    output: {
      verdict: 'SATURATED — Pool exhausted, 40+ waiting clients detected',
      pgbouncer_pool: { active_connections: 25, waiting_clients: 47, default_pool_size: 25 },
    },
  });
}
