import crypto from 'node:crypto';
import { ingestAndClusterLog } from './clustering.js';
import { generateCopilotAnalysis } from './copilot.js';

export class TelemetryBroker {
  constructor(store) {
    this.store = store;
    this.clients = new Set();
    this.tickTimer = null;
    this.heartbeatTimer = null;
    this.history = [];
    this.lastSpikeUntil = 0;
    this.lastSpikeLatency = 0;
  }

  initHistory() {
    const now = Date.now();
    this.history = Array.from({ length: 24 }, (_, idx) => {
      const ts = new Date(now - (23 - idx) * 5000).toISOString();
      const baseErr = idx >= 18 ? 4.8 + Math.random() * 2.1 : 0.7 + Math.random() * 0.5;
      const baseP95 = idx >= 18 ? 1420 + Math.round(Math.random() * 680) : 145 + Math.round(Math.random() * 45);
      return {
        ts,
        errorRate: Number(baseErr.toFixed(2)),
        p95LatencyMs: baseP95,
        rps: 1180 + Math.round(Math.random() * 190),
      };
    });
  }

  start() {
    if (!this.history.length) this.initHistory();

    this.heartbeatTimer = setInterval(() => {
      for (const res of this.clients) {
        try {
          res.write(': heartbeat\n\n');
        } catch {
          this.clients.delete(res);
        }
      }
    }, 15000);

    this.tickTimer = setInterval(async () => {
      try {
        const clusters = await this.store.getIncidentClusters({ status: 'active' });
        const activeCount = clusters.length;
        const spiked = Date.now() < this.lastSpikeUntil;
        const errorRate = spiked
          ? Number((6.4 + Math.random() * 3.8).toFixed(2))
          : Number((Math.min(5.9, 0.5 + activeCount * 1.15) + Math.random() * 0.6).toFixed(2));
        const p95LatencyMs = spiked
          ? Math.round(this.lastSpikeLatency + Math.random() * 450)
          : Math.round(130 + activeCount * 280 + Math.random() * 95);
        const rps = 1120 + Math.round(Math.random() * 240);

        const point = {
          ts: new Date().toISOString(),
          errorRate,
          p95LatencyMs,
          rps,
          activeIncidents: activeCount,
        };
        this.history.push(point);
        if (this.history.length > 40) this.history = this.history.slice(-40);
        this.broadcast('telemetry_tick', point);
      } catch {
        // Keep ticker resilient
      }
    }, 2500);
  }

  stop() {
    if (this.tickTimer) clearInterval(this.tickTimer);
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    for (const res of this.clients) {
      try {
        res.end();
      } catch {
        // Ignore
      }
    }
    this.clients.clear();
  }

  addClient(res) {
    this.clients.add(res);
    res.write(
      `event: init\ndata: ${JSON.stringify({
        connectedAt: new Date().toISOString(),
        history: this.history,
      })}\n\n`
    );
  }

  removeClient(res) {
    this.clients.delete(res);
  }

