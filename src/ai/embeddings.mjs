import { config } from '../config.mjs';
import { getCustomProvider } from './custom-providers.mjs';

const EMBEDDING_CACHE = new Map();
const MAX_CACHE_ENTRIES = 1000;
const BATCH_CHUNK_SIZE = 32;

function setCache(key, vec) {
  if (EMBEDDING_CACHE.has(key)) EMBEDDING_CACHE.delete(key);
  EMBEDDING_CACHE.set(key, vec);
  if (EMBEDDING_CACHE.size > MAX_CACHE_ENTRIES) {
    const firstKey = EMBEDDING_CACHE.keys().next().value;
    if (firstKey !== undefined) EMBEDDING_CACHE.delete(firstKey);
  }
}

export function clearEmbeddingCache() {
  EMBEDDING_CACHE.clear();
}

export function cosineSimilarity(a = [], b = []) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = Number(a[i]) || 0;
    const vb = Number(b[i]) || 0;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

export function resolveEmbeddingTarget(botConfig = {}, { allowImplicitGemini = false } = {}) {
  const ai = botConfig?.ai || {};
  const enabled = ai.embeddingEnabled === true;
  if (!enabled && !allowImplicitGemini) return null;

  const rawProvider = String(ai.embeddingProvider || 'auto').trim();
  const provider = enabled
    ? (rawProvider === 'auto'
      ? (String(ai.activeProvider || '').trim() || (config.openaiKey ? 'openai' : (config.geminiKey ? 'gemini' : '')))
      : rawProvider)
    : (config.geminiKey ? 'gemini' : '');
  const configuredModel = String(ai.embeddingModel || '').trim();
  const model = (configuredModel && configuredModel !== 'text-embedding-004')
    ? configuredModel
    : (provider === 'gemini' ? 'gemini-embedding-2' : 'text-embedding-3-small');

  const custom = provider ? getCustomProvider(provider) : null;
  if (custom?.baseUrl && custom?.apiKey) {
    return {
      kind: 'openai_compatible',
      provider,
      model,
      url: `${custom.baseUrl.replace(/\/$/, '')}/embeddings`,
      apiKey: custom.apiKey
    };
  }
  if (provider === 'openai' && config.openaiKey) {
    return {
      kind: 'openai_compatible',
      provider,
      model,
      url: 'https://api.openai.com/v1/embeddings',
      apiKey: config.openaiKey
    };
  }
  if (provider === 'openrouter' && config.openrouterKey) {
    return {
      kind: 'openai_compatible',
      provider,
      model,
      url: `${config.openrouterBaseUrl}/embeddings`,
      apiKey: config.openrouterKey
    };
  }
  if (provider === 'gemini' && config.geminiKey) {
    return {
      kind: 'gemini',
      provider,
      model,
      url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:embedContent`,
      batchUrl: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:batchEmbedContents`,
      apiKey: config.geminiKey
    };
  }
  return null;
}

export async function generateEmbedding(text, { botConfig = {}, timeoutMs = 8000, allowImplicitGemini = false, fetchImpl = globalThis.fetch } = {}) {
  const clean = String(text || '').trim().slice(0, 4000);
  if (!clean || typeof fetchImpl !== 'function') return null;
  const target = resolveEmbeddingTarget(botConfig, { allowImplicitGemini });
  if (!target) return null;

  const cacheKey = `${target.provider}:${target.model}:${clean}`;
  if (EMBEDDING_CACHE.has(cacheKey)) {
    return EMBEDDING_CACHE.get(cacheKey);
  }

  try {
    if (target.kind === 'gemini') {
      const res = await fetchImpl(target.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': target.apiKey },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          model: `models/${target.model}`,
          content: { parts: [{ text: clean }] }
        })
      });
      if (!res.ok) return null;
      const data = await res.json();
      const vec = data?.embedding?.values;
      if (Array.isArray(vec) && vec.length) {
        setCache(cacheKey, vec);
        return vec;
      }
      return null;
    }

    const res = await fetchImpl(target.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'Authorization': `Bearer ${target.apiKey}`
      },
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({ model: target.model, input: clean })
    });
    if (!res.ok) return null;
    const data = await res.json();
    const vec = data?.data?.[0]?.embedding;
    if (Array.isArray(vec) && vec.length) {
      setCache(cacheKey, vec);
      return vec;
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchBatchChunk(target, texts = [], { timeoutMs = 12000, fetchImpl = globalThis.fetch } = {}) {
  if (!texts.length) return [];
  try {
    if (target.kind === 'gemini' && target.batchUrl) {
      const res = await fetchImpl(target.batchUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': target.apiKey },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          requests: texts.map(t => ({
            model: `models/${target.model}`,
            content: { parts: [{ text: t }] }
          }))
        })
      });
      if (res.ok) {
        const data = await res.json();
        const embeddings = Array.isArray(data?.embeddings) ? data.embeddings : [];
        if (embeddings.length === texts.length) {
          return embeddings.map(entry => (Array.isArray(entry?.values) && entry.values.length ? entry.values : null));
        }
      }
    } else if (target.kind === 'openai_compatible') {
      const res = await fetchImpl(target.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'Authorization': `Bearer ${target.apiKey}`
        },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({ model: target.model, input: texts })
      });
      if (res.ok) {
        const data = await res.json();
        const rows = Array.isArray(data?.data) ? data.data : [];
        if (rows.length === texts.length) {
          const ordered = new Array(texts.length).fill(null);
          for (let i = 0; i < rows.length; i++) {
            const idx = Number.isInteger(rows[i]?.index) ? rows[i].index : i;
            if (idx >= 0 && idx < ordered.length && Array.isArray(rows[i]?.embedding) && rows[i].embedding.length) {
              ordered[idx] = rows[i].embedding;
            }
          }
          return ordered;
        }
      }
    }
  } catch {
    // Fallback para chamadas individuais com concorrência limitada
  }
  return null;
}

