import { json, readBody, NOT_HANDLED } from './utils.mjs';
import {
  FINANCE_RECEIVABLE_CATEGORIES,
  FINANCE_EXPENSE_CATEGORIES,
  FINANCE_PAYMENT_METHODS,
  parseMoneyToCents,
  formatBrlFromCents,
  effectiveEntryStatus
} from '../finance.mjs';
import {
  toolGerenciarCobrancaPagamento,
  infinitePayOrders,
  checkInfinitePayPayment,
  normalizeHandle
} from '../tools/gerenciar_cobranca_pagamento.mjs';
import { deriveVerifiedPaymentDetails } from './infinitepay-webhook.mjs';
import { getAIMetrics } from '../ai.mjs';
import { filterReply } from '../safety.mjs';
import { normalizePhone } from '../sessions.mjs';
import { appendActivity } from '../crm/crm-engine.mjs';
import { sendText as defaultSendText } from '../whatsapp.mjs';
import { normalizarJanelaDeAtendimento } from '../business-hours.mjs';
import { aiQualityStore as defaultAiQualityStore } from '../ai/quality-store.mjs';

function isAdminRole(authContext = {}) {
  return String(authContext?.role || '').toLowerCase() === 'admin';
}

function isRealLeadSession(rawPhone = '', session = null) {
  if (!session || typeof session !== 'object') return false;
  const raw = String(rawPhone || session.phone || '').trim().toLowerCase();
  if (!raw || raw.startsWith('sim:')) return false;
  if (session.origin === 'simulation' || session.isInternal) return false;
  return true;
}

