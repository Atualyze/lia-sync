import { notificationHub as defaultNotificationHub } from '../notifications.mjs';

/**
 * Automações nativas por mudança de estágio no funil do CRM.
 */
export function applyStageAutomations({
  session,
  newStage = '',
  botConfig = {},
  notifyAdmin = null,
  notificationHub = defaultNotificationHub,
  now = () => Date.now()
} = {}) {
  const stage = String(newStage || '').trim().toLowerCase();
  if (!session || !stage) return { matched: 0, addedTags: [], notified: false, desktopNotified: false };
  const rules = Array.isArray(botConfig?.crm?.stageAutomations) ? botConfig.crm.stageAutomations : [];
  const matching = rules.filter(r => r && String(r.stage || '').trim().toLowerCase() === stage && r.enabled !== false);

  const addedTags = [];
  let notified = false;
  let desktopNotified = false;
  if (!Array.isArray(session.tags)) session.tags = [];

  const label = session.clientName || session.contactName || session.name || 'Contato';
  const dealVal = Number(session.dealValue || 0);

  for (const rule of matching) {
    for (const rawTag of Array.isArray(rule.addTags) ? rule.addTags : []) {
      const tag = String(rawTag || '').trim().slice(0, 40);
      if (tag && !session.tags.includes(tag)) {
        session.tags.push(tag);
        addedTags.push(tag);
      }
    }
    const followUpHours = Number(rule.followUpHours);
    if (Number.isFinite(followUpHours) && followUpHours > 0) {
      session.nextFollowUpAt = new Date(now() + followUpHours * 3600_000).toISOString();
    }
    if (rule.notifyAdmin === true) {
      if (typeof notifyAdmin === 'function') {
        notified = true;
        Promise.resolve(
          notifyAdmin(`📌 *CRM:* *${label}* avançou para o estágio *${stage}*.`)
        ).catch(() => {});
      }
      if (notificationHub && typeof notificationHub.emit === 'function') {
        desktopNotified = true;
        notificationHub.emit({
          type: 'system_alert',
          severity: stage === 'fechado' ? 'success' : 'info',
          title: `CRM: ${label} avançou para ${stage}`,
          body: dealVal > 0
            ? `Oportunidade de R$ ${dealVal.toFixed(2)} movida para ${stage}.`
            : `Etapa atualizada no funil comercial.`,
          view: 'funnel',
          dedupeKey: `crm-stage:${session.phone || label}:${stage}`,
          dedupeWindowMs: 300_000
        });
      }
    }
  }

  // Notificação nativa automática para marcos comerciais de alto impacto mesmo sem regra manual
  if (!desktopNotified && notificationHub && typeof notificationHub.emit === 'function' && (stage === 'fechado' || (stage === 'negociacao' && dealVal > 0))) {
    desktopNotified = true;
    notificationHub.emit({
      type: 'system_alert',
      severity: stage === 'fechado' ? 'success' : 'info',
      title: stage === 'fechado' ? `Negócio fechado: ${label}` : `Negociação ativa: ${label}`,
      body: dealVal > 0
        ? `Valor estimado de R$ ${dealVal.toFixed(2)} em ${stage}.`
        : `Lead avançou para ${stage} no funil.`,
      view: 'funnel',
      dedupeKey: `crm-milestone:${session.phone || label}:${stage}`,
      dedupeWindowMs: 600_000
    });
  }

  return { matched: matching.length, addedTags, notified, desktopNotified };
}
