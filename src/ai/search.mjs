import { GoogleGenAI } from '@google/genai';
import { config } from '../config.mjs';

/**
 * Busca Web e Enriquecimento em tempo real via Google Search Grounding do Gemini
 * com rotação de chaves/modelos e fallback automático para busca web pública.
 */
export const GOOGLE_SEARCH_MODEL = 'gemini-4-hydrogen';
const SEARCH_MODELS = Object.freeze([
  GOOGLE_SEARCH_MODEL,
  'gemini-3.1-flash-lite',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite'
]);

const clientCache = new Map();
const MAX_CLIENT_CACHE = 8;

export function resolveGeminiSearchKeys() {
  const raw = [
    config.geminiKey,
    config.geminiFreeKey,
    process.env.GEMINI_API_KEY,
    process.env.GOOGLE_API_KEY,
    process.env.GEMINI_FREE_API_KEY
  ];
  const seen = new Set();
  const keys = [];
  for (const item of raw) {
    const key = String(item || '').trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
  return keys;
}

export function hasGeminiSearchKey() {
  return resolveGeminiSearchKeys().length > 0;
}

function getGeminiClient(apiKey) {
  if (clientCache.has(apiKey)) return clientCache.get(apiKey);
  if (clientCache.size >= MAX_CLIENT_CACHE) {
    const oldest = clientCache.keys().next().value;
    if (oldest) clientCache.delete(oldest);
  }
  const client = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build'
      }
    }
  });
  clientCache.set(apiKey, client);
  return client;
}

function isBlockedHost(hostname = '') {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host === '0.0.0.0' || host === '::1' || host.endsWith('.local') || host.endsWith('.internal')) {
    return true;
  }
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) {
    return true;
  }
  const m172 = host.match(/^172\.(\d+)\./);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

export function sanitizeSourceUrl(rawUri) {
  try {
    let candidate = String(rawUri || '').trim();
    if (!candidate) return '';
    if (candidate.startsWith('//')) candidate = `https:${candidate}`;
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    if (parsed.hostname.endsWith('duckduckgo.com') && parsed.pathname.startsWith('/l/')) {
      const target = parsed.searchParams.get('uddg');
      if (target) return sanitizeSourceUrl(target);
      return '';
    }
    if (isBlockedHost(parsed.hostname)) return '';
    return parsed.toString().slice(0, 2000);
  } catch {
    return '';
  }
}

function decodeHtmlEntities(input = '') {
  return String(input || '')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_, code) => {
      const n = Number(code);
      return Number.isFinite(n) && n >= 32 && n <= 126 ? String.fromCharCode(n) : ' ';
    });
}

