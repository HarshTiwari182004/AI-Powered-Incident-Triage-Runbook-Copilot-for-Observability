import { config } from '../config.js';
import { generateEmbedding } from './embeddings.js';

function formatWindow(firstSeen, lastSeen) {
  const start = new Date(firstSeen);
  const end = new Date(lastSeen);
  const mins = Math.max(1, Math.round((end - start) / 60000));
  return `${start.toISOString()} → ${end.toISOString()} (${mins}m window)`;
}

function buildEvidenceBundle(incident, logs, changes, similarDocs) {
  const sampleLogs = logs.slice(0, 8);
  const correlatedChanges = [...changes].sort((a, b) => {
    const dtA = Math.abs(new Date(incident.first_seen) - new Date(a.ts));
    const dtB = Math.abs(new Date(incident.first_seen) - new Date(b.ts));
    return dtA - dtB;
  });

  const primaryChange = correlatedChanges[0] || null;
  const deltaMins = primaryChange
    ? Math.round((new Date(incident.first_seen) - new Date(primaryChange.ts)) / 60000)
    : null;

  return {
    incident: {
      id: incident.id,
      title: incident.title,
      service: incident.service,
      severity: incident.severity,
      error_count: incident.error_count,
      affected_hosts: incident.affected_hosts,
      p95_latency_ms: incident.p95_latency_ms,
      time_window: formatWindow(incident.first_seen, incident.last_seen),
      first_seen: incident.first_seen,
      last_seen: incident.last_seen,
    },
    logs: sampleLogs.map((l) => ({
      id: l.id,
      ts: l.ts,
      level: l.level,
      host: l.host,
      status_code: l.status_code,
      latency_ms: l.latency_ms,
      message: l.message,
      stack_excerpt: l.stack_trace ? l.stack_trace.split('\n').slice(0, 3).join(' | ') : null,
    })),
    correlated_changes: correlatedChanges.slice(0, 5),
    primary_change: primaryChange,
    primary_change_delta_mins: deltaMins,
    similar_docs: similarDocs.slice(0, 3),
  };
}

