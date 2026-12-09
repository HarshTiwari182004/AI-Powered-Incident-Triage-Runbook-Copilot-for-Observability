import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, BookOpen, Database, Flame, ShieldCheck, Terminal } from 'lucide-react';
import { api } from './api.js';
import { DiagnosticsPanel } from './components/DiagnosticsPanel.jsx';
import { IncidentDetail } from './components/IncidentDetail.jsx';
import { IncidentList } from './components/IncidentList.jsx';
import { LiveStreamDrawer } from './components/LiveStreamDrawer.jsx';
import { SemanticSearchPanel } from './components/SemanticSearchPanel.jsx';
import { TelemetryStrip } from './components/TelemetryStrip.jsx';

export default function App() {
  const [activeTab, setActiveTab] = useState('triage');
  const [health, setHealth] = useState(null);
  const [incidents, setIncidents] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState('all');
  const [textFilter, setTextFilter] = useState('');
  const [telemetryHistory, setTelemetryHistory] = useState([]);
  const [sseConnected, setSseConnected] = useState(false);
  const [streamEvents, setStreamEvents] = useState([]);
  const [streamPaused, setStreamPaused] = useState(false);
  const [auditLogs, setAuditLogs] = useState([]);
  const [burstScenario, setBurstScenario] = useState('db_pool');
  const [simulating, setSimulating] = useState(false);

  const pausedRef = useRef(streamPaused);
  pausedRef.current = streamPaused;
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const detailRef = useRef(detail);
  detailRef.current = detail;
  const inFlightDetailRef = useRef(new Map());

  const pushStreamEvent = useCallback((kind, service, summary) => {
    if (pausedRef.current) return;
    setStreamEvents((prev) =>
      [
        {
          uid: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          ts: new Date().toISOString(),
          kind,
          service,
          summary,
        },
        ...prev,
      ].slice(0, 60)
    );
  }, []);

  const loadIncidents = useCallback(async (selectFallback = true) => {
    const data = await api.getIncidents();
    const list = data.incidents || [];
    setIncidents(list);
    if (selectFallback && !selectedIdRef.current && list.length > 0) {
      setSelectedId(list[0].id);
    }
  }, []);

  const loadDetail = useCallback(async (id) => {
    if (!id) {
      setDetail(null);
      return;
    }
    if (inFlightDetailRef.current.has(id)) {
      return inFlightDetailRef.current.get(id);
    }
    setDetailLoading(true);
    const promise = api
      .getIncidentDetail(id)
      .then((data) => {
        if (selectedIdRef.current === id) {
          setDetail(data);
        }
      })
      .finally(() => {
        inFlightDetailRef.current.delete(id);
        setDetailLoading(false);
      });
    inFlightDetailRef.current.set(id, promise);
    return promise;
  }, []);

  const loadAuditLogs = useCallback(async () => {
    const data = await api.getAuditLogs();
    setAuditLogs(data.audit_logs || []);
  }, []);

  useEffect(() => {
    api.getHealth().then(setHealth).catch(() => {});
    loadIncidents(true);
    loadAuditLogs();
  }, [loadIncidents, loadAuditLogs]);

  useEffect(() => {
    if (selectedId) {
      loadDetail(selectedId);
    }
  }, [selectedId, loadDetail]);

  // Real-time Server-Sent Events (SSE) subscription
  useEffect(() => {
    const es = new EventSource('/api/stream');

    es.onopen = () => setSseConnected(true);
    es.onerror = () => setSseConnected(false);

    es.addEventListener('init', (e) => {
      setSseConnected(true);
      const payload = JSON.parse(e.data);
      if (Array.isArray(payload.history)) {
        setTelemetryHistory(payload.history);
      }
    });

    es.addEventListener('telemetry_tick', (e) => {
      const tick = JSON.parse(e.data);
      setTelemetryHistory((prev) => [...prev.slice(-39), tick]);
    });

    es.addEventListener('log_event', (e) => {
      const log = JSON.parse(e.data);
      pushStreamEvent('log_event', log.service, `[${log.level}] ${log.message}`);
    });

    es.addEventListener('cluster_updated', (e) => {
      const { cluster, isNewCluster } = JSON.parse(e.data);
      pushStreamEvent(
        'cluster_updated',
        cluster.service,
        `${isNewCluster ? 'NEW CLUSTER' : 'Updated'}: ${cluster.title} (errors=${cluster.error_count})`
      );
      setIncidents((prev) => {
        const idx = prev.findIndex((c) => c.id === cluster.id);
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = { ...copy[idx], ...cluster };
          return copy.sort((a, b) => new Date(b.last_seen) - new Date(a.last_seen));
        }
        return [cluster, ...prev];
      });
      if (selectedIdRef.current === cluster.id) {
        const currentDetail = detailRef.current;
        if (currentDetail?.incident?.id === cluster.id && currentDetail.incident.error_count === cluster.error_count) {
          setDetail((prev) => (prev ? { ...prev, incident: { ...prev.incident, ...cluster } } : prev));
        } else {
          loadDetail(cluster.id);
        }
      }
    });

    es.addEventListener('change_event', (e) => {
      const chg = JSON.parse(e.data);
      pushStreamEvent('change_event', chg.service, `${chg.change_type} (${chg.version || chg.id}): ${chg.summary}`);
    });

    es.addEventListener('diagnostic_audit', (e) => {
      const aud = JSON.parse(e.data);
      pushStreamEvent('diagnostic_audit', aud.target_service, `${aud.action_id} [${aud.status}] by ${aud.actor}`);
      setAuditLogs((prev) => [aud, ...prev.filter((x) => x.id !== aud.id)]);
    });

    return () => {
      es.close();
    };
  }, [loadDetail, pushStreamEvent]);

  async function handleStatusChange(id, status) {
    const res = await api.updateIncidentStatus(id, status);
    if (res?.incident) {
      setIncidents((prev) => prev.map((c) => (c.id === id ? { ...c, ...res.incident } : c)));
      setDetail((prev) =>
        prev?.incident?.id === id ? { ...prev, incident: { ...prev.incident, ...res.incident } } : prev
      );
    }
  }

  function handleSummaryUpdated(id, summary) {
    setDetail((prev) =>
      prev?.incident?.id === id
        ? {
            ...prev,
            incident: { ...prev.incident, copilot_summary: summary, draft_runbook: summary.draft_runbook },
          }
        : prev
    );
  }

  async function handleSimulateBurst() {
    setSimulating(true);
    try {
      const res = await api.simulateBurst(burstScenario);
      const targetClusterId = res?.clusterId || res?.results?.find((r) => r.cluster)?.cluster?.id;
      if (targetClusterId) {
        setSelectedId(targetClusterId);
        setActiveTab('triage');
      }
    } finally {
      setSimulating(false);
    }
  }

  const activeIncidentCount = incidents.filter((i) => i.status === 'active' || i.status === 'investigating').length;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-icon">
            <Activity size={18} />
          </div>
          <div>
            <div className="brand-title">SentinelOps</div>
            <div className="brand-sub">AI Incident Triage & Runbook Copilot</div>
          </div>
        </div>

        <nav className="nav-tabs" aria-label="Primary Views">
          <button
            className={`nav-tab ${activeTab === 'triage' ? 'active' : ''}`}
            onClick={() => setActiveTab('triage')}
          >
            <Terminal size={14} /> Incident Triage & Copilot
          </button>
          <button
            className={`nav-tab ${activeTab === 'search' ? 'active' : ''}`}
            onClick={() => setActiveTab('search')}
          >
            <BookOpen size={14} /> Semantic Knowledge Base
          </button>
          <button
            className={`nav-tab ${activeTab === 'diagnostics' ? 'active' : ''}`}
            onClick={() => setActiveTab('diagnostics')}
          >
            <ShieldCheck size={14} /> Safe Diagnostics & Audit
          </button>
        </nav>

        <div className="topbar-right">
          <span className="pill mono" title="Database Backend">
            <Database size={12} color="#38bdf8" />
            {health?.storage_mode === 'timescaledb' ? 'TimescaleDB + pgvector' : 'Local Vector Store'}
          </span>

          <span className={`pill ${sseConnected ? 'pill-live' : ''}`}>
            <span className="pulse-dot" style={{ background: sseConnected ? '#10b981' : '#f43f5e' }} />
            {sseConnected ? 'LIVE SSE' : 'RECONNECTING'}
          </span>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <select
              className="select"
              value={burstScenario}
              onChange={(e) => setBurstScenario(e.target.value)}
              aria-label="Outage simulation scenario"
              style={{ fontSize: 12, padding: '6px 8px' }}
            >
              <option value="db_pool">Scenario: DB Pool Exhaustion</option>
              <option value="kafka_lag">Scenario: Kafka Consumer Lag</option>
            </select>
            <button className="btn btn-danger" onClick={handleSimulateBurst} disabled={simulating}>
              <Flame size={13} />
              {simulating ? 'Injecting...' : 'Simulate Burst'}
            </button>
          </div>
        </div>
      </header>

      <TelemetryStrip history={telemetryHistory} activeIncidentCount={activeIncidentCount} />

      <main className="main-container">
        {activeTab === 'triage' && (
          <div className="triage-grid">
            <IncidentList
              incidents={incidents}
              selectedId={selectedId}
              onSelect={setSelectedId}
              statusFilter={statusFilter}
              onStatusFilterChange={setStatusFilter}
              textFilter={textFilter}
              onTextFilterChange={setTextFilter}
            />
            <IncidentDetail
              detail={detail}
              loading={detailLoading}
              onStatusChange={handleStatusChange}
              onSummaryUpdated={handleSummaryUpdated}
            />
          </div>
        )}

        {activeTab === 'search' && (
          <SemanticSearchPanel
            onSelectIncident={(id) => {
              setSelectedId(id);
              setActiveTab('triage');
            }}
          />
        )}

        {activeTab === 'diagnostics' && (
          <DiagnosticsPanel
            incidents={incidents}
            auditLogs={auditLogs}
          />
        )}

        <LiveStreamDrawer
          events={streamEvents}
          paused={streamPaused}
          onTogglePause={() => setStreamPaused((p) => !p)}
        />
      </main>
    </div>
  );
}
