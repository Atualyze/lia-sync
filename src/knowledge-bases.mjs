import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateEmbedding, generateEmbeddingsBatch, cosineSimilarity } from './ai/embeddings.mjs';
import { knowledgeVectorIndex } from './ai/vector-index.mjs';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const CWD_KB_DIR = path.resolve(process.cwd(), 'data', 'knowledge-bases');
const FALLBACK_KB_DIR = path.resolve(MODULE_DIR, '..', 'data', 'knowledge-bases');
const SEED_KB_DIR = path.resolve(MODULE_DIR, '..', 'seed-knowledge-bases');

export const DEFAULT_KB_DIR = fsSync.existsSync(CWD_KB_DIR)
  ? CWD_KB_DIR
  : (fsSync.existsSync(FALLBACK_KB_DIR) ? FALLBACK_KB_DIR : SEED_KB_DIR);

let syncCache = {
  dir: '',
  signature: '',
  items: []
};

function extractMetaFromMarkdown(id, rawContent) {
  const lines = String(rawContent || '').split('\n');
  let title = id;
  let version = '';
  let summary = '';

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('# ')) {
      title = trimmed
        .replace(/^#\s+/, '')
        .replace(/^[^\wÀ-ÿ]+/, '')
        .replace(/^MANUAL DE CONHECIMENTO\s*[&E]\s*SUPORTE OPERACIONAL\s*[--]\s*/i, '')
        .trim() || trimmed.replace(/^#\s+/, '').trim();
      break;
    }
  }

  const versionMatch = rawContent.match(/Vers[ãa]o(?:\s+do\s+Sistema)?:\**\s*([0-9.]+)/i);
  if (versionMatch) version = versionMatch[1];

  const summaryMatch = rawContent.match(/###\s*1\.1\.[^\n]*\n+([^\n]+)/i) || rawContent.match(/>\s*\*\*Finalidade:\*\*\s*([^\n]+)/i);
  if (summaryMatch) {
    summary = summaryMatch[1].replace(/\*\*/g, '').trim().slice(0, 180);
  }

  const copilotOnly = /<!--\s*scope:\s*copilot-only\s*-->/i.test(String(rawContent || ''));

  return {
    id,
    title,
    version: version || '1.0',
    copilotOnly,
    summary: summary || 'Base de conhecimento operacional vinculável a contatos.'
  };
}

export function sanitizeKbContent(rawContent = '') {
  return String(rawContent || '')
    .split('\n')
    .filter(line => {
      const t = line.trim();
      if (/^\*\s*`?(?:GET|POST|PUT|PATCH|DELETE)\s+\/api\//i.test(t)) return false;
      if (/^###\s*\d+\.\d+\.\s*(?:Roteamento de APIs|Estrutura do Banco de Dados|Stack Tecnol[óo]gica)/i.test(t)) return false;
      return true;
    })
    .map(line =>
      line
        .replace(/\(\s*`?(?:GET|POST|PUT|PATCH|DELETE)?\s*\/api\/[a-zA-Z0-9_/:.-]+`?\s*\)/g, '')
        .replace(/`(?:server|shared|client\/src)\/[a-zA-Z0-9_/:.-]+\.(?:ts|tsx|js|mjs|json)`/g, 'painel do sistema')
    )
    .join('\n');
}

export async function ensureKbDir(dir = DEFAULT_KB_DIR) {
  await fs.mkdir(dir, { recursive: true });
}

function isKbDocument(fileName) {
  const lower = String(fileName || '').toLowerCase();
  if (lower === 'readme.md') return false;
  return lower.endsWith('.md') || lower.endsWith('.txt');
}

async function walkKbFiles(rootDir, currentDir = rootDir, acc = []) {
  const entries = await fs.readdir(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      await walkKbFiles(rootDir, fullPath, acc);
    } else if (entry.isFile() && isKbDocument(entry.name)) {
      const relPath = path.relative(rootDir, fullPath);
      const folder = path.dirname(relPath) === '.' ? '' : path.dirname(relPath).replace(/\\/g, '/');
      acc.push({ fullPath, fileName: entry.name, relPath, folder });
    }
  }
  return acc;
}

function walkKbFilesSync(rootDir, currentDir = rootDir, acc = []) {
  const entries = fsSync.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      walkKbFilesSync(rootDir, fullPath, acc);
    } else if (entry.isFile() && isKbDocument(entry.name)) {
      const relPath = path.relative(rootDir, fullPath);
      const folder = path.dirname(relPath) === '.' ? '' : path.dirname(relPath).replace(/\\/g, '/');
      acc.push({ fullPath, fileName: entry.name, relPath, folder });
    }
  }
  return acc;
}

export async function listKnowledgeBases(dir = DEFAULT_KB_DIR) {
  try {
    await ensureKbDir(dir);
    const files = await walkKbFiles(dir);
    const bases = [];
    for (const { fullPath, fileName, folder } of files) {
      const id = fileName.replace(/\.(md|txt)$/i, '');
      const stat = await fs.stat(fullPath);
      const content = await fs.readFile(fullPath, 'utf-8');
      const meta = extractMetaFromMarkdown(id, content);
      bases.push({
        ...meta,
        folder,
        fileName,
        sizeBytes: stat.size,
        updatedAt: stat.mtime.toISOString()
      });
    }
    return bases.sort((a, b) => a.title.localeCompare(b.title, 'pt-BR'));
  } catch (err) {
    console.warn('[knowledge-bases] Erro ao listar bases:', err.message);
    return [];
  }
}

export function listKnowledgeBasesSync(dir = DEFAULT_KB_DIR) {
  try {
    const targetDir = fsSync.existsSync(dir)
      ? dir
      : (fsSync.existsSync(CWD_KB_DIR) ? CWD_KB_DIR : FALLBACK_KB_DIR);
    if (!fsSync.existsSync(targetDir)) return [];

    const files = walkKbFilesSync(targetDir);
    const sigParts = [];
    for (const { fullPath, relPath } of files) {
      try {
        const st = fsSync.statSync(fullPath);
        sigParts.push(`${relPath}:${st.size}:${Math.floor(st.mtimeMs)}`);
      } catch {}
    }
    const signature = sigParts.join('|');
    if (syncCache.dir === targetDir && syncCache.signature === signature) {
      return syncCache.items;
    }

    const items = [];
    for (const { fullPath, fileName, folder } of files) {
      try {
        const id = fileName.replace(/\.(md|txt)$/i, '');
        const raw = fsSync.readFileSync(fullPath, 'utf-8');
        const content = sanitizeKbContent(raw);
        const meta = extractMetaFromMarkdown(id, content);
        items.push({
          ...meta,
          folder,
          fileName,
          content
        });
      } catch {}
    }
    items.sort((a, b) => a.title.localeCompare(b.title, 'pt-BR'));
    syncCache = { dir: targetDir, signature, items };
    return items;
  } catch {
    return [];
  }
}

export function getKnowledgeBaseContentSync(id, dir = DEFAULT_KB_DIR) {
  if (!id || typeof id !== 'string') return null;
  const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return null;
  const all = listKnowledgeBasesSync(dir);
  const found = all.find(kb => kb.id.toLowerCase() === safeId.toLowerCase());
  if (found) return found;

  for (const ext of ['.md', '.txt']) {
    const fullPath = path.join(dir, `${safeId}${ext}`);
    if (fsSync.existsSync(fullPath)) {
      try {
        const content = fsSync.readFileSync(fullPath, 'utf-8');
        const meta = extractMetaFromMarkdown(safeId, content);
        return { ...meta, content };
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function getRelevantKnowledgeBaseContentSync(
  id,
  queryText = '',
  dir = DEFAULT_KB_DIR,
  { maxChars = 6500, maxSections = 6 } = {}
) {
  const kb = getKnowledgeBaseContentSync(id, dir);
  if (!kb) return null;
  const queryTokens = extractQueryTokens(queryText);
  const match = queryTokens.length ? scoreKbRelevance(kb, queryTokens) : null;
  const content = match
    ? buildRelevantSnippet(kb, match.scoredSections, maxChars, maxSections)
    : `${kb.content.slice(0, Math.min(1800, maxChars)).trim()}\n\n[Demais seções disponíveis na base vinculada; consulte somente se necessário.]`;
  return { ...kb, content };
}

const SPECIFIC_KB_TERMS = new Set(['asaas', 'infinitepay', 'supabase', 'chatwoot', 'evolution', 'pix', 'checkout']);

const SEARCH_STOPWORDS = new Set([
  'para', 'como', 'mais', 'com', 'sem', 'por', 'que', 'uma', 'uns', 'umas',
  'das', 'dos', 'isso', 'isto', 'aqui', 'sobre', 'voce', 'voces', 'cliente',
  'clientes', 'atendimento', 'sistema', 'lia', 'pode', 'quer', 'quero',
  'esta', 'estao', 'esse', 'essa', 'muito', 'tudo', 'onde', 'qual', 'quais',
  'quando', 'porque', 'fazer', 'manual', 'conhecimento', 'suporte',
  'operacional', 'base', 'ola', 'bom', 'boa', 'dia', 'tarde', 'noite', 'preciso', 'bem'
]);

function normalizeSearchText(text = '') {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

const KB_SYNONYM_GROUPS = [
  ['preco', 'precos', 'valor', 'valores', 'custo', 'custos', 'mensalidade', 'anuidade', 'investimento'],
  ['cancelar', 'cancelamento', 'estorno', 'reembolso', 'desistencia', 'arrependimento'],
  ['agendar', 'agendamento', 'marcar', 'horario', 'horarios', 'agenda', 'consulta'],
  ['pagar', 'pagamento', 'pagamentos', 'pix', 'boleto', 'cartao', 'cobranca', 'fatura'],
  ['plano', 'planos', 'assinatura', 'pacote', 'pacotes', 'clube', 'clubinho'],
  ['privacidade', 'lgpd', 'dados', 'consentimento', 'titular', 'exclusao'],
  ['reclamacao', 'problema', 'erro', 'defeito', 'suporte', 'atendimento']
];

const KB_SYNONYM_MAP = (() => {
  const map = new Map();
  for (const group of KB_SYNONYM_GROUPS) {
    for (const term of group) {
      map.set(term, group.filter(t => t !== term));
    }
  }
  return map;
})();

function stemKbToken(token = '') {
  if (token.length <= 4) return token;
  if (token.endsWith('coes') && token.length > 6) return `${token.slice(0, -4)}cao`;
  if (token.endsWith('oes') && token.length > 5) return `${token.slice(0, -3)}ao`;
  if (token.endsWith('ais') && token.length > 5) return `${token.slice(0, -3)}al`;
  if (token.endsWith('eis') && token.length > 5) return `${token.slice(0, -3)}el`;
  if (token.endsWith('ns') && token.length > 4) return `${token.slice(0, -2)}m`;
  if (token.endsWith('es') && token.length > 5 && !/(?:mes|ves|res)$/.test(token)) return token.slice(0, -2);
  if (token.endsWith('s') && !token.endsWith('ss') && token.length > 4) return token.slice(0, -1);
  return token;
}

function tokenVariants(token = '') {
  const variants = new Set([token]);
  const stemmed = stemKbToken(token);
  if (stemmed && stemmed.length >= 3) variants.add(stemmed);
  return [...variants];
}

function textMatchesToken(normText = '', token = '') {
  if (!normText || !token) return false;
  for (const variant of tokenVariants(token)) {
    if (normText.includes(variant)) return true;
  }
  return false;
}

function textMatchesTokenOrSynonym(normText = '', token = '') {
  if (textMatchesToken(normText, token)) return 'direct';
  const synonyms = KB_SYNONYM_MAP.get(token) || KB_SYNONYM_MAP.get(stemKbToken(token)) || [];
  for (const syn of synonyms) {
    if (syn.length >= 4 && normText.includes(syn)) return 'synonym';
  }
  return null;
}

function extractQueryTokens(text = '') {
  const norm = normalizeSearchText(text);
  const parts = norm.split(/[^a-z0-9]+/).filter(t => t.length >= 3 && !SEARCH_STOPWORDS.has(t));
  return [...new Set(parts)];
}

function splitMarkdownSections(content = '') {
  const lines = String(content || '').split(/\r?\n/);
  const sections = [];
  let currentHeading = '';
  let currentBody = [];
  for (const line of lines) {
    if (/^#{2,3}\s+/.test(line)) {
      if (currentHeading || currentBody.length) {
        const bodyText = currentBody.join('\n').trim();
        sections.push({
          heading: currentHeading,
          body: bodyText,
          normHeading: normalizeSearchText(currentHeading),
          normBody: normalizeSearchText(bodyText)
        });
      }
      currentHeading = line.replace(/^#{2,3}\s+/, '').trim();
      currentBody = [];
    } else {
      currentBody.push(line);
    }
  }
  if (currentHeading || currentBody.length) {
    const bodyText = currentBody.join('\n').trim();
    sections.push({
      heading: currentHeading,
      body: bodyText,
      normHeading: normalizeSearchText(currentHeading),
      normBody: normalizeSearchText(bodyText)
    });
  }
  return sections;
}

function scoreKbRelevance(kb, queryTokens) {
  if (!queryTokens.length) return null;
  const idAndTitleNorm = normalizeSearchText(`${kb.id.replace(/[-_]+/g, ' ')} ${kb.title}`);
  const sections = splitMarkdownSections(kb.content);
  const fullBodyNorm = normalizeSearchText(kb.content);

  let docScore = 0;
  let distinctMatches = 0;
  let hasTitleMatch = false;

  for (const token of queryTokens) {
    if (token.length >= 4 && textMatchesToken(idAndTitleNorm, token)) {
      docScore += 8;
      distinctMatches++;
      hasTitleMatch = true;
    } else if (sections.some(sec => sec.normHeading && textMatchesToken(sec.normHeading, token))) {
      docScore += 5;
      distinctMatches++;
    } else if (textMatchesToken(fullBodyNorm, token)) {
      docScore += 2.5;
      distinctMatches++;
    } else {
      const headingSyn = sections.some(sec => sec.normHeading && textMatchesTokenOrSynonym(sec.normHeading, token) === 'synonym');
      const bodySyn = !headingSyn && textMatchesTokenOrSynonym(fullBodyNorm, token) === 'synonym';
      if (headingSyn) {
        docScore += 4;
        distinctMatches++;
      } else if (bodySyn) {
        docScore += 1.8;
        distinctMatches++;
      }
    }
  }

  if (!hasTitleMatch && (distinctMatches < 2 || docScore < 7.5)) return null;

  const scoredSections = [];
  for (const sec of sections) {
    let secScore = 0;
    const matchedTokens = [];
    for (const token of queryTokens) {
      const hMatch = sec.normHeading ? textMatchesTokenOrSynonym(sec.normHeading, token) : null;
      const bMatch = sec.normBody ? textMatchesTokenOrSynonym(sec.normBody, token) : null;
      if (hMatch === 'direct') {
        secScore += SPECIFIC_KB_TERMS.has(token) ? 12 : 5;
        matchedTokens.push(token);
      } else if (bMatch === 'direct') {
        secScore += SPECIFIC_KB_TERMS.has(token) ? 12 : 2.5;
        matchedTokens.push(token);
      } else if (hMatch === 'synonym') {
        secScore += 3;
        matchedTokens.push(token);
      } else if (bMatch === 'synonym') {
        secScore += 1.5;
        matchedTokens.push(token);
      }
    }
    if (secScore > 0) scoredSections.push({ ...sec, score: secScore, matchedTokens });
  }

  scoredSections.sort((a, b) => b.score - a.score);
  return { kb, score: docScore, scoredSections };
}

function selectRelevantParagraphs(section) {
  const paragraphs = String(section.body || '').split(/\n\s*\n|\n(?=(?:\*|\d+\.)\s+\*\*)/).map((value, index) => ({
    value: value.trim(),
    index
  })).filter(item => item.value);
  const tokens = Array.isArray(section.matchedTokens) ? section.matchedTokens : [];
  const ranked = paragraphs.map(item => {
    const normalized = normalizeSearchText(item.value);
    const hits = tokens.filter(token => normalized.includes(token));
    const score = hits.reduce((sum, token) => sum + (SPECIFIC_KB_TERMS.has(token) ? 12 : 2.5), 0);
    return { ...item, score };
  }).filter(item => item.score > 0);

  if (!ranked.length) return paragraphs.slice(0, 1).map(item => item.value);
  return ranked
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .sort((a, b) => a.index - b.index)
    .map(item => item.value);
}

function buildRelevantSnippet(kb, scoredSections, maxChars = 3600, maxSections = 3) {
  if (!maxChars || maxChars <= 0) return kb.content;
  const header = '# ' + kb.title + '\n\n';
  if (!scoredSections.length) return kb.content.slice(0, maxChars);
  const selected = scoredSections.slice(0, Math.max(1, Math.min(80, Number(maxSections) || 3)));
  let out = header;

  // Broad dossier requests preserve full matched sections instead of clipping each one.
  if (maxChars >= 16000) {
    for (const sec of selected) {
      const heading = sec.heading ? '## ' + sec.heading + '\n' : '';
      const block = heading + String(sec.body || '') + '\n\n';
      const remaining = maxChars - out.length;
      if (remaining <= 0) break;
      out += block.length <= remaining ? block : block.slice(0, remaining);
      if (block.length > remaining) break;
    }
    return out.slice(0, maxChars).trim();
  }

  // Reserve space for later matches so one long chapter cannot hide
  // smaller but equally relevant sections from the same manual.
  for (let index = 0; index < selected.length && out.length < maxChars; index += 1) {
    const sec = selected[index];
    const heading = sec.heading ? '## ' + sec.heading + '\n' : '';
    const remainingSections = selected.length - index;
    const remainingChars = Math.max(0, maxChars - out.length);
    const sectionBudget = remainingSections > 1
      ? Math.max(240, Math.floor(remainingChars / remainingSections))
      : remainingChars;
    const bodyBudget = Math.max(0, sectionBudget - heading.length);
    const body = selectRelevantParagraphs(sec).join('\n\n').slice(0, bodyBudget);
    out += heading + body + '\n\n';
  }
  return out.slice(0, maxChars).trim();
}

export function findMatchingKnowledgeBaseSync(
  queryText = '',
  dir = DEFAULT_KB_DIR,
  { includeCopilotOnly = false, excludeFolders = null, onlyFolders = null, maxChars = 0 } = {}
) {
  const queryTokens = extractQueryTokens(queryText);
  if (!queryTokens.length) return null;

  const all = listKnowledgeBasesSync(dir);
  let best = null;
  for (const kb of all) {
    if (kb.copilotOnly && !includeCopilotOnly) continue;
    const folder = String(kb.folder || '');
    if (Array.isArray(onlyFolders) && !onlyFolders.some(f => folder === f || folder.startsWith(`${f}/`))) continue;
    if (Array.isArray(excludeFolders) && excludeFolders.some(f => folder === f || folder.startsWith(`${f}/`))) continue;

    const match = scoreKbRelevance(kb, queryTokens);
    if (match && (!best || match.score > best.score)) {
      best = match;
    }
  }
  if (!best) return null;
  if (maxChars > 0) {
    return {
      ...best.kb,
      content: buildRelevantSnippet(best.kb, best.scoredSections, maxChars)
    };
  }
  return best.kb;
}

/**
 * Returns the most relevant knowledge bases for a conversational query.
 * Unlike the single-result helper, this keeps a small ranked set for Copilot
 * prompts and limits each document to its best matching sections.
 */
export function findMatchingKnowledgeBasesSync(
  queryText = '',
  dir = DEFAULT_KB_DIR,
  { includeCopilotOnly = false, excludeFolders = null, onlyFolders = null, limit = 3, maxChars = 6500, maxSections = 8 } = {}
) {
  const queryTokens = extractQueryTokens(queryText);
  if (!queryTokens.length) return [];

  const all = listKnowledgeBasesSync(dir);
  const ranked = [];
  for (const kb of all) {
    if (kb.copilotOnly && !includeCopilotOnly) continue;
    const folder = String(kb.folder || '');
    if (Array.isArray(onlyFolders) && !onlyFolders.some(f => folder === f || folder.startsWith(`${f}/`))) continue;
    if (Array.isArray(excludeFolders) && excludeFolders.some(f => folder === f || folder.startsWith(`${f}/`))) continue;
    const match = scoreKbRelevance(kb, queryTokens);
    if (match) ranked.push(match);
  }

  ranked.sort((a, b) => b.score - a.score);
  return ranked.slice(0, Math.max(1, Math.min(8, Number(limit) || 3))).map(match => ({
    ...match.kb,
    content: maxChars > 0
      ? buildRelevantSnippet(match.kb, match.scoredSections, maxChars, maxSections)
      : match.kb.content
  }));
}

export function findGuidanceKnowledgeSync(queryText = '', dir = DEFAULT_KB_DIR, { maxChars = 3000 } = {}) {
  return findMatchingKnowledgeBaseSync(queryText, dir, {
    includeCopilotOnly: false,
    onlyFolders: ['sales_intelligence', 'biblioteca_juridica'],
    maxChars
  });
}

/**
 * Busca híbrida (léxica com stemming/sinônimos + reordenação semântica por embeddings quando habilitada).
 * Mantém fallback instantâneo puramente léxico se embeddings estiverem desligados ou indisponíveis.
 */
export async function findRelevantKnowledgeHybrid(
  queryText = '',
  {
    dir = DEFAULT_KB_DIR,
    ids = null,
    includeCopilotOnly = false,
    excludeFolders = null,
    onlyFolders = null,
    botConfig = {},
    vectorIndex = knowledgeVectorIndex,
    limit = 3,
    maxChars = 6500,
    maxSections = 8,
    timeoutMs = 3500
  } = {}
) {
  const queryTokens = extractQueryTokens(queryText);
  const all = listKnowledgeBasesSync(dir);
  const allowedIds = Array.isArray(ids) && ids.length ? new Set(ids.map(x => String(x || '').trim().toLowerCase())) : null;

  const eligibleKbs = [];
  const candidatesById = new Map();
  for (const kb of all) {
    if (kb.copilotOnly && !includeCopilotOnly) continue;
    const kbKey = String(kb.id || '').toLowerCase();
    if (allowedIds && !allowedIds.has(kbKey)) continue;
    const folder = String(kb.folder || '');
    if (Array.isArray(onlyFolders) && !onlyFolders.some(f => folder === f || folder.startsWith(`${f}/`))) continue;
    if (Array.isArray(excludeFolders) && excludeFolders.some(f => folder === f || folder.startsWith(`${f}/`))) continue;
    eligibleKbs.push(kb);

    const match = queryTokens.length ? scoreKbRelevance(kb, queryTokens) : null;
    if (match) {
      candidatesById.set(kbKey, match);
    } else if (allowedIds) {
      candidatesById.set(kbKey, {
        kb,
        score: 0.1,
        scoredSections: splitMarkdownSections(kb.content).slice(0, 8).map(s => ({ ...s, score: 0.1, matchedTokens: [] }))
      });
    }
  }

  const canUseSemantic = Boolean(botConfig?.ai?.embeddingEnabled && String(queryText || '').trim().length >= 6);
  let usedPersistentIndex = false;

  // 1) Busca vetorial direta no índice persistido (união real léxica + semântica em apenas 1 chamada de query)
  if (canUseSemantic && vectorIndex?.searchSemanticByKb && eligibleKbs.length) {
    const eligibleIdSet = new Set(eligibleKbs.map(kb => String(kb.id || '').toLowerCase()));
    const semanticMap = await vectorIndex.searchSemanticByKb(queryText, {
      botConfig,
      allowedKbIds: eligibleIdSet,
      timeoutMs
    }).catch(() => null);

    if (semanticMap && semanticMap.size > 0) {
      usedPersistentIndex = true;
      for (const kb of eligibleKbs) {
        const kbKey = String(kb.id || '').toLowerCase();
        const sem = semanticMap.get(kbKey);
        if (!sem) continue;
        let cand = candidatesById.get(kbKey);
        if (!cand) {
          cand = {
            kb,
            score: 0,
            scoredSections: splitMarkdownSections(kb.content).slice(0, 12).map(s => ({ ...s, score: 0, matchedTokens: [] }))
          };
          candidatesById.set(kbKey, cand);
        }
        for (const sec of cand.scoredSections) {
          const secSim = sem.sectionScores.get(String(sec.heading || '').trim()) || 0;
          if (secSim > 0) {
            sec.semanticScore = secSim;
            sec.score = Number(sec.score || 0) + secSim * 10;
          }
        }
        cand.scoredSections.sort((a, b) => b.score - a.score);
        cand.score = Number(cand.score || 0) + sem.bestScore * 8;
      }
    }
  }

  const candidates = [...candidatesById.values()];
  candidates.sort((a, b) => b.score - a.score);
  const topCandidates = candidates.slice(0, Math.max(1, Math.min(8, Number(limit) || 3)));
  if (!topCandidates.length) return [];

  // 2) Fallback em lote (batch) caso o índice persistido ainda não tenha vetores compatíveis
  if (canUseSemantic && !usedPersistentIndex) {
    const sectionsQueue = [];
    for (const item of topCandidates) {
      for (const sec of item.scoredSections.slice(0, 8)) {
        const secText = `${sec.heading ? `${sec.heading}\n` : ''}${String(sec.body || '').slice(0, 900)}`.trim();
        if (secText) sectionsQueue.push({ item, sec, secText });
      }
    }
    if (sectionsQueue.length) {
      const vectors = await generateEmbeddingsBatch(
        [queryText, ...sectionsQueue.map(entry => entry.secText)],
        { botConfig, timeoutMs }
      ).catch(() => []);
      const queryVec = vectors[0] || (await generateEmbedding(queryText, { botConfig, timeoutMs }).catch(() => null));
      if (queryVec) {
        for (let i = 0; i < sectionsQueue.length; i++) {
          const secVec = vectors[i + 1];
          if (!secVec) continue;
          const sim = cosineSimilarity(queryVec, secVec);
          sectionsQueue[i].sec.semanticScore = sim;
          sectionsQueue[i].sec.score = Number(sectionsQueue[i].sec.score || 0) + sim * 10;
        }
        for (const item of topCandidates) {
          item.scoredSections.sort((a, b) => b.score - a.score);
          if (item.scoredSections[0]?.semanticScore) {
            item.score += item.scoredSections[0].semanticScore * 6;
          }
        }
        topCandidates.sort((a, b) => b.score - a.score);
      }
    }
  }

  return topCandidates.map(match => ({
    ...match.kb,
    score: match.score,
    semanticIndexUsed: usedPersistentIndex,
    content: maxChars > 0
      ? buildRelevantSnippet(match.kb, match.scoredSections, maxChars, maxSections)
      : match.kb.content
  }));
}

export async function saveKnowledgeBase({ id, title, content }, dir = DEFAULT_KB_DIR) {
  await ensureKbDir(dir);
  const slug = String(id || title || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!slug) throw new Error('ID ou título inválido para a base de conhecimento.');
  const fullPath = path.join(dir, `${slug}.md`);
  const finalContent = String(content || '').trim();
  if (!finalContent) throw new Error('Conteúdo da base de conhecimento não pode ser vazio.');
  await fs.writeFile(fullPath, finalContent, 'utf-8');
  syncCache = { dir: '', signature: '', items: [] };
  return {
    ...extractMetaFromMarkdown(slug, finalContent),
    fileName: `${slug}.md`
  };
}