function buildDeterministicSummary(bundle) {
  const { incident, logs, primary_change: change, primary_change_delta_mins: deltaMins, similar_docs: docs } = bundle;
  const citeIds = logs.slice(0, 4).map((l) => l.id);
  const primaryLog = logs[0];
  const secondaryLog = logs[1] || primaryLog;
  const topDoc = docs[0];

  const hypotheses = [];

  if (change) {
    const timingDesc =
      deltaMins >= 0
        ? `${deltaMins} minutes before the first anomaly`
        : `${Math.abs(deltaMins)} minutes after incident onset`;
    const diffSummary = Object.entries(change.diff || {})
      .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
      .join(', ');

    hypotheses.push({
      rank: 1,
      confidence: deltaMins >= 0 && deltaMins <= 45 ? 0.91 : 0.78,
      title: `Regression introduced by ${change.change_type.replace('_', ' ')} (${change.version || change.commit_sha || change.id})`,
      explanation: `${change.service} experienced ${incident.error_count} clustered errors across ${incident.affected_hosts} host(s) during ${incident.time_window}, starting ${timingDesc} by ${change.actor} (${change.summary}${diffSummary ? ` — ${diffSummary}` : ''}). Observed directly in ${citeIds.slice(0, 2).map((id) => `[${id}]`).join(', ')}.`,
      citations: citeIds.slice(0, 3),
      correlated_change_id: change.id,
    });
  }

  if (primaryLog) {
    const msgLower = `${primaryLog.message} ${primaryLog.stack_excerpt || ''}`.toLowerCase();
    let mechanism = `Elevated failure rate (${incident.error_count} events, p95 ${incident.p95_latency_ms || 'N/A'}ms)`;
    if (msgLower.includes('pool') || msgLower.includes('etimedout') || msgLower.includes('acquire')) {
      mechanism = `Connection pool starvation / downstream timeout under load (p95 ${incident.p95_latency_ms || 'N/A'}ms)`;
    } else if (msgLower.includes('jwt') || msgLower.includes('kid') || msgLower.includes('signature')) {
      mechanism = `Asymmetric signing key (JWKS kid) mismatch across auth replicas`;
    } else if (msgLower.includes('oom') || msgLower.includes('heap') || msgLower.includes('memory')) {
      mechanism = `Container memory limit exhaustion (OOMKilled / RSS pressure)`;
    } else if (msgLower.includes('tls') || msgLower.includes('x509') || msgLower.includes('handshake')) {
      mechanism = `Upstream TLS handshake failure or expired/untrusted leaf certificate`;
    }

    hypotheses.push({
      rank: hypotheses.length + 1,
      confidence: change ? 0.74 : 0.86,
      title: mechanism,
      explanation: `Representative stack trace on host ${primaryLog.host || 'unknown'} reports "${primaryLog.message}" (HTTP ${primaryLog.status_code || 'N/A'}, ${primaryLog.latency_ms || 'N/A'}ms) in [${primaryLog.id}]${secondaryLog && secondaryLog.id !== primaryLog.id ? ` and [${secondaryLog.id}]` : ''}.`,
      citations: [primaryLog.id, secondaryLog?.id].filter(Boolean),
      correlated_change_id: null,
    });
  }

  if (topDoc) {
    const cleanRootCause = String(topDoc.root_cause || '').replace(/\.+$/, '');
    hypotheses.push({
      rank: hypotheses.length + 1,
      confidence: Number(Math.min(0.85, Math.max(0.55, topDoc.similarity || 0.72)).toFixed(2)),
      title: `Matches historical pattern: ${topDoc.title}`,
      explanation: `Vector search matched past ${topDoc.doc_type} "${topDoc.title}" (${Math.round((topDoc.similarity || 0.75) * 100)}% semantic similarity), where root cause was: ${cleanRootCause}.`,
      citations: citeIds.slice(0, 2),
      knowledge_doc_id: topDoc.id,
    });
  }

  const evidenceBullets = [
    `Error volume: ${incident.error_count} clustered events across ${incident.affected_hosts} host(s) in ${incident.time_window}.`,
    incident.p95_latency_ms
      ? `Latency impact: p95 reached ${incident.p95_latency_ms}ms across failing requests (${citeIds.slice(0, 2).map((id) => `[${id}]`).join(', ')}).`
      : `Log severity: ${incident.severity} cluster anchored by ${citeIds.slice(0, 2).map((id) => `[${id}]`).join(', ')}.`,
  ];
  if (change) {
    evidenceBullets.push(
      `Change correlation: ${change.change_type} ${change.id} (${change.commit_sha || change.version || 'config'}) by ${change.actor} — "${change.summary}".`
    );
  }
  if (topDoc) {
    evidenceBullets.push(
      `Historical precedent: ${topDoc.id} ("${topDoc.title}") with ${Math.round((topDoc.similarity || 0.75) * 100)}% similarity.`
    );
  }

  const recommendedActions = suggestDiagnosticActions(incident.service, primaryLog?.message || '');

  const runbookLines = [
    `# Runbook: ${incident.title}`,
    `**Service:** \`${incident.service}\` | **Severity:** \`${incident.severity}\` | **Incident ID:** \`${incident.id}\``,
    `**Time Window:** ${incident.time_window} | **Error Count:** ${incident.error_count} | **Affected Hosts:** ${incident.affected_hosts}`,
    '',
    '## 1. Evidence-Grounded Triage Summary',
    ...evidenceBullets.map((b) => `- ${b}`),
    '',
    '## 2. Immediate Read-Only Diagnostics (Safe Actions)',
    ...recommendedActions.map(
      (a, idx) => `${idx + 1}. Run **${a.name}** (\`${a.action_id}\`) targeting \`${incident.service}\` — ${a.reason}`
    ),
    '',
    '## 3. Mitigation & Remediation Steps',
    change
      ? `1. **Evaluate Rollback of ${change.version || change.commit_sha || change.id}:** Revert "${change.summary}" if diagnostics confirm regression in \`${incident.service}\` (evidence: ${citeIds.slice(0, 2).map((id) => `[${id}]`).join(', ')}).`
      : `1. **Stabilize Failing Instances:** Drain unhealthy pods on \`${incident.service}\` and inspect resource saturation.`,
    ...(topDoc?.resolution_steps?.length
      ? topDoc.resolution_steps.map((step, i) => `${i + 2}. ${step}`)
      : [
          `2. **Verify Downstream Dependencies:** Confirm connection pool headroom, TLS validity, and upstream circuit breaker states.`,
          `3. **Monitor Recovery:** Watch live SSE error rate and p95 latency drop below SLA threshold for 10 consecutive minutes.`,
        ]),
    '',
    '## 4. Verification & Post-Incident Follow-up',
    `- Confirm zero new occurrences of signature \`${incident.normalized_signature?.slice(0, 90) || incident.id}\` over a 15-minute observation window.`,
    `- Capture audit trail of all executed safe diagnostics and promote this draft into the Runbook Knowledge Base once resolved.`,
  ];

  return {
    generated_at: new Date().toISOString(),
    provider: 'evidence-grounded-local',
    incident_id: incident.id,
    hypotheses,
    evidence_bullets: evidenceBullets,
    cited_log_ids: citeIds,
    correlated_change_id: change?.id || null,
    recommended_diagnostics: recommendedActions,
    draft_runbook: runbookLines.join('\n'),
  };
}