function stripHtml(input = '') {
  return decodeHtmlEntities(String(input || '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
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
    return { code: 'WEB_SEARCH_TIMEOUT', status: 504, retryable: false, rotateKey: false, message: 'A pesquisa web excedeu o tempo limite.' };
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|\b429\b/i.test(message)) {
    return { code: 'WEB_SEARCH_RATE_LIMIT', status: 429, retryable: true, rotateKey: true, message: 'Limite de requisições da pesquisa web atingido. Tente novamente em instantes.' };
  }
  if (status === 401 || status === 403 || /PERMISSION_DENIED|API_KEY_INVALID|\b40[13]\b/i.test(message)) {
    return { code: 'WEB_SEARCH_AUTH_ERROR', status: 403, retryable: false, rotateKey: true, message: 'Chave da API Gemini inválida ou sem permissão para pesquisa web.' };
  }
  if (status === 404 || /NOT_FOUND|\b404\b/i.test(message)) {
    return { code: 'WEB_SEARCH_HTTP_404', status: 404, retryable: true, rotateKey: false, message: 'Modelo de pesquisa web indisponível neste ambiente.' };
  }
  if (status >= 500 || /\b5\d\d\b|UNAVAILABLE|INTERNAL/i.test(message)) {
    return { code: `WEB_SEARCH_HTTP_${status || 503}`, status: status || 503, retryable: true, rotateKey: false, message: `Pesquisa web retornou erro temporário (${status || 503}).` };
  }
  if (status >= 400) {
    return { code: `WEB_SEARCH_HTTP_${status}`, status, retryable: status === 400, rotateKey: false, message: `Pesquisa web retornou HTTP ${status}.` };
  }
  return { code: 'WEB_SEARCH_ERROR', status: 502, retryable: false, rotateKey: false, message: 'Falha na pesquisa web.' };
}

function parseDuckDuckGoHtml(html = '') {
  const sources = [];
  const lines = [];
  const seen = new Set();
  const blocks = String(html || '').split(/class="result\b/i).slice(1, 14);
  for (const block of blocks) {
    const linkMatch = block.match(/<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i)
      || block.match(/<a[^>]*href="([^"]+)"[^>]*class="[^"]*result__a[^"]*"[^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch) continue;
    const uri = sanitizeSourceUrl(decodeHtmlEntities(linkMatch[1]));
    const title = stripHtml(linkMatch[2]).slice(0, 200);
    if (!uri || !title || seen.has(uri)) continue;
    seen.add(uri);
    const snippetMatch = block.match(/class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|span)>/i);
    const snippet = snippetMatch ? stripHtml(snippetMatch[1]).slice(0, 420) : '';
    sources.push({ title, uri });
    lines.push(snippet ? `• ${title}: ${snippet}` : `• ${title}`);
    if (sources.length >= 6) break;
  }
  return {
    text: lines.join('\n'),
    sources
  };
}

function parseGoogleNewsRss(xml = '') {
  const sources = [];
  const lines = [];
  const seen = new Set();
  const items = String(xml || '').match(/<item>[\s\S]*?<\/item>/gi) || [];
  for (const item of items.slice(0, 12)) {
    const titleMatch = item.match(/<title>([\s\S]*?)<\/title>/i);
    const linkMatch = item.match(/<link>([\s\S]*?)<\/link>/i);
    const pubDateMatch = item.match(/<pubDate>([\s\S]*?)<\/pubDate>/i);
    const sourceMatch = item.match(/<source[^>]*>([\s\S]*?)<\/source>/i);
    const rawTitle = titleMatch ? stripHtml(titleMatch[1].replace(/^<!\[CDATA\[|\]\]>$/g, '')) : '';
    const uri = linkMatch ? sanitizeSourceUrl(decodeHtmlEntities(linkMatch[1].trim())) : '';
    if (!rawTitle || !uri || seen.has(uri)) continue;
    seen.add(uri);
    const publisher = sourceMatch ? stripHtml(sourceMatch[1]) : '';
    const pubDate = pubDateMatch ? stripHtml(pubDateMatch[1]) : '';
    let dateTag = '';
    if (pubDate) {
      const parsedDate = new Date(pubDate);
      if (!Number.isNaN(parsedDate.getTime())) {
        dateTag = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric' }).format(parsedDate);
      }
    }
    sources.push({ title: rawTitle.slice(0, 220), uri });
    const meta = [publisher, dateTag].filter(Boolean).join(' · ');
    lines.push(meta ? `• ${rawTitle} (${meta})` : `• ${rawTitle}`);
    if (sources.length >= 5) break;
  }
  return {
    text: lines.join('\n'),
    sources
  };
}