  broadcast(eventName, payload) {
    const serialized = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of this.clients) {
      try {
        res.write(serialized);
      } catch {
        this.clients.delete(res);
      }
    }
  }

  async ingestLog(rawLog, { broadcastCluster = true } = {}) {
    const result = await ingestAndClusterLog(this.store, rawLog);
    this.broadcast('log_event', result.log);
    if (result.cluster) {
      if (broadcastCluster) {
        this.broadcast('cluster_updated', {
          cluster: result.cluster,
          isNewCluster: result.isNewCluster,
        });
      }
      if ((rawLog.latency_ms || 0) > 1000 || rawLog.level === 'ERROR' || rawLog.level === 'FATAL') {
        this.lastSpikeUntil = Date.now() + 12000;
        this.lastSpikeLatency = Math.max(1200, rawLog.latency_ms || 1800);
      }
    }
    return result;
  }

  async simulateBurst(scenario = 'db_pool') {
    const scenarios = {
      db_pool: {
        service: 'checkout-api',
        change: {
          change_type: 'config_change',
          actor: 'deploy-bot',
          version: 'v2.19.4',
          commit_sha: '9f4a21c',
          summary: 'Increased checkout worker concurrency from 16 to 48 without raising PgBouncer pool size',
          diff: { WORKER_CONCURRENCY: '16 -> 48', PG_POOL_MAX: '25 (unchanged)' },
        },
        logs: [
          {
            level: 'ERROR',
            status_code: 503,
            latency_ms: 5012,
            host: 'checkout-api-6b8d7f-kp21x',
            message: 'PgPoolAcquireTimeout: Unable to acquire connection from checkout_primary pool within 5000ms (waiting=47)',
            stack_trace:
              'PgPoolAcquireTimeout: Timeout acquiring connection\n    at Pool._acquireClient (/app/node_modules/pg-pool/index.js:184:19)\n    at CheckoutRepo.lockOrder (/app/src/repos/checkout.js:64:11)',
          },
          {
            level: 'ERROR',
            status_code: 503,
            latency_ms: 5028,
            host: 'checkout-api-6b8d7f-rz90m',
            message: 'PgPoolAcquireTimeout: Unable to acquire connection from checkout_primary pool within 5000ms (waiting=52)',
            stack_trace:
              'PgPoolAcquireTimeout: Timeout acquiring connection\n    at Pool._acquireClient (/app/node_modules/pg-pool/index.js:184:19)\n    at CheckoutRepo.lockOrder (/app/src/repos/checkout.js:64:11)',
          },
        ],
      },
      kafka_lag: {
        service: 'billing-ledger',
        change: {
          change_type: 'deployment',
          actor: 'alice.chen',
          version: 'v4.7.0',
          commit_sha: '3e81d0a',
          summary: 'Enabled synchronous fraud-scoring RPC inside Kafka invoice consumer loop',
          diff: { SYNC_FRAUD_CHECK: 'false -> true', CONSUMER_TIMEOUT_MS: '1500' },
        },
        logs: [
          {
            level: 'ERROR',
            status_code: 504,
            latency_ms: 3420,
            host: 'billing-ledger-54c7b-wq81n',
            message: 'KafkaConsumerRebalanceError: Heartbeat missed during synchronous fraud-scoring batch (partition=14, lag=18420)',
            stack_trace:
              'KafkaConsumerRebalanceError: CommitFailedError\n    at ConsumerGroup.commitOffsets (/app/src/kafka/consumer.js:212:15)\n    at InvoiceProcessor.handleBatch (/app/src/workers/invoice.js:88:9)',
          },
          {
            level: 'FATAL',
            status_code: 504,
            latency_ms: 3890,
            host: 'billing-ledger-54c7b-jt42p',
            message: 'KafkaConsumerRebalanceError: Heartbeat missed during synchronous fraud-scoring batch (partition=07, lag=21105)',
            stack_trace:
              'KafkaConsumerRebalanceError: CommitFailedError\n    at ConsumerGroup.commitOffsets (/app/src/kafka/consumer.js:212:15)\n    at InvoiceProcessor.handleBatch (/app/src/workers/invoice.js:88:9)',
          },
        ],
      },
    };

    const picked = scenarios[scenario] || scenarios.db_pool;
    const changeEvent = await this.store.insertChangeEvent({
      id: `chg_${crypto.randomUUID().slice(0, 8)}`,
      ts: new Date(Date.now() - 4 * 60000).toISOString(),
      service: picked.service,
      ...picked.change,
    });
    this.broadcast('change_event', changeEvent);

    const results = [];
    let anyNewCluster = false;
    let finalClusterId = null;
    for (const item of picked.logs) {
      const res = await this.ingestLog(
        {
          ...item,
          service: picked.service,
          trace_id: `tr_${crypto.randomUUID().slice(0, 10)}`,
          ts: new Date().toISOString(),
        },
        { broadcastCluster: false }
      );
      if (res.isNewCluster) anyNewCluster = true;
      if (res.cluster) finalClusterId = res.cluster.id;
      results.push(res);
    }

    if (finalClusterId) {
      await generateCopilotAnalysis(this.store, finalClusterId);
      const updatedCluster = await this.store.getIncidentById(finalClusterId);
      if (updatedCluster) {
        this.broadcast('cluster_updated', {
          cluster: updatedCluster,
          isNewCluster: anyNewCluster,
        });
      }
    }

    return { changeEvent, results, clusterId: finalClusterId };
  }
}
