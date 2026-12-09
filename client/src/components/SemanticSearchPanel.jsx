import React, { useEffect, useState } from 'react';
import { BookOpen, Search, Sparkles } from 'lucide-react';
import { api } from '../api.js';

const PRESET_QUERIES = [
  'PgBouncer connection pool exhausted timeout',
  'JWT invalid signature kid rotation 401',
  'TLS handshake x509 certificate expired',
  'Kubernetes OOMKilled Exit 137 heap limit',
];

export function SemanticSearchPanel({ onSelectIncident }) {
  const [query, setQuery] = useState('');
  const [docType, setDocType] = useState('all');
  const [results, setResults] = useState({ knowledge_docs: [], similar_incidents: [] });
  const [loading, setLoading] = useState(false);

  async function runSearch(q = query, t = docType) {
    setLoading(true);
    try {
      const data = await api.searchKnowledge(q, t);
      setResults(data);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    runSearch('', 'all');
  }, []);

  function handleSubmit(e) {
    e.preventDefault();
    runSearch(query, docType);
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="panel">
        <div className="panel-header">
          <div className="panel-title">
            <Sparkles size={15} color="#818cf8" />
            Semantic Search Across Postmortems, Runbooks & Past Incidents (Vector Embeddings)
          </div>
        </div>
        <div className="panel-body">
          <form onSubmit={handleSubmit} style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ position: 'relative', flex: 1, minWidth: 260 }}>
              <Search size={15} style={{ position: 'absolute', left: 11, top: 10, color: 'var(--text-muted)' }} />
              <input
                className="input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Describe symptom, stack trace, or error pattern (e.g. 'db connection timeout under load')..."
                style={{ width: '100%', paddingLeft: 34 }}
              />
            </div>
            <select
              className="select"
              value={docType}
              aria-label="Filter knowledge base by document type"
              onChange={(e) => {
                setDocType(e.target.value);
                runSearch(query, e.target.value);
              }}
            >
              <option value="all">All Knowledge Docs</option>
              <option value="postmortem">Postmortems Only</option>
              <option value="runbook">Runbooks Only</option>
            </select>
            <button className="btn btn-primary" type="submit" disabled={loading}>
              {loading ? 'Searching Vectors...' : 'Semantic Search'}
            </button>
          </form>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10, alignItems: 'center' }}>
            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Quick queries:</span>
            {PRESET_QUERIES.map((pq) => (
              <button
                key={pq}
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setQuery(pq);
                  runSearch(pq, docType);
                }}
              >
                {pq}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="grid-2">
        <div className="panel">
          <div className="panel-header">
            <div className="panel-title">
              <BookOpen size={15} color="#38bdf8" />
              Matched Postmortems & Runbooks ({results.knowledge_docs.length})
            </div>
          </div>
          <div className="panel-body">
            {results.knowledge_docs.map((doc) => (
              <div key={doc.id} className="hypothesis-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6, gap: 8 }}>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <span className="badge" style={{ background: 'rgba(129,140,248,0.16)', color: '#a5b4fc' }}>
                      {doc.doc_type}
                    </span>
                    <span className="badge mono" style={{ background: 'rgba(56,189,248,0.12)', color: '#7dd3fc' }}>
                      {doc.service}
                    </span>
                  </div>
                  {typeof doc.similarity === 'number' && (
                    <span className="badge" style={{ background: 'rgba(16,185,129,0.16)', color: '#6ee7b7' }}>
                      {Math.round(doc.similarity * 100)}% cosine match
                    </span>
                  )}
                </div>
                <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 4 }}>{doc.title}</div>
                <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginBottom: 8 }}>
                  <strong style={{ color: '#e2e8f0' }}>Root Cause:</strong> {doc.root_cause}
                </div>
                {doc.resolution_steps?.length > 0 && (
                  <ol style={{ margin: '0 0 8px', paddingLeft: 18, fontSize: 12, color: '#cbd5e1' }}>
                    {doc.resolution_steps.map((step, i) => (
                      <li key={i}>{step}</li>
                    ))}
                  </ol>
                )}
                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                  {(doc.tags || []).map((t) => (
                    <span key={t} className="pill mono" style={{ fontSize: 10 }}>
                      #{t}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="panel">
          <div className="panel-header">
            <div className="panel-title">Similar Clustered Incidents ({results.similar_incidents.length})</div>
          </div>
          <div className="panel-body">
            {results.similar_incidents.length === 0 ? (
              <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>
                Enter a symptom query above to rank historical & active incident clusters by vector similarity.
              </div>
            ) : (
              results.similar_incidents.map((inc) => (
                <div
                  key={inc.id}
                  className="hypothesis-card"
                  style={{ cursor: 'pointer' }}
                  onClick={() => onSelectIncident(inc.id)}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                    <span className={`badge sev-${inc.severity}`}>{inc.severity}</span>
                    <span className="badge" style={{ background: 'rgba(16,185,129,0.16)', color: '#6ee7b7' }}>
                      {Math.round((inc.similarity || 0) * 100)}% match
                    </span>
                  </div>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>{inc.title}</div>
                  <div className="incident-meta" style={{ marginTop: 4 }}>
                    <span>{inc.service}</span>
                    <span>{inc.error_count} {inc.error_count === 1 ? 'error' : 'errors'}</span>
                    <span>status: {inc.status}</span>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