export async function searchWebPublicFallback(query, { timeoutMs = 10000, fetchImpl = globalThis.fetch } = {}) {
  const normalizedQuery = String(query || '').trim().slice(0, 400);
  if (!normalizedQuery || typeof fetchImpl !== 'function') return null;

  const perRequestTimeout = Math.max(2000, Math.min(Number(timeoutMs) || 10000, 10000));
  const sources = [];
  const seen = new Set();
  const summaryParts = [];
  const pushSource = (title, rawUri) => {
    const uri = sanitizeSourceUrl(rawUri);
    if (!uri || seen.has(uri)) return;
    seen.add(uri);
    sources.push({
      title: String(title || uri).trim().slice(0, 300),
      uri
    });
  };

  // 1) DuckDuckGo HTML Lite (resultados web diretos quando não há desafio HTTP 202)
  try {
    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(normalizedQuery)}&kl=br-pt`;
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; LiaSyncBot/1.0)',
        'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.5'
      },
      signal: AbortSignal.timeout(Math.min(perRequestTimeout, 5000))
    });
    if (response?.ok && response.status !== 202) {
      const html = (await response.text()).slice(0, 250000);
      const parsed = parseDuckDuckGoHtml(html);
      if (parsed.text) summaryParts.push(parsed.text);
      for (const src of parsed.sources) pushSource(src.title, src.uri);
    }
  } catch {
    // Segue para fontes públicas paralelas
  }

  // 2) Fontes públicas de alta disponibilidade em paralelo:
  //    DuckDuckGo Instant Answer + Google News RSS (PT-BR) + Wikipedia PT-BR (full-text search)
  if (sources.length < 3) {
    const subTimeout = Math.min(perRequestTimeout, 6000);
    const [ddgApiResult, newsRssResult, wikiResult] = await Promise.allSettled([
      fetchImpl(`https://api.duckduckgo.com/?q=${encodeURIComponent(normalizedQuery)}&format=json&no_html=1&skip_disambig=1`, {
        method: 'GET',
        headers: { 'User-Agent': 'LiaSync/3.11' },
        signal: AbortSignal.timeout(subTimeout)
      }).then(async r => (r?.ok ? r.json() : null)),
      fetchImpl(`https://news.google.com/rss/search?q=${encodeURIComponent(normalizedQuery)}&hl=pt-BR&gl=BR&ceid=BR:pt-419`, {
        method: 'GET',
        headers: { 'User-Agent': 'LiaSync/3.11' },
        signal: AbortSignal.timeout(subTimeout)
      }).then(async r => (r?.ok ? (await r.text()).slice(0, 250000) : '')),
      fetchImpl(`https://pt.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(normalizedQuery)}&srlimit=4&utf8=1&format=json`, {
        method: 'GET',
        headers: { 'User-Agent': 'LiaSync/3.11' },
        signal: AbortSignal.timeout(subTimeout)
      }).then(async r => (r?.ok ? r.json() : null))
    ]);

    if (ddgApiResult.status === 'fulfilled' && ddgApiResult.value) {
      const data = ddgApiResult.value;
      const abstract = String(data?.AbstractText || data?.Answer || '').trim();
      if (abstract) {
        summaryParts.unshift(abstract);
        if (data?.AbstractURL) pushSource(data?.Heading || data?.AbstractSource || normalizedQuery, data.AbstractURL);
      }
      const related = Array.isArray(data?.RelatedTopics) ? data.RelatedTopics : [];
      for (const item of related) {
        if (sources.length >= 6) break;
        const topics = Array.isArray(item?.Topics) ? item.Topics : [item];
        for (const topic of topics) {
          if (sources.length >= 6) break;
          if (topic?.FirstURL && topic?.Text) {
            const title = String(topic.Text).split(' - ')[0].trim();
            pushSource(title, topic.FirstURL);
            if (summaryParts.length < 4) summaryParts.push(`• ${String(topic.Text).trim().slice(0, 320)}`);
          }
        }
      }
    }

    if (newsRssResult.status === 'fulfilled' && newsRssResult.value) {
      const parsedNews = parseGoogleNewsRss(newsRssResult.value);
      if (parsedNews.text) summaryParts.push(parsedNews.text);
      for (const src of parsedNews.sources) pushSource(src.title, src.uri);
    }

    if (wikiResult.status === 'fulfilled' && wikiResult.value) {
      const items = Array.isArray(wikiResult.value?.query?.search) ? wikiResult.value.query.search : [];
      for (const entry of items.slice(0, 4)) {
        const title = String(entry?.title || '').trim();
        const snippet = stripHtml(entry?.snippet || '').slice(0, 320);
        if (!title) continue;
        const wikiUri = `https://pt.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`;
        pushSource(`${title} — Wikipédia`, wikiUri);
        summaryParts.push(snippet ? `• ${title}: ${snippet}` : `• ${title}`);
      }
    }
  }

  const text = summaryParts.join('\n').trim().slice(0, 8000);
  if (!text && !sources.length) return null;

  return {
    text: text || `Foram encontradas ${sources.length} fontes públicas para "${normalizedQuery}".`,
    queries: [normalizedQuery],
    sources: sources.slice(0, 8),
    model: 'web-public-fallback',
    provider: 'public_web'
  };
}

