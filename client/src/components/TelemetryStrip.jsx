import React from 'react';
import { Activity, AlertTriangle, Gauge, Zap } from 'lucide-react';

function Sparkline({ data, color, maxFallback = 10 }) {
  const points = data.length ? data : [0, 0];
  const min = 0;
  const max = Math.max(maxFallback, ...points) * 1.15;
  const w = 120;
  const h = 34;

  const coords = points
    .map((v, i) => {
      const x = points.length === 1 ? w : (i / (points.length - 1)) * w;
      const y = h - ((v - min) / (max - min || 1)) * (h - 4) - 2;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      <polyline
        fill="none"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={coords}
      />
    </svg>
  );
}

export function TelemetryStrip({ history, activeIncidentCount }) {
  const latest = history[history.length - 1] || {
    errorRate: 0,
    p95LatencyMs: 0,
    rps: 0,
  };

  const errSeries = history.slice(-24).map((p) => p.errorRate || 0);
  const latSeries = history.slice(-24).map((p) => p.p95LatencyMs || 0);
  const rpsSeries = history.slice(-24).map((p) => p.rps || 0);

  return (
    <section className="telemetry-strip" aria-label="Live Telemetry">
      <div className="metric-card">
        <div>
          <div className="metric-label" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <AlertTriangle size={12} color="#fb7185" /> Error Rate (5xx/4xx)
          </div>
          <div
            className="metric-value"
            style={{ color: latest.errorRate > 3 ? '#fb7185' : latest.errorRate > 1.5 ? '#fbbf24' : '#34d399' }}
          >
            {latest.errorRate.toFixed(2)}%
          </div>
        </div>
        <Sparkline data={errSeries} color="#fb7185" maxFallback={8} />
      </div>

      <div className="metric-card">
        <div>
          <div className="metric-label" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <Gauge size={12} color="#fbbf24" /> Global p95 Latency
          </div>
          <div
            className="metric-value"
            style={{ color: latest.p95LatencyMs > 1200 ? '#fbbf24' : '#38bdf8' }}
          >
            {latest.p95LatencyMs} ms
          </div>
        </div>
        <Sparkline data={latSeries} color="#fbbf24" maxFallback={2000} />
      </div>

      <div className="metric-card">
        <div>
          <div className="metric-label" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <Zap size={12} color="#38bdf8" /> Ingestion Throughput
          </div>
          <div className="metric-value" style={{ color: '#e2e8f0' }}>
            {latest.rps} req/s
          </div>
        </div>
        <Sparkline data={rpsSeries} color="#38bdf8" maxFallback={1500} />
      </div>

      <div className="metric-card">
        <div>
          <div className="metric-label" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <Activity size={12} color="#818cf8" /> Active Incident Clusters
          </div>
          <div className="metric-value" style={{ color: activeIncidentCount > 0 ? '#fb7185' : '#34d399' }}>
            {activeIncidentCount}
          </div>
        </div>
        <div style={{ fontSize: 11, color: 'var(--text-muted)', textAlign: 'right' }}>
          Auto-clustered<br />via stack signature
        </div>
      </div>
    </section>
  );
}
