import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { avaliarJanelaDeAtendimento } from './business-hours.mjs';
import { filterReply } from './safety.mjs';

export const FINANCE_RECEIVABLE_CATEGORIES = Object.freeze([
  { id: 'venda', label: 'Venda / Projeto' },
  { id: 'mensalidade', label: 'Mensalidade / Assinatura' },
  { id: 'servico', label: 'Serviço / Consultoria' },
  { id: 'setup', label: 'Implantação / Setup' },
  { id: 'outros_recebiveis', label: 'Outros Recebimentos' }
]);

export const FINANCE_EXPENSE_CATEGORIES = Object.freeze([
  { id: 'marketing', label: 'Tráfego & Marketing' },
  { id: 'infraestrutura', label: 'Infraestrutura & Servidores' },
  { id: 'ferramentas', label: 'Softwares & Ferramentas' },
  { id: 'equipe', label: 'Equipe & Comissões' },
  { id: 'impostos', label: 'Taxas & Impostos' },
  { id: 'operacional', label: 'Despesa Operacional' }
]);

export const FINANCE_PAYMENT_METHODS = Object.freeze([
  { id: 'manual', label: 'Manual / Outro' },
  { id: 'pix_copy_paste', label: 'Pix Copia e Cola' },
  { id: 'pix_key', label: 'Chave Pix' },
  { id: 'checkout', label: 'Checkout InfinitePay' },
  { id: 'bank_transfer', label: 'Transferência / TED' },
  { id: 'credit_card', label: 'Cartão de Crédito' },
  { id: 'boleto', label: 'Boleto' },
  { id: 'cash', label: 'Dinheiro' }
]);

const VALID_TYPES = new Set(['receivable', 'expense']);
const VALID_STATUSES = new Set(['pending', 'paid', 'overdue', 'cancelled']);
const VALID_METHODS = new Set(FINANCE_PAYMENT_METHODS.map(m => m.id));
const VALID_RECURRING = new Set(['none', 'monthly', 'weekly', 'yearly']);
const VALID_DEFAULT_METHODS = new Set(['manual', 'pix_copy_paste', 'checkout']);

export const DEFAULT_FINANCE_SETTINGS = Object.freeze({
  autoChargeOnWon: true,
  defaultDueDays: 3,
  defaultPaymentMethod: 'manual',
  usdToBrlRate: 5.8,
  whatsappReminderEnabled: false,
  reminderDaysBefore: 2,
  reminderOnDueDate: true,
  reminderDaysOverdue: 3,
  reminderTemplate: ''
});

function getIsoDateInZone(dateObj = new Date(), timezone = 'America/Sao_Paulo') {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(dateObj);
  const y = parts.find(p => p.type === 'year')?.value || '2026';
  const m = parts.find(p => p.type === 'month')?.value || '01';
  const d = parts.find(p => p.type === 'day')?.value || '01';
  return `${y}-${m}-${d}`;
}

function addDaysToIsoDate(isoDate, days) {
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return getIsoDateInZone(new Date(Date.now() + Number(days || 0) * 86400000));
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + Number(days || 0)));
  return dt.toISOString().slice(0, 10);
}

