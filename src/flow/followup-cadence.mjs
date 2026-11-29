import { filterReply } from '../safety.mjs';
import { avaliarJanelaDeAtendimento } from '../business-hours.mjs';
import { renderQuickReplyTemplate } from '../crm/crm-engine.mjs';
import { isHumanHandoffActive } from './human-handoff-state.mjs';

const SKIP_STAGES = new Set(['transferido', 'fechado', 'perdido']);

/**
 * Avalia e executa um passo da cadência de follow-up para sessões ociosas.
 * Protegida por supressão (opt-out), janela de expediente e filterReply.
 * Cada passo define: { delayMinutes, stageFilter?, message }.
 * Retorna { sent, skipped, blockedByHours, results }.
 */
export async function runFollowUpCadence({
  sessions = {},
  cadence = [],
  now = Date.now(),
  maxDaily = 30,
  sendText,
  onSent = null,
  isSuppressed = null,
  hoursConfig = null,
  generateContextualMessage = null
}) {
  const steps = (Array.isArray(cadence) ? cadence : [])
    .filter((s) => Number(s?.delayMinutes) > 0 && String(s?.message || '').trim())
    .sort((a, b) => Number(a.delayMinutes) - Number(b.delayMinutes));

  if (!steps.length || typeof sendText !== 'function') {
    return { sent: 0, skipped: 0, blockedByHours: false, results: [] };
  }

  // Portão de expediente: nunca dispara cadência fora do horário configurado
  if (hoursConfig && hoursConfig.enabled === true) {
    const windowCheck = avaliarJanelaDeAtendimento(hoursConfig, new Date(now));
    if (windowCheck && windowCheck.isOpen === false) {
      return {
        sent: 0,
        skipped: Object.keys(sessions || {}).length,
        blockedByHours: true,
        results: []
      };
    }
  }

  let sent = 0;
  let skipped = 0;
  const results = [];

  for (const [key, session] of Object.entries(sessions)) {
    if (sent >= maxDaily) break;
    if (!session || key.startsWith('sim:') || session.origin === 'simulation' || session.notALead) {
      skipped++;
      continue;
    }
    if (isHumanHandoffActive(session)) {
      skipped++;
      continue;
    }
    const stage = String(session.funnelStage || 'novo').toLowerCase();
    if (SKIP_STAGES.has(stage)) {
      skipped++;
      continue;
    }

    const target = session.jid || session.phone || key;
    if (typeof isSuppressed === 'function') {
      let suppressed;
      try {
        suppressed = Boolean(await isSuppressed(session.phone || key));
      } catch {
        // Fail-closed: erro ao verificar supressão impede envio automático
        suppressed = true;
      }
      if (suppressed) {
        skipped++;
        continue;
      }
    }

    const history = Array.isArray(session.history) ? session.history : [];
    const lastMsg = history.length ? history[history.length - 1] : null;
    if (!lastMsg) {
      skipped++;
      continue;
    }

    // Só envia follow-up se a última mensagem foi do bot (lead parou de responder)
    const lastRole = lastMsg.role || (lastMsg.fromMe ? 'assistant' : 'user');
    if (lastRole === 'user') {
      skipped++;
      continue;
    }

    const lastAt = Date.parse(session.updatedAt || lastMsg.timestamp || lastMsg.createdAt || '');
    if (!Number.isFinite(lastAt)) {
      skipped++;
      continue;
    }

    const idleMinutes = (now - lastAt) / 60000;
    const currentStepIdx = Number(session.cadenceStep || 0);
    const nextStep = steps[currentStepIdx];
    if (!nextStep) {
      skipped++;
      continue;
    }
    if (nextStep.stageFilter && nextStep.stageFilter !== 'all' && nextStep.stageFilter !== stage) {
      skipped++;
      continue;
    }
    if (idleMinutes < Number(nextStep.delayMinutes)) {
      skipped++;
      continue;
    }

    const topicHint = session.clientMemory?.lastNeed
      || session.conversationState?.need
      || session.contextSummary
      || 'nosso atendimento';
    let rawMessage = renderQuickReplyTemplate(String(nextStep.message), {
      name: session.clientName || session.contactName || session.name || '',
      company: session.clientMemory?.company || '',
      topic: topicHint,
      stage
    });

    if (typeof generateContextualMessage === 'function') {
      try {
        const contextual = await generateContextualMessage(session, nextStep, rawMessage);
        if (typeof contextual === 'string' && contextual.trim()) {
          rawMessage = contextual.trim();
        }
      } catch {
        // Fallback seguro para o template personalizado
      }
    }

    const filtered = filterReply(rawMessage, { strictPrices: false });
    if (filtered && typeof filtered === 'object' && filtered.blocked) {
      skipped++;
      continue;
    }
    const text = typeof filtered === 'string' ? filtered : (filtered?.text || rawMessage);
    if (!String(text || '').trim()) {
      skipped++;
      continue;
    }

    await sendText(target, text);
    session.cadenceStep = currentStepIdx + 1;
    session.lastCadenceAt = new Date(now).toISOString();
    session.updatedAt = new Date(now).toISOString();
    sent++;
    results.push({ phone: session.phone || key, step: session.cadenceStep, delayMinutes: nextStep.delayMinutes });
    onSent?.(session, nextStep);
  }

  return { sent, skipped, blockedByHours: false, results };
}
