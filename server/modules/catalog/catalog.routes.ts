// server/modules/catalog/catalog.routes.ts
// Public & Admin API routes for Kombat Shop 3.0

import { Router, Request, Response, NextFunction } from "express";
import { CatalogService } from "./catalog.service.js";

export interface CatalogRouterDeps {
  service: CatalogService;
  authenticateToken: (req: Request, res: Response, next: NextFunction) => void;
  requirePermission: (permission: string) => (req: Request, res: Response, next: NextFunction) => void;
  hasPermission: (user: any, permission: string) => boolean;
}

const getBaseUrl = (req: Request) => {
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'https';
  const host = req.get('host') || 'localhost:3000';
  return `${proto}://${host}`;
};

export function createPublicCatalogRouter(service: CatalogService): Router {
  const router = Router();

  router.get('/settings', (_req, res) => {
    try {
      res.json(service.getSettings());
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  router.get('/filters', (req, res) => {
    try {
      res.json(service.getFiltersMetadata(getBaseUrl(req)));
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  router.get('/products', (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : undefined;
      const result = service.queryPublicProducts(getBaseUrl(req), {
        q,
        category: typeof req.query.category === 'string' ? req.query.category : undefined,
        brand: typeof req.query.brand === 'string' ? req.query.brand : undefined,
        motoBrand: typeof req.query.motoBrand === 'string' ? req.query.motoBrand : undefined,
        motoModel: typeof req.query.motoModel === 'string' ? req.query.motoModel : undefined,
        motoYear: req.query.motoYear ? Number(req.query.motoYear) : undefined,
        minPrice: req.query.minPrice ? Number(req.query.minPrice) : undefined,
        maxPrice: req.query.maxPrice ? Number(req.query.maxPrice) : undefined,
        availability: typeof req.query.availability === 'string' ? req.query.availability : undefined,
        promoOnly: req.query.promo === 'true',
        featuredOnly: req.query.featured === 'true',
        sort: typeof req.query.sort === 'string' ? req.query.sort : 'relevancia',
        page: req.query.page ? Number(req.query.page) : 1,
        pageSize: req.query.pageSize ? Number(req.query.pageSize) : 24
      });

      if (q && q.trim().length >= 2 && Number(req.query.page || 1) === 1) {
        service.trackEvent(result.total === 0 ? 'SEARCH_EMPTY' : 'SEARCH', null, q.trim(), String(req.query.source || 'catalogo'));
      }

      res.json(result);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  router.get('/suggestions', (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      res.json(service.getSearchSuggestions(getBaseUrl(req), q));
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  router.get('/products/:slugOrId', (req, res) => {
    try {
      const data = service.getPublicProductBySlugOrId(getBaseUrl(req), req.params.slugOrId);
      if (!data) return res.status(404).json({ error: 'Produto não encontrado no catálogo público.' });
      service.trackEvent('VIEW_PRODUCT', data.product.id, null, String(req.query.source || 'direto'));
      res.json(data);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  router.post('/events', (req, res) => {
    try {
      const { event_type, product_id, query_text, source } = req.body || {};
      const allowed = ['VIEW_CATALOG', 'VIEW_PRODUCT', 'SHARE', 'WHATSAPP_CLICK', 'CART_START'];
      if (allowed.includes(event_type)) {
        service.trackEvent(event_type, product_id ? Number(product_id) : null, query_text || null, source || 'direto');
      }
      res.json({ success: true });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  router.post('/orders', (req, res) => {
    try {
      const result = service.createPublicOrder(req.body || {});
      res.json(result);
    } catch (e: any) {
      res.status(400).json({ error: e.message || 'Erro ao finalizar pedido.' });
    }
  });

  router.post('/ozzy', (req, res) => {
    try {
      const { message, moto } = req.body || {};
      res.json(service.askOzzy(getBaseUrl(req), String(message || ''), moto));
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  return router;
}

export function createAdminCatalogRouter(deps: CatalogRouterDeps): Router {
  const router = Router();
  const { service, authenticateToken, requirePermission } = deps;

  router.get('/settings', authenticateToken, (_req, res) => {
    try {
      res.json(service.getSettings());
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  router.put('/settings', authenticateToken, requirePermission('settings:manage'), (req, res) => {
    try {
      res.json(service.updateSettings(req.body || {}));
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  });

  router.put('/products/:id', authenticateToken, requirePermission('stock:adjust'), (req, res) => {
    try {
      res.json(service.updateAdminProductFlags(Number(req.params.id), req.body || {}));
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  });

  router.get('/orders', authenticateToken, (req, res) => {
    try {
      const status = typeof req.query.status === 'string' ? req.query.status : undefined;
      res.json(service.getAdminOrders(status));
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  router.patch('/orders/:id/status', authenticateToken, (req, res) => {
    try {
      res.json(service.updateOrderStatus(Number(req.params.id), String(req.body?.status || '')));
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  });

  router.post('/orders/:id/convert-quote', authenticateToken, (req, res) => {
    try {
      res.json(service.convertOrderToQuote(Number(req.params.id), req.user!.id));
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  });

  router.post('/orders/:id/convert-sale', authenticateToken, requirePermission('sales:create'), (req, res) => {
    try {
      res.json(service.convertOrderToSale(Number(req.params.id), req.user!.id, req.user!.username));
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  });

  router.get('/stats', authenticateToken, (_req, res) => {
    try {
      res.json(service.getAdminStats());
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  return router;
}
