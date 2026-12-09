# SentinelOps — AI-Powered Incident Triage & Runbook Copilot

An incident response and log-analysis platform that pairs real-time Server-Sent Events (SSE) error/latency telemetry with an AI copilot that clusters noisy stack traces, correlates recent deployments/config changes, searches past postmortems/runbooks via vector embeddings, and executes pre-approved read-only diagnostics with full audit logging.

## Core Features

1. **Log Clustering + Semantic Search**
   - Normalizes raw stack traces and logs (`normalizeLogSignature`) by stripping UUIDs, IPs, timestamps, pod hashes, and line numbers into canonical signatures, grouping bursts into incident clusters (`server/services/clustering.js`).
   - Indexes past postmortems, runbooks, and incident clusters with 256-dim vector embeddings (`server/services/embeddings.js`) supporting OpenAI/Gemini Embedding APIs or deterministic local cosine-similarity search.
2. **Evidence-Grounded Root Cause Summaries & Runbook Copilot**
   - Feeds exact error counts, p95 latencies, time windows, correlated deployment/config diffs, and sample `log_id`s into the AI Copilot (`server/services/copilot.js`).
   - Produces concise hypotheses with clickable `[log_xxx]` citations and streams actionable Markdown runbooks over SSE (`/api/incidents/:id/copilot/stream`).
3. **Safe Diagnostic Actions + Immutable Audit Log**
   - Enforces a strict read-only allowlist (`db_pool_status`, `k8s_pod_health`, `dns_tls_probe`, `feature_flag_diff`, `upstream_circuit_breakers`, `redis_latency_ping`) in `server/services/diagnostics.js`.
   - Rejects unapproved actions (`403`) while writing immutable audit records for every allowed or blocked execution.
4. **PostgreSQL / TimescaleDB + pgvector Architecture**
   - Includes TimescaleDB hypertable + `pgvector` SQL schema in `server/db/migrations/001_timescaledb_pgvector.sql` and dual-mode repository adapter (`server/db/store.js`) that connects to PostgreSQL/TimescaleDB when `DATABASE_URL` is set, or runs zero-config locally with persisted JSON storage.

## Quick Start

```bash
# 1. Install dependencies (already installed if bootstrapped)
npm install
npm --prefix client install

# 2. Run API + Vite React dev server concurrently
npm run dev:all
# Backend API + SSE: http://localhost:4300
# React Dashboard:   http://localhost:5173

# 3. Or build frontend and serve everything from Node on port 4300
npm run build
npm start

# 4. Run automated test suite
npm test
```

## Optional Environment Variables (`.env`)
Copy `.env.example` to `.env` to configure:
- `DATABASE_URL`: PostgreSQL + TimescaleDB + pgvector connection string
- `OPENAI_API_KEY` or `GEMINI_API_KEY`: External LLM & Embedding API credentials (falls back cleanly to the built-in local vector + evidence-grounded synthesizer when omitted)
