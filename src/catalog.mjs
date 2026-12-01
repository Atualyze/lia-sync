import crypto from 'node:crypto';
import { normalize } from './safety.mjs';

export const CATALOG_ITEM_TYPES = Object.freeze(['product', 'service']);
export const CATALOG_PRICING_MODES = Object.freeze(['fixed', 'starting_at', 'recurring', 'on_request']);
export const CATALOG_BILLING_PERIODS = Object.freeze(['none', 'monthly', 'quarterly', 'yearly', 'hourly', 'per_session']);
export const CATALOG_FIELD_TYPES = Object.freeze(['text', 'textarea', 'number', 'currency', 'select', 'boolean']);
export const CATALOG_FIELD_SCOPES = Object.freeze(['all', 'product', 'service']);

const BILLING_PERIOD_SUFFIX = Object.freeze({
  none: '',
  monthly: '/mês',
  quarterly: '/trimestre',
  yearly: '/ano',
  hourly: '/hora',
  per_session: '/sessão'
});

const FIELD_KEY_RE = /^[a-z][a-z0-9_]{1,47}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PRICE_CENTS = 999_999_999; // R$ 9.999.999,99

function catalogError(code, message, statusCode = 400) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

function cleanText(value, maxLen = 200) {
  return String(value ?? '').replace(/\r\n/g, '\n').trim().slice(0, maxLen);
}

function cleanSingleLine(value, maxLen = 140) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

export function normalizeFieldKey(raw = '') {
  const base = normalize(String(raw || ''))
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  if (!base) return '';
  return /^[a-z]/.test(base) ? base : `c_${base}`.slice(0, 48);
}

export function parsePriceCents(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) throw catalogError('invalid_catalog_price', 'Informe um preço válido maior ou igual a zero.');
    const cents = Math.round(raw * 100);
    if (cents > MAX_PRICE_CENTS) throw catalogError('invalid_catalog_price', 'Preço acima do limite suportado.');
    return cents;
  }
  const str = String(raw).trim();
  if (!str) return null;
  const cleaned = str.replace(/^r\$\s*/i, '').replace(/\s+/g, '');
  let normalized = cleaned;
  if (cleaned.includes(',') && cleaned.includes('.')) {
    normalized = cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')
      ? cleaned.replace(/\./g, '').replace(',', '.')
      : cleaned.replace(/,/g, '');
  } else if (cleaned.includes(',')) {
    normalized = cleaned.replace(',', '.');
  }
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) {
    throw catalogError('invalid_catalog_price', 'Formato de preço inválido. Use números como 150,00.');
  }
  const num = Number(normalized);
  if (!Number.isFinite(num) || num < 0) {
    throw catalogError('invalid_catalog_price', 'Informe um preço válido maior ou igual a zero.');
  }
  const cents = Math.round(num * 100);
  if (cents > MAX_PRICE_CENTS) throw catalogError('invalid_catalog_price', 'Preço acima do limite suportado.');
  return cents;
}

