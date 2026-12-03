import { Router, Request, Response } from 'express';
import Database from 'better-sqlite3';
import { InventoryProService, InventoryActor } from './inventory-pro.service.js';

export function createInventoryProRouter(db: Database.Database, authenticateToken: any) {
  const router = Router();
  const service = new InventoryProService(db);

  router.use(authenticateToken);

  const getContext = (req: Request): { userId: number; actor: InventoryActor } => {
    const u = (req as any).user || {};
    const userId = Number(u.owner_id || u.id || 1);
    const role = String(u.role || 'admin').toLowerCase();
    const isAdmin = !u.is_employee || role === 'admin' || role === 'administrador' || role === 'gerente';
    return {
      userId,
      actor: {
        id: Number(u.id || userId),
        name: String(u.name || u.username || u.email || 'Operador'),
        role,
        isAdmin
      }
    };
  };

  router.get('/dashboard', (req: Request, res: Response) => {
    try {
      const { userId } = getContext(req);
      const sessionId = req.query.session_id ? Number(req.query.session_id) : undefined;
      res.json(service.getDashboard(userId, sessionId));
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Erro ao carregar dashboard.' });
    }
  });

  router.get('/sessions', (req: Request, res: Response) => {
    try {
      const { userId } = getContext(req);
      res.json({ sessions: service.listSessions(userId) });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Erro ao listar sessões.' });
    }
  });

  router.post('/sessions', (req: Request, res: Response) => {
    try {
      const { userId, actor } = getContext(req);
      const session = service.createSession(userId, actor, req.body || {});
      res.json({ session });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Erro ao criar sessão.' });
    }
  });

  router.get('/sessions/:id', (req: Request, res: Response) => {
    try {
      const { userId } = getContext(req);
      res.json(service.getSessionDetail(userId, Number(req.params.id)));
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Erro ao consultar sessão.' });
    }
  });

  router.patch('/sessions/:id/status', (req: Request, res: Response) => {
    try {
      const { userId, actor } = getContext(req);
      const session = service.updateSessionStatus(userId, actor, Number(req.params.id), req.body?.status, req.body?.notes);
      res.json({ session });
    } catch (err: any) {
      res.status(403).json({ error: err?.message || 'Erro ao atualizar status da sessão.' });
    }
  });

  router.post('/sessions/:id/approve', (req: Request, res: Response) => {
    try {
      const { userId, actor } = getContext(req);
      const result = service.approveSession(userId, actor, Number(req.params.id), req.body || {});
      res.json(result);
    } catch (err: any) {
      res.status(403).json({ error: err?.message || 'Erro ao aprovar sessão.' });
    }
  });

  router.get('/search', (req: Request, res: Response) => {
    try {
      const { userId } = getContext(req);
      const q = String(req.query.q || '');
      const limit = Number(req.query.limit || 30);
      res.json({ products: service.searchProducts(userId, q, limit) });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Erro ao buscar produtos.' });
    }
  });

  router.post('/counts', (req: Request, res: Response) => {
    try {
      const { userId, actor } = getContext(req);
      const result = service.recordCount(userId, actor, req.body || {});
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Erro ao registrar contagem.' });
    }
  });

  router.post('/sync', (req: Request, res: Response) => {
    try {
      const { userId, actor } = getContext(req);
      const result = service.syncOfflineCounts(userId, actor, req.body?.counts || []);
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Erro ao sincronizar contagens offline.' });
    }
  });

  router.post('/adjust', (req: Request, res: Response) => {
    try {
      const { userId, actor } = getContext(req);
      const result = service.individualAdjust(userId, actor, req.body || {});
      res.json(result);
    } catch (err: any) {
      res.status(403).json({ error: err?.message || 'Erro ao realizar ajuste individual.' });
    }
  });

  router.get('/location-audit', (req: Request, res: Response) => {
    try {
      const { userId } = getContext(req);
      const sessionId = Number(req.query.session_id || 0);
      const location = String(req.query.location || '');
      res.json(service.getLocationAudit(userId, sessionId, location));
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Erro na auditoria por localização.' });
    }
  });

  router.get('/without-barcode', (req: Request, res: Response) => {
    try {
      const { userId } = getContext(req);
      res.json({ products: service.getProductsWithoutBarcode(userId) });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Erro ao listar produtos sem código de barras.' });
    }
  });

  router.get('/audit-history', (req: Request, res: Response) => {
    try {
      const { userId } = getContext(req);
      res.json({ history: service.getAuditHistory(userId) });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Erro ao obter histórico de auditoria.' });
    }
  });

  return router;
}
