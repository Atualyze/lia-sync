import { FAQ, findFaqInItems } from '../knowledge.mjs';
import { findMatchingKnowledgeBasesSync, findGuidanceKnowledgeSync, getRelevantKnowledgeBaseContentSync, listKnowledgeBasesSync } from '../knowledge-bases.mjs';

/**
 * Tool: consultar_base_conhecimento
 * Permite à Lia buscar na base de conhecimento FAQ da empresa e nos dossiês Markdown cadastrados
 */
export const toolConsultarBaseConhecimento = {
  name: 'consultar_base_conhecimento',
  description: 'Consulta informações institucionais, políticas, horários, serviços, dossiês de sistemas (ex: Clubinho HomeVet) e regras da empresa na base de conhecimento oficial.',
  parameters: {
    type: 'OBJECT',
    properties: {
      termo: {
        type: 'STRING',
        description: 'Termo de busca, pergunta ou palavra-chave sobre a empresa, sistema ou serviço.'
      }
    },
    required: ['termo']
  },
  async execute({ termo }, context = {}) {
    const rawFaq = (context.botConfig?.knowledge?.faq || FAQ || []).filter(item => item?.enabled !== false);

    if (context.actor === 'client') {
      const session = context.session || {};
      const kbIds = [...new Set([
        ...(Array.isArray(session.knowledgeBaseIds) ? session.knowledgeBaseIds : []),
        ...(session.knowledgeBaseId ? [session.knowledgeBaseId] : [])
      ].map(x => String(x || '').trim()).filter(Boolean))];
      const allKbs = listKnowledgeBasesSync();
      const assignedKbs = (session.supportModeEnabled || kbIds.length)
        ? kbIds.map(id => allKbs.find(kb => kb.id === id && !kb.copilotOnly)).filter(kb => kb?.content)
        : [];
      if (assignedKbs.length) {
        const perMax = assignedKbs.length > 1 ? Math.max(2000, Math.floor(7500 / assignedKbs.length)) : 6500;
        let hasDirectKbMatch = false;
        const excerpts = assignedKbs.map(kb => {
          const relevant = getRelevantKnowledgeBaseContentSync(kb.id, termo, undefined, { maxChars: perMax, maxSections: 8 });
          const text = relevant?.content || kb.content.slice(0, 1800);
          if (!text.includes('[Demais seções disponíveis na base vinculada; consulte somente se necessário.]')) {
            hasDirectKbMatch = true;
          }
          return `[${kb.title} v${kb.version}]\n${text}`;
        });
        const faqAnswer = !hasDirectKbMatch ? findFaqInItems(termo, rawFaq) : null;
        return {
          found: true,
          termo,
          base: assignedKbs.map(k => k.title).join(', '),
          versao: assignedKbs[0].version,
          resposta: faqAnswer
            ? `[FAQ Oficial]\n${faqAnswer}\n\n---\n\n${excerpts.join('\n\n---\n\n')}`
            : excerpts.join('\n\n---\n\n')
        };
      }

      const answer = findFaqInItems(termo, rawFaq);
      if (answer) {
        return { found: true, termo, resposta: answer };
      }
      if (!session.knowledgeBaseId) {
        const guidance = findGuidanceKnowledgeSync(termo, undefined, { maxChars: 3000 });
        if (guidance?.content) {
          return {
            found: true,
            termo,
            base: guidance.title,
            versao: guidance.version,
            resposta: guidance.content
          };
        }
      }
      return { found: false, termo, mensagem: 'Nenhum item espec\u00edfico encontrado na base.' };
    }

    const matchedKbs = findMatchingKnowledgeBasesSync(termo, undefined, {
      includeCopilotOnly: true,
      limit: 2,
      maxChars: 10000,
      maxSections: 12
    });
    if (matchedKbs.length > 0) {
      const combined = matchedKbs
        .map(kb => `[${kb.title} v${kb.version}]\n${kb.content}`)
        .join('\n\n---\n\n')
        .slice(0, 12000);
      return {
        found: true,
        termo,
        base: matchedKbs.map(k => k.title).join(', '),
        versao: matchedKbs[0].version,
        resposta: combined
      };
    }

    const sessionKbId = context.session?.knowledgeBaseId;
    if (sessionKbId) {
      const linked = getRelevantKnowledgeBaseContentSync(sessionKbId, termo, undefined, { maxChars: 10000, maxSections: 12 });
      if (linked && linked.content) {
        return {
          found: true,
          termo,
          base: linked.title,
          versao: linked.version,
          resposta: linked.content.slice(0, 12000)
        };
      }
    }

    const answer = findFaqInItems(termo, rawFaq);
    if (answer) {
      return {
        found: true,
        termo,
        resposta: answer
      };
    }
    return {
      found: false,
      termo,
      mensagem: 'Nenhum item específico encontrado na base. Siga a postura padrão de recepção.'
    };
  }
};