export function formatBrlFromCents(cents) {
  if (!Number.isInteger(cents) || cents < 0) return '';
  const value = cents / 100;
  return `R$ ${value.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatCatalogPrice(item = {}) {
  const mode = String(item.pricingMode || item.pricing_mode || 'fixed');
  const rawCents = item.priceCents !== undefined ? item.priceCents : item.price_cents;
  const cents = rawCents === null || rawCents === undefined ? null : Number(rawCents);
  if (mode === 'on_request' || !Number.isInteger(cents) || cents < 0) {
    return 'Sob consulta';
  }
  const brl = formatBrlFromCents(cents);
  const period = String(item.billingPeriod || item.billing_period || 'none');
  const suffix = BILLING_PERIOD_SUFFIX[period] || '';
  if (mode === 'starting_at') {
    return `A partir de ${brl}${suffix}`;
  }
  return `${brl}${suffix}`;
}

function normalizeTags(raw) {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(',')
      : [];
  const seen = new Set();
  const out = [];
  for (const entry of list) {
    const clean = cleanSingleLine(entry, 40);
    if (!clean) continue;
    const key = normalize(clean);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 20) break;
  }
  return out;
}

function normalizeSelectOptions(raw) {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(/\n|,/)
      : [];
  const seen = new Set();
  const out = [];
  for (const entry of list) {
    const clean = cleanSingleLine(entry, 60);
    if (!clean) continue;
    const key = normalize(clean);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 40) break;
  }
  return out;
}

export function mapFieldRow(row = {}) {
  return {
    id: String(row.id || ''),
    fieldKey: String(row.field_key ?? row.fieldKey ?? ''),
    label: String(row.label ?? ''),
    fieldType: CATALOG_FIELD_TYPES.includes(row.field_type ?? row.fieldType) ? (row.field_type ?? row.fieldType) : 'text',
    appliesTo: CATALOG_FIELD_SCOPES.includes(row.applies_to ?? row.appliesTo) ? (row.applies_to ?? row.appliesTo) : 'all',
    options: Array.isArray(row.options) ? row.options.map(v => String(v)) : [],
    required: row.required === true,
    visibleToAi: row.visible_to_ai !== undefined ? Boolean(row.visible_to_ai) : (row.visibleToAi !== false),
    placeholder: String(row.placeholder ?? ''),
    sortOrder: Number.isFinite(Number(row.sort_order ?? row.sortOrder)) ? Math.trunc(Number(row.sort_order ?? row.sortOrder)) : 0,
    createdAt: row.created_at || row.createdAt || null,
    updatedAt: row.updated_at || row.updatedAt || null
  };
}

export function mapItemRow(row = {}) {
  const pricingMode = CATALOG_PRICING_MODES.includes(row.pricing_mode ?? row.pricingMode)
    ? (row.pricing_mode ?? row.pricingMode)
    : 'fixed';
  const rawPrice = row.price_cents !== undefined ? row.price_cents : row.priceCents;
  const priceCents = rawPrice === null || rawPrice === undefined || pricingMode === 'on_request'
    ? null
    : (Number.isFinite(Number(rawPrice)) ? Math.max(0, Math.trunc(Number(rawPrice))) : null);
  const billingPeriod = CATALOG_BILLING_PERIODS.includes(row.billing_period ?? row.billingPeriod)
    ? (row.billing_period ?? row.billingPeriod)
    : 'none';
  const item = {
    id: String(row.id || ''),
    itemType: CATALOG_ITEM_TYPES.includes(row.item_type ?? row.itemType) ? (row.item_type ?? row.itemType) : 'service',
    name: String(row.name ?? ''),
    category: String(row.category ?? ''),
    sku: String(row.sku ?? ''),
    summary: String(row.summary ?? ''),
    description: String(row.description ?? ''),
    pricingMode,
    priceCents,
    billingPeriod,
    unitLabel: String(row.unit_label ?? row.unitLabel ?? ''),
    tags: Array.isArray(row.tags) ? row.tags.map(v => String(v)) : [],
    aiNotes: String(row.ai_notes ?? row.aiNotes ?? ''),
    customFields: row.custom_fields && typeof row.custom_fields === 'object' && !Array.isArray(row.custom_fields)
      ? { ...row.custom_fields }
      : (row.customFields && typeof row.customFields === 'object' && !Array.isArray(row.customFields) ? { ...row.customFields } : {}),
    active: row.active !== false,
    sortOrder: Number.isFinite(Number(row.sort_order ?? row.sortOrder)) ? Math.trunc(Number(row.sort_order ?? row.sortOrder)) : 0,
    createdAt: row.created_at || row.createdAt || null,
    updatedAt: row.updated_at || row.updatedAt || null
  };
  item.formattedPrice = formatCatalogPrice(item);
  return item;
}

export function validateFieldDefinitionPayload(payload = {}, { isUpdate = false } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw catalogError('invalid_catalog_field', 'Payload inválido para definição de campo.');
  }
  const label = cleanSingleLine(payload.label, 80);
  if (!isUpdate || payload.label !== undefined) {
    if (!label) throw catalogError('invalid_catalog_field', 'Informe o nome do campo personalizado.');
  }
  const rawKey = payload.fieldKey ?? payload.field_key ?? (!isUpdate ? label : undefined);
  const fieldKey = rawKey !== undefined ? normalizeFieldKey(rawKey) : undefined;
  if (!isUpdate || rawKey !== undefined) {
    if (!fieldKey || !FIELD_KEY_RE.test(fieldKey)) {
      throw catalogError('invalid_catalog_field', 'Chave do campo inválida. Use letras, números e underline (2 a 48 caracteres).');
    }
  }
  const fieldType = payload.fieldType ?? payload.field_type ?? (isUpdate ? undefined : 'text');
  if (fieldType !== undefined && !CATALOG_FIELD_TYPES.includes(fieldType)) {
    throw catalogError('invalid_catalog_field', `Tipo de campo não suportado: ${fieldType}.`);
  }
  const appliesTo = payload.appliesTo ?? payload.applies_to ?? (isUpdate ? undefined : 'all');
  if (appliesTo !== undefined && !CATALOG_FIELD_SCOPES.includes(appliesTo)) {
    throw catalogError('invalid_catalog_field', `Escopo do campo inválido: ${appliesTo}.`);
  }
  const options = payload.options !== undefined ? normalizeSelectOptions(payload.options) : (isUpdate ? undefined : []);
  if (fieldType === 'select' && (!options || options.length < 1)) {
    throw catalogError('invalid_catalog_field', 'Campos do tipo seleção precisam de pelo menos 1 opção.');
  }
  const sortOrderRaw = payload.sortOrder ?? payload.sort_order;
  const sortOrder = sortOrderRaw !== undefined ? Math.trunc(Number(sortOrderRaw) || 0) : (isUpdate ? undefined : 0);
  return {
    ...(label ? { label } : {}),
    ...(fieldKey !== undefined ? { field_key: fieldKey } : {}),
    ...(fieldType !== undefined ? { field_type: fieldType } : {}),
    ...(appliesTo !== undefined ? { applies_to: appliesTo } : {}),
    ...(options !== undefined ? { options } : {}),
    ...(payload.required !== undefined ? { required: Boolean(payload.required) } : (!isUpdate ? { required: false } : {})),
    ...(payload.visibleToAi !== undefined || payload.visible_to_ai !== undefined
      ? { visible_to_ai: Boolean(payload.visibleToAi ?? payload.visible_to_ai) }
      : (!isUpdate ? { visible_to_ai: true } : {})),
    ...(payload.placeholder !== undefined ? { placeholder: cleanSingleLine(payload.placeholder, 120) } : (!isUpdate ? { placeholder: '' } : {})),
    ...(sortOrder !== undefined ? { sort_order: sortOrder } : {})
  };
}

export function validateCustomFieldValues(rawValues = {}, fieldDefs = [], itemType = 'service') {
  if (rawValues !== undefined && rawValues !== null && (typeof rawValues !== 'object' || Array.isArray(rawValues))) {
    throw catalogError('invalid_catalog_item', 'Os campos personalizados precisam ser um objeto chave-valor.');
  }
  const source = rawValues && typeof rawValues === 'object' ? rawValues : {};
  const applicable = (Array.isArray(fieldDefs) ? fieldDefs : [])
    .filter(def => def && (def.appliesTo === 'all' || def.appliesTo === itemType));
  const validated = {};

  for (const def of applicable) {
    const raw = source[def.fieldKey];
    const isEmpty = raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '');

    if (def.fieldType === 'boolean') {
      if (isEmpty) {
        if (def.required) throw catalogError('invalid_catalog_item', `O campo obrigatório "${def.label}" precisa ser definido.`);
        continue;
      }
      if (typeof raw === 'boolean') {
        validated[def.fieldKey] = raw;
      } else if (raw === 'true' || raw === '1' || raw === 1) {
        validated[def.fieldKey] = true;
      } else if (raw === 'false' || raw === '0' || raw === 0) {
        validated[def.fieldKey] = false;
      } else {
        throw catalogError('invalid_catalog_item', `O campo "${def.label}" aceita apenas Sim ou Não.`);
      }
      continue;
    }

    if (isEmpty) {
      if (def.required) throw catalogError('invalid_catalog_item', `Preencha o campo obrigatório "${def.label}".`);
      continue;
    }

    if (def.fieldType === 'number') {
      const parsed = typeof raw === 'number' ? raw : Number(String(raw).trim().replace(',', '.'));
      if (!Number.isFinite(parsed)) {
        throw catalogError('invalid_catalog_item', `O campo "${def.label}" precisa ser um número válido.`);
      }
      validated[def.fieldKey] = parsed;
      continue;
    }

    if (def.fieldType === 'currency') {
      const cents = parsePriceCents(raw);
      if (cents === null) {
        if (def.required) throw catalogError('invalid_catalog_item', `Preencha o campo obrigatório "${def.label}".`);
        continue;
      }
      validated[def.fieldKey] = Number((cents / 100).toFixed(2));
      continue;
    }

    if (def.fieldType === 'select') {
      const str = cleanSingleLine(raw, 80);
      if (!Array.isArray(def.options) || !def.options.includes(str)) {
        throw catalogError('invalid_catalog_item', `Valor inválido para "${def.label}". Selecione uma opção válida.`);
      }
      validated[def.fieldKey] = str;
      continue;
    }

    if (def.fieldType === 'textarea') {
      validated[def.fieldKey] = cleanText(raw, 2000);
      continue;
    }

    validated[def.fieldKey] = cleanSingleLine(raw, 240);
  }

  return validated;
}

export function formatCustomFieldDisplayValue(def, value) {
  if (value === undefined || value === null || value === '') return '';
  if (def.fieldType === 'boolean') return value === true ? 'Sim' : 'Não';
  if (def.fieldType === 'currency') {
    const num = Number(value);
    if (!Number.isFinite(num)) return '';
    return formatBrlFromCents(Math.round(num * 100));
  }
  return String(value).trim();
}

export function formatItemForAI(item = {}, fieldDefs = []) {
  const defsByKey = new Map((Array.isArray(fieldDefs) ? fieldDefs : []).map(d => [d.fieldKey, d]));
  const attributes = [];
  for (const [key, value] of Object.entries(item.customFields || {})) {
    const def = defsByKey.get(key);
    if (!def || def.visibleToAi !== true) continue;
    if (def.appliesTo !== 'all' && def.appliesTo !== item.itemType) continue;
    const formatted = formatCustomFieldDisplayValue(def, value);
    if (!formatted) continue;
    attributes.push({ key: def.fieldKey, label: def.label, value: formatted });
  }
  const pricingMode = item.pricingMode || 'fixed';
  const officialPrice = formatCatalogPrice(item);
  return {
    id: item.id,
    type: item.itemType === 'product' ? 'produto' : 'servico',
    name: item.name,
    category: item.category || '',
    sku: item.sku || '',
    pricingMode,
    officialPrice,
    unitLabel: item.unitLabel || '',
    summary: item.summary || '',
    description: item.description || '',
    tags: Array.isArray(item.tags) ? item.tags : [],
    aiNotes: item.aiNotes || '',
    attributes
  };
}

function buildItemRowPayload(payload = {}, fieldDefs = [], existing = null) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw catalogError('invalid_catalog_item', 'Payload inválido para item do catálogo.');
  }
  const itemType = payload.itemType ?? payload.item_type ?? existing?.itemType ?? 'service';
  if (!CATALOG_ITEM_TYPES.includes(itemType)) {
    throw catalogError('invalid_catalog_item', 'Tipo de item inválido. Use "product" ou "service".');
  }
  const name = payload.name !== undefined ? cleanSingleLine(payload.name, 140) : (existing?.name || '');
  if (!name) throw catalogError('invalid_catalog_item', 'Informe o nome do produto ou serviço.');

  const pricingMode = payload.pricingMode ?? payload.pricing_mode ?? existing?.pricingMode ?? 'fixed';
  if (!CATALOG_PRICING_MODES.includes(pricingMode)) {
    throw catalogError('invalid_catalog_item', 'Modelo de preço inválido.');
  }

  let priceCents = existing?.priceCents ?? null;
  if (pricingMode === 'on_request') {
    priceCents = null;
  } else if (payload.priceCents !== undefined || payload.price_cents !== undefined) {
    const rawCents = payload.priceCents !== undefined ? payload.priceCents : payload.price_cents;
    if (rawCents === null || rawCents === '') {
      priceCents = null;
    } else {
      const parsed = Math.trunc(Number(rawCents));
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > MAX_PRICE_CENTS) {
        throw catalogError('invalid_catalog_price', 'Informe um preço válido maior ou igual a zero.');
      }
      priceCents = parsed;
    }
  } else if (payload.price !== undefined) {
    priceCents = parsePriceCents(payload.price);
  }
  if (pricingMode !== 'on_request' && (priceCents === null || priceCents === undefined)) {
    throw catalogError('invalid_catalog_price', 'Informe o preço oficial ou altere o modelo de preço para "Sob consulta".');
  }

  const billingPeriod = payload.billingPeriod ?? payload.billing_period ?? existing?.billingPeriod ?? 'none';
  if (!CATALOG_BILLING_PERIODS.includes(billingPeriod)) {
    throw catalogError('invalid_catalog_item', 'Periodicidade de cobrança inválida.');
  }

  const rawCustom = payload.customFields ?? payload.custom_fields ?? existing?.customFields ?? {};
  const customFields = validateCustomFieldValues(rawCustom, fieldDefs, itemType);

  return {
    item_type: itemType,
    name,
    category: payload.category !== undefined ? cleanSingleLine(payload.category, 80) : (existing?.category || ''),
    sku: payload.sku !== undefined ? cleanSingleLine(payload.sku, 60) : (existing?.sku || ''),
    summary: payload.summary !== undefined ? cleanText(payload.summary, 300) : (existing?.summary || ''),
    description: payload.description !== undefined ? cleanText(payload.description, 4000) : (existing?.description || ''),
    pricing_mode: pricingMode,
    price_cents: priceCents,
    billing_period: pricingMode === 'on_request' ? 'none' : billingPeriod,
    unit_label: payload.unitLabel !== undefined || payload.unit_label !== undefined
      ? cleanSingleLine(payload.unitLabel ?? payload.unit_label, 60)
      : (existing?.unitLabel || ''),
    tags: payload.tags !== undefined ? normalizeTags(payload.tags) : (existing?.tags || []),
    ai_notes: payload.aiNotes !== undefined || payload.ai_notes !== undefined
      ? cleanText(payload.aiNotes ?? payload.ai_notes, 1500)
      : (existing?.aiNotes || ''),
    custom_fields: customFields,
    active: payload.active !== undefined ? Boolean(payload.active) : (existing ? existing.active : true),
    sort_order: payload.sortOrder !== undefined || payload.sort_order !== undefined
      ? Math.trunc(Number(payload.sortOrder ?? payload.sort_order) || 0)
      : (existing?.sortOrder ?? 0)
  };
}

export class CatalogStore {
  constructor({ client = null, logger = console, cacheTtlMs = 15000 } = {}) {
    this.client = client;
    this.logger = logger;
    this.cacheTtlMs = Math.max(1000, Number(cacheTtlMs) || 15000);
    this.fields = [];
    this.items = [];
    this.loadedAt = 0;
    this.remoteError = null;
    this._refreshPromise = null;
  }

  get enabled() {
    return Boolean(this.client?.enabled);
  }

  get persistence() {
    return this.enabled ? 'supabase' : 'unconfigured';
  }

  _requireDatabase() {
    if (!this.enabled) {
      throw catalogError(
        'catalog_persistence_unavailable',
        'O banco de dados Supabase não está configurado. Configure SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY para salvar no catálogo.',
        503
      );
    }
  }

  invalidateCache() {
    this.loadedAt = 0;
  }

  async load({ force = false } = {}) {
    if (!this.enabled) {
      this.fields = [];
      this.items = [];
      this.loadedAt = Date.now();
      this.remoteError = null;
      return { configured: false, fields: [], items: [] };
    }
    if (!force && this.loadedAt > 0 && (Date.now() - this.loadedAt) < this.cacheTtlMs) {
      return { configured: true, fields: this.fields, items: this.items };
    }
    if (this._refreshPromise && !force) return this._refreshPromise;
    this._refreshPromise = (async () => {
      try {
        const [fieldRows, itemRows] = await Promise.all([
          this.client.select('catalog_field_definitions', 'select=*&order=sort_order.asc,created_at.asc'),
          this.client.select('catalog_items', 'select=*&order=sort_order.asc,name.asc')
        ]);
        this.fields = Array.isArray(fieldRows) ? fieldRows.map(mapFieldRow) : [];
        this.items = Array.isArray(itemRows) ? itemRows.map(mapItemRow) : [];
        this.loadedAt = Date.now();
        this.remoteError = null;
        return { configured: true, fields: this.fields, items: this.items };
      } catch (err) {
        this.remoteError = err?.message || 'catalog_db_read_failed';
        this.logger?.warn?.('[catalog] Falha ao consultar catálogo no Supabase:', this.remoteError);
        throw catalogError('catalog_persistence_unavailable', 'Não foi possível acessar o catálogo no banco de dados.', 503);
      } finally {
        this._refreshPromise = null;
      }
    })();
    return this._refreshPromise;
  }

  async getSnapshot({ force = false, search = '', itemType = 'all', category = 'all', status = 'all' } = {}) {
    if (!this.enabled) {
      return {
        configured: false,
        persistence: 'unconfigured',
        items: [],
        fields: [],
        categories: [],
        stats: { total: 0, active: 0, inactive: 0, products: 0, services: 0, customFields: 0 }
      };
    }
    await this.load({ force });
    const allItems = this.items;
    const allFields = this.fields;
    const categories = [...new Set(allItems.map(i => i.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    const stats = {
      total: allItems.length,
      active: allItems.filter(i => i.active).length,
      inactive: allItems.filter(i => !i.active).length,
      products: allItems.filter(i => i.itemType === 'product').length,
      services: allItems.filter(i => i.itemType === 'service').length,
      customFields: allFields.length
    };
    const filtered = this._filterItems(allItems, { search, itemType, category, status });
    return {
      configured: true,
      persistence: 'supabase',
      items: filtered,
      fields: allFields,
      categories,
      stats
    };
  }

  _filterItems(items, { search = '', itemType = 'all', category = 'all', status = 'all' } = {}) {
    const q = normalize(String(search || '').trim());
    const typeFilter = String(itemType || 'all').toLowerCase();
    const catFilter = normalize(String(category || 'all').trim());
    const statusFilter = String(status || 'all').toLowerCase();

    return items.filter(item => {
      if (typeFilter === 'product' || typeFilter === 'produto') {
        if (item.itemType !== 'product') return false;
      } else if (typeFilter === 'service' || typeFilter === 'servico') {
        if (item.itemType !== 'service') return false;
      }
      if (statusFilter === 'active' || statusFilter === 'ativo') {
        if (!item.active) return false;
      } else if (statusFilter === 'inactive' || statusFilter === 'inativo') {
        if (item.active) return false;
      }
      if (catFilter && catFilter !== 'all' && catFilter !== 'todas') {
        if (normalize(item.category) !== catFilter) return false;
      }
      if (!q) return true;
      const haystack = normalize([
        item.name,
        item.category,
        item.sku,
        item.summary,
        item.description,
        item.formattedPrice,
        item.unitLabel,
        ...(item.tags || []),
        ...Object.values(item.customFields || {}).map(v => String(v ?? ''))
      ].join(' '));
      return haystack.includes(q);
    });
  }

  async createField(payload = {}) {
    this._requireDatabase();
    await this.load({ force: true });
    const row = validateFieldDefinitionPayload(payload, { isUpdate: false });
    if (this.fields.some(f => f.fieldKey === row.field_key)) {
      throw catalogError('duplicate_field_key', `Já existe um campo personalizado com a chave "${row.field_key}".`, 409);
    }
    const nowIso = new Date().toISOString();
    const record = {
      id: crypto.randomUUID(),
      ...row,
      created_at: nowIso,
      updated_at: nowIso
    };
    const inserted = await this.client.insert('catalog_field_definitions', record);
    this.invalidateCache();
    await this.load({ force: true });
    const created = Array.isArray(inserted) && inserted[0] ? mapFieldRow(inserted[0]) : this.fields.find(f => f.id === record.id) || mapFieldRow(record);
    return created;
  }

  async updateField(id, payload = {}) {
    this._requireDatabase();
    if (!UUID_RE.test(String(id || ''))) throw catalogError('invalid_catalog_field', 'ID do campo inválido.', 400);
    await this.load({ force: true });
    const existing = this.fields.find(f => f.id === id);
    if (!existing) throw catalogError('catalog_field_not_found', 'Campo personalizado não encontrado.', 404);
    const merged = {
      label: payload.label ?? existing.label,
      fieldKey: existing.fieldKey, // Mantém a chave estável para preservar dados dos itens existentes.
      fieldType: payload.fieldType ?? payload.field_type ?? existing.fieldType,
      appliesTo: payload.appliesTo ?? payload.applies_to ?? existing.appliesTo,
      options: payload.options !== undefined ? payload.options : existing.options,
      required: payload.required !== undefined ? payload.required : existing.required,
      visibleToAi: payload.visibleToAi !== undefined || payload.visible_to_ai !== undefined
        ? (payload.visibleToAi ?? payload.visible_to_ai)
        : existing.visibleToAi,
      placeholder: payload.placeholder !== undefined ? payload.placeholder : existing.placeholder,
      sortOrder: payload.sortOrder !== undefined || payload.sort_order !== undefined
        ? (payload.sortOrder ?? payload.sort_order)
        : existing.sortOrder
    };
    const patchBody = validateFieldDefinitionPayload(merged, { isUpdate: true });
    delete patchBody.field_key;
    patchBody.updated_at = new Date().toISOString();
    const updated = await this.client.patch('catalog_field_definitions', `id=eq.${encodeURIComponent(id)}`, patchBody);
    this.invalidateCache();
    await this.load({ force: true });
    return Array.isArray(updated) && updated[0] ? mapFieldRow(updated[0]) : this.fields.find(f => f.id === id) || mapFieldRow({ ...existing, ...patchBody });
  }

  async deleteField(id) {
    this._requireDatabase();
    if (!UUID_RE.test(String(id || ''))) throw catalogError('invalid_catalog_field', 'ID do campo inválido.', 400);
    await this.load({ force: true });
    const existing = this.fields.find(f => f.id === id);
    if (!existing) throw catalogError('catalog_field_not_found', 'Campo personalizado não encontrado.', 404);
    await this.client.request('catalog_field_definitions', {
      method: 'DELETE',
      query: `id=eq.${encodeURIComponent(id)}`,
      prefer: 'return=minimal'
    });
    this.invalidateCache();
    await this.load({ force: true });
    return { deleted: true, id, fieldKey: existing.fieldKey };
  }

  async createItem(payload = {}) {
    this._requireDatabase();
    await this.load({ force: true });
    const row = buildItemRowPayload(payload, this.fields, null);
    const nowIso = new Date().toISOString();
    const record = {
      id: crypto.randomUUID(),
      ...row,
      created_at: nowIso,
      updated_at: nowIso
    };
    const inserted = await this.client.insert('catalog_items', record);
    this.invalidateCache();
    await this.load({ force: true });
    return Array.isArray(inserted) && inserted[0] ? mapItemRow(inserted[0]) : this.items.find(i => i.id === record.id) || mapItemRow(record);
  }

  async updateItem(id, payload = {}) {
    this._requireDatabase();
    if (!UUID_RE.test(String(id || ''))) throw catalogError('invalid_catalog_item', 'ID do item inválido.', 400);
    await this.load({ force: true });
    const existing = this.items.find(i => i.id === id);
    if (!existing) throw catalogError('catalog_item_not_found', 'Item do catálogo não encontrado.', 404);
    const row = buildItemRowPayload(payload, this.fields, existing);
    row.updated_at = new Date().toISOString();
    const updated = await this.client.patch('catalog_items', `id=eq.${encodeURIComponent(id)}`, row);
    this.invalidateCache();
    await this.load({ force: true });
    return Array.isArray(updated) && updated[0] ? mapItemRow(updated[0]) : this.items.find(i => i.id === id) || mapItemRow({ ...existing, ...row });
  }

  async duplicateItem(id) {
    this._requireDatabase();
    if (!UUID_RE.test(String(id || ''))) throw catalogError('invalid_catalog_item', 'ID do item inválido.', 400);
    await this.load({ force: true });
    const existing = this.items.find(i => i.id === id);
    if (!existing) throw catalogError('catalog_item_not_found', 'Item do catálogo não encontrado.', 404);
    const copyName = `${existing.name} (cópia)`.slice(0, 140);
    return this.createItem({
      itemType: existing.itemType,
      name: copyName,
      category: existing.category,
      sku: existing.sku ? `${existing.sku}-COPIA`.slice(0, 60) : '',
      summary: existing.summary,
      description: existing.description,
      pricingMode: existing.pricingMode,
      priceCents: existing.priceCents,
      billingPeriod: existing.billingPeriod,
      unitLabel: existing.unitLabel,
      tags: existing.tags,
      aiNotes: existing.aiNotes,
      customFields: existing.customFields,
      active: false,
      sortOrder: existing.sortOrder + 1
    });
  }

  async deleteItem(id) {
    this._requireDatabase();
    if (!UUID_RE.test(String(id || ''))) throw catalogError('invalid_catalog_item', 'ID do item inválido.', 400);
    await this.load({ force: true });
    const existing = this.items.find(i => i.id === id);
    if (!existing) throw catalogError('catalog_item_not_found', 'Item do catálogo não encontrado.', 404);
    await this.client.request('catalog_items', {
      method: 'DELETE',
      query: `id=eq.${encodeURIComponent(id)}`,
      prefer: 'return=minimal'
    });
    this.invalidateCache();
    await this.load({ force: true });
    return { deleted: true, id };
  }

  async searchForAI({ query = '', itemType = 'todos', category = '', limit = 10 } = {}) {
    if (!this.enabled) {
      return { configured: false, totalActive: 0, categories: [], items: [] };
    }
    try {
      await this.load();
    } catch {
      return { configured: true, unavailable: true, totalActive: 0, categories: [], items: [] };
    }
    const activeItems = this.items.filter(item => item.active === true);
    const categories = [...new Set(activeItems.map(i => i.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    const normalizedType = normalize(String(itemType || 'todos'));
    const normalizedCat = normalize(String(category || '').trim());
    const normalizedQuery = normalize(String(query || '').trim());
    const queryTokens = normalizedQuery.split(/\s+/).filter(t => t.length >= 2);
    const safeLimit = Math.max(1, Math.min(20, Math.trunc(Number(limit) || 10)));

    const candidates = activeItems.filter(item => {
      if (normalizedType === 'produto' || normalizedType === 'product') {
        if (item.itemType !== 'product') return false;
      } else if (normalizedType === 'servico' || normalizedType === 'service') {
        if (item.itemType !== 'service') return false;
      }
      if (normalizedCat && normalizedCat !== 'todas' && normalizedCat !== 'all') {
        if (!normalize(item.category).includes(normalizedCat)) return false;
      }
      return true;
    });

    const formatted = candidates.map(item => ({
      raw: item,
      ai: formatItemForAI(item, this.fields)
    }));

    if (!normalizedQuery) {
      return {
        configured: true,
        totalActive: activeItems.length,
        categories,
        items: formatted.slice(0, safeLimit).map(entry => entry.ai)
      };
    }

    const scored = [];
    for (const entry of formatted) {
      const { ai } = entry;
      const nameNorm = normalize(ai.name);
      const catNorm = normalize(ai.category);
      const skuNorm = normalize(ai.sku);
      const tagsNorm = normalize(ai.tags.join(' '));
      const attrsNorm = normalize(ai.attributes.map(a => `${a.label} ${a.value}`).join(' '));
      const bodyNorm = normalize(`${ai.summary} ${ai.description} ${ai.aiNotes}`);
      const fullText = `${nameNorm} ${catNorm} ${skuNorm} ${tagsNorm} ${attrsNorm} ${bodyNorm}`;

      let score = 0;
      if (nameNorm === normalizedQuery) score += 120;
      else if (nameNorm.includes(normalizedQuery)) score += 70;
      if (skuNorm && skuNorm === normalizedQuery) score += 100;
      if (catNorm && catNorm.includes(normalizedQuery)) score += 45;
      if (tagsNorm.includes(normalizedQuery)) score += 40;
      if (attrsNorm.includes(normalizedQuery)) score += 30;
      if (bodyNorm.includes(normalizedQuery)) score += 20;

      let tokenHits = 0;
      for (const token of queryTokens) {
        if (nameNorm.includes(token)) { score += 18; tokenHits += 1; }
        else if (catNorm.includes(token) || tagsNorm.includes(token) || skuNorm.includes(token)) { score += 12; tokenHits += 1; }
        else if (attrsNorm.includes(token) || bodyNorm.includes(token)) { score += 6; tokenHits += 1; }
        else if (fullText.includes(token)) { score += 3; tokenHits += 1; }
      }
      if (queryTokens.length > 0 && tokenHits === queryTokens.length) score += 25;
      if (score > 0) scored.push({ ai, score });
    }

    scored.sort((a, b) => b.score - a.score || a.ai.name.localeCompare(b.ai.name, 'pt-BR'));
    return {
      configured: true,
      totalActive: activeItems.length,
      categories,
      items: scored.slice(0, safeLimit).map(entry => entry.ai)
    };
  }

  getPromptSnapshot({ maxItems = 25 } = {}) {
    if (!this.enabled || !this.items.length) return [];
    const safeMax = Math.max(1, Math.min(40, Math.trunc(Number(maxItems) || 25)));
    return this.items
      .filter(item => item.active === true)
      .slice(0, safeMax)
      .map(item => {
        const ai = formatItemForAI(item, this.fields);
        return {
          name: ai.name,
          type: ai.type,
          category: ai.category,
          officialPrice: ai.officialPrice,
          pricingMode: ai.pricingMode,
          unitLabel: ai.unitLabel,
          summary: ai.summary.slice(0, 180),
          attributes: ai.attributes.slice(0, 6)
        };
      });
  }

  getAllowedPriceStrings() {
    if (!this.enabled || !this.items.length) return [];
    const out = new Set();
    const defsByKey = new Map(this.fields.map(f => [f.fieldKey, f]));
    for (const item of this.items) {
      if (item.active !== true) continue;
      if (item.pricingMode !== 'on_request' && Number.isInteger(item.priceCents) && item.priceCents >= 0) {
        const formatted = formatBrlFromCents(item.priceCents);
        if (formatted) out.add(formatted);
      }
      for (const [key, val] of Object.entries(item.customFields || {})) {
        const def = defsByKey.get(key);
        if (!def || def.visibleToAi !== true || def.fieldType !== 'currency') continue;
        if (def.appliesTo !== 'all' && def.appliesTo !== item.itemType) continue;
        const num = Number(val);
        if (Number.isFinite(num) && num >= 0) {
          out.add(formatBrlFromCents(Math.round(num * 100)));
        }
      }
    }
    return [...out];
  }
}
