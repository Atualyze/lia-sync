import { GoogleGenAI } from '@google/genai';
import { config } from '../config.mjs';

/**
 * Busca Web e Enriquecimento em tempo real via Google Search Grounding do Gemini
 */
export const GOOGLE_SEARCH_MODEL = 'gemini-4-hydrogen';
const SEARCH_MODELS = Object.freeze([GOOGLE_SEARCH_MODEL, 'gemini-2.5-flash']);

let cachedClient = null;
let cachedApiKey = '';

function resolveGeminiApiKey() {
  return String(config.geminiKey || process.env.GEMINI_API_KEY || '').trim();
}

function getGeminiClient(apiKey) {
  if (cachedClient && cachedApiKey === apiKey) return cachedClient;
  cachedApiKey = apiKey;
  cachedClient = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build'
      }
    }
  });
  return cachedClient;
}

function sanitizeSourceUrl(rawUri) {
  try {
    const parsed = new URL(String(rawUri || '').trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.toString().slice(0, 2000);
  } catch {
    return '';
  }
}

function extractGroundingSources(candidate) {
  const seen = new Set();
  const sources = [];
  const chunks = candidate?.groundingMetadata?.groundingChunks || [];
  for (const chunk of chunks) {
    const web = chunk?.web;
    if (!web?.uri) continue;
    const uri = sanitizeSourceUrl(web.uri);
    if (!uri || seen.has(uri)) continue;
    seen.add(uri);
    sources.push({
      title: String(web.title || uri).trim().slice(0, 300),
      uri
    });
  }
  return sources;
}

function classifySearchError(error) {
  const status = Number(error?.status || error?.statusCode || 0);
  const message = String(error?.message || '');
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError' || /\btimeout\b|aborted/i.test(message)) {
    return { code: 'WEB_SEARCH_TIMEOUT', status: 504, retryable: false, message: 'A pesquisa web excedeu o tempo limite.' };
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|\b429\b/i.test(message)) {
    return { code: 'WEB_SEARCH_RATE_LIMIT', status: 429, retryable: false, message: 'Limite de requisições da pesquisa web atingido. Tente novamente em instantes.' };
  }
  if (status === 401 || status === 403 || /PERMISSION_DENIED|API_KEY_INVALID|\b40[13]\b/i.test(message)) {
    return { code: 'WEB_SEARCH_AUTH_ERROR', status: 403, retryable: false, message: 'Chave da API Gemini inválida ou sem permissão para pesquisa web.' };
  }
  if (status === 404 || /NOT_FOUND|\b404\b/i.test(message)) {
    return { code: 'WEB_SEARCH_HTTP_404', status: 404, retryable: true, message: 'Modelo de pesquisa web indisponível neste ambiente.' };
  }
  if (status >= 500 || /\b5\d\d\b|UNAVAILABLE|INTERNAL/i.test(message)) {
    return { code: `WEB_SEARCH_HTTP_${status || 503}`, status: status || 503, retryable: true, message: `Pesquisa web retornou erro temporário (${status || 503}).` };
  }
  if (status >= 400) {
    return { code: `WEB_SEARCH_HTTP_${status}`, status, retryable: status === 400, message: `Pesquisa web retornou HTTP ${status}.` };
  }
  return { code: 'WEB_SEARCH_ERROR', status: 502, retryable: false, message: 'Falha na pesquisa web.' };
}

export function shouldEnableGoogleSearch(text = '') {
  if (!text || typeof text !== 'string') return false;
  const lower = text.toLowerCase();
  return /(?:cota[cç][aã]o|d[oó]lar|euro|bitcoin|cripto|selic|ipca|infla[cç][aã]o|clima|tempo|previs[aã]o do tempo|previs[aã]o|not[ií]cia|not[ií]cias|manchete|pesquis|pesquise|busque|buscar na web|consultar?(?:\s+na)?\s+web|procurar no google|pesquisar no google|na internet|quem [eé]|quem foi|quem ganhou|o que [eé]|o que diz|o que significa|di[aá]rio oficial|lei|provimento|cnj|tjsp|tjal|tjce|stf|stj|jurisprud[eê]ncia|notici[aá]rio|mercado financeiro|ibovespa|feriado|endere[cç]o d[aeo]|cnpj d[aeo])\b/i.test(lower);
}

export async function searchWebWithGemini(query, { deadline, timeoutMs = config.aiTimeoutMs, client = null } = {}) {
  const normalizedQuery = String(query || '').trim();
  const apiKey = resolveGeminiApiKey();
  if ((!apiKey && !client) || !normalizedQuery) return null;

  const ai = client || getGeminiClient(apiKey);
  let lastError = null;

  for (const model of SEARCH_MODELS) {
    const remaining = deadline ? deadline - Date.now() : timeoutMs;
    if (remaining <= 0) {
      return { error: { code: 'WEB_SEARCH_TIMEOUT', message: 'Prazo da pesquisa web esgotado antes do início.' } };
    }
    const attemptTimeout = Math.max(1, Math.min(timeoutMs, remaining));
    const controller = new AbortController();
    let timer = null;
    try {
      const requestPromise = ai.models.generateContent({
        model,
        contents: normalizedQuery,
        config: {
          tools: [{ googleSearch: {} }],
          abortSignal: controller.signal
        }
      });
      const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          const err = new Error('WEB_SEARCH_TIMEOUT');
          err.name = 'TimeoutError';
          reject(err);
        }, attemptTimeout);
      });
      const response = await Promise.race([requestPromise, timeoutPromise]);
      const candidate = response?.candidates?.[0];
      const text = String(
        response?.text
        ?? candidate?.content?.parts?.map(part => part?.text || '').join('')
        ?? ''
      ).trim();
      const queries = Array.isArray(candidate?.groundingMetadata?.webSearchQueries)
        ? candidate.groundingMetadata.webSearchQueries.map(item => String(item || '').trim()).filter(Boolean).slice(0, 10)
        : [];
      const sources = extractGroundingSources(candidate);
      return { text, queries, sources, model };
    } catch (error) {
      const classified = classifySearchError(error);
      console.error('[ai] searchWebWithGemini erro:', classified.code);
      lastError = { error: { code: classified.code, message: classified.message } };
      if (!classified.retryable) return lastError;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  return lastError || { error: { code: 'WEB_SEARCH_ERROR', message: 'Falha na pesquisa web.' } };
}