export function shouldEnableGoogleSearch(text = '') {
  if (!text || typeof text !== 'string') return false;
  const lower = text.toLowerCase();
  return /(?:cota[cç][aã]o|d[oó]lar|euro|bitcoin|cripto|selic|ipca|infla[cç][aã]o|clima|tempo|previs[aã]o do tempo|previs[aã]o|not[ií]cia|not[ií]cias|manchete|pesquis|pesquise|busque|buscar na web|consultar?(?:\s+na)?\s+web|procurar no google|pesquisar no google|na internet|quem [eé]|quem foi|quem ganhou|o que [eé]|o que diz|o que significa|di[aá]rio oficial|lei|provimento|cnj|tjsp|tjal|tjce|stf|stj|jurisprud[eê]ncia|notici[aá]rio|mercado financeiro|ibovespa|feriado|endere[cç]o d[aeo]|cnpj d[aeo])\b/i.test(lower);
}

export async function searchWebWithGemini(query, {
  deadline,
  timeoutMs = config.aiTimeoutMs,
  client = null,
  allowPublicFallback = true,
  fetchImpl = globalThis.fetch
} = {}) {
  const normalizedQuery = String(query || '').trim();
  if (!normalizedQuery) return null;

  const keys = client ? ['__injected__'] : resolveGeminiSearchKeys();
  let lastError = null;

  for (const apiKey of keys) {
    const ai = client || getGeminiClient(apiKey);
    let rotateToNextKey = false;

    for (const model of SEARCH_MODELS) {
      const remaining = deadline ? deadline - Date.now() : timeoutMs;
      if (remaining <= 0) {
        lastError = { error: { code: 'WEB_SEARCH_TIMEOUT', message: 'Prazo da pesquisa web esgotado antes do início.' } };
        return lastError;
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
        if (!text && !sources.length) {
          lastError = { error: { code: 'WEB_SEARCH_EMPTY', message: 'A pesquisa web retornou resposta vazia.' } };
          continue;
        }
        return {
          text,
          queries,
          sources,
          model,
          provider: 'gemini_google_search'
        };
      } catch (error) {
        const classified = classifySearchError(error);
        console.error('[ai] searchWebWithGemini erro:', classified.code, `model=${model}`);
        lastError = { error: { code: classified.code, message: classified.message } };
        if (classified.rotateKey && !classified.retryable) {
          rotateToNextKey = true;
          break;
        }
        if (!classified.retryable) break;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    if (!rotateToNextKey && lastError?.error?.code === 'WEB_SEARCH_TIMEOUT') break;
  }

  // Fallback automático para busca web pública quando não há cliente mock injetado
  if (!client && allowPublicFallback !== false) {
    const remaining = deadline ? deadline - Date.now() : timeoutMs;
    if (remaining > 1500) {
      const publicResult = await searchWebPublicFallback(normalizedQuery, {
        timeoutMs: Math.min(10000, remaining),
        fetchImpl
      });
      if (publicResult) return publicResult;
    }
  }

  if (!keys.length) {
    return {
      error: {
        code: 'WEB_SEARCH_UNAVAILABLE',
        message: 'Nenhuma fonte web respondeu no momento (configure GEMINI_API_KEY para Google Search Grounding).'
      }
    };
  }

  return lastError || { error: { code: 'WEB_SEARCH_ERROR', message: 'Falha na pesquisa web.' } };
}


