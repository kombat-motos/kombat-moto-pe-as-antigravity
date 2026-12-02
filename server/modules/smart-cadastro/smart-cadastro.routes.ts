import { Router, Request, Response } from 'express';
import Database from 'better-sqlite3';
import { SmartCadastroService } from './smart-cadastro.service.js';

export function createSmartCadastroRouter(db: Database.Database, authenticateToken: any) {
  const router = Router();
  const service = new SmartCadastroService(db);

  router.use(authenticateToken);

  const getUserId = (req: Request): number => {
    const u = (req as any).user;
    return Number(u?.owner_id || u?.id || 1);
  };

  router.get('/lookup-barcode', (req: Request, res: Response) => {
    try {
      const barcode = String(req.query.barcode || '').trim();
      const result = service.lookupBarcode(getUserId(req), barcode);
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Erro ao consultar código de barras.' });
    }
  });

  router.post('/check-duplicates', (req: Request, res: Response) => {
    try {
      const candidates = service.checkDuplicates(getUserId(req), req.body || {});
      res.json({ duplicates: candidates, has_duplicates: candidates.length > 0 });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Erro ao verificar duplicidades.' });
    }
  });

  router.post('/interpret-ia', async (req: Request, res: Response) => {
    try {
      const result = await service.interpretWithOzzyIA(getUserId(req), req.body || {});
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Erro ao interpretar etiqueta com Ozzy IA.' });
    }
  });

  router.post('/parse-xml', (req: Request, res: Response) => {
    try {
      const xml = String(req.body?.xml || '');
      const result = service.parseAndMatchNfeXml(getUserId(req), xml);
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Erro ao interpretar XML da NF-e.' });
    }
  });

  router.post('/import-xml', (req: Request, res: Response) => {
    try {
      const result = service.confirmXmlImport(getUserId(req), req.body || {});
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Erro ao importar itens do XML.' });
    }
  });

  router.post('/record-event', (req: Request, res: Response) => {
    try {
      service.recordEvent(getUserId(req), req.body || { source: 'manual' });
      res.json({ success: true });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Erro ao registrar telemetria.' });
    }
  });

  router.get('/stats', (req: Request, res: Response) => {
    try {
      const stats = service.getStats(getUserId(req));
      res.json(stats);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Erro ao obter estatísticas.' });
    }
  });

  return router;
}
