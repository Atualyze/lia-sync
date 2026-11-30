import { json, readBody } from './utils.mjs';
import { toolGerenciarAgendaGoogle as toolGerenciarAgenda } from '../tools/gerenciar_agenda_google.mjs';
import { AGENDA_CATEGORIES } from '../agenda.mjs';
import { normalizePhone } from '../sessions.mjs';
import { appendActivity } from '../crm/crm-engine.mjs';
import { filterReply } from '../safety.mjs';
import { normalizarJanelaDeAtendimento } from '../business-hours.mjs';

function formatLocalDatePart(isoOrDate, tz = 'America/Sao_Paulo') {
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return { date: '', time: '' };
  const dateParts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  const timeParts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
  return { date: dateParts, time: timeParts };
}

function isRealLeadSession(rawPhone = '', session = null) {
  if (!session || typeof session !== 'object') return false;
  const raw = String(rawPhone || session.phone || '').trim().toLowerCase();
  if (!raw || raw.startsWith('sim:')) return false;
  if (session.origin === 'simulation' || session.isInternal) return false;
  return true;
}

function formatBrDateTime(iso, tz = 'America/Sao_Paulo') {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const dateStr = new Intl.DateTimeFormat('pt-BR', { timeZone: tz, day: '2-digit', month: '2-digit', year: 'numeric' }).format(d);
  const timeStr = new Intl.DateTimeFormat('pt-BR', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
  return `${dateStr} às ${timeStr}`;
}

export async function handleAgendaRoutes({
  req,
  res,
  u,
  store,
  adminConfig,
  agendaStore = null,
  reminderStore = null,
  liaRuntime = null,
  notificationHub = null,
  operationsStore = null,
  deliverReactivationReply = null
}) {
  const pathname = u.pathname;
  const botConfig = adminConfig?.getActiveConfig?.() || {};
  const rawHours = botConfig?.business?.hoursConfig || botConfig?.behavior?.businessHours || null;
  const normalizedHours = rawHours ? normalizarJanelaDeAtendimento({ ...rawHours, enabled: true }) : null;
  const timezone = botConfig?.integrations?.googleCalendar?.timezone || normalizedHours?.timezone || 'America/Sao_Paulo';

  // 1. Exportar agenda em formato iCalendar (.ics - RFC 5545)
  if (req.method === 'GET' && pathname === '/api/dashboard/agenda/export.ics') {
    if (!agendaStore) return json(res, 503, { error: 'agenda_unavailable' });
    const ics = agendaStore.toIcs(agendaStore.list(), {
      calendarName: botConfig?.identity?.businessName ? `Agenda · ${botConfig.identity.businessName}` : 'Agenda Lia Sync'
    });
    res.writeHead(200, {
      'content-type': 'text/calendar; charset=utf-8',
      'content-disposition': 'attachment; filename="agenda-lia.ics"',
      'cache-control': 'no-store'
    });
    return res.end(ics);
  }

  // 2. Sugestão inteligente de horários livres
  if (req.method === 'GET' && pathname === '/api/dashboard/agenda/slots') {
    if (!agendaStore) return json(res, 503, { error: 'agenda_unavailable' });
    const dateParam = u.searchParams.get('date') || null;
    const duration = Math.max(15, Math.min(240, Number(u.searchParams.get('duration')) || 30));
    const days = Math.max(1, Math.min(14, Number(u.searchParams.get('days')) || 5));
    const limit = Math.max(1, Math.min(20, Number(u.searchParams.get('limit')) || 8));
    const slots = agendaStore.suggestFreeSlots({
      fromDate: dateParam,
      days,
      durationMinutes: duration,
      hoursConfig: rawHours,
      timezone,
      maxSuggestions: limit
    });
    return json(res, 200, {
      ok: true,
      timezone,
      durationMinutes: duration,
      slots
    });
  }

  // 3. Listagem completa + conflitos + analytics + sugestões
  if (req.method === 'GET' && pathname === '/api/dashboard/agenda') {
    const typeFilter = u.searchParams.get('type') || 'all';
    const includeGoogle = u.searchParams.get('includeGoogle') !== '0';

    const items = [];
    const googleSyncedIds = new Set();
    const googleBusy = [];

    // Agenda própria (reuniões / compromissos)
    if (agendaStore) {
      for (const ev of agendaStore.list()) {
        if (ev.googleEventId) googleSyncedIds.add(ev.googleEventId);
        items.push({
          id: ev.id,
          type: 'meeting',
          title: ev.title,
          startAt: ev.startAt,
          endAt: ev.endAt,
          durationMinutes: ev.durationMinutes || 30,
          phone: ev.phone || '',
          clientName: ev.clientName || '',
          notes: ev.notes || '',
          status: ev.status || 'scheduled',
          source: ev.source || 'dashboard',
          category: ev.category || 'reuniao',
          location: ev.location || '',
          assignee: ev.assignee || '',
          reminderMinutes: ev.reminderMinutes ?? 15,
          recurrence: ev.recurrence || 'none',
          seriesId: ev.seriesId || null,
          remindedViaWhatsAppAt: ev.remindedViaWhatsAppAt || null,
          googleEventId: ev.googleEventId || null,
          googleHtmlLink: ev.googleHtmlLink || null
        });
      }
    }

    // Lembretes & Retornos WhatsApp (ReminderStore)
    if (reminderStore) {
      const remList = typeof reminderStore.listAll === 'function' ? reminderStore.listAll() : reminderStore.listActive();
      for (const r of remList) {
        items.push({
          id: r.id,
          type: 'reminder',
          title: r.text || 'Retorno / Lembrete',
          startAt: r.dueAt,
          endAt: r.dueAt,
          durationMinutes: 15,
          phone: r.phone || '',
          clientName: r.clientName || '',
          notes: `Criado por: ${r.createdBy || 'contato'}`,
          status: r.status || 'pending',
          source: r.createdBy || 'reminder',
          category: 'followup',
          location: 'WhatsApp',
          assignee: '',
          reminderMinutes: 0
        });
      }
    }

    // Compromissos autônomos do Lia Runtime
    if (liaRuntime?.available && liaRuntime?.commitments?.list) {
      try {
        const commitments = await liaRuntime.commitments.list();
        for (const c of commitments || []) {
          items.push({
            id: c.id,
            type: 'commitment',
            title: c.title || c.description || 'Compromisso da Lia',
            startAt: c.due_at || c.dueAt || c.created_at,
            endAt: c.due_at || c.dueAt || c.created_at,
            durationMinutes: 15,
            phone: '',
            clientName: c.recipient_type === 'owner' ? 'Responsável (Interno)' : 'Lia Runtime',
            notes: c.description || '',
            status: c.status || 'pending',
            source: 'lia_runtime',
            category: 'suporte',
            location: '',
            assignee: 'Lia',
            reminderMinutes: 0
          });
        }
      } catch {}
    }

    // Google Calendar (apenas quando realmente conectado — provider === 'google_calendar')
    let googleConnected = false;
    if (includeGoogle) {
      try {
        const todayStr = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
        const gRes = await toolGerenciarAgenda.execute(
          { action: 'listar_eventos', date: todayStr, days: 30 },
          { actor: 'owner', botConfig, agendaStore }
        );
        if (gRes?.success && gRes?.provider === 'google_calendar') {
          googleConnected = true;
          for (const ge of gRes.events || []) {
            const startIso = ge.start?.dateTime || ge.start?.date || ge.start || '';
            const endIso = ge.end?.dateTime || ge.end?.date || ge.end || startIso;
            if (startIso && endIso) googleBusy.push({ start: startIso, end: endIso });
            if (ge.id && googleSyncedIds.has(ge.id)) continue;
            const sMs = Date.parse(startIso);
            const eMs = Date.parse(endIso);
            const dur = Number.isFinite(sMs) && Number.isFinite(eMs) && eMs > sMs
              ? Math.max(15, Math.min(480, Math.round((eMs - sMs) / 60000)))
              : 30;
            items.push({
              id: `gcal:${ge.id}`,
              googleEventId: ge.id,
              type: 'google',
              title: ge.summary || ge.title || '(Sem título)',
              startAt: startIso,
              endAt: endIso,
              durationMinutes: dur,
              phone: '',
              clientName: 'Google Calendar',
              notes: ge.description || '',
              status: 'confirmed',
              source: 'google_calendar',
              category: 'reuniao',
              location: ge.location || '',
              assignee: '',
              reminderMinutes: 0,
              googleHtmlLink: ge.htmlLink || null
            });
          }
        }
      } catch {}
    }

    const annotated = agendaStore ? agendaStore.annotateConflicts(items) : items;
    const summary = agendaStore
      ? agendaStore.computeSummary({ timezone, items: annotated })
      : {
          total: annotated.length,
          today: 0,
          week: 0,
          meetings: annotated.filter(i => i.type === 'meeting' && !['cancelled', 'completed'].includes(i.status)).length,
          reminders: annotated.filter(i => i.type === 'reminder' && i.status === 'pending').length,
          commitments: annotated.filter(i => i.type === 'commitment' && ['pending', 'in_progress', 'overdue'].includes(i.status)).length,
          google: annotated.filter(i => i.type === 'google').length,
          conflicts: 0,
          completionRate: 0,
          nextEvent: null
        };

    const suggestedSlots = agendaStore
      ? agendaStore.suggestFreeSlots({
          days: 5,
          durationMinutes: 30,
          hoursConfig: rawHours,
          timezone,
          extraBusy: googleBusy,
          maxSuggestions: 6
        })
      : [];

    const filtered = typeFilter === 'all' ? annotated : annotated.filter(i => i.type === typeFilter);
    filtered.sort((a, b) => Date.parse(a.startAt || 0) - Date.parse(b.startAt || 0));

    return json(res, 200, {
      ok: true,
      timezone,
      googleConnected,
      provider: googleConnected ? 'google_calendar' : 'agenda_nativa',
      categories: AGENDA_CATEGORIES,
      businessHours: {
        start: normalizedHours?.start || '09:00',
        end: normalizedHours?.end || '18:00',
        weekdays: normalizedHours?.weekdays || [1, 2, 3, 4, 5],
        timezone
      },
      items: filtered,
      summary,
      suggestedSlots
    });
  }

  // 4. Criar agendamento (com guarda de conflito, recorrência e sincronização CRM)
  if (req.method === 'POST' && pathname === '/api/dashboard/agenda') {
    let body;
    try { body = await readBody(req); } catch { return json(res, 400, { error: 'invalid_json' }); }

    const itemType = String(body.type || 'meeting').trim().toLowerCase();
    const title = String(body.title || '').trim();
    const startAt = String(body.startAt || '').trim();
    if (!title) return json(res, 400, { error: 'title_required', message: 'Informe um título ou assunto.' });
    if (!startAt || Number.isNaN(new Date(startAt).getTime())) {
      return json(res, 400, { error: 'invalid_start_at', message: 'Data e hora inválidas.' });
    }

    const rawPhone = String(body.phone || '').trim();
    const isSimPhone = rawPhone.toLowerCase().startsWith('sim:');
    const cleanPhone = rawPhone && !isSimPhone ? (normalizePhone(rawPhone) || rawPhone.replace(/\D/g, '')) : '';
    const session = cleanPhone ? store?.get?.(cleanPhone) : null;
    const realLead = isRealLeadSession(rawPhone, session) ? session : null;
    const clientName = String(body.clientName || realLead?.clientName || realLead?.contactName || '').trim();
    const durationMinutes = Math.max(5, Math.min(480, Number(body.durationMinutes) || 30));
    const startIso = new Date(startAt).toISOString();

    if (itemType === 'reminder') {
      if (!reminderStore) return json(res, 503, { error: 'reminders_unavailable' });
      const created = await reminderStore.add({
        text: title,
        dueAt: startIso,
        phone: cleanPhone,
        clientName,
        createdBy: 'painel'
      });
      if (realLead) {
        const nowIso = new Date().toISOString();
        realLead.nextFollowUpAt = startIso;
        if (!realLead.notALead && body.updateFunnel !== false) {
          realLead.funnelStage = 'agendado';
        }
        appendActivity(realLead, {
          type: 'crm_update',
          title: 'Retorno agendado',
          detail: `${title} (${formatBrDateTime(startIso, timezone)})`,
          actor: 'Painel',
          at: nowIso
        });
        realLead.updatedAt = nowIso;
        store?.markDirty?.();
      }
      return json(res, 201, { ok: true, type: 'reminder', item: created });
    }

    if (!agendaStore) return json(res, 503, { error: 'agenda_unavailable' });

    // Guarda inteligente de conflito
    if (body.allowConflict !== true) {
      const conflicts = agendaStore.findConflicts({ startAt: startIso, durationMinutes });
      if (conflicts.length > 0) {
        const suggestedSlots = agendaStore.suggestFreeSlots({
          fromDate: startIso,
          days: 5,
          durationMinutes,
          hoursConfig: rawHours,
          timezone,
          maxSuggestions: 4
        });
        return json(res, 409, {
          ok: false,
          error: 'schedule_conflict',
          message: `Já existe compromisso nesse horário (${conflicts[0].title}).`,
          conflicts: conflicts.map(c => ({
            id: c.id,
            title: c.title,
            startAt: c.startAt,
            endAt: c.endAt,
            clientName: c.clientName || ''
          })),
          suggestedSlots
        });
      }
    }

    let googleEventId = null;
    let googleHtmlLink = null;
    let googleSyncError = null;

    if (body.syncGoogle) {
      try {
        const { date, time } = formatLocalDatePart(startIso, timezone);
        const gRes = await toolGerenciarAgenda.execute({
          action: 'criar_evento',
          date,
          time,
          durationMinutes,
          summary: clientName ? `${title} · ${clientName}` : title,
          description: body.notes || '',
          attendeePhone: cleanPhone || undefined
        }, { actor: 'owner', botConfig });
        if (gRes?.success && gRes.provider === 'google_calendar' && gRes.event) {
          googleEventId = gRes.event.id || null;
          googleHtmlLink = gRes.event.htmlLink || null;
        } else if (gRes?.provider !== 'agenda_nativa') {
          googleSyncError = gRes?.message || gRes?.error || 'google_sync_failed';
        }
      } catch (err) {
        googleSyncError = err?.message || 'google_sync_failed';
      }
    }

    const recurrence = String(body.recurrence || 'none').trim().toLowerCase();
    const recurrenceCount = Math.max(1, Math.min(12, Number(body.recurrenceCount) || 1));
    const eventPayload = {
      title,
      startAt: startIso,
      durationMinutes,
      phone: cleanPhone,
      clientName,
      notes: body.notes || '',
      status: body.status || 'scheduled',
      source: 'dashboard',
      category: body.category || 'reuniao',
      location: body.location || '',
      assignee: body.assignee || '',
      reminderMinutes: body.reminderMinutes !== undefined ? Number(body.reminderMinutes) : 15,
      recurrence,
      recurrenceCount,
      googleEventId,
      googleHtmlLink
    };

    const createdList = recurrence !== 'none' && recurrenceCount > 1
      ? await agendaStore.addSeries(eventPayload)
      : [await agendaStore.add(eventPayload)];
    const created = createdList[0];

    if (realLead) {
      const nowIso = new Date().toISOString();
      realLead.nextFollowUpAt = startIso;
      if (!realLead.notALead && body.updateFunnel !== false) {
        realLead.funnelStage = 'agendado';
        realLead.scheduled = true;
      }
      appendActivity(realLead, {
        type: 'crm_update',
        title: 'Compromisso agendado',
        detail: `${title} (${formatBrDateTime(startIso, timezone)})`,
        actor: 'Painel',
        at: nowIso
      });
      realLead.updatedAt = nowIso;
      store?.markDirty?.();
    }

    notificationHub?.emit?.({
      type: 'system_alert',
      severity: 'info',
      title: `Novo agendamento: ${created.title}`,
      body: `${formatBrDateTime(created.startAt, timezone)}${clientName ? ` · ${clientName}` : ''}`,
      view: 'agenda',
      dedupeKey: `agenda-created:${created.id}`,
      dedupeWindowMs: 10000
    });

    return json(res, 201, {
      ok: true,
      type: 'meeting',
      item: created,
      createdCount: createdList.length,
      seriesId: created.seriesId || null,
      googleSyncError
    });
  }

  // 5. Enviar lembrete / confirmação via WhatsApp (com filterReply e supressão fail-closed)
  const remindMatch = pathname.match(/^\/api\/dashboard\/agenda\/([^/]+)\/remind$/);
  if (req.method === 'POST' && remindMatch) {
    const id = decodeURIComponent(remindMatch[1]);
    if (!agendaStore) return json(res, 503, { error: 'agenda_unavailable' });
    const ev = agendaStore.getById(id);
    if (!ev) return json(res, 404, { error: 'not_found' });

    const rawPhone = String(ev.phone || '').trim();
    if (!rawPhone || rawPhone.toLowerCase().startsWith('sim:')) {
      return json(res, 400, { error: 'valid_phone_required', message: 'Vincule um telefone real do WhatsApp ao compromisso antes de enviar o lembrete.' });
    }
    const cleanPhone = normalizePhone(rawPhone) || rawPhone.replace(/\D/g, '');
    const session = cleanPhone ? store?.get?.(cleanPhone) : null;
    if (session && (session.origin === 'simulation' || String(session.phone || '').startsWith('sim:'))) {
      return json(res, 400, { error: 'simulation_session_forbidden', message: 'Não é permitido enviar lembretes reais para sessões de simulação.' });
    }

    if (operationsStore?.isSuppressed) {
      try {
        const suppressed = await operationsStore.isSuppressed(cleanPhone);
        if (suppressed) {
          return json(res, 403, { error: 'contact_suppressed', message: 'Este contato está na lista de supressão e não pode receber mensagens.' });
        }
      } catch {
        return json(res, 503, { error: 'suppression_check_failed', message: 'Falha ao verificar lista de supressão. Envio bloqueado por segurança.' });
      }
    }

    if (typeof deliverReactivationReply !== 'function') {
      return json(res, 503, { error: 'whatsapp_delivery_unavailable', message: 'Canal de envio WhatsApp indisponível neste ambiente.' });
    }

    let body;
    try { body = await readBody(req); } catch { body = {}; }
    const firstName = String(ev.clientName || session?.clientName || '').trim().split(/\s+/)[0] || '';
    const greeting = firstName ? `Olá, ${firstName}!` : 'Olá!';
    const whenText = formatBrDateTime(ev.startAt, timezone);
    const locLine = ev.location ? `\nLocal/Link: ${ev.location}` : '';
    const defaultMsg = `${greeting} Passando para confirmar nosso compromisso *${ev.title}* em *${whenText}*.${locLine}\nQualquer imprevisto, pode me avisar por aqui.`;
    const customMsg = String(body?.message || '').trim();
    const filtered = filterReply(customMsg || defaultMsg, { strictPrices: true });
    if (filtered.blocked || !filtered.text) {
      return json(res, 422, { error: 'message_blocked_by_safety', violations: filtered.violations, message: 'Mensagem bloqueada pelas regras de segurança.' });
    }

    const target = session?.rawJid || cleanPhone;
    await deliverReactivationReply(target, filtered.text, session || null);
    const nowIso = new Date().toISOString();
    await agendaStore.update(ev.id, { remindedViaWhatsAppAt: nowIso });
    if (isRealLeadSession(cleanPhone, session)) {
      appendActivity(session, {
        type: 'crm_update',
        title: 'Lembrete de agenda enviado',
        detail: `${ev.title} (${whenText})`,
        actor: 'Painel',
        at: nowIso
      });
      session.updatedAt = nowIso;
      store?.markDirty?.();
    }
    return json(res, 200, { ok: true, sent: true, remindedViaWhatsAppAt: nowIso });
  }

  // 6. Atualizar / remarcar / remover item da agenda
  const itemMatch = pathname.match(/^\/api\/dashboard\/agenda\/([^/]+)$/);
  if (itemMatch) {
    const id = decodeURIComponent(itemMatch[1]);
    if (req.method === 'PATCH' || req.method === 'PUT') {
      let body;
      try { body = await readBody(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
      const itemType = String(body.type || (id.startsWith('rem_') ? 'reminder' : 'meeting')).toLowerCase();

      if (itemType === 'reminder') {
        if (!reminderStore?.updateStatus) return json(res, 503, { error: 'reminders_unavailable' });
        const updated = await reminderStore.updateStatus(id, String(body.status || 'completed'));
        if (!updated) return json(res, 404, { error: 'not_found' });
        return json(res, 200, { ok: true, item: updated });
      }

      if (itemType === 'commitment') {
        if (!liaRuntime?.available) return json(res, 503, { error: 'runtime_unavailable' });
        const act = body.status === 'cancelled' ? 'cancel' : 'fulfill';
        const updated = act === 'cancel'
          ? await liaRuntime.commitments.cancel(id)
          : await liaRuntime.commitments.fulfill(id);
        return json(res, 200, { ok: true, item: updated });
      }

      if (!agendaStore) return json(res, 503, { error: 'agenda_unavailable' });
      const existing = agendaStore.getById(id);
      if (!existing) return json(res, 404, { error: 'not_found' });

      // Verifica conflito ao remarcar data/hora ou alterar duração
      if ((body.startAt !== undefined || body.durationMinutes !== undefined) && body.status !== 'cancelled' && body.allowConflict !== true) {
        const nextStart = body.startAt !== undefined ? body.startAt : existing.startAt;
        const nextDur = body.durationMinutes !== undefined ? Number(body.durationMinutes) : existing.durationMinutes;
        const conflicts = agendaStore.findConflicts({ startAt: nextStart, durationMinutes: nextDur, excludeId: id });
        if (conflicts.length > 0) {
          const suggestedSlots = agendaStore.suggestFreeSlots({
            fromDate: nextStart,
            days: 5,
            durationMinutes: nextDur,
            hoursConfig: rawHours,
            timezone,
            maxSuggestions: 4
          });
          return json(res, 409, {
            ok: false,
            error: 'schedule_conflict',
            message: `Conflito de horário com "${conflicts[0].title}".`,
            conflicts: conflicts.map(c => ({ id: c.id, title: c.title, startAt: c.startAt, endAt: c.endAt })),
            suggestedSlots
          });
        }
      }

      if (body.status === 'cancelled' && existing.googleEventId) {
        await toolGerenciarAgenda.execute(
          { action: 'cancelar_evento', eventId: existing.googleEventId },
          { actor: 'owner', botConfig }
        ).catch(() => {});
      }

      const updated = await agendaStore.update(id, body);

      // Mantém CRM sincronizado ao remarcar
      if (body.startAt && updated?.phone) {
        const cleanPhone = normalizePhone(updated.phone) || updated.phone.replace(/\D/g, '');
        const session = cleanPhone ? store?.get?.(cleanPhone) : null;
        if (isRealLeadSession(cleanPhone, session)) {
          const nowIso = new Date().toISOString();
          session.nextFollowUpAt = updated.startAt;
          appendActivity(session, {
            type: 'crm_update',
            title: 'Compromisso remarcado',
            detail: `${updated.title} → ${formatBrDateTime(updated.startAt, timezone)}`,
            actor: 'Painel',
            at: nowIso
          });
          session.updatedAt = nowIso;
          store?.markDirty?.();
        }
      }

      return json(res, 200, { ok: true, item: updated });
    }

    if (req.method === 'DELETE') {
      if (id.startsWith('rem_')) {
        const updated = await reminderStore?.updateStatus?.(id, 'cancelled');
        if (!updated) return json(res, 404, { error: 'not_found' });
        return json(res, 200, { ok: true, id });
      }
      if (id.startsWith('gcal:')) {
        const eventId = id.slice(5);
        const gRes = await toolGerenciarAgenda.execute({ action: 'cancelar_evento', eventId }, { actor: 'owner', botConfig });
        return json(res, gRes?.success ? 200 : 400, { ok: Boolean(gRes?.success), error: gRes?.error || null });
      }
      const existing = agendaStore?.getById?.(id);
      if (!existing) return json(res, 404, { error: 'not_found' });
      if (existing.googleEventId) {
        await toolGerenciarAgenda.execute({ action: 'cancelar_evento', eventId: existing.googleEventId }, { actor: 'owner', botConfig }).catch(() => {});
      }
      await agendaStore.remove(id);
      return json(res, 200, { ok: true, id });
    }
  }

  return false;
}