function diffIsoDateDays(targetIsoDate, referenceIsoDate) {
  const t = Date.parse(`${String(targetIsoDate || '').slice(0, 10)}T00:00:00Z`);
  const r = Date.parse(`${String(referenceIsoDate || '').slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(t) || !Number.isFinite(r)) return null;
  return Math.round((t - r) / 86400000);
}

export function normalizeIsoDate(raw, fallbackIsoDate = null) {
  const str = String(raw || '').trim();
  const match = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) {
    const y = Number(match[1]);
    const mo = Number(match[2]);
    const da = Number(match[3]);
    if (y >= 2000 && y <= 2100 && mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
      return `${match[1]}-${match[2]}-${match[3]}`;
    }
  }
  return fallbackIsoDate || getIsoDateInZone(new Date());
}

export function parseMoneyToCents(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw >= 0 ? Math.round(raw * 100) : null;
  }
  const str = String(raw ?? '').trim().replace(/^R\$\s*/i, '').replace(/\s+/g, '');
  if (!str) return null;
  let normalized = str;
  if (str.includes(',') && str.includes('.')) {
    normalized = str.lastIndexOf(',') > str.lastIndexOf('.')
      ? str.replace(/\./g, '').replace(',', '.')
      : str.replace(/,/g, '');
  } else if (str.includes(',')) {
    normalized = str.replace(',', '.');
  }
  const n = Number(normalized);
  if (!Number.isFinite(n) || n < 0 || n > 100_000_000) return null;
  return Math.round(n * 100);
}

export function formatBrlFromCents(cents) {
  const val = Number(cents || 0) / 100;
  return `R$ ${val.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function sanitizeHttpUrl(raw = '') {
  const str = String(raw || '').trim();
  if (!str) return '';
  try {
    const u = new URL(str);
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString().slice(0, 2000);
    return '';
  } catch {
    return '';
  }
}

function sanitizePhoneDigits(raw = '') {
  const str = String(raw || '').trim();
  if (!str || str.toLowerCase().startsWith('sim:')) return '';
  const digits = str.replace(/@.*$/, '').replace(/\D/g, '');
  return digits.length >= 8 && digits.length <= 15 ? digits : '';
}

function maskPhoneForLog(raw = '') {
  const d = String(raw || '').replace(/\D/g, '');
  if (d.length < 4) return '****';
  return `***${d.slice(-4)}`;
}

function csvSafeCell(value = '') {
  const raw = String(value ?? '').replace(/\r?\n/g, ' ').trim();
  const guarded = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${guarded.replace(/"/g, '""')}"`;
}

export function normalizeFinanceSettings(input = {}) {
  const src = input && typeof input === 'object' ? input : {};
  const dueDaysRaw = Number(src.defaultDueDays ?? src.default_due_days);
  const usdRateRaw = Number(String(src.usdToBrlRate ?? src.usd_to_brl_rate ?? DEFAULT_FINANCE_SETTINGS.usdToBrlRate).replace(',', '.'));
  const daysBeforeRaw = Number(src.reminderDaysBefore ?? src.reminder_days_before);
  const daysOverdueRaw = Number(src.reminderDaysOverdue ?? src.reminder_days_overdue);
  const methodRaw = String(src.defaultPaymentMethod ?? src.default_payment_method ?? DEFAULT_FINANCE_SETTINGS.defaultPaymentMethod).trim().toLowerCase();

  return {
    autoChargeOnWon: src.autoChargeOnWon !== undefined
      ? Boolean(src.autoChargeOnWon)
      : (src.auto_charge_on_won !== undefined ? Boolean(src.auto_charge_on_won) : DEFAULT_FINANCE_SETTINGS.autoChargeOnWon),
    defaultDueDays: Number.isFinite(dueDaysRaw) ? Math.max(0, Math.min(90, Math.round(dueDaysRaw))) : DEFAULT_FINANCE_SETTINGS.defaultDueDays,
    defaultPaymentMethod: VALID_DEFAULT_METHODS.has(methodRaw) ? methodRaw : DEFAULT_FINANCE_SETTINGS.defaultPaymentMethod,
    usdToBrlRate: Number.isFinite(usdRateRaw) && usdRateRaw > 0 && usdRateRaw <= 100
      ? Math.round(usdRateRaw * 10000) / 10000
      : DEFAULT_FINANCE_SETTINGS.usdToBrlRate,
    whatsappReminderEnabled: src.whatsappReminderEnabled !== undefined
      ? Boolean(src.whatsappReminderEnabled)
      : (src.whatsapp_reminder_enabled !== undefined ? Boolean(src.whatsapp_reminder_enabled) : DEFAULT_FINANCE_SETTINGS.whatsappReminderEnabled),
    reminderDaysBefore: Number.isFinite(daysBeforeRaw) ? Math.max(0, Math.min(30, Math.round(daysBeforeRaw))) : DEFAULT_FINANCE_SETTINGS.reminderDaysBefore,
    reminderOnDueDate: src.reminderOnDueDate !== undefined
      ? Boolean(src.reminderOnDueDate)
      : (src.reminder_on_due_date !== undefined ? Boolean(src.reminder_on_due_date) : DEFAULT_FINANCE_SETTINGS.reminderOnDueDate),
    reminderDaysOverdue: Number.isFinite(daysOverdueRaw) ? Math.max(0, Math.min(60, Math.round(daysOverdueRaw))) : DEFAULT_FINANCE_SETTINGS.reminderDaysOverdue,
    reminderTemplate: String(src.reminderTemplate ?? src.reminder_template ?? '').trim().slice(0, 600),
    updatedAt: src.updatedAt || src.updated_at || new Date().toISOString()
  };
}

export function normalizeFinanceEntry(raw = {}, { now = Date.now(), timezone = 'America/Sao_Paulo' } = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const entryTypeRaw = String(r.entryType ?? r.entry_type ?? 'receivable').trim().toLowerCase();
  const entryType = VALID_TYPES.has(entryTypeRaw) ? entryTypeRaw : 'receivable';
  const statusRaw = String(r.status || 'pending').trim().toLowerCase();
  const status = VALID_STATUSES.has(statusRaw) ? statusRaw : 'pending';
  const methodRaw = String(r.paymentMethod ?? r.payment_method ?? 'manual').trim().toLowerCase();
  const paymentMethod = VALID_METHODS.has(methodRaw) ? methodRaw : 'manual';
  const recurringRaw = String(r.recurringMode ?? r.recurring_mode ?? 'none').trim().toLowerCase();
  const recurringMode = VALID_RECURRING.has(recurringRaw) ? recurringRaw : 'none';
  const amountCents = Math.max(0, Math.round(Number(r.amountCents ?? r.amount_cents ?? 0) || 0));
  const paidAmountCents = Math.max(0, Math.round(Number(r.paidAmountCents ?? r.paid_amount_cents ?? (status === 'paid' ? amountCents : 0)) || 0));
  const createdAt = r.createdAt || r.created_at || new Date(now).toISOString();
  const updatedAt = r.updatedAt || r.updated_at || createdAt;
  const dueDate = normalizeIsoDate(r.dueDate ?? r.due_date, getIsoDateInZone(new Date(now), timezone));
  const defaultCat = entryType === 'expense' ? 'operacional' : 'venda';

  return {
    id: String(r.id || `fin_${crypto.randomUUID().slice(0, 12)}`).trim(),
    entryType,
    title: String(r.title || (entryType === 'expense' ? 'Despesa operacional' : 'Cobrança')).trim().slice(0, 160),
    category: String(r.category || defaultCat).trim().toLowerCase().slice(0, 60) || defaultCat,
    amountCents,
    paidAmountCents,
    status,
    dueDate,
    paidAt: r.paidAt ?? r.paid_at ?? (status === 'paid' ? updatedAt : null),
    phone: sanitizePhoneDigits(r.phone || ''),
    clientName: String(r.clientName ?? r.client_name ?? '').trim().slice(0, 140),
    crmDealKey: r.crmDealKey || r.crm_deal_key ? String(r.crmDealKey || r.crm_deal_key).trim().slice(0, 160) : null,
    orderNsu: r.orderNsu || r.order_nsu ? String(r.orderNsu || r.order_nsu).trim().slice(0, 120) : null,
    paymentMethod,
    paymentUrl: sanitizeHttpUrl(r.paymentUrl ?? r.payment_url ?? ''),
    checkoutUrl: sanitizeHttpUrl(r.checkoutUrl ?? r.checkout_url ?? ''),
    pixPayload: String(r.pixPayload ?? r.pix_payload ?? '').trim().slice(0, 1200),
    recurringMode,
    source: String(r.source || 'manual').trim().slice(0, 60),
    notes: String(r.notes || '').trim().slice(0, 1200),
    remindersSent: r.remindersSent && typeof r.remindersSent === 'object' && !Array.isArray(r.remindersSent)
      ? { ...r.remindersSent }
      : (r.reminders_sent && typeof r.reminders_sent === 'object' && !Array.isArray(r.reminders_sent) ? { ...r.reminders_sent } : {}),
    metadata: r.metadata && typeof r.metadata === 'object' && !Array.isArray(r.metadata) ? { ...r.metadata } : {},
    createdAt,
    updatedAt
  };
}

function entryToDbRow(e) {
  return {
    id: e.id,
    entry_type: e.entryType,
    title: e.title,
    category: e.category,
    amount_cents: e.amountCents,
    paid_amount_cents: e.paidAmountCents,
    status: e.status,
    due_date: e.dueDate,
    paid_at: e.paidAt || null,
    phone: e.phone || '',
    client_name: e.clientName || '',
    crm_deal_key: e.crmDealKey || null,
    order_nsu: e.orderNsu || null,
    payment_method: e.paymentMethod,
    payment_url: e.paymentUrl || '',
    checkout_url: e.checkoutUrl || '',
    pix_payload: e.pixPayload || '',
    recurring_mode: e.recurringMode || 'none',
    source: e.source || 'manual',
    notes: e.notes || '',
    reminders_sent: e.remindersSent || {},
    metadata: e.metadata || {},
    created_at: e.createdAt,
    updated_at: e.updatedAt
  };
}

function settingsToDbRow(s) {
  return {
    id: 'default',
    auto_charge_on_won: Boolean(s.autoChargeOnWon),
    default_due_days: Number(s.defaultDueDays ?? 3),
    default_payment_method: s.defaultPaymentMethod || 'manual',
    usd_to_brl_rate: Number(s.usdToBrlRate ?? 5.8),
    whatsapp_reminder_enabled: Boolean(s.whatsappReminderEnabled),
    reminder_days_before: Number(s.reminderDaysBefore ?? 2),
    reminder_on_due_date: Boolean(s.reminderOnDueDate),
    reminder_days_overdue: Number(s.reminderDaysOverdue ?? 3),
    reminder_template: s.reminderTemplate || '',
    updated_at: s.updatedAt || new Date().toISOString()
  };
}

function isMissingTableError(err) {
  const msg = String(err?.message || err || '').toLowerCase();
  return msg.includes('42p01') || msg.includes('pgrst205') || msg.includes('could not find the table') || msg.includes('does not exist');
}

export function effectiveEntryStatus(entry, todayIsoDate) {
  if (!entry) return 'pending';
  if (entry.status === 'paid' || entry.status === 'cancelled') return entry.status;
  if (entry.dueDate && todayIsoDate && entry.dueDate < todayIsoDate) return 'overdue';
  return 'pending';
}

export class FinanceStore {
  constructor(filePath = './data/finance.json', { client = null, paymentOrderStore = null, logger = console, now = () => Date.now(), timezone = 'America/Sao_Paulo' } = {}) {
    this.filePath = filePath;
    this.client = client;
    this.paymentOrderStore = paymentOrderStore;
    this.logger = logger;
    this.now = now;
    this.timezone = timezone;
    this.entries = [];
    this.settings = normalizeFinanceSettings(DEFAULT_FINANCE_SETTINGS);
    this.loaded = false;
    this.persistenceMode = 'local'; // 'supabase_tables' | 'runtime_projection' | 'local'
    this._tablesAvailable = null;
    this._writing = null;
  }

  _todayIso(tz = this.timezone) {
    return getIsoDateInZone(new Date(this.now()), tz);
  }

  _withEffectiveStatus(entry, todayIso = this._todayIso()) {
    return {
      ...entry,
      effectiveStatus: effectiveEntryStatus(entry, todayIso)
    };
  }

  async _persistLocal() {
    const payload = {
      version: 1,
      settings: this.settings,
      entries: this.entries.slice(-5000)
    };
    const writeTask = async () => {
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
      try {
        await fs.writeFile(tmp, JSON.stringify(payload, null, 2), 'utf8');
        await fs.rename(tmp, this.filePath);
      } catch (err) {
        await fs.rm(tmp, { force: true }).catch(() => {});
        throw err;
      }
    };
    this._writing = (this._writing || Promise.resolve()).catch(() => {}).then(writeTask);
    await this._writing;
  }

  async _saveProjectionFallback() {
    if (!this.client?.enabled) return;
    try {
      await this.client.upsert(
        'runtime_projections',
        [{
          key: 'finance_state',
          payload: {
            settings: this.settings,
            entries: this.entries.slice(-1500)
          },
          updated_at: new Date(this.now()).toISOString()
        }],
        'key',
        { returnRepresentation: false }
      );
      if (this.persistenceMode !== 'supabase_tables') this.persistenceMode = 'runtime_projection';
    } catch (err) {
      this.logger.warn?.(`[finance] falha ao espelhar projeção no Supabase: ${err?.message || err}`);
    }
  }

  async _upsertEntryRemote(entry) {
    if (!this.client?.enabled) return;
    if (this._tablesAvailable === false) {
      await this._saveProjectionFallback();
      return;
    }
    try {
      await this.client.upsert('finance_entries', [entryToDbRow(entry)], 'id', { returnRepresentation: false });
      this._tablesAvailable = true;
      this.persistenceMode = 'supabase_tables';
    } catch (err) {
      if (isMissingTableError(err)) {
        this._tablesAvailable = false;
        this.logger.warn?.('[finance] tabela finance_entries ainda não aplicada; usando projeção Supabase + local até rodar migration.');
        await this._saveProjectionFallback();
      } else {
        this.logger.warn?.(`[finance] erro ao persistir lançamento no Supabase: ${err?.message || err}`);
      }
    }
  }

  async _deleteEntryRemote(id) {
    if (!this.client?.enabled) return;
    if (this._tablesAvailable === false) {
      await this._saveProjectionFallback();
      return;
    }
    try {
      await this.client.delete('finance_entries', `id=eq.${encodeURIComponent(id)}`);
      this._tablesAvailable = true;
      this.persistenceMode = 'supabase_tables';
    } catch (err) {
      if (isMissingTableError(err)) {
        this._tablesAvailable = false;
        await this._saveProjectionFallback();
      } else {
        this.logger.warn?.(`[finance] erro ao remover lançamento no Supabase: ${err?.message || err}`);
      }
    }
  }

  async _upsertSettingsRemote(settings) {
    if (!this.client?.enabled) return;
    if (this._tablesAvailable === false) {
      await this._saveProjectionFallback();
      return;
    }
    try {
      await this.client.upsert('finance_settings', [settingsToDbRow(settings)], 'id', { returnRepresentation: false });
      this._tablesAvailable = true;
      this.persistenceMode = 'supabase_tables';
    } catch (err) {
      if (isMissingTableError(err)) {
        this._tablesAvailable = false;
        await this._saveProjectionFallback();
      } else {
        this.logger.warn?.(`[finance] erro ao salvar configurações financeiras no Supabase: ${err?.message || err}`);
      }
    }
  }

  _mergeEntries(remoteList) {
    const byId = new Map();
    for (const item of this.entries) {
      if (item?.id) byId.set(item.id, item);
    }
    for (const raw of Array.isArray(remoteList) ? remoteList : []) {
      const normalized = normalizeFinanceEntry(raw, { now: this.now(), timezone: this.timezone });
      const local = byId.get(normalized.id);
      const localTs = Date.parse(local?.updatedAt || local?.createdAt || 0) || 0;
      const remoteTs = Date.parse(normalized.updatedAt || normalized.createdAt || 0) || 0;
      if (!local || remoteTs >= localTs) {
        byId.set(normalized.id, normalized);
      }
    }
    this.entries = Array.from(byId.values());
  }

  async load() {
    // 1. Leitura local (cache imediato / modo offline)
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        if (Array.isArray(parsed.entries)) {
          this.entries = parsed.entries.map(e => normalizeFinanceEntry(e, { now: this.now(), timezone: this.timezone }));
        }
        if (parsed.settings && typeof parsed.settings === 'object') {
          this.settings = normalizeFinanceSettings(parsed.settings);
        }
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        this.logger.warn?.(`[finance] falha ao ler arquivo local: ${err?.message || err}`);
      }
    }

    // 2. Leitura durável do Supabase (tabelas relacionais -> fallback projeção)
    if (this.client?.enabled) {
      try {
        const [entryRows, settingRows] = await Promise.all([
          this.client.select('finance_entries', 'select=*&order=due_date.desc,created_at.desc&limit=2000'),
          this.client.select('finance_settings', 'select=*&id=eq.default&limit=1')
        ]);
        this._tablesAvailable = true;
        this.persistenceMode = 'supabase_tables';
        if (Array.isArray(entryRows) && entryRows.length) {
          this._mergeEntries(entryRows);
        }
        if (settingRows?.[0]) {
          this.settings = normalizeFinanceSettings(settingRows[0]);
        }
      } catch (err) {
        if (isMissingTableError(err)) {
          this._tablesAvailable = false;
          try {
            const projRows = await this.client.select('runtime_projections', 'select=payload,updated_at&key=eq.finance_state&limit=1');
            const payload = projRows?.[0]?.payload;
            if (payload && typeof payload === 'object') {
              if (Array.isArray(payload.entries)) this._mergeEntries(payload.entries);
              if (payload.settings) this.settings = normalizeFinanceSettings(payload.settings);
            }
            this.persistenceMode = 'runtime_projection';
          } catch (projErr) {
            this.logger.warn?.(`[finance] fallback de projeção indisponível no load: ${projErr?.message || projErr}`);
          }
        } else {
          this.logger.warn?.(`[finance] Supabase indisponível no load: ${err?.message || err}`);
        }
      }
    }

    // 3. Sincroniza pedidos Pix/InfinitePay já existentes no banco ou arquivo local
    await this.syncExistingPaymentOrders().catch(err => {
      this.logger.warn?.(`[finance] aviso ao sincronizar pedidos de pagamento: ${err?.message || err}`);
    });

    this.loaded = true;
    return this.entries;
  }

  async syncExistingPaymentOrders() {
    let orders = [];
    if (this.client?.enabled) {
      try {
        const rows = await this.client.select('payment_orders', 'select=*&order=created_at.desc&limit=500');
        if (Array.isArray(rows)) {
          orders = rows.map(r => ({
            orderNsu: r.order_nsu,
            status: r.status,
            phone: r.phone,
            clientName: r.client_name,
            paymentMethod: r.payment_method,
            amountCents: r.amount_cents,
            paidAmountCents: r.paid_amount_cents,
            description: r.description,
            checkoutUrl: r.checkout_url,
            paymentUrl: r.payment_url,
            slug: r.slug,
            transactionNsu: r.transaction_nsu,
            captureMethod: r.capture_method,
            createdAt: r.created_at,
            paidAt: r.paid_at
          }));
        }
      } catch {
        // tabela payment_orders pode não existir em ambiente de teste/dev
      }
    }
    if (!orders.length && this.paymentOrderStore) {
      if (typeof this.paymentOrderStore._ensureLoaded === 'function') this.paymentOrderStore._ensureLoaded();
      if (this.paymentOrderStore.orders instanceof Map) {
        orders = [...this.paymentOrderStore.orders.values()];
      }
    }
    let changed = false;
    for (const order of orders) {
      const synced = await this.syncPaymentOrder(order, { persistRemote: false });
      if (synced?._changed) changed = true;
    }
    if (changed) {
      await this._persistLocal().catch(() => {});
    }
  }

  getSettings() {
    return { ...this.settings };
  }

  async updateSettings(patch = {}) {
    const merged = normalizeFinanceSettings({
      ...this.settings,
      ...(patch && typeof patch === 'object' ? patch : {}),
      updatedAt: new Date(this.now()).toISOString()
    });
    this.settings = merged;
    await this._persistLocal();
    await this._upsertSettingsRemote(merged);
    return this.getSettings();
  }

  getById(id) {
    const found = this.entries.find(e => e.id === id) || null;
    return found ? this._withEffectiveStatus(found) : null;
  }

  findByOrderNsu(orderNsu) {
    const key = String(orderNsu || '').trim();
    if (!key) return null;
    const found = this.entries.find(e => e.orderNsu === key) || null;
    return found ? this._withEffectiveStatus(found) : null;
  }

  findByCrmDealKey(crmDealKey) {
    const key = String(crmDealKey || '').trim();
    if (!key) return null;
    const found = this.entries.find(e => e.crmDealKey === key) || null;
    return found ? this._withEffectiveStatus(found) : null;
  }

  list({
    entryType = 'all',
    status = 'all',
    month = '',
    category = 'all',
    paymentMethod = 'all',
    phone = '',
    q = '',
    timezone = this.timezone
  } = {}) {
    const todayIso = this._todayIso(timezone);
    const phoneDigits = sanitizePhoneDigits(phone);
    const search = String(q || '').trim().toLowerCase();
    const monthFilter = /^\d{4}-\d{2}$/.test(String(month || '').trim()) ? String(month).trim() : '';

    return this.entries
      .map(e => this._withEffectiveStatus(e, todayIso))
      .filter(e => {
        if (entryType !== 'all' && e.entryType !== entryType) return false;
        if (status !== 'all') {
          if (status === 'open') {
            if (!['pending', 'overdue'].includes(e.effectiveStatus)) return false;
          } else if (e.effectiveStatus !== status) {
            return false;
          }
        }
        if (monthFilter) {
          const refDate = e.status === 'paid' && e.paidAt
            ? getIsoDateInZone(new Date(e.paidAt), timezone)
            : e.dueDate;
          if (!String(refDate || '').startsWith(monthFilter) && !String(e.dueDate || '').startsWith(monthFilter)) {
            return false;
          }
        }
        if (category !== 'all' && e.category !== category) return false;
        if (paymentMethod !== 'all' && e.paymentMethod !== paymentMethod) return false;
        if (phoneDigits && e.phone !== phoneDigits) return false;
        if (search) {
          const hay = `${e.title} ${e.clientName} ${e.phone} ${e.category} ${e.orderNsu || ''} ${e.notes}`.toLowerCase();
          if (!hay.includes(search)) return false;
        }
        return true;
      })
      .sort((a, b) => String(b.dueDate || '').localeCompare(String(a.dueDate || '')) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  }

  async create(input = {}) {
    const nowIso = new Date(this.now()).toISOString();
    const entryType = input.entryType === 'expense' ? 'expense' : 'receivable';
    const amountCents = input.amountCents !== undefined
      ? Math.round(Number(input.amountCents))
      : parseMoneyToCents(input.amount ?? input.valor);
    if (!Number.isFinite(amountCents) || amountCents < 1) {
      throw new Error('Informe um valor maior que zero.');
    }
    const title = String(input.title || input.description || '').trim();
    if (!title) {
      throw new Error('Informe o título ou descrição do lançamento.');
    }
    const defaultDue = addDaysToIsoDate(this._todayIso(), entryType === 'receivable' ? this.settings.defaultDueDays : 0);
    const entry = normalizeFinanceEntry({
      ...input,
      id: input.id || `fin_${crypto.randomUUID().slice(0, 12)}`,
      entryType,
      title,
      amountCents,
      dueDate: normalizeIsoDate(input.dueDate, defaultDue),
      createdAt: nowIso,
      updatedAt: nowIso
    }, { now: this.now(), timezone: this.timezone });

    if (entry.crmDealKey) {
      const existingDeal = this.entries.find(e => e.crmDealKey === entry.crmDealKey);
      if (existingDeal) return this._withEffectiveStatus(existingDeal);
    }
    if (entry.orderNsu) {
      const existingOrder = this.entries.find(e => e.orderNsu === entry.orderNsu);
      if (existingOrder) return this._withEffectiveStatus(existingOrder);
    }

    this.entries.push(entry);
    await this._persistLocal();
    await this._upsertEntryRemote(entry);
    return this._withEffectiveStatus(entry);
  }

  async update(id, patch = {}) {
    const idx = this.entries.findIndex(e => e.id === id);
    if (idx < 0) return null;
    const current = this.entries[idx];
    const nextAmountCents = patch.amountCents !== undefined
      ? Math.round(Number(patch.amountCents))
      : (patch.amount !== undefined || patch.valor !== undefined ? parseMoneyToCents(patch.amount ?? patch.valor) : current.amountCents);
    if (!Number.isFinite(nextAmountCents) || nextAmountCents < 1) {
      throw new Error('Informe um valor válido maior que zero.');
    }

    const updated = normalizeFinanceEntry({
      ...current,
      ...patch,
      id: current.id,
      entryType: current.entryType,
      amountCents: nextAmountCents,
      createdAt: current.createdAt,
      updatedAt: new Date(this.now()).toISOString()
    }, { now: this.now(), timezone: this.timezone });

    if (updated.status === 'paid' && !updated.paidAt) {
      updated.paidAt = updated.updatedAt;
      if (!updated.paidAmountCents) updated.paidAmountCents = updated.amountCents;
    }
    if (updated.status === 'pending' || updated.status === 'overdue') {
      updated.paidAt = null;
      updated.paidAmountCents = 0;
    }

    this.entries[idx] = updated;
    await this._persistLocal();
    await this._upsertEntryRemote(updated);
    return this._withEffectiveStatus(updated);
  }

  async delete(id) {
    const idx = this.entries.findIndex(e => e.id === id);
    if (idx < 0) return null;
    const [removed] = this.entries.splice(idx, 1);
    await this._persistLocal();
    await this._deleteEntryRemote(id);
    return removed;
  }

  async markPaid(id, details = {}) {
    const idx = this.entries.findIndex(e => e.id === id);
    if (idx < 0) return null;
    const current = this.entries[idx];
    const nowIso = details.paidAt || new Date(this.now()).toISOString();
    const paidAmountCents = Number(details.paidAmountCents || 0) > 0
      ? Math.round(Number(details.paidAmountCents))
      : current.amountCents;
    const updated = normalizeFinanceEntry({
      ...current,
      status: 'paid',
      paidAmountCents,
      paidAt: nowIso,
      paymentMethod: details.paymentMethod || current.paymentMethod,
      metadata: {
        ...(current.metadata || {}),
        ...(details.captureMethod ? { captureMethod: String(details.captureMethod) } : {}),
        ...(details.transactionNsu ? { transactionNsu: String(details.transactionNsu) } : {}),
        ...(details.settledBy ? { settledBy: String(details.settledBy) } : {})
      },
      updatedAt: new Date(this.now()).toISOString()
    }, { now: this.now(), timezone: this.timezone });

    this.entries[idx] = updated;
    await this._persistLocal();
    await this._upsertEntryRemote(updated);
    return this._withEffectiveStatus(updated);
  }

  async markPaidByOrderNsu(orderNsu, details = {}) {
    const key = String(orderNsu || '').trim();
    if (!key) return null;
    const existing = this.entries.find(e => e.orderNsu === key);
    if (existing) {
      return await this.markPaid(existing.id, details);
    }
    return null;
  }

  async syncPaymentOrder(order, { persistRemote = true } = {}) {
    if (!order?.orderNsu) return null;
    const nsu = String(order.orderNsu).trim();
    const existingIdx = this.entries.findIndex(e => e.orderNsu === nsu);
    const mappedStatus = order.status === 'paid'
      ? 'paid'
      : (order.status === 'cancelled' || order.status === 'failed' ? 'cancelled' : 'pending');

    if (existingIdx >= 0) {
      const current = this.entries[existingIdx];
      const nextStatus = current.status === 'paid' ? 'paid' : mappedStatus;
      const changed = (
        current.status !== nextStatus
        || (order.paidAt && current.paidAt !== order.paidAt)
        || (order.checkoutUrl && current.checkoutUrl !== order.checkoutUrl)
        || (order.paymentUrl && current.paymentUrl !== order.paymentUrl)
      );
      if (!changed) return { ...this._withEffectiveStatus(current), _changed: false };
      const updated = normalizeFinanceEntry({
        ...current,
        status: nextStatus,
        paidAt: order.paidAt || current.paidAt,
        paidAmountCents: Number(order.paidAmountCents || 0) > 0 ? Number(order.paidAmountCents) : (nextStatus === 'paid' ? current.amountCents : current.paidAmountCents),
        checkoutUrl: order.checkoutUrl || current.checkoutUrl,
        paymentUrl: order.paymentUrl || current.paymentUrl,
        metadata: {
          ...(current.metadata || {}),
          ...(order.captureMethod ? { captureMethod: order.captureMethod } : {}),
          ...(order.slug ? { slug: order.slug } : {}),
          ...(order.transactionNsu ? { transactionNsu: order.transactionNsu } : {})
        },
        updatedAt: new Date(this.now()).toISOString()
      }, { now: this.now(), timezone: this.timezone });
      this.entries[existingIdx] = updated;
      if (persistRemote) {
        await this._persistLocal();
        await this._upsertEntryRemote(updated);
      }
      return { ...this._withEffectiveStatus(updated), _changed: true };
    }

    const amountCents = Math.max(0, Math.round(Number(order.amountCents || 0)));
    if (amountCents < 1) return null;
    const createdDate = order.createdAt ? getIsoDateInZone(new Date(order.createdAt), this.timezone) : this._todayIso();
    const dueDate = addDaysToIsoDate(createdDate, this.settings.defaultDueDays);
    const created = normalizeFinanceEntry({
      id: `fin_ord_${nsu.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 36)}`,
      entryType: 'receivable',
      title: String(order.description || `Cobrança ${nsu}`).trim().slice(0, 160),
      category: 'venda',
      amountCents,
      paidAmountCents: mappedStatus === 'paid' ? (Number(order.paidAmountCents || 0) || amountCents) : 0,
      status: mappedStatus,
      dueDate,
      paidAt: order.paidAt || null,
      phone: order.phone || '',
      clientName: order.clientName || '',
      orderNsu: nsu,
      paymentMethod: order.paymentMethod || 'checkout',
      paymentUrl: order.paymentUrl || '',
      checkoutUrl: order.checkoutUrl || '',
      pixPayload: order.pixPayload || '',
      source: order.paymentMethod === 'checkout' ? 'infinitepay' : 'pix',
      metadata: {
        ...(order.slug ? { slug: order.slug } : {}),
        ...(order.handle ? { handle: order.handle } : {}),
        ...(order.transactionNsu ? { transactionNsu: order.transactionNsu } : {}),
        ...(order.captureMethod ? { captureMethod: order.captureMethod } : {})
      },
      createdAt: order.createdAt || new Date(this.now()).toISOString(),
      updatedAt: order.paidAt || order.createdAt || new Date(this.now()).toISOString()
    }, { now: this.now(), timezone: this.timezone });

    this.entries.push(created);
    if (persistRemote) {
      await this._persistLocal();
      await this._upsertEntryRemote(created);
    }
    return { ...this._withEffectiveStatus(created), _changed: true };
  }

  async ensureReceivableForWonDeal({ phone, clientName = '', dealValue = 0, notes = '' } = {}) {
    if (!this.settings.autoChargeOnWon) return { created: false, reason: 'auto_charge_disabled' };
    const cleanPhone = sanitizePhoneDigits(phone);
    const amountCents = parseMoneyToCents(dealValue);
    if (!cleanPhone || !amountCents || amountCents < 1) {
      return { created: false, reason: 'missing_phone_or_value' };
    }
    const monthKey = this._todayIso().slice(0, 7);
    const crmDealKey = `crm:${cleanPhone}:${monthKey}:${amountCents}`;
    const existing = this.findByCrmDealKey(crmDealKey);
    if (existing) {
      return { created: false, duplicate: true, entry: existing };
    }
    const labelName = String(clientName || '').trim() || `+${cleanPhone}`;
    const dueDate = addDaysToIsoDate(this._todayIso(), this.settings.defaultDueDays);
    const entry = await this.create({
      entryType: 'receivable',
      title: `Venda fechada · ${labelName}`,
      category: 'venda',
      amountCents,
      dueDate,
      phone: cleanPhone,
      clientName: String(clientName || '').trim(),
      crmDealKey,
      paymentMethod: this.settings.defaultPaymentMethod || 'manual',
      source: 'crm_won',
      notes: String(notes || 'Gerado automaticamente ao mover lead para Fechado no CRM.').trim().slice(0, 500)
    });
    return { created: true, entry };
  }

  computeSummary({ month = '', aiCostUsd = 0, aiByProviderModel = [], timezone = this.timezone } = {}) {
    const todayIso = this._todayIso(timezone);
    const targetMonth = /^\d{4}-\d{2}$/.test(String(month || '').trim()) ? String(month).trim() : todayIso.slice(0, 7);
    const usdToBrl = Number(this.settings.usdToBrlRate || DEFAULT_FINANCE_SETTINGS.usdToBrlRate);
    const aiCostUsdClean = Number.isFinite(Number(aiCostUsd)) && Number(aiCostUsd) > 0 ? Number(aiCostUsd) : 0;
    const aiCostBrlCents = Math.round(aiCostUsdClean * usdToBrl * 100);

    let receivedCents = 0;
    let receivedCount = 0;
    let pendingCents = 0;
    let pendingCount = 0;
    let overdueCents = 0;
    let overdueCount = 0;
    let expensesPaidCents = 0;
    let expensesPendingCents = 0;
    let expensesCount = 0;
    let totalOverdueAllCents = 0;
    let totalOverdueAllCount = 0;

    const categoryTotals = { receivable: {}, expense: {} };
    const monthBuckets = new Map();
    const [baseYear, baseMonth] = targetMonth.split('-').map(Number);
    for (let offset = 5; offset >= 0; offset -= 1) {
      const dt = new Date(Date.UTC(baseYear, (baseMonth - 1) - offset, 1));
      const key = dt.toISOString().slice(0, 7);
      const label = dt.toLocaleDateString('pt-BR', { month: 'short', year: '2-digit', timeZone: 'UTC' }).replace('.', '');
      monthBuckets.set(key, { month: key, label, receivedCents: 0, pendingCents: 0, expenseCents: 0 });
    }

    const upcoming = [];

    for (const raw of this.entries) {
      const e = this._withEffectiveStatus(raw, todayIso);
      const paidMonth = e.paidAt ? getIsoDateInZone(new Date(e.paidAt), timezone).slice(0, 7) : '';
      const dueMonth = String(e.dueDate || '').slice(0, 7);
      const effectiveMonth = e.effectiveStatus === 'paid' && paidMonth ? paidMonth : dueMonth;

      if (e.entryType === 'receivable' && e.effectiveStatus === 'overdue') {
        totalOverdueAllCents += e.amountCents;
        totalOverdueAllCount += 1;
      }

      if (e.entryType === 'receivable' && ['pending', 'overdue'].includes(e.effectiveStatus)) {
        const diff = diffIsoDateDays(e.dueDate, todayIso);
        if (diff !== null && diff <= 14) {
          upcoming.push({ ...e, daysDiff: diff });
        }
      }

      if (monthBuckets.has(effectiveMonth) && e.effectiveStatus !== 'cancelled') {
        const bucket = monthBuckets.get(effectiveMonth);
        if (e.entryType === 'receivable') {
          if (e.effectiveStatus === 'paid') bucket.receivedCents += (e.paidAmountCents || e.amountCents);
          else bucket.pendingCents += e.amountCents;
        } else {
          bucket.expenseCents += (e.effectiveStatus === 'paid' ? (e.paidAmountCents || e.amountCents) : e.amountCents);
        }
      }

      if (effectiveMonth !== targetMonth && dueMonth !== targetMonth) continue;
      if (e.effectiveStatus === 'cancelled') continue;

      if (e.entryType === 'receivable') {
        if (e.effectiveStatus === 'paid' && effectiveMonth === targetMonth) {
          const val = e.paidAmountCents || e.amountCents;
          receivedCents += val;
          receivedCount += 1;
          categoryTotals.receivable[e.category] = (categoryTotals.receivable[e.category] || 0) + val;
        } else if (e.effectiveStatus === 'overdue' && dueMonth === targetMonth) {
          overdueCents += e.amountCents;
          overdueCount += 1;
        } else if (e.effectiveStatus === 'pending' && dueMonth === targetMonth) {
          pendingCents += e.amountCents;
          pendingCount += 1;
        }
      } else if (effectiveMonth === targetMonth || dueMonth === targetMonth) {
        const val = e.effectiveStatus === 'paid' ? (e.paidAmountCents || e.amountCents) : e.amountCents;
        expensesCount += 1;
        if (e.effectiveStatus === 'paid') expensesPaidCents += val;
        else expensesPendingCents += val;
        categoryTotals.expense[e.category] = (categoryTotals.expense[e.category] || 0) + val;
      }
    }

    const totalExpensesCents = expensesPaidCents + expensesPendingCents;
    const isCurrentMonth = targetMonth === todayIso.slice(0, 7);
    const periodAiCostCents = isCurrentMonth ? aiCostBrlCents : 0;
    const totalOutflowCents = totalExpensesCents + periodAiCostCents;
    const netBalanceCents = receivedCents - totalOutflowCents;
    const projectedBalanceCents = (receivedCents + pendingCents) - totalOutflowCents;
    const marginPct = receivedCents > 0 ? Math.round((netBalanceCents / receivedCents) * 1000) / 10 : 0;
    const aiRoiMultiple = periodAiCostCents > 0
      ? Math.round((receivedCents / periodAiCostCents) * 10) / 10
      : null;

    upcoming.sort((a, b) => (a.daysDiff ?? 999) - (b.daysDiff ?? 999));

    const aiModelsBreakdown = (Array.isArray(aiByProviderModel) ? aiByProviderModel : [])
      .map(row => {
        const usd = Number(row.estimatedCostUsd ?? row.costUsd ?? 0) || 0;
        return {
          provider: String(row.provider || 'unknown'),
          model: String(row.model || 'unknown'),
          calls: Number(row.calls || 0),
          costUsd: Math.round(usd * 10000) / 10000,
          costBrlCents: Math.round(usd * usdToBrl * 100)
        };
      })
      .filter(r => r.calls > 0 || r.costUsd > 0)
      .sort((a, b) => b.costUsd - a.costUsd)
      .slice(0, 6);

    return {
      month: targetMonth,
      todayIso,
      isCurrentMonth,
      usdToBrlRate: usdToBrl,
      receivedCents,
      receivedCount,
      pendingCents,
      pendingCount,
      overdueCents,
      overdueCount,
      totalOverdueAllCents,
      totalOverdueAllCount,
      expensesPaidCents,
      expensesPendingCents,
      expensesTotalCents: totalExpensesCents,
      expensesCount,
      aiCostUsd: Math.round(aiCostUsdClean * 10000) / 10000,
      aiCostBrlCents: periodAiCostCents,
      totalOutflowCents,
      netBalanceCents,
      projectedBalanceCents,
      marginPct,
      aiRoiMultiple,
      monthlySeries: Array.from(monthBuckets.values()),
      categoryTotals,
      upcoming: upcoming.slice(0, 8),
      aiModelsBreakdown
    };
  }

  toCsv(entries = this.list()) {
    const headers = ['ID', 'Tipo', 'Título', 'Categoria', 'Status', 'Vencimento', 'Pago Em', 'Valor (BRL)', 'Valor Pago (BRL)', 'Método', 'Cliente', 'Telefone', 'Pedido/NSU', 'Origem', 'Observações'];
    const lines = [headers.map(csvSafeCell).join(',')];
    for (const e of entries) {
      lines.push([
        e.id,
        e.entryType === 'expense' ? 'Despesa' : 'Recebível',
        e.title,
        e.category,
        e.effectiveStatus || e.status,
        e.dueDate,
        e.paidAt || '',
        (Number(e.amountCents || 0) / 100).toFixed(2).replace('.', ','),
        (Number(e.paidAmountCents || 0) / 100).toFixed(2).replace('.', ','),
        e.paymentMethod,
        e.clientName,
        e.phone,
        e.orderNsu || '',
        e.source,
        e.notes
      ].map(csvSafeCell).join(','));
    }
    return `\uFEFF${lines.join('\r\n')}\r\n`;
  }

  buildReminderMessage(entry, stage = 'due') {
    const valor = formatBrlFromCents(entry.amountCents);
    const dueParts = String(entry.dueDate || '').split('-');
    const dueBr = dueParts.length === 3 ? `${dueParts[2]}/${dueParts[1]}/${dueParts[0]}` : entry.dueDate;
    const greeting = entry.clientName ? `Olá, ${entry.clientName}!` : 'Olá!';
    const paymentLink = entry.checkoutUrl || entry.paymentUrl || '';

    if (this.settings.reminderTemplate) {
      const rendered = this.settings.reminderTemplate
        .replace(/\{nome\}/gi, entry.clientName || 'Cliente')
        .replace(/\{titulo\}/gi, entry.title)
        .replace(/\{valor\}/gi, valor)
        .replace(/\{vencimento\}/gi, dueBr)
        .replace(/\{link\}/gi, paymentLink);
      return filterReply(rendered, { maxLength: 900 });
    }

    let headline = `Passando para lembrar do vencimento de *${entry.title}* no valor de *${valor}* em *${dueBr}*.`;
    if (stage === 'due') {
      headline = `Passando para lembrar que *${entry.title}* no valor de *${valor}* vence *hoje (${dueBr})*.`;
    } else if (stage === 'overdue') {
      headline = `Identificamos que *${entry.title}* no valor de *${valor}* (vencimento em ${dueBr}) ainda consta em aberto.`;
    }

    const parts = [greeting, headline];
    if (paymentLink) parts.push(`Link para pagamento: ${paymentLink}`);
    else if (entry.pixPayload) parts.push(`Pix Copia e Cola:\n${entry.pixPayload}`);
    parts.push('Se você já efetuou o pagamento, pode desconsiderar esta mensagem ou me avisar por aqui.');

    return filterReply(parts.join('\n\n'), { maxLength: 900 });
  }

  async runDueDateReminders({
    sendText = null,
    operationsStore = null,
    botConfig = {},
    notificationHub = null,
    timezone = this.timezone
  } = {}) {
    if (!this.settings.whatsappReminderEnabled || typeof sendText !== 'function') {
      return { sent: 0, skipped: 'disabled' };
    }
    const rawHours = botConfig?.business?.hoursConfig || botConfig?.behavior?.businessHours || null;
    if (rawHours) {
      const businessWindow = avaliarJanelaDeAtendimento(rawHours, new Date(this.now()));
      if (businessWindow && businessWindow.isOpen === false) {
        return { sent: 0, skipped: 'outside_business_hours' };
      }
    }

    const todayIso = this._todayIso(timezone);
    const daysBefore = Number(this.settings.reminderDaysBefore || 0);
    const daysOverdue = Number(this.settings.reminderDaysOverdue || 0);
    let sent = 0;

    for (let i = 0; i < this.entries.length; i += 1) {
      const entry = this.entries[i];
      if (entry.entryType !== 'receivable') continue;
      if (entry.status === 'paid' || entry.status === 'cancelled') continue;
      if (!entry.phone || entry.phone.startsWith('sim:')) continue;

      const diff = diffIsoDateDays(entry.dueDate, todayIso);
      if (diff === null) continue;

      let stage = null;
      if (daysBefore > 0 && diff === daysBefore) stage = `before_${daysBefore}`;
      else if (this.settings.reminderOnDueDate && diff === 0) stage = 'due_today';
      else if (daysOverdue > 0 && diff === -daysOverdue) stage = `overdue_${daysOverdue}`;
      if (!stage) continue;
      if (entry.remindersSent?.[stage]) continue;

      if (operationsStore && typeof operationsStore.isSuppressed === 'function') {
        try {
          const suppressed = await operationsStore.isSuppressed(entry.phone);
          if (suppressed) continue;
        } catch {
          continue;
        }
      }

      const stageKind = stage.startsWith('overdue') ? 'overdue' : (stage === 'due_today' ? 'due' : 'before');
      const filtered = this.buildReminderMessage(entry, stageKind);
      if (filtered?.blocked || !filtered?.text) continue;
      try {
        await sendText(entry.phone, filtered.text);
        const sentAt = new Date(this.now()).toISOString();
        const updated = {
          ...entry,
          remindersSent: { ...(entry.remindersSent || {}), [stage]: sentAt },
          updatedAt: sentAt
        };
        this.entries[i] = updated;
        await this._persistLocal();
        await this._upsertEntryRemote(updated);
        sent += 1;
        notificationHub?.emit?.({
          type: 'system_alert',
          severity: 'info',
          title: 'Lembrete financeiro enviado',
          body: `${entry.title} · ${formatBrlFromCents(entry.amountCents)}`,
          view: 'finance',
          dedupeKey: `finance-reminder:${entry.id}:${stage}`,
          dedupeWindowMs: 60000
        });
      } catch (err) {
        this.logger.warn?.(`[finance-reminders] falha ao enviar lembrete para ${maskPhoneForLog(entry.phone)}: ${err?.message || err}`);
      }
    }

    return { sent };
  }
}
