import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  resolveEmbeddingTarget,
  generateEmbedding,
  generateEmbeddingsBatch,
  cosineSimilarity
} from './embeddings.mjs';

const PROJECTION_KEY = 'kb_embedding_index_v1';
const MAX_CHUNKS_STORED = 2000;
const MAX_SECTIONS_PER_KB = 60;
const MAX_SECTION_CHARS = 1200;

function sha256(text = '') {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex').slice(0, 32);
}

function isMissingTableError(error) {
  const msg = String(error?.message || error || '').toLowerCase();
  return msg.includes('42p01') || msg.includes('does not exist') || msg.includes('could not find the table') || msg.includes('pgrst205');
}

function normalizeChunkRecord(row = {}) {
  const chunkKey = String(row.chunk_key || row.chunkKey || '').trim();
  const kbId = String(row.kb_id || row.kbId || '').trim();
  const contentHash = String(row.content_hash || row.contentHash || '').trim();
  const provider = String(row.provider || '').trim().toLowerCase();
  const model = String(row.model || '').trim();
  const embedding = Array.isArray(row.embedding) ? row.embedding.map(Number).filter(Number.isFinite) : [];
  if (!chunkKey || !kbId || !contentHash || !provider || !model || !embedding.length) return null;
  return {
    chunkKey,
    kbId,
    sectionHeading: String(row.section_heading || row.sectionHeading || '').slice(0, 240),
    contentHash,
    provider,
    model,
    dimensions: Number(row.dimensions) || embedding.length,
    embedding,
    updatedAt: String(row.updated_at || row.updatedAt || new Date().toISOString())
  };
}

function splitMarkdownForIndex(content = '') {
  const lines = String(content || '').split('\n');
  const sections = [];
  let heading = '';
  let bodyLines = [];
  for (const line of lines) {
    if (/^#{1,4}\s+/.test(line.trim())) {
      if (heading || bodyLines.length) {
        const body = bodyLines.join('\n').trim();
        if (body) sections.push({ heading, body });
      }
      heading = line.trim();
      bodyLines = [];
    } else {
      bodyLines.push(line);
    }
  }
  if (heading || bodyLines.length) {
    const body = bodyLines.join('\n').trim();
    if (body) sections.push({ heading, body });
  }
  return sections.slice(0, MAX_SECTIONS_PER_KB);
}

async function atomicWriteJson(filePath, payload) {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(payload), 'utf8');
  await fs.rename(tmpPath, filePath);
}

/**
 * Índice vetorial persistido para seções das bases de conhecimento.
 * Persiste nativamente no Supabase (tabela `kb_embedding_chunks`), com fallback
 * transparente para `runtime_projections` e arquivo local atômico.
 */
export class KnowledgeVectorIndex {
  constructor({ client = null, filePath = path.resolve(process.cwd(), 'data', 'kb-embeddings.json'), logger = console } = {}) {
    this.client = client;
    this.filePath = filePath;
    this.logger = logger;
    this.chunks = new Map();
    this.storageMode = 'local';
    this.tableAvailable = true;
    this.loaded = false;
    this.lastIndexedAt = null;
    this.reindexing = false;
  }

  configure({ client = this.client, filePath = this.filePath, logger = this.logger } = {}) {
    this.client = client;
    this.filePath = filePath;
    this.logger = logger;
    return this;
  }

