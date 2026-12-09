-- SentinelOps PostgreSQL + TimescaleDB + pgvector Schema
-- Enables time-series hyper-partitioning for high-throughput logs & telemetry
-- and vector similarity search for past postmortems, runbooks, and incident clusters.

CREATE EXTENSION IF NOT EXISTS timescaledb;
CREATE EXTENSION IF NOT EXISTS vector;

-- 1. Telemetry & Log Events (TimescaleDB Hypertable)
CREATE TABLE IF NOT EXISTS log_events (
  id TEXT NOT NULL,
  ts TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  service TEXT NOT NULL,
  environment TEXT NOT NULL DEFAULT 'production',
  level TEXT NOT NULL CHECK (level IN ('DEBUG', 'INFO', 'WARN', 'ERROR', 'FATAL')),
  message TEXT NOT NULL,
  stack_trace TEXT,
  normalized_signature TEXT NOT NULL,
  latency_ms DOUBLE PRECISION,
  status_code INTEGER,
  trace_id TEXT,
  host TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  cluster_id TEXT,
  PRIMARY KEY (id, ts)
);

SELECT create_hypertable('log_events', 'ts', if_not_exists => TRUE);
CREATE INDEX IF NOT EXISTS idx_log_events_service_ts ON log_events (service, ts DESC);
CREATE INDEX IF NOT EXISTS idx_log_events_cluster_ts ON log_events (cluster_id, ts DESC);
CREATE INDEX IF NOT EXISTS idx_log_events_signature ON log_events (normalized_signature);

-- 2. Deployment & Configuration Change Events
CREATE TABLE IF NOT EXISTS change_events (
  id TEXT PRIMARY KEY,
  ts TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  service TEXT NOT NULL,
  change_type TEXT NOT NULL CHECK (change_type IN ('deployment', 'config_change', 'feature_flag', 'infra_scaling')),
  actor TEXT NOT NULL,
  commit_sha TEXT,
  version TEXT,
  summary TEXT NOT NULL,
  diff JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_change_events_service_ts ON change_events (service, ts DESC);

-- 3. Clustered Incidents
CREATE TABLE IF NOT EXISTS incident_clusters (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  service TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('SEV1', 'SEV2', 'SEV3', 'SEV4')),
  status TEXT NOT NULL CHECK (status IN ('active', 'investigating', 'mitigated', 'resolved')) DEFAULT 'active',
  normalized_signature TEXT NOT NULL,
  error_count INTEGER NOT NULL DEFAULT 1,
  affected_hosts INTEGER NOT NULL DEFAULT 1,
  p95_latency_ms DOUBLE PRECISION,
  first_seen TIMESTAMPTZ NOT NULL,
  last_seen TIMESTAMPTZ NOT NULL,
  embedding VECTOR(256),
  sample_log_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  copilot_summary JSONB,
  draft_runbook TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_incident_clusters_service ON incident_clusters (service, last_seen DESC);
CREATE INDEX IF NOT EXISTS idx_incident_clusters_sig ON incident_clusters (normalized_signature);

-- 4. Indexed Knowledge Base: Past Postmortems & Runbooks (pgvector)
CREATE TABLE IF NOT EXISTS knowledge_docs (
  id TEXT PRIMARY KEY,
  doc_type TEXT NOT NULL CHECK (doc_type IN ('postmortem', 'runbook')),
  title TEXT NOT NULL,
  service TEXT NOT NULL,
  severity TEXT,
  incident_date TIMESTAMPTZ,
  root_cause TEXT NOT NULL,
  resolution_steps TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  tags TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  content TEXT NOT NULL,
  embedding VECTOR(256) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Safe Diagnostic Actions Audit Log
CREATE TABLE IF NOT EXISTS diagnostic_audit_logs (
  id TEXT PRIMARY KEY,
  ts TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  incident_id TEXT,
  action_id TEXT NOT NULL,
  action_name TEXT NOT NULL,
  target_service TEXT NOT NULL,
  actor TEXT NOT NULL,
  parameters JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL CHECK (status IN ('completed', 'rejected', 'error')),
  duration_ms INTEGER NOT NULL,
  output JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_diag_audit_ts ON diagnostic_audit_logs (ts DESC);
