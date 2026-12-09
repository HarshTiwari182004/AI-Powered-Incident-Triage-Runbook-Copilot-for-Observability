import React, { useEffect, useState } from 'react';
import { Lock, Play, ShieldAlert, ShieldCheck } from 'lucide-react';
import { api } from '../api.js';

export function DiagnosticsPanel({ incidents, auditLogs, onAuditLogged }) {
  const [actions, setActions] = useState([]);
  const [targetService, setTargetService] = useState('checkout-api');
  const [incidentId, setIncidentId] = useState('');
  const [actor, setActor] = useState('oncall-sre@sentinelops.io');
  const [runningId, setRunningId] = useState(null);
  const [latestResult, setLatestResult] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    api.getDiagnostics().then((d) => setActions(d.actions || []));
  }, []);

  async function executeAction(actionId) {
    setRunningId(actionId);
    setErrorMsg('');
    try {
      const res = await api.runDiagnostic({
        actionId,
        targetService,
        incidentId: incidentId || null,
        actor,
      });
      setLatestResult(res.audit);
      onAuditLogged?.(res.audit);
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setRunningId(null);
    }
  }

  async function testAllowlistGuardrail() {
    setRunningId('__unapproved__');
    setErrorMsg('');
    try {
      await api.runDiagnostic({
        actionId: 'drop_production_table',
        targetService,
        incidentId: incidentId || null,
        actor,
      });
    } catch (err) {
      setErrorMsg(`Guardrail blocked unapproved action & wrote audit log: ${err.message}`);
    } finally {
      setRunningId(null);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="panel">
        <div className="panel-header">
          <div className="panel-title">
            <ShieldCheck size={15} color="#34d399" />
            Safe Read-Only Diagnostic Actions (Strict Allowlist + Immutable Audit Log)
          </div>
          <button
            className="btn btn-danger btn-sm"
            onClick={testAllowlistGuardrail}
            disabled={runningId === '__unapproved__'}
          >
            <ShieldAlert size={13} /> Test Allowlist Guardrail
          </button>
        </div>

        <div className="panel-body">
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
            <select
              className="select"
              value={targetService}
              onChange={(e) => setTargetService(e.target.value)}
              aria-label="Target service"
            >
              <option value="checkout-api">Target: checkout-api</option>
              <option value="auth-service">Target: auth-service</option>
              <option value="payment-gateway">Target: payment-gateway</option>
              <option value="search-indexer">Target: search-indexer</option>
              <option value="billing-ledger">Target: billing-ledger</option>
            </select>

            <select
              className="select"
              value={incidentId}
              onChange={(e) => setIncidentId(e.target.value)}
              aria-label="Link to incident"
            >
              <option value="">Optional: Link to Incident...</option>
              {incidents.map((inc) => (
                <option key={inc.id} value={inc.id}>
                  {inc.id} ({inc.service})
                </option>
              ))}
            </select>

            <input
              className="input"
              value={actor}
              onChange={(e) => setActor(e.target.value)}
              placeholder="On-call engineer identity"
              style={{ minWidth: 220 }}
            />
          </div>

          {errorMsg && (
            <div
              style={{
                marginBottom: 12,
                padding: '9px 12px',
                borderRadius: 8,
                background: 'rgba(244,63,94,0.12)',
                border: '1px solid rgba(244,63,94,0.35)',
                color: '#fda4af',
                fontSize: 12,
              }}
            >
              {errorMsg}
            </div>
          )}

          <div className="grid-2">
            {actions.map((act) => (
              <div key={act.id} className="hypothesis-card" style={{ marginBottom: 0 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <span className="badge" style={{ background: 'rgba(16,185,129,0.14)', color: '#6ee7b7' }}>
                      <Lock size={10} /> READ-ONLY
                    </span>
                    <span className="badge" style={{ background: 'rgba(56,189,248,0.12)', color: '#7dd3fc' }}>
                      {act.category}
                    </span>
                  </div>
                  <button
                    className="btn btn-primary btn-sm"
                    onClick={() => executeAction(act.id)}
                    disabled={runningId === act.id}
                  >
                    <Play size={11} />
                    {runningId === act.id ? 'Running...' : 'Execute'}
                  </button>
                </div>
                <div style={{ fontWeight: 600, fontSize: 13 }}>{act.name}</div>
                <div className="mono" style={{ fontSize: 11, color: '#7dd3fc', marginTop: 2 }}>
                  {act.id}
                </div>
                <p style={{ margin: '6px 0 0', fontSize: 12, color: 'var(--text-secondary)' }}>
                  {act.description}
                </p>
              </div>
            ))}
          </div>

          {latestResult && (
            <div style={{ marginTop: 16 }}>
              <h4 style={{ margin: '0 0 8px', fontSize: 12, color: '#6ee7b7' }}>
                Latest Diagnostic Output ({latestResult.id} • {latestResult.action_id} on {latestResult.target_service})
              </h4>
              <pre className="runbook-box" style={{ maxHeight: 240 }}>
                {JSON.stringify(latestResult.output, null, 2)}
              </pre>
            </div>
          )}
        </div>
      </div>

      <div className="panel">
        <div className="panel-header">
          <div className="panel-title">Immutable Diagnostic Audit Log ({auditLogs.length})</div>
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table className="table">
            <thead>
              <tr>
                <th>Audit ID</th>
                <th>Timestamp</th>
                <th>Action</th>
                <th>Target Service</th>
                <th>Actor</th>
                <th>Status</th>
                <th>Duration</th>
                <th>Verdict / Summary</th>
              </tr>
            </thead>
            <tbody>
              {auditLogs.map((row) => (
                <tr key={row.id}>
                  <td className="mono" style={{ color: '#7dd3fc' }}>{row.id}</td>
                  <td className="mono" style={{ color: 'var(--text-muted)' }}>
                    {new Date(row.ts).toLocaleTimeString()}
                  </td>
                  <td>
                    <div style={{ fontWeight: 600 }}>{row.action_name}</div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>{row.action_id}</div>
                  </td>
                  <td className="mono">{row.target_service}</td>
                  <td className="mono">{row.actor}</td>
                  <td>
                    <span className={`badge ${row.status === 'completed' ? 'status-resolved' : 'sev-SEV1'}`}>
                      {row.status}
                    </span>
                  </td>
                  <td className="mono">{row.duration_ms}ms</td>
                  <td style={{ maxWidth: 360, color: 'var(--text-secondary)' }}>
                    {row.output?.verdict || row.output?.error || JSON.stringify(row.output)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
