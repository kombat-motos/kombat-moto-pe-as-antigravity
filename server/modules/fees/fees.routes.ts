// server/modules/fees/fees.routes.ts
// Public & Admin HTTP API for Central Unificada de Taxas InfinitePay — Kombat Moto Peças

import { Router, Request, Response, NextFunction } from "express";
import { FeesService, FeesValidationError } from "./fees.service.js";
import { CARD_BRANDS, CARD_CHANNELS, CardBrand, CardChannel, CardModality } from "./fees.types.js";

export interface FeesRouterDeps {
  service: FeesService;
  authenticateToken: (req: Request, res: Response, next: NextFunction) => void;
  requirePermission: (permission: string) => (req: Request, res: Response, next: NextFunction) => void;
  hasPermission: (user: any, permission: string) => boolean;
}

export function createPublicFeesRouter(service: FeesService): Router {
  const router = Router();

  // Public fee table & settings (exposes only active customer-facing rules, never internal margins/costs)
  router.get('/table', (_req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const settings = service.getSettings();
      const rules = service.listRules();
      res.json({
        operator_name: settings.operator_name,
        pass_through_default: settings.pass_through_default,
        max_installments: settings.max_installments,
        min_installment_cents: settings.min_installment_cents,
        active_version: settings.active_version,
        channels: CARD_CHANNELS,
        brands: CARD_BRANDS,
        rules
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Erro ao carregar tabela de taxas.' });
    }
  });

  // Public single simulation
  router.post('/simulate', (req, res) => {
    try {
      const result = service.simulate({
        net_amount: Number(req.body.net_amount || 0),
        channel: (req.body.channel || 'POS') as CardChannel,
        brand: (req.body.brand || 'Visa') as CardBrand,
        modality: (req.body.modality || 'CREDITO') as CardModality,
        installments: Number(req.body.installments || 1),
        pass_through: true // Public catalog ALWAYS uses pass-through policy
      });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Erro ao simular parcelamento.' });
    }
  });

  // Public full installment table (Débito + 1x..12x) for a given amount, channel & brand
  router.get('/installments', (req, res) => {
    try {
      const amount = Number(req.query.amount || 0);
      const channel = ((req.query.channel as string) || 'POS') as CardChannel;
      const brand = ((req.query.brand as string) || 'Visa') as CardBrand;
      const rows = service.simulateInstallmentTable(amount, channel, brand, true);
      res.json({ amount, channel, brand, rows });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Erro ao calcular tabela de parcelas.' });
    }
  });

  return router;
}

export function createAdminFeesRouter(deps: FeesRouterDeps): Router {
  const router = Router();
  const { service, authenticateToken, hasPermission } = deps;

  const requireAdminOrFinancial = (req: Request, res: Response, next: NextFunction) => {
    if (hasPermission(req.user, 'financial:manage') || hasPermission(req.user, 'settings:manage') || req.user?.role === 'ADMIN') {
      return next();
    }
    return res.status(403).json({ error: 'Apenas administradores podem alterar taxas de cartões.' });
  };

  const handleErr = (res: Response, err: any) => {
    if (err instanceof FeesValidationError) {
      return res.status(err.statusCode).json({ error: err.message, code: err.code });
    }
    console.error('[FEES API ERROR]', err);
    return res.status(500).json({ error: err?.message || 'Erro interno na Central de Taxas.' });
  };

  // Internal simulation (allows admin to test pass_through: false as well)
  router.post('/simulate', authenticateToken, (req, res) => {
    try {
      const requestedPassThrough = req.body.pass_through !== undefined ? Boolean(req.body.pass_through) : true;
      const canAbsorb = req.user?.role === 'ADMIN' || hasPermission(req.user, 'financial:manage');
      const passThrough = !requestedPassThrough && !canAbsorb ? true : requestedPassThrough;

      const result = service.simulate({
        net_amount: Number(req.body.net_amount || 0),
        channel: (req.body.channel || 'POS') as CardChannel,
        brand: (req.body.brand || 'Visa') as CardBrand,
        modality: (req.body.modality || 'CREDITO') as CardModality,
        installments: Number(req.body.installments || 1),
        pass_through: passThrough
      });
      res.json(result);
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Compare all brands for a given scenario
  router.post('/compare-brands', authenticateToken, (req, res) => {
    try {
      const rows = service.compareBrands(
        Number(req.body.net_amount || 0),
        (req.body.channel || 'POS') as CardChannel,
        (req.body.modality || 'CREDITO') as CardModality,
        Number(req.body.installments || 1),
        req.body.pass_through !== undefined ? Boolean(req.body.pass_through) : true
      );
      res.json({ rows });
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Get full rules + settings + audit logs
  router.get('/rules', authenticateToken, (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        settings: service.getSettings(),
        channels: CARD_CHANNELS,
        brands: CARD_BRANDS,
        rules: service.listRules()
      });
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Admin: update a single rule
  router.put('/rules/:id', authenticateToken, requireAdminOrFinancial, (req, res) => {
    try {
      const updated = service.updateRule(
        Number(req.params.id),
        {
          rate_percent: req.body.rate_percent,
          active: req.body.active,
          effective_from: req.body.effective_from
        },
        req.user?.name || req.user?.username || 'ADMIN',
        req.body.reason
      );
      res.json(updated);
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Admin: copy brand rates
  router.post('/rules/copy-brand', authenticateToken, requireAdminOrFinancial, (req, res) => {
    try {
      const count = service.copyBrandRates(
        req.body.channel as CardChannel,
        req.body.source_brand as CardBrand,
        req.body.target_brand as CardBrand,
        req.user?.name || req.user?.username || 'ADMIN'
      );
      res.json({ ok: true, updated_count: count });
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Admin: update global fee settings
  router.put('/settings', authenticateToken, requireAdminOrFinancial, (req, res) => {
    try {
      const updated = service.updateSettings(
        {
          pass_through_default: req.body.pass_through_default,
          max_installments: req.body.max_installments,
          min_installment_cents: req.body.min_installment_cents,
          allow_absorb_fee_admin_only: req.body.allow_absorb_fee_admin_only
        },
        req.user?.name || req.user?.username || 'ADMIN',
        req.body.reason
      );
      res.json(updated);
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Audit logs
  router.get('/audit-logs', authenticateToken, (req, res) => {
    try {
      const limit = Number(req.query.limit || 100);
      res.json(service.getAuditLogs(limit));
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Dashboard & reconciliation ledger
  router.get('/dashboard', authenticateToken, (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const data = service.getDashboard({
        startDate: typeof req.query.startDate === 'string' ? req.query.startDate : undefined,
        endDate: typeof req.query.endDate === 'string' ? req.query.endDate : undefined,
        status: typeof req.query.status === 'string' ? req.query.status : undefined
      });
      res.json(data);
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Record a card transaction manually or from PDV/OS
  router.post('/transactions', authenticateToken, (req, res) => {
    try {
      const id = service.recordCardTransaction({
        ...req.body,
        created_by: req.user?.name || req.user?.username || 'Sistema'
      });
      res.json({ ok: true, id });
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Reconcile a card transaction
  router.post('/transactions/:id/reconcile', authenticateToken, requireAdminOrFinancial, (req, res) => {
    try {
      const updated = service.reconcileTransaction(
        Number(req.params.id),
        Number(req.body.actual_received_amount),
        req.user?.name || req.user?.username || 'ADMIN',
        req.body.note
      );
      res.json(updated);
    } catch (err) {
      handleErr(res, err);
    }
  });

  return router;
}
