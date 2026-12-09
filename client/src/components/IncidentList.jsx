import React from 'react';
import { Clock, Layers, Server, Search } from 'lucide-react';

function timeAgo(iso) {
  const diffMins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (diffMins < 1) return 'just now';
  if (diffMins < 60) return `${diffMins}m ago`;
  const hrs = Math.round(diffMins / 60);
  return `${hrs}h ago`;
}

export function IncidentList({
  incidents,
  selectedId,
  onSelect,
  statusFilter,
  onStatusFilterChange,
  textFilter,
  onTextFilterChange,
}) {
  const filtered = incidents.filter((inc) => {
    if (statusFilter !== 'all' && inc.status !== statusFilter) return false;
    if (textFilter.trim()) {
      const q = textFilter.toLowerCase();
      return (
        inc.title.toLowerCase().includes(q) ||
        inc.service.toLowerCase().includes(q) ||
        (inc.normalized_signature || '').toLowerCase().includes(q)
      );
    }
    return true;
  });

  return (
    <div className="panel triage-sidebar">
      <div className="panel-header">
        <div className="panel-title">
          <Layers size={15} color="#38bdf8" />
          Clustered Incidents ({filtered.length})
        </div>
        <select
          className="select"
          value={statusFilter}
          onChange={(e) => onStatusFilterChange(e.target.value)}
          aria-label="Filter incidents by status"
          style={{ padding: '4px 8px', fontSize: 12 }}
        >
          <option value="all">All Statuses</option>
          <option value="active">Active</option>
          <option value="investigating">Investigating</option>
          <option value="mitigated">Mitigated</option>
          <option value="resolved">Resolved</option>
        </select>
      </div>

      <div style={{ padding: '10px 12px', borderBottom: '1px solid var(--border)' }}>
        <div style={{ position: 'relative' }}>
          <Search
            size={14}
            style={{ position: 'absolute', left: 10, top: 10, color: 'var(--text-muted)' }}
          />
          <input
            className="input"
            value={textFilter}
            onChange={(e) => onTextFilterChange(e.target.value)}
            placeholder="Filter by service, error signature..."
            style={{ width: '100%', paddingLeft: 30, fontSize: 12 }}
          />
        </div>
      </div>

      <div style={{ maxHeight: 680, overflowY: 'auto' }}>
        {filtered.length === 0 ? (
          <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)' }}>
            No matching incident clusters.
          </div>
        ) : (
          filtered.map((inc) => (
            <div
              key={inc.id}
              className={`incident-item ${inc.id === selectedId ? 'selected' : ''}`}
              onClick={() => onSelect(inc.id)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => e.key === 'Enter' && onSelect(inc.id)}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span className={`badge sev-${inc.severity}`}>{inc.severity}</span>
                  <span className="badge" style={{ background: 'rgba(148,163,184,0.1)', color: '#cbd5e1' }}>
                    {inc.service}
                  </span>
                </div>
                <span className={`badge status-${inc.status}`}>{inc.status}</span>
              </div>

              <div className="incident-item-title">{inc.title}</div>

              <div className="incident-meta">
                <span>
                  <strong style={{ color: '#fb7185' }}>{inc.error_count}</strong>{' '}
                  {inc.error_count === 1 ? 'error' : 'errors'}
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                  <Server size={11} /> {inc.affected_hosts} {inc.affected_hosts === 1 ? 'host' : 'hosts'}
                </span>
                {inc.p95_latency_ms ? <span>p95 {inc.p95_latency_ms}ms</span> : null}
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                  <Clock size={11} /> {timeAgo(inc.last_seen)}
                </span>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
