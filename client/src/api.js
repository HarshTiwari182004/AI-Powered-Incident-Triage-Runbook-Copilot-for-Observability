const JSON_HEADERS = { 'Content-Type': 'application/json' };

async function request(url, options) {
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detailError = data.error || data.audit?.output?.error;
    throw new Error(detailError || `Request failed (${res.status})`);
  }
  return data;
}

export const api = {
  getHealth: () => request('/api/health'),
  getIncidents: (params = {}) => {
    const qs = new URLSearchParams(params).toString();
    return request(`/api/incidents${qs ? `?${qs}` : ''}`);
  },
  getIncidentDetail: (id) => request(`/api/incidents/${encodeURIComponent(id)}`),
  updateIncidentStatus: (id, status) =>
    request(`/api/incidents/${encodeURIComponent(id)}/status`, {
      method: 'PATCH',
      headers: JSON_HEADERS,
      body: JSON.stringify({ status }),
    }),
  regenerateCopilot: (id) =>
    request(`/api/incidents/${encodeURIComponent(id)}/copilot`, {
      method: 'POST',
    }),
  searchKnowledge: (q, type = 'all') =>
    request(`/api/search?q=${encodeURIComponent(q)}&type=${encodeURIComponent(type)}`),
  saveKnowledgeDoc: (doc) =>
    request('/api/knowledge', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(doc),
    }),
  getDiagnostics: () => request('/api/diagnostics'),
  runDiagnostic: (payload) =>
    request('/api/diagnostics/run', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(payload),
    }),
  getAuditLogs: (incidentId) =>
    request(`/api/diagnostics/audit${incidentId ? `?incidentId=${encodeURIComponent(incidentId)}` : ''}`),
  simulateBurst: (scenario) =>
    request('/api/simulate/burst', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ scenario }),
    }),
  ingestLog: (log) =>
    request('/api/logs', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(log),
    }),
};