  async load() {
    this.chunks.clear();
    if (this.client?.enabled) {
      try {
        const rows = await this.client.select('kb_embedding_chunks', {
          select: 'chunk_key,kb_id,section_heading,content_hash,provider,model,dimensions,embedding,updated_at',
          order: 'updated_at.desc',
          limit: MAX_CHUNKS_STORED
        });
        for (const row of Array.isArray(rows) ? rows : []) {
          const norm = normalizeChunkRecord(row);
          if (norm) this.chunks.set(norm.chunkKey, norm);
        }
        this.tableAvailable = true;
        this.storageMode = 'supabase';
        this.lastIndexedAt = this._latestTimestamp();
        this.loaded = true;
        return this.getStatus();
      } catch (err) {
        if (isMissingTableError(err)) {
          this.tableAvailable = false;
        }
        // Tenta fallback em runtime_projections
        try {
          const rows = await this.client.select('runtime_projections', {
            select: 'payload,updated_at',
            eq: { projection_key: PROJECTION_KEY },
            limit: 1
          });
          const payload = rows?.[0]?.payload;
          if (Array.isArray(payload?.chunks)) {
            for (const row of payload.chunks) {
              const norm = normalizeChunkRecord(row);
              if (norm) this.chunks.set(norm.chunkKey, norm);
            }
            this.storageMode = 'projection';
            this.lastIndexedAt = payload.lastIndexedAt || rows?.[0]?.updated_at || this._latestTimestamp();
            this.loaded = true;
            return this.getStatus();
          }
        } catch {
          // Segue para fallback local em disco
        }
      }
    }

    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      for (const row of Array.isArray(parsed?.chunks) ? parsed.chunks : []) {
        const norm = normalizeChunkRecord(row);
        if (norm) this.chunks.set(norm.chunkKey, norm);
      }
      this.lastIndexedAt = parsed?.lastIndexedAt || this._latestTimestamp();
    } catch {
      // Primeira execução sem arquivo local
    }
    this.storageMode = this.client?.enabled && !this.tableAvailable ? 'local' : 'local';
    this.loaded = true;
    return this.getStatus();
  }

  _latestTimestamp() {
    let latest = null;
    for (const chunk of this.chunks.values()) {
      if (!latest || String(chunk.updatedAt) > String(latest)) latest = chunk.updatedAt;
    }
    return latest;
  }

  async _persistChunks(upserts = [], deletedKeys = []) {
    const nowIso = new Date().toISOString();
    if (upserts.length) this.lastIndexedAt = nowIso;

    if (this.client?.enabled && this.tableAvailable) {
      try {
        if (upserts.length) {
          const dbRows = upserts.map(item => ({
            chunk_key: item.chunkKey,
            kb_id: item.kbId,
            section_heading: item.sectionHeading,
            content_hash: item.contentHash,
            provider: item.provider,
            model: item.model,
            dimensions: item.dimensions,
            embedding: item.embedding,
            updated_at: item.updatedAt
          }));
          for (let i = 0; i < dbRows.length; i += 50) {
            await this.client.upsert('kb_embedding_chunks', dbRows.slice(i, i + 50), { onConflict: 'chunk_key' });
          }
        }
        for (const key of deletedKeys) {
          await this.client.delete('kb_embedding_chunks', { eq: { chunk_key: key } }).catch(() => {});
        }
        this.storageMode = 'supabase';
      } catch (err) {
        if (isMissingTableError(err)) {
          this.tableAvailable = false;
        }
      }
    }

    if (this.client?.enabled && !this.tableAvailable) {
      try {
        await this.client.upsert('runtime_projections', [{
          projection_key: PROJECTION_KEY,
          payload: {
            lastIndexedAt: this.lastIndexedAt,
            chunks: [...this.chunks.values()].slice(0, MAX_CHUNKS_STORED)
          },
          updated_at: nowIso
        }], { onConflict: 'projection_key' });
        this.storageMode = 'projection';
      } catch {
        this.storageMode = 'local';
      }
    }

    // Sempre mantém espelho local atômico para recuperação instantânea
    try {
      await atomicWriteJson(this.filePath, {
        lastIndexedAt: this.lastIndexedAt,
        chunks: [...this.chunks.values()].slice(0, MAX_CHUNKS_STORED)
      });
    } catch (err) {
      this.logger?.warn?.('[vector-index] Falha ao gravar cache local:', err?.message || err);
    }
  }

  /**
   * Reindexa incrementalmente todas as bases de conhecimento fornecidas.
   * Reaproveita seções cujo `contentHash`, `provider` e `model` não mudaram.
   */
  async reindexKnowledgeBases(
    knowledgeBases = [],
    { botConfig = {}, force = false, timeoutMs = 15000, fetchImpl = globalThis.fetch } = {}
  ) {
    if (!this.loaded) await this.load();
    const target = resolveEmbeddingTarget(botConfig, { allowImplicitGemini: false });
    if (!target) {
      return {
        ok: false,
        reason: 'embeddings_disabled_or_unconfigured',
        indexed: 0,
        reused: 0,
        removed: 0,
        totalChunks: this.chunks.size,
        storageMode: this.storageMode
      };
    }

    this.reindexing = true;
    try {
      const desiredKeys = new Set();
      const pending = [];
      let reused = 0;

      for (const kb of Array.isArray(knowledgeBases) ? knowledgeBases : []) {
        const kbId = String(kb?.id || '').trim();
        if (!kbId || !kb?.content) continue;
        const sections = splitMarkdownForIndex(kb.content);
        for (let idx = 0; idx < sections.length; idx++) {
          const sec = sections[idx];
          const text = `${kb.title ? `${kb.title}\n` : ''}${sec.heading ? `${sec.heading}\n` : ''}${sec.body.slice(0, MAX_SECTION_CHARS)}`.trim();
          if (!text) continue;
          const chunkKey = `${kbId}#${idx}`;
          const contentHash = sha256(text);
          desiredKeys.add(chunkKey);

          const existing = this.chunks.get(chunkKey);
          if (
            !force &&
            existing &&
            existing.contentHash === contentHash &&
            existing.provider === target.provider &&
            existing.model === target.model &&
            Array.isArray(existing.embedding) &&
            existing.embedding.length > 0
          ) {
            reused += 1;
            continue;
          }
          pending.push({ chunkKey, kbId, sectionHeading: sec.heading || '', contentHash, text });
        }
      }

      const deletedKeys = [];
      for (const key of this.chunks.keys()) {
        if (!desiredKeys.has(key)) {
          this.chunks.delete(key);
          deletedKeys.push(key);
        }
      }

      const upserts = [];
      if (pending.length) {
        const vectors = await generateEmbeddingsBatch(
          pending.map(item => item.text),
          { botConfig, timeoutMs, fetchImpl }
        );
        const nowIso = new Date().toISOString();
        for (let i = 0; i < pending.length; i++) {
          const vec = vectors[i];
          if (!Array.isArray(vec) || !vec.length) continue;
          const item = pending[i];
          const record = {
            chunkKey: item.chunkKey,
            kbId: item.kbId,
            sectionHeading: item.sectionHeading,
            contentHash: item.contentHash,
            provider: target.provider,
            model: target.model,
            dimensions: vec.length,
            embedding: vec,
            updatedAt: nowIso
          };
          this.chunks.set(item.chunkKey, record);
          upserts.push(record);
        }
      }

      if (upserts.length || deletedKeys.length) {
        await this._persistChunks(upserts, deletedKeys);
      }

      return {
        ok: true,
        provider: target.provider,
        model: target.model,
        indexed: upserts.length,
        reused,
        removed: deletedKeys.length,
        failed: Math.max(0, pending.length - upserts.length),
        totalChunks: this.chunks.size,
        storageMode: this.storageMode,
        lastIndexedAt: this.lastIndexedAt
      };
    } finally {
      this.reindexing = false;
    }
  }

  /**
   * Busca semântica direta sobre o índice persistido (apenas 1 chamada de embedding para a query).
   * Retorna mapa `{ [kbId]: { bestScore, sectionScores: Map<heading, score> } }`.
   */
  async searchSemanticByKb(
    queryText = '',
    { botConfig = {}, allowedKbIds = null, timeoutMs = 3500, minScore = 0.25, fetchImpl = globalThis.fetch } = {}
  ) {
    if (!this.loaded) await this.load();
    const target = resolveEmbeddingTarget(botConfig, { allowImplicitGemini: false });
    if (!target || !this.chunks.size) return null;

    const compatibleChunks = [];
    for (const chunk of this.chunks.values()) {
      if (chunk.provider !== target.provider || chunk.model !== target.model) continue;
      if (allowedKbIds && !allowedKbIds.has(String(chunk.kbId || '').toLowerCase())) continue;
      compatibleChunks.push(chunk);
    }
    if (!compatibleChunks.length) return null;

    const queryVec = await generateEmbedding(queryText, { botConfig, timeoutMs, fetchImpl }).catch(() => null);
    if (!queryVec) return null;

    const byKb = new Map();
    for (const chunk of compatibleChunks) {
      const sim = cosineSimilarity(queryVec, chunk.embedding);
      if (sim < minScore) continue;
      const key = String(chunk.kbId || '').toLowerCase();
      let entry = byKb.get(key);
      if (!entry) {
        entry = { kbId: chunk.kbId, bestScore: 0, sectionScores: new Map() };
        byKb.set(key, entry);
      }
      if (sim > entry.bestScore) entry.bestScore = sim;
      const secKey = String(chunk.sectionHeading || '').trim();
      const prevSec = entry.sectionScores.get(secKey) || 0;
      if (sim > prevSec) entry.sectionScores.set(secKey, sim);
    }
    return byKb;
  }

  getStatus({ knowledgeBases = [], botConfig = {} } = {}) {
    const target = resolveEmbeddingTarget(botConfig, { allowImplicitGemini: false });
    const kbSet = new Set();
    let totalExpectedSections = 0;
    let indexedFreshSections = 0;

    for (const kb of Array.isArray(knowledgeBases) ? knowledgeBases : []) {
      const kbId = String(kb?.id || '').trim();
      if (!kbId || !kb?.content) continue;
      const sections = splitMarkdownForIndex(kb.content);
      for (let idx = 0; idx < sections.length; idx++) {
        const sec = sections[idx];
        const text = `${kb.title ? `${kb.title}\n` : ''}${sec.heading ? `${sec.heading}\n` : ''}${sec.body.slice(0, MAX_SECTION_CHARS)}`.trim();
        if (!text) continue;
        totalExpectedSections += 1;
        const chunkKey = `${kbId}#${idx}`;
        const existing = this.chunks.get(chunkKey);
        if (
          existing &&
          existing.contentHash === sha256(text) &&
          (!target || (existing.provider === target.provider && existing.model === target.model))
        ) {
          indexedFreshSections += 1;
        }
      }
    }

    for (const chunk of this.chunks.values()) kbSet.add(chunk.kbId);

    const sampleChunk = this.chunks.values().next().value || null;
    return {
      loaded: this.loaded,
      reindexing: this.reindexing,
      enabled: Boolean(botConfig?.ai?.embeddingEnabled),
      configured: Boolean(target),
      provider: target?.provider || sampleChunk?.provider || null,
      model: target?.model || sampleChunk?.model || null,
      storageMode: this.storageMode,
      indexedChunks: this.chunks.size,
      indexedKbs: kbSet.size,
      totalExpectedSections,
      indexedFreshSections,
      pendingSections: Math.max(0, totalExpectedSections - indexedFreshSections),
      lastIndexedAt: this.lastIndexedAt
    };
  }
}

export const knowledgeVectorIndex = new KnowledgeVectorIndex();
