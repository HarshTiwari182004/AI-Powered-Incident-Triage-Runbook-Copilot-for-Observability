import { config } from '../config.js';

export const EMBEDDING_DIMS = 256;

/**
 * Deterministic 256-dim feature-hashed n-gram + domain-synonym vector embedding.
 * Ensures semantic search works accurately offline with zero API keys, while
 * seamlessly supporting OpenAI / Gemini embedding APIs when configured.
 */
const SYNONYM_GROUPS = [
  ['timeout', 'timed', 'deadline', 'latency', 'slow', 'hang', 'etimedout'],
  ['pool', 'connection', 'exhausted', 'acquire', 'pg', 'postgres', 'database', 'sql', 'deadlock'],
  ['jwt', 'token', 'auth', 'unauthorized', 'signature', 'jwks', 'kid', '401', '403', 'rotation'],
  ['oom', 'oomkilled', 'memory', 'heap', 'allocation', 'gc', 'rss', 'exit137'],
  ['tls', 'ssl', 'certificate', 'handshake', 'x509', 'expired', 'alpn'],
  ['dns', 'nxdomain', 'resolve', 'eai_again', 'coredns', 'lookup'],
  ['redis', 'cache', 'eviction', 'cluster', 'sentinel', 'miss'],
  ['kafka', 'consumer', 'lag', 'rebalance', 'partition', 'offset'],
  ['502', '503', '504', 'upstream', 'gateway', 'circuit', 'breaker', 'econnrefused', 'reset'],
  ['deploy', 'rollout', 'canary', 'config', 'env', 'secret', 'rollback'],
];

const TOKEN_SYNONYMS = new Map();
for (const group of SYNONYM_GROUPS) {
  const canonical = group[0];
  for (const term of group) {
    TOKEN_SYNONYMS.set(term, canonical);
  }
}

function hashToken(str, seed = 0) {
  let h = 2166136261 ^ seed;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function localEmbed(text) {
  const vec = new Float64Array(EMBEDDING_DIMS);
  const cleaned = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9_.\-/\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);

  const addFeature = (feature, weight) => {
    const idx = hashToken(feature, 17) % EMBEDDING_DIMS;
    const sign = (hashToken(feature, 97) & 1) === 0 ? 1 : -1;
    vec[idx] += sign * weight;
  };

  for (let i = 0; i < cleaned.length; i += 1) {
    const tok = cleaned[i];
    addFeature(tok, 1.0);

    const syn = TOKEN_SYNONYMS.get(tok);
    if (syn) {
      addFeature(`syn:${syn}`, 1.35);
    }

    // Character trigrams for partial error code / class name matching
    if (tok.length >= 4) {
      for (let j = 0; j <= tok.length - 3; j += 1) {
        addFeature(`3g:${tok.slice(j, j + 3)}`, 0.25);
      }
    }

    // Word bigrams
    if (i + 1 < cleaned.length) {
      addFeature(`bg:${tok}_${cleaned[i + 1]}`, 0.8);
    }
  }

  let norm = 0;
  for (let i = 0; i < EMBEDDING_DIMS; i += 1) {
    norm += vec[i] * vec[i];
  }
  norm = Math.sqrt(norm);
  if (norm === 0) return Array.from(vec);
  return Array.from(vec, (v) => Number((v / norm).toFixed(6)));
}

export async function generateEmbedding(text) {
  const input = String(text || '').slice(0, 8000);
  if (config.llmProvider === 'openai' && config.openaiApiKey) {
    try {
      const res = await fetch('https://api.openai.com/v1/embeddings', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.openaiApiKey}`,
        },
        body: JSON.stringify({
          model: config.openaiEmbeddingModel,
          input,
          dimensions: EMBEDDING_DIMS,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.data?.[0]?.embedding)) {
          return data.data[0].embedding;
        }
      }
    } catch {
      // Fallback to deterministic local embedding
    }
  }

  if (config.llmProvider === 'gemini' && config.geminiApiKey) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/text-embedding-004:embedContent?key=${encodeURIComponent(config.geminiApiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            content: { parts: [{ text: input }] },
            outputDimensionality: EMBEDDING_DIMS,
          }),
        }
      );
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.embedding?.values)) {
          return data.embedding.values;
        }
      }
    } catch {
      // Fallback to deterministic local embedding
    }
  }

  return localEmbed(input);
}
