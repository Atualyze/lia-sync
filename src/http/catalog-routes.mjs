import { json, readBody, NOT_HANDLED } from './utils.mjs';

const ITEM_ID_RE = /^\/api\/dashboard\/catalog\/items\/([0-9a-f-]{36})$/i;
const ITEM_DUPLICATE_RE = /^\/api\/dashboard\/catalog\/items\/([0-9a-f-]{36})\/duplicate$/i;
const FIELD_ID_RE = /^\/api\/dashboard\/catalog\/fields\/([0-9a-f-]{36})$/i;

function isAdminRole(authContext) {
  return String(authContext?.role || '').toLowerCase() === 'admin';
}

function sendCatalogError(res, err) {
  const status = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
  const code = String(err?.code || 'catalog_internal_error');
  const message = status >= 500 && code === 'catalog_internal_error'
    ? 'Erro interno ao processar o catálogo.'
    : String(err?.message || 'Erro ao processar solicitação do catálogo.');
  return json(res, status, { ok: false, error: code, message });
}

async function auditCatalog(operationsStore, authContext, action, entityType, entityId, metadata = {}) {
  if (typeof operationsStore?.audit !== 'function') return;
  await operationsStore.audit({
    actorId: authContext?.userId || null,
    action,
    entityType,
    entityId: entityId || null,
    metadata
  }).catch(() => {});
}

export async function handleCatalogRoutes({ req, res, u, catalogStore = null, operationsStore = null, authContext = {} }) {
  if (u.pathname !== '/api/dashboard/catalog' && !u.pathname.startsWith('/api/dashboard/catalog/')) {
    return NOT_HANDLED;
  }

  // GET /api/dashboard/catalog (operator+)
  if (req.method === 'GET' && u.pathname === '/api/dashboard/catalog') {
    if (!catalogStore) {
      return json(res, 200, {
        ok: true,
        configured: false,
        persistence: 'unconfigured',
        items: [],
        fields: [],
        categories: [],
        stats: { total: 0, active: 0, inactive: 0, products: 0, services: 0, customFields: 0 }
      });
    }
    try {
      const snapshot = await catalogStore.getSnapshot({
        force: u.searchParams.get('fresh') === '1',
        search: u.searchParams.get('search') || '',
        itemType: u.searchParams.get('type') || 'all',
        category: u.searchParams.get('category') || 'all',
        status: u.searchParams.get('status') || 'all'
      });
      return json(res, 200, { ok: true, ...snapshot });
    } catch (err) {
      return sendCatalogError(res, err);
    }
  }

  // Todas as mutações de catálogo exigem papel admin e banco configurado (fail-closed).
  if (!isAdminRole(authContext)) {
    return json(res, 403, { ok: false, error: 'dashboard_role_not_authorized', requiredRole: 'admin' });
  }
  if (!catalogStore?.enabled) {
    return json(res, 503, {
      ok: false,
      error: 'catalog_persistence_unavailable',
      message: 'Configure o Supabase (SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY) para criar ou editar o catálogo.'
    });
  }

  // POST /api/dashboard/catalog/items
  if (req.method === 'POST' && u.pathname === '/api/dashboard/catalog/items') {
    try {
      const body = await readBody(req);
      const item = await catalogStore.createItem(body);
      await auditCatalog(operationsStore, authContext, 'catalog_item_created', 'catalog_item', item.id, {
        itemType: item.itemType,
        pricingMode: item.pricingMode,
        active: item.active
      });
      return json(res, 201, { ok: true, item });
    } catch (err) {
      return sendCatalogError(res, err);
    }
  }

  // POST /api/dashboard/catalog/items/:id/duplicate
  const dupMatch = u.pathname.match(ITEM_DUPLICATE_RE);
  if (req.method === 'POST' && dupMatch) {
    try {
      const item = await catalogStore.duplicateItem(dupMatch[1]);
      await auditCatalog(operationsStore, authContext, 'catalog_item_duplicated', 'catalog_item', item.id, {
        sourceId: dupMatch[1],
        itemType: item.itemType
      });
      return json(res, 201, { ok: true, item });
    } catch (err) {
      return sendCatalogError(res, err);
    }
  }

  // PATCH / DELETE /api/dashboard/catalog/items/:id
  const itemMatch = u.pathname.match(ITEM_ID_RE);
  if (itemMatch) {
    const id = itemMatch[1];
    if (req.method === 'PATCH') {
      try {
        const body = await readBody(req);
        const item = await catalogStore.updateItem(id, body);
        await auditCatalog(operationsStore, authContext, 'catalog_item_updated', 'catalog_item', item.id, {
          itemType: item.itemType,
          pricingMode: item.pricingMode,
          active: item.active
        });
        return json(res, 200, { ok: true, item });
      } catch (err) {
        return sendCatalogError(res, err);
      }
    }
    if (req.method === 'DELETE') {
      try {
        const result = await catalogStore.deleteItem(id);
        await auditCatalog(operationsStore, authContext, 'catalog_item_deleted', 'catalog_item', id, {});
        return json(res, 200, { ok: true, ...result });
      } catch (err) {
        return sendCatalogError(res, err);
      }
    }
  }

  // POST /api/dashboard/catalog/fields
  if (req.method === 'POST' && u.pathname === '/api/dashboard/catalog/fields') {
    try {
      const body = await readBody(req);
      const field = await catalogStore.createField(body);
      await auditCatalog(operationsStore, authContext, 'catalog_field_created', 'catalog_field', field.id, {
        fieldKey: field.fieldKey,
        fieldType: field.fieldType,
        appliesTo: field.appliesTo,
        visibleToAi: field.visibleToAi
      });
      return json(res, 201, { ok: true, field });
    } catch (err) {
      return sendCatalogError(res, err);
    }
  }

  // PATCH / DELETE /api/dashboard/catalog/fields/:id
  const fieldMatch = u.pathname.match(FIELD_ID_RE);
  if (fieldMatch) {
    const id = fieldMatch[1];
    if (req.method === 'PATCH') {
      try {
        const body = await readBody(req);
        const field = await catalogStore.updateField(id, body);
        await auditCatalog(operationsStore, authContext, 'catalog_field_updated', 'catalog_field', field.id, {
          fieldKey: field.fieldKey,
          fieldType: field.fieldType,
          appliesTo: field.appliesTo,
          visibleToAi: field.visibleToAi
        });
        return json(res, 200, { ok: true, field });
      } catch (err) {
        return sendCatalogError(res, err);
      }
    }
    if (req.method === 'DELETE') {
      try {
        const result = await catalogStore.deleteField(id);
        await auditCatalog(operationsStore, authContext, 'catalog_field_deleted', 'catalog_field', id, {
          fieldKey: result.fieldKey
        });
        return json(res, 200, { ok: true, ...result });
      } catch (err) {
        return sendCatalogError(res, err);
      }
    }
  }

  return json(res, 404, { ok: false, error: 'catalog_route_not_found' });
}