function buildEntryAllowedPrices(amountCents) {
  const brl = (Number(amountCents || 0) / 100).toFixed(2);
  const comma = brl.replace('.', ',');
  const set = new Set([brl, comma]);
  const locale = (Number(amountCents || 0) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  set.add(locale);
  return set;
}

async function resolveAiCostSnapshot({ operationsStore = null, activeAiConfig = {} } = {}) {
  try {
    if (operationsStore?.listPersistentCalls) {
      const metrics = await operationsStore.listPersistentCalls(activeAiConfig);
      const usd = Number(metrics?.estimatedCost?.totalUsd ?? metrics?.estimatedCost?.knownUsd ?? 0) || 0;
      return {
        aiCostUsd: usd,
        aiByProviderModel: Array.isArray(metrics?.byProviderModel) ? metrics.byProviderModel : [],
        aiCostSource: 'persistent'
      };
    }
  } catch {
    // Fallback para métricas em memória desta instância
  }
  const mem = getAIMetrics();
  const byModel = Array.isArray(mem?.byProviderModel) ? mem.byProviderModel : [];
  const totalUsd = byModel.reduce((acc, item) => acc + (Number(item?.estimatedCostUsd || 0) || 0), 0);
  return {
    aiCostUsd: totalUsd,
    aiByProviderModel: byModel,
    aiCostSource: 'memory'
  };
}

export async function handleFinanceRoutes({
  req,
  res,
  u,
  store = null,
  adminConfig = null,
  financeStore = null,
  operationsStore = null,
  notificationHub = null,
  deliverReactivationReply = null,
  sendText = defaultSendText,
  checkPayment = checkInfinitePayPayment,
  aiQualityStore = defaultAiQualityStore,
  authContext = {}
}) {
  const pathname = u.pathname;
  if (!pathname.startsWith('/api/dashboard/finance')) {
    return NOT_HANDLED;
  }
  if (!financeStore) {
    return json(res, 503, { ok: false, error: 'finance_unavailable', message: 'Módulo financeiro não inicializado.' });
  }

  const botConfig = adminConfig?.active || adminConfig?.getActiveConfig?.() || {};
  const activeAiConfig = botConfig?.ai || {};
  const paymentSettings = botConfig?.tools?.settings?.gerenciar_cobranca_pagamento || {};
  const rawHours = botConfig?.business?.hoursConfig || botConfig?.behavior?.businessHours || null;
  const normalizedHours = rawHours ? normalizarJanelaDeAtendimento({ ...rawHours, enabled: true }) : null;
  const timezone = normalizedHours?.timezone || financeStore.timezone || 'America/Sao_Paulo';
  const orderStore = store?.paymentOrderStore || infinitePayOrders;

  // 1. Exportar CSV
  if (req.method === 'GET' && pathname === '/api/dashboard/finance/export.csv') {
    const entries = financeStore.list({
      month: u.searchParams.get('month') || '',
      entryType: u.searchParams.get('entryType') || 'all',
      status: u.searchParams.get('status') || 'all',
      category: u.searchParams.get('category') || 'all',
      paymentMethod: u.searchParams.get('paymentMethod') || 'all',
      q: u.searchParams.get('q') || '',
      timezone
    });
    const csv = financeStore.toCsv(entries);
    res.writeHead(200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': 'attachment; filename="financeiro-lia.csv"',
      'cache-control': 'no-store'
    });
    return res.end(csv);
  }

  // 2. Dashboard financeiro consolidado (lançamentos + resumo + ROI IA + configurações)
  if (req.method === 'GET' && pathname === '/api/dashboard/finance') {
    const month = u.searchParams.get('month') || '';
    const entryType = u.searchParams.get('entryType') || 'all';
    const status = u.searchParams.get('status') || 'all';
    const category = u.searchParams.get('category') || 'all';
    const paymentMethod = u.searchParams.get('paymentMethod') || 'all';
    const phone = u.searchParams.get('phone') || '';
    const q = u.searchParams.get('q') || '';

    const entries = financeStore.list({
      month,
      entryType,
      status,
      category,
      paymentMethod,
      phone,
      q,
      timezone
    });

    const { aiCostUsd, aiByProviderModel, aiCostSource } = await resolveAiCostSnapshot({
      operationsStore,
      activeAiConfig
    });
    const summary = financeStore.computeSummary({
      month,
      aiCostUsd,
      aiByProviderModel,
      timezone
    });
    const settings = financeStore.getSettings();
    const sessions = typeof store?.list === 'function'
      ? store.list()
      : Object.values(store?.sessions || {});
    const monthEntries = financeStore.list({ month, timezone });
    const modelRoi = aiQualityStore?.computeModelRoi
      ? aiQualityStore.computeModelRoi({
          financeEntries: monthEntries,
          sessions,
          aiByProviderModel,
          usdToBrl: settings.usdToBrlRate,
          pricingRates: activeAiConfig.pricingRates || []
        })
      : [];

    return json(res, 200, {
      ok: true,
      timezone,
      persistenceMode: financeStore.persistenceMode,
      aiCostSource,
      entries,
      summary,
      modelRoi,
      settings,
      categories: {
        receivable: FINANCE_RECEIVABLE_CATEGORIES,
        expense: FINANCE_EXPENSE_CATEGORIES
      },
      paymentMethods: FINANCE_PAYMENT_METHODS,
      gateways: {
        pixConfigured: Boolean(String(paymentSettings.pixKey || '').trim()),
        infinitePayConfigured: Boolean(String(paymentSettings.handle || paymentSettings.apiKey || '').trim()),
        toolEnabled: botConfig?.tools?.enabled?.gerenciar_cobranca_pagamento === true
      }
    });
  }

  // 3. Configurações financeiras (Admin-only)
  if (req.method === 'PUT' && pathname === '/api/dashboard/finance/settings') {
    if (!isAdminRole(authContext)) {
      return json(res, 403, { ok: false, error: 'dashboard_role_not_authorized', requiredRole: 'admin' });
    }
    let body;
    try { body = await readBody(req); } catch { return json(res, 400, { ok: false, error: 'invalid_json' }); }
    const settings = await financeStore.updateSettings(body || {});
    return json(res, 200, { ok: true, settings });
  }

  // 4. Disparar ciclo de lembretes automáticos sob demanda (Admin-only)
  if (req.method === 'POST' && pathname === '/api/dashboard/finance/reminders/run') {
    if (!isAdminRole(authContext)) {
      return json(res, 403, { ok: false, error: 'dashboard_role_not_authorized', requiredRole: 'admin' });
    }
    const result = await financeStore.runDueDateReminders({
      sendText: deliverReactivationReply
        ? (phone, msg) => deliverReactivationReply(phone, msg, store?.get?.(phone) || null)
        : sendText,
      operationsStore,
      botConfig,
      notificationHub,
      timezone
    });
    return json(res, 200, { ok: true, ...result });
  }

  // 5. Criar lançamento (recebível ou despesa) + geração opcional imediata Pix / InfinitePay
  if (req.method === 'POST' && pathname === '/api/dashboard/finance/entries') {
    let body;
    try { body = await readBody(req); } catch { return json(res, 400, { ok: false, error: 'invalid_json' }); }

    const entryType = String(body?.entryType || 'receivable').trim().toLowerCase() === 'expense' ? 'expense' : 'receivable';
    if (entryType === 'expense' && !isAdminRole(authContext)) {
      return json(res, 403, {
        ok: false,
        error: 'dashboard_role_not_authorized',
        requiredRole: 'admin',
        message: 'Apenas administradores podem lançar despesas.'
      });
    }

    const title = String(body?.title || '').trim();
    if (!title) {
      return json(res, 400, { ok: false, error: 'title_required', message: 'Informe um título ou descrição para o lançamento.' });
    }

    const amountCents = body?.amountCents !== undefined && body?.amountCents !== ''
      ? Math.round(Number(body.amountCents))
      : parseMoneyToCents(body?.amount ?? body?.valor);
    if (!Number.isFinite(amountCents) || amountCents < 1) {
      return json(res, 400, { ok: false, error: 'invalid_amount', message: 'Informe um valor válido maior que R$ 0,00.' });
    }

    const rawPhone = String(body?.phone || '').trim();
    const isSimPhone = rawPhone.toLowerCase().startsWith('sim:');
    const cleanPhone = rawPhone && !isSimPhone ? (normalizePhone(rawPhone) || rawPhone.replace(/\D/g, '')) : '';
    const session = cleanPhone ? store?.get?.(cleanPhone) : null;
    const realLead = isRealLeadSession(rawPhone, session) ? session : null;
    const clientName = String(body?.clientName || realLead?.clientName || realLead?.contactName || '').trim();

    let paymentMethod = String(body?.paymentMethod || 'manual').trim().toLowerCase();
    let orderNsu = body?.orderNsu ? String(body.orderNsu).trim() : null;
    let paymentUrl = body?.paymentUrl || '';
    let checkoutUrl = body?.checkoutUrl || '';
    let pixPayload = body?.pixPayload || '';
    let source = String(body?.source || 'manual').trim();
    let gatewayResult = null;
    let gatewayWarning = null;

    const generateGateway = String(body?.generateGateway || '').trim().toLowerCase();
    if (entryType === 'receivable' && ['pix', 'checkout'].includes(generateGateway)) {
      try {
        const gwRes = await toolGerenciarCobrancaPagamento.execute(
          {
            acao: generateGateway === 'checkout' ? 'criar_checkout' : 'criar_pix',
            valor: amountCents / 100,
            descricao: title,
            enviarWhatsApp: false
          },
          {
            actor: 'owner',
            isOwner: true,
            targetPhone: cleanPhone || undefined,
            clientName,
            botConfig,
            store,
            infinitePayOrders: orderStore,
            skipFinanceMirror: true
          }
        );
        if (gwRes?.success) {
          gatewayResult = gwRes;
          if (generateGateway === 'checkout') {
            paymentMethod = 'checkout';
            orderNsu = gwRes.orderNsu || orderNsu;
            checkoutUrl = gwRes.checkoutUrl || '';
            paymentUrl = gwRes.paymentUrl || gwRes.checkoutUrl || '';
            source = 'infinitepay';
          } else {
            paymentMethod = gwRes.paymentMethod || 'pix_copy_paste';
            orderNsu = gwRes.txid || orderNsu;
            paymentUrl = gwRes.paymentUrl || '';
            pixPayload = gwRes.pixCopiaECola || '';
            source = 'pix';
          }
        } else {
          gatewayWarning = gwRes?.message || gwRes?.error || 'Falha ao gerar cobrança no gateway.';
        }
      } catch (err) {
        gatewayWarning = err?.message || 'Falha ao comunicar com o gateway de pagamento.';
      }
    }

    let entry;
    try {
      entry = await financeStore.create({
        entryType,
        title,
        category: body?.category || (entryType === 'expense' ? 'operacional' : 'venda'),
        amountCents,
        status: body?.status || 'pending',
        dueDate: body?.dueDate || undefined,
        phone: cleanPhone,
        clientName,
        paymentMethod,
        orderNsu,
        paymentUrl,
        checkoutUrl,
        pixPayload,
        recurringMode: body?.recurringMode || 'none',
        source,
        notes: body?.notes || ''
      });
    } catch (err) {
      return json(res, 400, { ok: false, error: 'create_failed', message: err?.message || 'Não foi possível criar o lançamento.' });
    }

    if (realLead && entryType === 'receivable') {
      appendActivity(realLead, {
        type: 'crm_update',
        title: 'Cobrança criada',
        detail: `${entry.title} · ${formatBrlFromCents(entry.amountCents)} (venc. ${entry.dueDate})`,
        actor: 'Financeiro',
        at: new Date().toISOString()
      });
      realLead.updatedAt = new Date().toISOString();
      store?.markDirty?.();
    }

    notificationHub?.emit?.({
      type: 'system_alert',
      severity: 'info',
      title: entryType === 'expense' ? `Nova despesa: ${entry.title}` : `Nova cobrança: ${entry.title}`,
      body: `${formatBrlFromCents(entry.amountCents)}${entry.clientName ? ` · ${entry.clientName}` : ''}`,
      view: 'finance',
      dedupeKey: `finance-created:${entry.id}`,
      dedupeWindowMs: 10000
    });

    return json(res, 201, { ok: true, entry, gatewayResult, gatewayWarning });
  }

  // 6. Ações por ID: mark-paid, check-payment, remind-wa
  const markPaidMatch = pathname.match(/^\/api\/dashboard\/finance\/entries\/([^/]+)\/mark-paid$/);
  if (req.method === 'POST' && markPaidMatch) {
    const id = decodeURIComponent(markPaidMatch[1]);
    const existing = financeStore.getById(id);
    if (!existing) return json(res, 404, { ok: false, error: 'not_found' });
    if (existing.entryType === 'expense' && !isAdminRole(authContext)) {
      return json(res, 403, { ok: false, error: 'dashboard_role_not_authorized', requiredRole: 'admin' });
    }
    let body = {};
    try { body = await readBody(req); } catch {}
    const paidAmountCents = body?.paidAmountCents !== undefined
      ? Math.round(Number(body.paidAmountCents))
      : (body?.paidAmount !== undefined ? parseMoneyToCents(body.paidAmount) : existing.amountCents);
    const updated = await financeStore.markPaid(id, {
      paidAmountCents: paidAmountCents || existing.amountCents,
      paymentMethod: body?.paymentMethod || existing.paymentMethod,
      paidAt: body?.paidAt || undefined,
      settledBy: authContext?.email || authContext?.userId || 'painel'
    });
    if (existing.orderNsu && orderStore?.markPaid) {
      await orderStore.markPaid(existing.orderNsu, {
        paidAmountCents: updated.paidAmountCents,
        captureMethod: updated.paymentMethod
      }).catch(() => {});
    }
    if (existing.phone && existing.entryType === 'receivable') {
      const session = store?.get?.(existing.phone);
      if (isRealLeadSession(existing.phone, session)) {
        appendActivity(session, {
          type: 'crm_update',
          title: 'Pagamento confirmado',
          detail: `${existing.title} · ${formatBrlFromCents(updated.paidAmountCents)}`,
          actor: 'Financeiro',
          at: new Date().toISOString()
        });
        session.updatedAt = new Date().toISOString();
        store?.markDirty?.();
      }
    }
    notificationHub?.emit?.({
      type: 'system_alert',
      severity: 'success',
      title: existing.entryType === 'expense' ? `Despesa paga: ${existing.title}` : `Recebimento confirmado: ${existing.title}`,
      body: `${formatBrlFromCents(updated.paidAmountCents)}${existing.clientName ? ` · ${existing.clientName}` : ''}`,
      view: 'finance',
      dedupeKey: `finance-paid:${existing.id}`,
      dedupeWindowMs: 10000
    });
    return json(res, 200, { ok: true, entry: updated });
  }

  const checkPayMatch = pathname.match(/^\/api\/dashboard\/finance\/entries\/([^/]+)\/check-payment$/);
  if (req.method === 'POST' && checkPayMatch) {
    const id = decodeURIComponent(checkPayMatch[1]);
    const existing = financeStore.getById(id);
    if (!existing) return json(res, 404, { ok: false, error: 'not_found' });
    if (!existing.orderNsu) {
      return json(res, 400, { ok: false, error: 'no_order_nsu', message: 'Esta cobrança não possui identificador de pedido InfinitePay.' });
    }
    const storedOrder = orderStore?.getOrder ? await orderStore.getOrder(existing.orderNsu).catch(() => null) : null;
    const handle = normalizeHandle(storedOrder?.handle || existing.metadata?.handle || paymentSettings.handle || '');
    if (!handle) {
      return json(res, 400, { ok: false, error: 'infinitepay_handle_missing', message: 'Configure a InfiniteTag (handle) da InfinitePay para consultar o pagamento.' });
    }
    try {
      const check = await checkPayment({
        handle,
        orderNsu: existing.orderNsu,
        transactionNsu: storedOrder?.transactionNsu || existing.metadata?.transactionNsu || '',
        slug: storedOrder?.slug || existing.metadata?.slug || ''
      });
      if (!check?.paid) {
        return json(res, 200, { ok: true, paid: false, entry: existing, check });
      }
      const verified = deriveVerifiedPaymentDetails(storedOrder || { amountCents: existing.amountCents }, check);
      if (!verified.ok) {
        return json(res, 409, {
          ok: false,
          paid: false,
          error: verified.error,
          message: 'Valor verificado na InfinitePay diverge do valor esperado da cobrança.'
        });
      }
      if (orderStore?.markPaid) {
        await orderStore.markPaid(existing.orderNsu, {
          paidAmountCents: verified.paidAmountCents,
          captureMethod: verified.captureMethod
        }).catch(() => {});
      }
      const updated = await financeStore.markPaid(existing.id, {
        paidAmountCents: verified.paidAmountCents,
        captureMethod: verified.captureMethod,
        settledBy: 'infinitepay_check'
      });
      notificationHub?.emit?.({
        type: 'system_alert',
        severity: 'success',
        title: `Pagamento InfinitePay confirmado: ${existing.title}`,
        body: `${formatBrlFromCents(updated.paidAmountCents)}${existing.clientName ? ` · ${existing.clientName}` : ''}`,
        view: 'finance',
        dedupeKey: `finance-paid:${existing.id}`,
        dedupeWindowMs: 10000
      });
      return json(res, 200, { ok: true, paid: true, entry: updated, check });
    } catch (err) {
      return json(res, 502, { ok: false, error: 'payment_check_failed', message: err?.message || 'Erro ao consultar pagamento na InfinitePay.' });
    }
  }

  const remindMatch = pathname.match(/^\/api\/dashboard\/finance\/entries\/([^/]+)\/remind-wa$/);
  if (req.method === 'POST' && remindMatch) {
    const id = decodeURIComponent(remindMatch[1]);
    const existing = financeStore.getById(id);
    if (!existing) return json(res, 404, { ok: false, error: 'not_found' });
    if (existing.entryType !== 'receivable') {
      return json(res, 400, { ok: false, error: 'receivable_only', message: 'Lembretes de cobrança só podem ser enviados para recebíveis.' });
    }
    const rawPhone = String(existing.phone || '').trim();
    if (!rawPhone || rawPhone.toLowerCase().startsWith('sim:')) {
      return json(res, 400, { ok: false, error: 'valid_phone_required', message: 'Vincule um número WhatsApp real ao lançamento antes de enviar a cobrança.' });
    }
    const cleanPhone = normalizePhone(rawPhone) || rawPhone.replace(/\D/g, '');
    const session = cleanPhone ? store?.get?.(cleanPhone) : null;
    if (session && (session.origin === 'simulation' || String(session.phone || '').startsWith('sim:'))) {
      return json(res, 400, { ok: false, error: 'simulation_session_forbidden', message: 'Não é permitido enviar cobranças reais para sessões de simulação.' });
    }
    if (operationsStore?.isSuppressed) {
      try {
        const suppressed = await operationsStore.isSuppressed(cleanPhone);
        if (suppressed) {
          return json(res, 403, { ok: false, error: 'contact_suppressed', message: 'Este contato está na lista de supressão e não pode receber lembretes.' });
        }
      } catch {
        return json(res, 503, { ok: false, error: 'suppression_check_failed', message: 'Falha ao verificar lista de supressão. Envio bloqueado por segurança.' });
      }
    }
    const senderFn = typeof deliverReactivationReply === 'function'
      ? (target, text) => deliverReactivationReply(target, text, session || null)
      : (typeof sendText === 'function' ? sendText : null);
    if (!senderFn) {
      return json(res, 503, { ok: false, error: 'whatsapp_delivery_unavailable', message: 'Canal de envio WhatsApp indisponível neste ambiente.' });
    }

    let body = {};
    try { body = await readBody(req); } catch {}
    const todayIso = financeStore._todayIso(timezone);
    const effStatus = effectiveEntryStatus(existing, todayIso);
    const stage = effStatus === 'overdue' ? 'overdue' : (existing.dueDate === todayIso ? 'due' : 'before');
    const customMsg = String(body?.message || '').trim();
    const allowedPrices = buildEntryAllowedPrices(existing.amountCents);
    const filtered = customMsg
      ? filterReply(customMsg, { strictPrices: true, allowedPrices, maxLength: 900 })
      : financeStore.buildReminderMessage(existing, stage);

    if (filtered.blocked || !filtered.text) {
      return json(res, 422, { ok: false, error: 'message_blocked_by_safety', violations: filtered.violations || [], message: 'Mensagem bloqueada pelas regras de segurança.' });
    }

    const target = session?.rawJid || cleanPhone;
    await senderFn(target, filtered.text);
    const nowIso = new Date().toISOString();
    const updated = await financeStore.update(existing.id, {
      remindersSent: {
        ...(existing.remindersSent || {}),
        manual: nowIso
      }
    });
    if (isRealLeadSession(cleanPhone, session)) {
      appendActivity(session, {
        type: 'crm_update',
        title: 'Lembrete de cobrança enviado',
        detail: `${existing.title} · ${formatBrlFromCents(existing.amountCents)}`,
        actor: 'Financeiro',
        at: nowIso
      });
      session.updatedAt = nowIso;
      store?.markDirty?.();
    }
    return json(res, 200, { ok: true, sent: true, entry: updated, remindedAt: nowIso });
  }

  // 7. Atualizar / excluir lançamento por ID
  const itemMatch = pathname.match(/^\/api\/dashboard\/finance\/entries\/([^/]+)$/);
  if (itemMatch) {
    const id = decodeURIComponent(itemMatch[1]);
    const existing = financeStore.getById(id);
    if (!existing) return json(res, 404, { ok: false, error: 'not_found' });

    if (req.method === 'PATCH' || req.method === 'PUT') {
      if (existing.entryType === 'expense' && !isAdminRole(authContext)) {
        return json(res, 403, { ok: false, error: 'dashboard_role_not_authorized', requiredRole: 'admin' });
      }
      let body;
      try { body = await readBody(req); } catch { return json(res, 400, { ok: false, error: 'invalid_json' }); }
      try {
        const updated = await financeStore.update(id, body || {});
        return json(res, 200, { ok: true, entry: updated });
      } catch (err) {
        return json(res, 400, { ok: false, error: 'update_failed', message: err?.message || 'Erro ao atualizar lançamento.' });
      }
    }

    if (req.method === 'DELETE') {
      if (!isAdminRole(authContext)) {
        return json(res, 403, { ok: false, error: 'dashboard_role_not_authorized', requiredRole: 'admin' });
      }
      await financeStore.delete(id);
      return json(res, 200, { ok: true, id });
    }
  }

  return NOT_HANDLED;
}
