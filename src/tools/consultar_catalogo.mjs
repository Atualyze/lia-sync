export const toolConsultarCatalogo = {
  name: 'consultar_catalogo',
  description: 'Consulta somente leitura do catálogo oficial de produtos e serviços ativos da empresa no banco de dados (preços oficiais, descrições, categorias e atributos personalizados visíveis para a IA). Use sempre que o cliente ou responsável perguntar sobre produtos, serviços, pacotes, diferenciais ou preços oficiais.',
  parameters: {
    type: 'OBJECT',
    properties: {
      query: {
        type: 'STRING',
        description: 'Termo de busca opcional (nome do produto/serviço, categoria, SKU, tag ou característica). Deixe vazio para listar os itens ativos.'
      },
      tipo: {
        type: 'STRING',
        enum: ['todos', 'produto', 'servico'],
        description: 'Filtra por tipo de item: todos, produto ou servico.'
      },
      categoria: {
        type: 'STRING',
        description: 'Filtra por categoria específica (opcional).'
      },
      limite: {
        type: 'INTEGER',
        description: 'Quantidade máxima de itens a retornar (padrão 10, máximo 20).'
      }
    }
  },
  async execute(args = {}, context = {}) {
    const catalogStore = context.catalogStore;
    if (!catalogStore) {
      return {
        success: true,
        configured: false,
        found: false,
        totalActive: 0,
        categories: [],
        items: [],
        orientacao: 'Catálogo indisponível neste ambiente. Não invente preços ou condições; oriente com segurança ou consulte o responsável.'
      };
    }
    const result = await catalogStore.searchForAI({
      query: String(args.query || ''),
      itemType: String(args.tipo || 'todos'),
      category: String(args.categoria || ''),
      limit: Number.isInteger(args.limite) ? args.limite : 10
    });
    if (!result.configured) {
      return {
        success: true,
        configured: false,
        found: false,
        totalActive: 0,
        categories: [],
        items: [],
        orientacao: 'O catálogo oficial ainda não está conectado ao banco de dados. Não invente valores ou especificações.'
      };
    }
    if (result.unavailable) {
      return {
        success: false,
        code: 'catalog_unavailable',
        error: 'Não foi possível consultar o catálogo oficial no banco de dados agora.'
      };
    }
    return {
      success: true,
      configured: true,
      found: result.items.length > 0,
      totalActive: result.totalActive,
      categories: result.categories,
      items: result.items,
      orientacao: 'Responda dúvidas usando apenas os dados retornados acima. Informe somente preços oficiais de itens ativos. Para itens marcados como "Sob consulta" ou não encontrados, nunca invente valores nem gere cobrança/proposta automaticamente.'
    };
  }
};