export function suggestDiagnosticActions(service, message = '') {
  const lower = `${service} ${message}`.toLowerCase();
  const actions = [];
  if (lower.includes('pool') || lower.includes('checkout') || lower.includes('postgres') || lower.includes('db')) {
    actions.push({
      action_id: 'db_pool_status',
      name: 'PostgreSQL Pool & Lock Inspection',
      reason: 'Verify active/idle/waiting connections and long-running locks.',
    });
  }
  if (lower.includes('auth') || lower.includes('jwt') || lower.includes('flag') || lower.includes('config')) {
    actions.push({
      action_id: 'feature_flag_diff',
      name: 'Config & Feature Flag Snapshot Diff',
      reason: 'Check active JWKS/feature flags and runtime env drift across replicas.',
    });
  }
  if (lower.includes('tls') || lower.includes('payment') || lower.includes('x509') || lower.includes('dns')) {
    actions.push({
      action_id: 'dns_tls_probe',
      name: 'Read-Only DNS & TLS Certificate Probe',
      reason: 'Inspect certificate chain expiry, ALPN negotiation, and CoreDNS resolution.',
    });
  }
  if (lower.includes('oom') || lower.includes('search') || lower.includes('memory') || lower.includes('pod')) {
    actions.push({
      action_id: 'k8s_pod_health',
      name: 'Kubernetes Pod Health & Memory Pressure',
      reason: 'Inspect restart counts, OOMKilled events, and RSS vs memory limits.',
    });
  }
  actions.push({
    action_id: 'upstream_circuit_breakers',
    name: 'Upstream Circuit Breaker & Latency Check',
    reason: 'Inspect half-open/open circuit states and upstream error budgets.',
  });
  return actions.slice(0, 3);
}

async function callExternalLlm(bundle) {
  const systemPrompt = [
    'You are SentinelOps AI Incident Copilot.',
    'Analyze the telemetry bundle and return ONLY valid JSON with keys:',
    '- hypotheses: array of { rank, confidence (0-1), title, explanation, citations (array of exact log ids from bundle.logs) }',
    '- evidence_bullets: array of strings citing exact log ids like [log_xxxx] and exact counts/timestamps',
    '- draft_runbook: markdown runbook with sections for Triage Summary, Read-Only Diagnostics, Mitigation Steps, and Verification.',
    'STRICT RULE: Never invent log IDs, metrics, or commit SHAs not present in the input JSON.',
  ].join('\n');

  const userContent = JSON.stringify(bundle);

  if (config.llmProvider === 'openai' && config.openaiApiKey) {
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.openaiApiKey}`,
      },
      body: JSON.stringify({
        model: config.openaiModel,
        response_format: { type: 'json_object' },
        temperature: 0.2,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userContent },
        ],
      }),
    });
    if (!res.ok) throw new Error(`OpenAI API HTTP ${res.status}`);
    const data = await res.json();
    return { provider: `openai:${config.openaiModel}`, parsed: JSON.parse(data.choices[0].message.content) };
  }

  if (config.llmProvider === 'gemini' && config.geminiApiKey) {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.geminiModel)}:generateContent?key=${encodeURIComponent(config.geminiApiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: `${systemPrompt}\n\nTelemetry Bundle:\n${userContent}` }] }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0.2 },
        }),
      }
    );
    if (!res.ok) throw new Error(`Gemini API HTTP ${res.status}`);
    const data = await res.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    return { provider: `gemini:${config.geminiModel}`, parsed: JSON.parse(text) };
  }

  return null;
}

export async function generateCopilotAnalysis(store, incidentId) {
  const incident = await store.getIncidentById(incidentId);
  if (!incident) return null;

  const logs = await store.getLogs({ clusterId: incident.id, limit: 50 });
  const windowStart = new Date(new Date(incident.first_seen).getTime() - 3 * 3600 * 1000).toISOString();
  const changes = await store.getChangeEvents({ service: incident.service, afterTs: windowStart, limit: 10 });

  const queryVec =
    incident.embedding?.length > 0
      ? incident.embedding
      : await generateEmbedding(`${incident.service} ${incident.title} ${logs[0]?.message || ''}`);
  const similarDocs = await store.searchKnowledgeByVector(queryVec, { limit: 4 });

  const bundle = buildEvidenceBundle(incident, logs, changes, similarDocs);
  const deterministic = buildDeterministicSummary(bundle);

  let finalSummary = deterministic;

  if (config.llmProvider !== 'local') {
    try {
      const llmResult = await callExternalLlm(bundle);
      if (llmResult?.parsed?.hypotheses?.length) {
        finalSummary = {
          ...deterministic,
          provider: llmResult.provider,
          hypotheses: llmResult.parsed.hypotheses,
          evidence_bullets: llmResult.parsed.evidence_bullets || deterministic.evidence_bullets,
          draft_runbook: llmResult.parsed.draft_runbook || deterministic.draft_runbook,
        };
      }
    } catch (err) {
      console.warn(`[copilot] External LLM call failed (${err.message}); using evidence-grounded local synthesizer.`);
    }
  }

  await store.upsertIncidentCluster({
    ...incident,
    copilot_summary: finalSummary,
    draft_runbook: finalSummary.draft_runbook,
  });

  return {
    summary: finalSummary,
    bundle,
  };
}
