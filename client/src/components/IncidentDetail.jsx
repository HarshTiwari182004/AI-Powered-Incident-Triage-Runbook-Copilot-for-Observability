import React, { useEffect, useState } from 'react';
import {
  BookmarkPlus,
  Bot,
  CheckCircle2,
  Code,
  FileText,
  GitCommit,
  RefreshCw,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { api } from '../api.js';

function renderInlineTokens(text, onCiteClick) {
  const segments = String(text || '').split(/(\*\*[^*]+\*\*|`[^`]+`|\[log_[a-zA-Z0-9_-]+\])/g);
  return segments.map((seg, idx) => {
    const cite = seg.match(/^\[(log_[a-zA-Z0-9_-]+)\]$/);
    if (cite) {
      return (
        <button
          key={`c-${idx}`}
          type="button"
          className="cite-chip"
          onClick={() => onCiteClick(cite[1])}
          title={`Jump to ${cite[1]}`}
        >
          {cite[1]}
        </button>
      );
    }
    if (seg.startsWith('**') && seg.endsWith('**')) {
      return <strong key={`b-${idx}`}>{seg.slice(2, -2)}</strong>;
    }
    if (seg.startsWith('`') && seg.endsWith('`')) {
      return <code key={`k-${idx}`}>{seg.slice(1, -1)}</code>;
    }
    return <span key={`t-${idx}`}>{seg}</span>;
  });
}

function MarkdownRunbook({ markdown, onCiteClick }) {
  const lines = String(markdown || '').split('\n');
  const blocks = [];
  let listItems = [];
  let listOrdered = false;

  const flushList = (keyBase) => {
    if (!listItems.length) return;
    const ListTag = listOrdered ? 'ol' : 'ul';
    blocks.push(
      <ListTag key={`list-${keyBase}`}>
        {listItems.map((item, i) => (
          <li key={i}>{renderInlineTokens(item, onCiteClick)}</li>
        ))}
      </ListTag>
    );
    listItems = [];
  };

  lines.forEach((rawLine, idx) => {
    const line = rawLine.trimEnd();
    const ulMatch = line.match(/^\s*[-*]\s+(.+)$/);
    const olMatch = line.match(/^\s*\d+\.\s+(.+)$/);

    if (ulMatch) {
      if (listItems.length && listOrdered) flushList(idx);
      listOrdered = false;
      listItems.push(ulMatch[1]);
      return;
    }
    if (olMatch) {
      if (listItems.length && !listOrdered) flushList(idx);
      listOrdered = true;
      listItems.push(olMatch[1]);
      return;
    }

    flushList(idx);

    if (!line.trim()) return;
    if (line.startsWith('### ')) {
      blocks.push(<h3 key={idx}>{renderInlineTokens(line.slice(4), onCiteClick)}</h3>);
    } else if (line.startsWith('## ')) {
      blocks.push(<h2 key={idx}>{renderInlineTokens(line.slice(3), onCiteClick)}</h2>);
    } else if (line.startsWith('# ')) {
      blocks.push(<h1 key={idx}>{renderInlineTokens(line.slice(2), onCiteClick)}</h1>);
    } else {
      blocks.push(<p key={idx}>{renderInlineTokens(line, onCiteClick)}</p>);
    }
  });

  flushList('end');
  return <div className="runbook-markdown">{blocks}</div>;
}

function renderTextWithCitations(text, onCiteClick) {
  return renderInlineTokens(text, onCiteClick);
}

export function IncidentDetail({ detail, loading, onStatusChange, onSummaryUpdated, onRunDiagnosticResult }) {
  const [subtab, setSubtab] = useState('copilot');
  const [highlightedLogId, setHighlightedLogId] = useState(null);
  const [streaming, setStreaming] = useState(false);
  const [streamStage, setStreamStage] = useState('');
  const [streamRunbook, setStreamRunbook] = useState('');
  const [rawMarkdown, setRawMarkdown] = useState(false);
  const [runningDiagId, setRunningDiagId] = useState(null);
  const [diagBanner, setDiagBanner] = useState(null);
  const [savingKb, setSavingKb] = useState(false);
  const [kbSavedMsg, setKbSavedMsg] = useState('');

  useEffect(() => {
    setSubtab('copilot');
    setHighlightedLogId(null);
    setStreamRunbook('');
    setDiagBanner(null);
    setKbSavedMsg('');
  }, [detail?.incident?.id]);

  if (loading) {
    return (
      <div className="panel" style={{ padding: 36, textAlign: 'center', color: 'var(--text-muted)' }}>
        Loading incident telemetry, correlated changes, and vector precedents...
      </div>
    );
  }

  if (!detail?.incident) {
    return (
      <div className="panel" style={{ padding: 36, textAlign: 'center', color: 'var(--text-muted)' }}>
        Select an incident cluster from the queue to inspect AI root cause triage & runbooks.
      </div>
    );
  }

  const { incident, logs, changes, similar_docs: similarDocs, similar_incidents: similarIncidents } = detail;
  const summary = incident.copilot_summary;
  const runbookText = streamRunbook || summary?.draft_runbook || incident.draft_runbook || '';

  function jumpToLog(logId) {
    setHighlightedLogId(logId);
    setSubtab('logs');
  }

  function handleStreamCopilot() {
    setStreaming(true);
    setStreamStage('Connecting to Copilot SSE stream...');
    setStreamRunbook('');
    const es = new EventSource(`/api/incidents/${encodeURIComponent(incident.id)}/copilot/stream`);

    es.addEventListener('progress', (e) => {
      const data = JSON.parse(e.data);
      setStreamStage(data.stage);
    });
    es.addEventListener('hypotheses', () => {
      setStreamStage('Synthesizing evidence-grounded runbook...');
    });
    es.addEventListener('runbook_chunk', (e) => {
      const data = JSON.parse(e.data);
      setStreamRunbook((prev) => prev + data.chunk);
    });
    es.addEventListener('done', (e) => {
      const data = JSON.parse(e.data);
      setStreaming(false);
      setStreamStage('');
      es.close();
      if (data?.summary) {
        onSummaryUpdated?.(incident.id, data.summary);
      }
    });
    es.addEventListener('error', () => {
      setStreaming(false);
      setStreamStage('');
      es.close();
    });
  }

  async function handleQuickDiagnostic(actionId) {
    setRunningDiagId(actionId);
    try {
      const res = await api.runDiagnostic({
        actionId,
        targetService: incident.service,
        incidentId: incident.id,
        actor: 'oncall-sre@sentinelops.io',
      });
      setDiagBanner(res.audit);
      onRunDiagnosticResult?.(res.audit);
    } finally {
      setRunningDiagId(null);
    }
  }

  async function handleSaveToKb() {
    if (!runbookText) return;
    setSavingKb(true);
    try {
      await api.saveKnowledgeDoc({
        doc_type: 'runbook',
        title: `Runbook: ${incident.title}`,
        service: incident.service,
        severity: incident.severity,
        root_cause: summary?.hypotheses?.[0]?.title || incident.title,
        tags: [incident.service, incident.severity.toLowerCase(), 'copilot-draft'],
        content: runbookText,
      });
      setKbSavedMsg('Indexed into Vector KB');
    } finally {
      setSavingKb(false);
    }
  }

  return (
    <div className="panel">
      {/* Header */}
      <div className="panel-header" style={{ flexWrap: 'wrap' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span className={`badge sev-${incident.severity}`}>{incident.severity}</span>
            <span className="badge mono" style={{ background: 'rgba(56,189,248,0.12)', color: '#7dd3fc' }}>
              {incident.service}
            </span>
            <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              {incident.id}
            </span>
          </div>
          <h2 style={{ margin: '6px 0 2px', fontSize: 16, fontWeight: 700 }}>{incident.title}</h2>
          <div className="incident-meta">
            <span>
              Error count: <strong style={{ color: '#fb7185' }}>{incident.error_count}</strong>
            </span>
            <span>Hosts: {incident.affected_hosts}</span>
            <span>p95: {incident.p95_latency_ms ? `${incident.p95_latency_ms}ms` : 'N/A'}</span>
            <span>
              Window: {new Date(incident.first_seen).toLocaleTimeString()} →{' '}
              {new Date(incident.last_seen).toLocaleTimeString()}
            </span>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <select
            className="select"
            value={incident.status}
            onChange={(e) => onStatusChange(incident.id, e.target.value)}
            aria-label="Incident status"
            style={{ fontSize: 12, padding: '6px 10px' }}
          >
            <option value="active">Status: Active</option>
            <option value="investigating">Status: Investigating</option>
            <option value="mitigated">Status: Mitigated</option>
            <option value="resolved">Status: Resolved</option>
          </select>
          <button className="btn btn-primary" onClick={handleStreamCopilot} disabled={streaming}>
            <RefreshCw size={13} className={streaming ? 'spin' : ''} />
            {streaming ? 'Streaming SSE...' : 'Stream Copilot Analysis'}
          </button>
        </div>
      </div>

      {/* Subtabs */}
      <div className="subtabs">
        <button
          className={`subtab ${subtab === 'copilot' ? 'active' : ''}`}
          onClick={() => setSubtab('copilot')}
        >
          <Bot size={14} style={{ verticalAlign: '-2px', marginRight: 5 }} />
          Copilot Summary & Runbook
        </button>
        <button
          className={`subtab ${subtab === 'changes' ? 'active' : ''}`}
          onClick={() => setSubtab('changes')}
        >
          <GitCommit size={14} style={{ verticalAlign: '-2px', marginRight: 5 }} />
          Changes & Similar Precedents ({changes.length + similarDocs.length})
        </button>
        <button
          className={`subtab ${subtab === 'logs' ? 'active' : ''}`}
          onClick={() => setSubtab('logs')}
        >
          <Terminal size={14} style={{ verticalAlign: '-2px', marginRight: 5 }} />
          Clustered Logs ({logs.length})
        </button>
      </div>

      <div className="panel-body">
        {subtab === 'copilot' && (
          <div>
            {streamStage && (
              <div
                style={{
                  marginBottom: 12,
                  padding: '8px 12px',
                  borderRadius: 8,
                  background: 'rgba(56, 189, 248, 0.1)',
                  border: '1px solid rgba(56, 189, 248, 0.3)',
                  color: '#7dd3fc',
                  fontSize: 12,
                }}
              >
                {streamStage}
              </div>
            )}

            {/* Hypotheses */}
            <div style={{ marginBottom: 18 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <h3 style={{ margin: 0, fontSize: 13, fontWeight: 700, color: '#e2e8f0' }}>
                  Evidence-Grounded Root Cause Hypotheses
                </h3>
                {summary?.provider && (
                  <span className="pill mono" style={{ fontSize: 10 }}>
                    Engine: {summary.provider}
                  </span>
                )}
              </div>

              {(summary?.hypotheses || []).map((h) => (
                <div key={h.rank} className="hypothesis-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center' }}>
                    <div style={{ fontWeight: 600, fontSize: 13, color: '#f8fafc' }}>
                      #{h.rank} — {h.title}
                    </div>
                    <span
                      className="badge"
                      style={{
                        background: h.confidence >= 0.85 ? 'rgba(16,185,129,0.16)' : 'rgba(245,158,11,0.16)',
                        color: h.confidence >= 0.85 ? '#6ee7b7' : '#fcd34d',
                      }}
                    >
                      {Math.round(h.confidence * 100)}% confidence
                    </span>
                  </div>
                  <p style={{ margin: '6px 0 8px', color: 'var(--text-secondary)', fontSize: 13 }}>
                    {renderTextWithCitations(h.explanation, jumpToLog)}
                  </p>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Citations:</span>
                    {(h.citations || []).map((cid) => (
                      <button key={cid} type="button" className="cite-chip" onClick={() => jumpToLog(cid)}>
                        {cid}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            {/* Recommended Safe Read-Only Diagnostics */}
            {summary?.recommended_diagnostics?.length > 0 && (
              <div style={{ marginBottom: 18 }}>
                <h3 style={{ margin: '0 0 8px', fontSize: 13, fontWeight: 700, color: '#e2e8f0' }}>
                  Pre-Approved Read-Only Diagnostics
                </h3>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {summary.recommended_diagnostics.map((act) => (
                    <button
                      key={act.action_id}
                      className="btn"
                      onClick={() => handleQuickDiagnostic(act.action_id)}
                      disabled={runningDiagId === act.action_id}
                      title={act.reason}
                    >
                      <ShieldCheck size={14} color="#34d399" />
                      {runningDiagId === act.action_id ? 'Running...' : `Run ${act.action_id}`}
                    </button>
                  ))}
                </div>

                {diagBanner && (
                  <div
                    style={{
                      marginTop: 10,
                      padding: 12,
                      borderRadius: 8,
                      background: 'rgba(16, 185, 129, 0.08)',
                      border: '1px solid rgba(16, 185, 129, 0.35)',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 6 }}>
                      <strong style={{ color: '#6ee7b7' }}>
                        Audit {diagBanner.id} • {diagBanner.action_name}
                      </strong>
                      <span className="mono" style={{ color: 'var(--text-muted)' }}>
                        {diagBanner.duration_ms}ms • {diagBanner.actor}
                      </span>
                    </div>
                    <pre
                      className="mono"
                      style={{ margin: 0, fontSize: 11.5, color: '#cbd5e1', whiteSpace: 'pre-wrap' }}
                    >
                      {JSON.stringify(diagBanner.output, null, 2)}
                    </pre>
                  </div>
                )}
              </div>
            )}

            {/* Actionable Draft Runbook */}
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <h3 style={{ margin: 0, fontSize: 13, fontWeight: 700, color: '#e2e8f0' }}>
                  <FileText size={14} style={{ verticalAlign: '-2px', marginRight: 6 }} />
                  Actionable Draft Runbook
                </h3>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {kbSavedMsg && (
                    <span style={{ fontSize: 12, color: '#34d399', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <CheckCircle2 size={13} /> {kbSavedMsg}
                    </span>
                  )}
                  <button
                    className="btn btn-sm"
                    onClick={() => setRawMarkdown((v) => !v)}
                    disabled={!runbookText}
                  >
                    <Code size={13} />
                    {rawMarkdown ? 'Rendered View' : 'Raw Markdown'}
                  </button>
                  <button className="btn btn-sm" onClick={handleSaveToKb} disabled={savingKb || !runbookText}>
                    <BookmarkPlus size={13} />
                    {savingKb ? 'Saving...' : 'Save Runbook to KB'}
                  </button>
                </div>
              </div>
              {!runbookText ? (
                <div className="runbook-box">No runbook drafted yet.</div>
              ) : rawMarkdown ? (
                <div className="runbook-box">{runbookText}</div>
              ) : (
                <MarkdownRunbook markdown={runbookText} onCiteClick={jumpToLog} />
              )}
            </div>
          </div>
        )}

        {subtab === 'changes' && (
          <div className="grid-2">
            <div>
              <h3 style={{ margin: '0 0 10px', fontSize: 13, fontWeight: 700 }}>
                Correlated Deployments & Config Events ({changes.length})
              </h3>
              {changes.length === 0 ? (
                <p style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                  No recent deployment or configuration events recorded for {incident.service}.
                </p>
              ) : (
                changes.map((chg) => (
                  <div key={chg.id} className="hypothesis-card">
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                      <span className="badge sev-SEV2">{chg.change_type}</span>
                      <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {new Date(chg.ts).toLocaleTimeString()} • {chg.commit_sha || chg.version}
                      </span>
                    </div>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{chg.summary}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 4 }}>
                      Actor: <span className="mono">{chg.actor}</span>
                    </div>
                    {chg.diff && Object.keys(chg.diff).length > 0 && (
                      <pre
                        className="mono"
                        style={{
                          margin: '8px 0 0',
                          padding: 8,
                          borderRadius: 6,
                          background: '#080c17',
                          fontSize: 11,
                          color: '#7dd3fc',
                          overflowX: 'auto',
                        }}
                      >
                        {JSON.stringify(chg.diff, null, 2)}
                      </pre>
                    )}
                  </div>
                ))
              )}
            </div>

            <div>
              <h3 style={{ margin: '0 0 10px', fontSize: 13, fontWeight: 700 }}>
                Semantic Matches: Past Postmortems & Runbooks ({similarDocs.length})
              </h3>
              {similarDocs.map((doc) => (
                <div key={doc.id} className="hypothesis-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                    <span className="badge" style={{ background: 'rgba(129,140,248,0.16)', color: '#a5b4fc' }}>
                      {doc.doc_type}
                    </span>
                    <span className="badge" style={{ background: 'rgba(16,185,129,0.14)', color: '#6ee7b7' }}>
                      {Math.round((doc.similarity || 0) * 100)}% match
                    </span>
                  </div>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>{doc.title}</div>
                  <p style={{ margin: '4px 0 6px', fontSize: 12, color: 'var(--text-secondary)' }}>
                    {doc.root_cause}
                  </p>
                  {doc.resolution_steps?.length > 0 && (
                    <ul style={{ margin: 0, paddingLeft: 18, fontSize: 11.5, color: '#cbd5e1' }}>
                      {doc.resolution_steps.map((s, i) => (
                        <li key={i}>{s}</li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}

              {similarIncidents?.length > 0 && (
                <div style={{ marginTop: 14 }}>
                  <h4 style={{ margin: '0 0 8px', fontSize: 12, color: 'var(--text-muted)' }}>
                    Related Incident Clusters
                  </h4>
                  {similarIncidents.map((si) => (
                    <div key={si.id} className="log-card" style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ fontSize: 12 }}>{si.title}</span>
                      <span className="mono" style={{ fontSize: 11, color: '#7dd3fc' }}>
                        {Math.round((si.similarity || 0) * 100)}%
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {subtab === 'logs' && (
          <div>
            <div style={{ marginBottom: 10, fontSize: 12, color: 'var(--text-muted)' }}>
              Canonical Signature:{' '}
              <code className="mono" style={{ color: '#7dd3fc' }}>
                {incident.normalized_signature}
              </code>
            </div>
            {logs.map((log) => (
              <div
                key={log.id}
                className={`log-card ${highlightedLogId === log.id ? 'highlighted' : ''}`}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, marginBottom: 5 }}>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <span className="badge mono" style={{ background: 'rgba(56,189,248,0.14)', color: '#7dd3fc' }}>
                      {log.id}
                    </span>
                    <span className={`badge ${log.level === 'FATAL' ? 'sev-SEV1' : 'sev-SEV2'}`}>
                      {log.level}
                    </span>
                    {log.status_code && <span className="mono" style={{ fontSize: 11 }}>HTTP {log.status_code}</span>}
                    {log.latency_ms && <span className="mono" style={{ fontSize: 11, color: '#fbbf24' }}>{log.latency_ms}ms</span>}
                  </div>
                  <div className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {log.host} • {new Date(log.ts).toLocaleTimeString()} • {log.trace_id}
                  </div>
                </div>
                <div className="mono" style={{ fontSize: 12, color: '#f8fafc', marginBottom: 6 }}>
                  {log.message}
                </div>
                {log.stack_trace && (
                  <pre
                    className="mono"
                    style={{
                      margin: 0,
                      fontSize: 11,
                      color: '#94a3b8',
                      whiteSpace: 'pre-wrap',
                      borderTop: '1px solid var(--border)',
                      paddingTop: 6,
                    }}
                  >
                    {log.stack_trace}
                  </pre>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