/**
 * Gera embeddings em lote (batch nativo Gemini/OpenAI com fallback concorrente limitado),
 * deduplicando textos repetidos e reutilizando o cache LRU.
 */
export async function generateEmbeddingsBatch(
  texts = [],
  { botConfig = {}, timeoutMs = 12000, allowImplicitGemini = false, concurrency = 4, fetchImpl = globalThis.fetch } = {}
) {
  if (!Array.isArray(texts) || !texts.length || typeof fetchImpl !== 'function') return [];
  const target = resolveEmbeddingTarget(botConfig, { allowImplicitGemini });
  if (!target) return texts.map(() => null);

  const cleaned = texts.map(t => String(t || '').trim().slice(0, 4000));
  const results = new Array(cleaned.length).fill(null);
  const missingByText = new Map();

  for (let i = 0; i < cleaned.length; i++) {
    const clean = cleaned[i];
    if (!clean) continue;
    const cacheKey = `${target.provider}:${target.model}:${clean}`;
    if (EMBEDDING_CACHE.has(cacheKey)) {
      results[i] = EMBEDDING_CACHE.get(cacheKey);
    } else {
      const indices = missingByText.get(clean) || [];
      indices.push(i);
      missingByText.set(clean, indices);
    }
  }

  const uniqueMissing = [...missingByText.keys()];
  if (!uniqueMissing.length) return results;

  for (let offset = 0; offset < uniqueMissing.length; offset += BATCH_CHUNK_SIZE) {
    const slice = uniqueMissing.slice(offset, offset + BATCH_CHUNK_SIZE);
    let vectors = slice.length > 1
      ? await fetchBatchChunk(target, slice, { timeoutMs, fetchImpl })
      : null;

    if (!vectors) {
      // Fallback com concorrência limitada
      vectors = new Array(slice.length).fill(null);
      const maxWorkers = Math.max(1, Math.min(Number(concurrency) || 4, slice.length));
      let cursor = 0;
      const worker = async () => {
        while (cursor < slice.length) {
          const idx = cursor++;
          vectors[idx] = await generateEmbedding(slice[idx], { botConfig, timeoutMs, allowImplicitGemini, fetchImpl });
        }
      };
      await Promise.all(Array.from({ length: maxWorkers }, () => worker()));
    }

    for (let j = 0; j < slice.length; j++) {
      const vec = vectors[j];
      if (!Array.isArray(vec) || !vec.length) continue;
      const clean = slice[j];
      const cacheKey = `${target.provider}:${target.model}:${clean}`;
      setCache(cacheKey, vec);
      for (const origIdx of missingByText.get(clean) || []) {
        results[origIdx] = vec;
      }
    }
  }

  return results;
}

export async function rankByEmbedding(query, items = [], { getText = (x) => String(x || ''), botConfig = {}, topK = 5, timeoutMs = 8000, fetchImpl = globalThis.fetch } = {}) {
  if (!botConfig?.ai?.embeddingEnabled || !Array.isArray(items) || !items.length) return null;
  const subset = items.slice(0, 24);
  const texts = [query, ...subset.map(item => getText(item))];
  const vectors = await generateEmbeddingsBatch(texts, { botConfig, timeoutMs, fetchImpl });
  const queryVec = vectors[0];
  if (!queryVec) return null;

  const scored = [];
  for (let i = 0; i < subset.length; i++) {
    const vec = vectors[i + 1];
    if (!vec) continue;
    scored.push({ item: subset[i], score: cosineSimilarity(queryVec, vec) });
  }
  if (!scored.length) return null;
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}
