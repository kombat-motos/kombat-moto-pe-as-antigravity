// server/modules/services/services.routes.ts
import { Router, Request, Response } from 'express';
import { ServicesService } from './services.service.js';

export interface ServicesRouterDeps {
  service: ServicesService;
  authenticateToken: any;
  requirePermission?: any;
  hasPermission?: (user: any, mod: string, action: string) => boolean;
}

export function createServicesCenterRouter(deps: ServicesRouterDeps): Router {
  const router = Router();
  const { service, authenticateToken, hasPermission } = deps;

  const isPrivileged = (user: any) => {
    const role = String(user?.role || '').toUpperCase();
    return role === 'ADMIN' || role === 'GERENTE';
  };

  const canViewFinancials = (user: any) => {
    if (isPrivileged(user)) return true;
    if (hasPermission && hasPermission(user, 'financeiro', 'visualizar')) return true;
    return false;
  };

  const canManagePricingAndServices = (user: any) => {
    if (isPrivileged(user)) return true;
    if (hasPermission && hasPermission(user, 'oficina', 'editar') && hasPermission(user, 'financeiro', 'editar')) return true;
    return false;
  };

  const getActor = (req: any) => req.user?.name || req.user?.username || 'admin';

  // Permissões do usuário atual no módulo
  router.get('/permissions', authenticateToken, (req: any, res: Response) => {
    const user = req.user;
    const financials = canViewFinancials(user);
    const manage = canManagePricingAndServices(user);
    res.json({
      role: user?.role || 'ADMIN',
      can_view_financials: financials,
      can_manage_services: manage,
      can_edit_prices: manage,
      can_edit_commissions: manage,
      can_batch_adjust: manage,
      can_inactivate: manage,
      can_export_financials: financials && manage
    });
  });

  // KPIs reais
  router.get('/kpis', authenticateToken, (req: any, res: Response) => {
    try {
      const kpis = service.getKPIs(req.user.id, {
        startDate: req.query.startDate ? String(req.query.startDate) : undefined,
        endDate: req.query.endDate ? String(req.query.endDate) : undefined,
        mechanicId: req.query.mechanicId ? Number(req.query.mechanicId) : null
      });
      if (!canViewFinancials(req.user)) {
        return res.json({
          ...kpis,
          labor_revenue: null,
          total_payouts: null,
          company_revenue_after_payout: null,
          average_ticket: null,
          restricted: true
        });
      }
      res.json(kpis);
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Erro ao calcular indicadores' });
    }
  });

  // Listar serviços (com busca inteligente + filtros)
  router.get('/services', authenticateToken, (req: any, res: Response) => {
    try {
      const includeFinancials = canViewFinancials(req.user);
      const list = service.listServices(req.user.id, {
        search: req.query.search ? String(req.query.search) : undefined,
        category: req.query.category ? String(req.query.category) : undefined,
        status: (req.query.status as any) || 'all',
        payout_mode: req.query.payout_mode ? String(req.query.payout_mode) : undefined,
        brand: req.query.brand ? String(req.query.brand) : undefined,
        includeFinancials
      });
      res.json(list);
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Erro ao listar serviços' });
    }
  });

  // Criar serviço
  router.post('/services', authenticateToken, (req: any, res: Response) => {
    if (!canManagePricingAndServices(req.user)) {
      return res.status(403).json({ error: 'Sem permissão para cadastrar serviços ou definir preços/repasses.' });
    }
    try {
      if (!req.body?.name || !String(req.body.name).trim()) {
        return res.status(400).json({ error: 'Nome do serviço é obrigatório.' });
      }
      const created = service.createService(req.user.id, req.body, getActor(req));
      res.status(201).json(created);
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Erro ao cadastrar serviço' });
    }
  });

  // Atualizar serviço
  router.put('/services/:id', authenticateToken, (req: any, res: Response) => {
    if (!canManagePricingAndServices(req.user)) {
      return res.status(403).json({ error: 'Sem permissão para alterar preços, repasses ou cadastro de serviços.' });
    }
    try {
      const updated = service.updateService(
        req.user.id,
        Number(req.params.id),
        req.body,
        getActor(req),
        req.body?.change_reason || 'Edição no cadastro de serviços'
      );
      res.json(updated);
    } catch (err: any) {
      res.status(400).json({ error: err.message || 'Erro ao atualizar serviço' });
    }
  });

  // Duplicar serviço
  router.post('/services/:id/duplicate', authenticateToken, (req: any, res: Response) => {
    if (!canManagePricingAndServices(req.user)) {
      return res.status(403).json({ error: 'Sem permissão para duplicar serviços.' });
    }
    try {
      const dup = service.duplicateService(req.user.id, Number(req.params.id), getActor(req));
      res.status(201).json(dup);
    } catch (err: any) {
      res.status(400).json({ error: err.message || 'Erro ao duplicar serviço' });
    }
  });

  // Ativar / Inativar
  router.patch('/services/:id/toggle-status', authenticateToken, (req: any, res: Response) => {
    if (!canManagePricingAndServices(req.user)) {
      return res.status(403).json({ error: 'Sem permissão para ativar ou inativar serviços.' });
    }
    try {
      const updated = service.toggleServiceStatus(req.user.id, Number(req.params.id));
      res.json(updated);
    } catch (err: any) {
      res.status(400).json({ error: err.message || 'Erro ao alterar status' });
    }
  });

  // Excluir (bloqueia se houver histórico em OS)
  router.delete('/services/:id', authenticateToken, (req: any, res: Response) => {
    if (!canManagePricingAndServices(req.user)) {
      return res.status(403).json({ error: 'Sem permissão para excluir serviços.' });
    }
    try {
      const result = service.deleteService(req.user.id, Number(req.params.id));
      if (!result.deleted) {
        return res.status(409).json({ error: result.reason });
      }
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Erro ao excluir serviço' });
    }
  });

  // Histórico de preços e repasses
  router.get('/history', authenticateToken, (req: any, res: Response) => {
    if (!canViewFinancials(req.user)) {
      return res.status(403).json({ error: 'Sem permissão para visualizar histórico financeiro de preços.' });
    }
    try {
      const serviceId = req.query.serviceId ? Number(req.query.serviceId) : undefined;
      res.json(service.getPriceHistory(req.user.id, serviceId));
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Erro ao buscar histórico' });
    }
  });

  // Categorias
  router.get('/categories', authenticateToken, (req: any, res: Response) => {
    try {
      res.json(service.listCategories(req.user.id));
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Erro ao listar categorias' });
    }
  });

  router.post('/categories', authenticateToken, (req: any, res: Response) => {
    if (!canManagePricingAndServices(req.user)) {
      return res.status(403).json({ error: 'Sem permissão para criar categorias.' });
    }
    try {
      if (!req.body?.name?.trim()) return res.status(400).json({ error: 'Nome da categoria obrigatório' });
      res.status(201).json(service.createCategory(req.user.id, req.body));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  router.put('/categories/:id', authenticateToken, (req: any, res: Response) => {
    if (!canManagePricingAndServices(req.user)) {
      return res.status(403).json({ error: 'Sem permissão para editar categorias.' });
    }
    try {
      res.json(service.updateCategory(req.user.id, Number(req.params.id), req.body));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Conferência de migração de repasses legados
  router.get('/legacy-repasses', authenticateToken, (req: any, res: Response) => {
    if (!canViewFinancials(req.user)) {
      return res.status(403).json({ error: 'Sem permissão para visualizar repasses legados.' });
    }
    try {
      res.json(service.listLegacyRepasses(req.user.id));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/legacy-repasses/:id/link', authenticateToken, (req: any, res: Response) => {
    if (!canManagePricingAndServices(req.user)) {
      return res.status(403).json({ error: 'Sem permissão para migrar repasses.' });
    }
    try {
      res.json(service.linkLegacyRepasse(req.user.id, Number(req.params.id), Number(req.body.target_service_id), getActor(req)));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/legacy-repasses/:id/convert', authenticateToken, (req: any, res: Response) => {
    if (!canManagePricingAndServices(req.user)) {
      return res.status(403).json({ error: 'Sem permissão para converter repasses.' });
    }
    try {
      res.status(201).json(service.convertLegacyRepasseToService(req.user.id, Number(req.params.id), getActor(req)));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Reajuste de preços em lote
  router.post('/batch-adjust/preview', authenticateToken, (req: any, res: Response) => {
    if (!canManagePricingAndServices(req.user)) {
      return res.status(403).json({ error: 'Sem permissão para reajustes em lote.' });
    }
    try {
      res.json(service.previewBatchAdjust(req.user.id, req.body));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/batch-adjust/apply', authenticateToken, (req: any, res: Response) => {
    if (!canManagePricingAndServices(req.user)) {
      return res.status(403).json({ error: 'Sem permissão para aplicar reajustes em lote.' });
    }
    try {
      res.json(service.applyBatchAdjust(req.user.id, req.body, getActor(req)));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Execuções em OS (snapshot imutável + rateio entre mecânicos)
  router.post('/os-executions', authenticateToken, (req: any, res: Response) => {
    try {
      const { sale_id, executions } = req.body;
      if (!sale_id || !Array.isArray(executions)) {
        return res.status(400).json({ error: 'sale_id e executions são obrigatórios' });
      }
      res.status(201).json(service.recordOSExecutions(req.user.id, String(sale_id), executions));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/os-executions/:saleId/cancel', authenticateToken, (req: any, res: Response) => {
    try {
      res.json(service.cancelOSExecutions(req.user.id, String(req.params.saleId)));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Comissões e Financeiro por mecânico
  router.get('/commissions', authenticateToken, (req: any, res: Response) => {
    if (!canViewFinancials(req.user)) {
      return res.status(403).json({ error: 'Sem permissão para visualizar comissões financeiras.' });
    }
    try {
      res.json(service.getCommissionsSummary(req.user.id, {
        startDate: req.query.startDate ? String(req.query.startDate) : undefined,
        endDate: req.query.endDate ? String(req.query.endDate) : undefined,
        mechanicId: req.query.mechanicId ? Number(req.query.mechanicId) : null
      }));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/commissions/payments', authenticateToken, (req: any, res: Response) => {
    if (!canManagePricingAndServices(req.user)) {
      return res.status(403).json({ error: 'Sem permissão para registrar pagamentos ou estornos de comissão.' });
    }
    try {
      res.status(201).json(service.recordCommissionPayment(req.user.id, req.body, getActor(req)));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  router.get('/settings', authenticateToken, (req: any, res: Response) => {
    try {
      res.json(service.getSettings(req.user.id));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  router.put('/settings', authenticateToken, (req: any, res: Response) => {
    if (!canManagePricingAndServices(req.user)) {
      return res.status(403).json({ error: 'Sem permissão para alterar configurações de repasse.' });
    }
    try {
      res.json(service.updateSettings(req.user.id, req.body));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Relatórios de desempenho
  router.get('/reports', authenticateToken, (req: any, res: Response) => {
    if (!canViewFinancials(req.user)) {
      return res.status(403).json({ error: 'Sem permissão para visualizar relatórios financeiros de serviços.' });
    }
    try {
      res.json(service.getReports(req.user.id, {
        startDate: req.query.startDate ? String(req.query.startDate) : undefined,
        endDate: req.query.endDate ? String(req.query.endDate) : undefined,
        category: req.query.category ? String(req.query.category) : undefined,
        serviceId: req.query.serviceId ? Number(req.query.serviceId) : null,
        mechanicId: req.query.mechanicId ? Number(req.query.mechanicId) : null
      }));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Importação e Exportação
  router.post('/import/preview', authenticateToken, (req: any, res: Response) => {
    if (!canManagePricingAndServices(req.user)) {
      return res.status(403).json({ error: 'Sem permissão para importar serviços.' });
    }
    try {
      res.json(service.previewImport(req.user.id, req.body?.rows || []));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/import/apply', authenticateToken, (req: any, res: Response) => {
    if (!canManagePricingAndServices(req.user)) {
      return res.status(403).json({ error: 'Sem permissão para importar serviços.' });
    }
    try {
      res.json(service.applyImport(req.user.id, req.body?.rows || [], req.body?.duplicate_strategy || 'skip', getActor(req)));
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  return router;
}
