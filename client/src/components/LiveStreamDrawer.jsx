import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Pause, Play, Radio, Send } from 'lucide-react';
import { api } from '../api.js';

export function LiveStreamDrawer({ events, paused, onTogglePause }) {
  const [open, setOpen] = useState(true);
  const [showIngest, setShowIngest] = useState(false);
  const [service, setService] = useState('checkout-api');
  const [level, setLevel] = useState('ERROR');
  const [message, setMessage] = useState('PgPoolAcquireTimeout: Unable to acquire connection from checkout_primary within 5000ms');
  const [submitting, setSubmitting] = useState(false);

  async function handleIngest(e) {
    e.preventDefault();
    if (!message.trim()) return;
    setSubmitting(true);
    try {
      await api.ingestLog({
        service,
        level,
        status_code: level === 'ERROR' || level === 'FATAL' ? 503 : 200,
        latency_ms: level === 'ERROR' ? 4890 : 42,
        host: `${service}-manual-pod01`,
        message,
      });
      setShowIngest(false);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="sse-drawer">
      <div className="panel-header" style={{ padding: '8px 14px' }}>
        <div className="panel-title" style={{ fontSize: 12 }}>
          <Radio size={14} color="#34d399" />
          Live SSE Event Stream ({events.length} buffered)
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <button className="btn btn-sm" onClick={() => setShowIngest((v) => !v)}>
            <Send size={12} /> Ingest Log
          </button>
          <button className="btn btn-sm" onClick={onTogglePause}>
            {paused ? <Play size={12} /> : <Pause size={12} />}
            {paused ? 'Resume' : 'Pause'}
          </button>
          <button
            className="btn btn-sm"
            onClick={() => setOpen((v) => !v)}
            aria-label={open ? 'Collapse live SSE stream' : 'Expand live SSE stream'}
            title={open ? 'Collapse live SSE stream' : 'Expand live SSE stream'}
          >
            {open ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
          </button>
        </div>
      </div>

      {showIngest && (
        <form
          onSubmit={handleIngest}
          style={{
            display: 'flex',
            gap: 8,
            padding: '10px 14px',
            borderBottom: '1px solid var(--border)',
            background: 'var(--bg-elevated)',
            flexWrap: 'wrap',
          }}
        >
          <select
            className="select"
            value={service}
            onChange={(e) => setService(e.target.value)}
            aria-label="Log ingestion target service"
          >
            <option value="checkout-api">checkout-api</option>
            <option value="auth-service">auth-service</option>
            <option value="payment-gateway">payment-gateway</option>
            <option value="search-indexer">search-indexer</option>
            <option value="billing-ledger">billing-ledger</option>
          </select>
          <select
            className="select"
            value={level}
            onChange={(e) => setLevel(e.target.value)}
            aria-label="Log severity level"
          >
            <option value="ERROR">ERROR</option>
            <option value="FATAL">FATAL</option>
            <option value="WARN">WARN</option>
            <option value="INFO">INFO</option>
          </select>
          <input
            className="input"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Raw log message..."
            style={{ flex: 1, minWidth: 260 }}
          />
          <button className="btn btn-primary" type="submit" disabled={submitting}>
            {submitting ? 'Sending...' : 'Push to Cluster Engine'}
          </button>
        </form>
      )}

      {open && (
        <div style={{ maxHeight: 190, overflowY: 'auto', background: '#060a12' }}>
          {events.length === 0 ? (
            <div style={{ padding: 14, color: 'var(--text-muted)', fontSize: 12 }}>
              Waiting for SSE log or cluster events...
            </div>
          ) : (
            events.map((ev) => (
              <div key={ev.uid} className="sse-log-line">
                <span style={{ color: 'var(--text-muted)', flexShrink: 0 }}>
                  {new Date(ev.ts).toLocaleTimeString()}
                </span>
                <span
                  className="badge"
                  style={{
                    flexShrink: 0,
                    background:
                      ev.kind === 'cluster_updated'
                        ? 'rgba(129,140,248,0.16)'
                        : ev.kind === 'diagnostic_audit'
                        ? 'rgba(16,185,129,0.15)'
                        : 'rgba(244,63,94,0.14)',
                    color:
                      ev.kind === 'cluster_updated'
                        ? '#a5b4fc'
                        : ev.kind === 'diagnostic_audit'
                        ? '#6ee7b7'
                        : '#fda4af',
                  }}
                >
                  {ev.kind}
                </span>
                <span style={{ color: '#38bdf8', flexShrink: 0 }}>{ev.service}</span>
                <span style={{ color: '#cbd5e1', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {ev.summary}
                </span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
