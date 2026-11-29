// server/modules/financial/financial.routes.ts
// Unified Financial HTTP API Router — Kombat Moto Peças

import { Router, Request, Response, NextFunction } from "express";
import { FinancialService, FinancialValidationError } from "./financial.service.js";

export interface FinancialRouterDeps {
  service: FinancialService;
  authenticateToken: (req: Request, res: Response, next: NextFunction) => void;
  requirePermission: (permission: string) => (req: Request, res: Response, next: NextFunction) => void;
  hasPermission: (user: any, permission: string) => boolean;
}

export function createFinancialRouter(deps: FinancialRouterDeps): Router {
  const router = Router();
  const { service, authenticateToken, requirePermission, hasPermission } = deps;

  // Require at least `receivables:collect` OR `financial:view` to view unified financial data
  const requireFinancialRead = (req: Request, res: Response, next: NextFunction) => {
    if (hasPermission(req.user, 'financial:view') || hasPermission(req.user, 'receivables:collect') || hasPermission(req.user, 'financial:manage')) {
      return next();
    }
    return res.status(403).json({ error: 'Acesso negado: você não tem permissão para acessar o módulo Financeiro.' });
  };

  const handleErr = (res: Response, err: any) => {
    if (err instanceof FinancialValidationError) {
      return res.status(err.statusCode).json({ error: err.message, code: err.code });
    }
    console.error('[FINANCIAL API ERROR]', err);
    return res.status(500).json({ error: err?.message || 'Erro interno no módulo financeiro.' });
  };

  // 1. Overview KPIs
  router.get('/overview', authenticateToken, requireFinancialRead, (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      res.json(service.getOverviewStats());
    } catch (err) {
      handleErr(res, err);
    }
  });

  // 2. Unified Receivables (Contas a Receber & Central de Cobranças — SINGLE SOURCE OF TRUTH)
  router.get('/receivables', authenticateToken, requireFinancialRead, (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const data = service.getReceivablesGrouped({
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        sort: typeof req.query.sort === 'string' ? req.query.sort : 'az',
        includePaidOnlyCustomers: req.query.includePaid === 'true'
      });
      res.json(data);
    } catch (err) {
      handleErr(res, err);
    }
  });

  // 3. Individual Customer Conta Corrente
  router.get('/customers/:customerId/account', authenticateToken, requireFinancialRead, (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const account = service.getCustomerAccount(Number(req.params.customerId));
      res.json(account);
    } catch (err) {
      handleErr(res, err);
    }
  });

  // 4. Preview payment distribution BEFORE confirming (Single Note or FIFO General Balance)
  router.post('/receive-payment/preview', authenticateToken, requirePermission('receivables:collect'), (req, res) => {
    try {
      const preview = service.previewReceivePayment({
        customer_id: Number(req.body.customer_id),
        amount: req.body.amount,
        mode: req.body.mode || 'SALDO_GERAL',
        credit_id: req.body.credit_id ? Number(req.body.credit_id) : undefined,
        selected_credit_ids: Array.isArray(req.body.selected_credit_ids) ? req.body.selected_credit_ids.map(Number) : undefined,
        additions: req.body.additions,
        discounts: req.body.discounts
      });
      res.json(preview);
    } catch (err) {
      handleErr(res, err);
    }
  });

  // 5. Execute Atomic & Idempotent Payment Receipt
  router.post('/receive-payment', authenticateToken, requirePermission('receivables:collect'), (req, res) => {
    try {
      // If applying discount, ensure permission (ADMIN, GERENTE, or VENDEDOR with sales:discount)
      const disc = Number(req.body.discounts || 0);
      if (disc > 0 && !hasPermission(req.user, 'cobranca:discount')) {
        return res.status(403).json({ error: 'Você não tem permissão para conceder descontos em recebimentos.' });
      }

      const idempotencyKey = req.body.idempotency_key || (req.headers['idempotency-key'] as string) || undefined;

      const result = service.receivePayment({
        customer_id: Number(req.body.customer_id),
        amount: req.body.amount,
        payment_date: req.body.payment_date,
        payment_method: req.body.payment_method || 'Pix',
        mode: req.body.mode || 'SALDO_GERAL',
        credit_id: req.body.credit_id ? Number(req.body.credit_id) : undefined,
        selected_credit_ids: Array.isArray(req.body.selected_credit_ids) ? req.body.selected_credit_ids.map(Number) : undefined,
        additions: req.body.additions,
        discounts: req.body.discounts,
        observation: req.body.observation,
        received_by: req.body.received_by || req.user?.name || req.user?.username,
        idempotency_key: idempotencyKey,
        operator_user_id: req.user!.id,
        operator_username: req.user!.username,
        operator_role: req.user!.role
      });
      res.json(result);
    } catch (err) {
      handleErr(res, err);
    }
  });

  // 6. Permanent Payment History
  router.get('/payments', authenticateToken, requireFinancialRead, (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const data = service.getPaymentsHistory({
        customerId: req.query.customerId ? Number(req.query.customerId) : undefined,
        startDate: typeof req.query.startDate === 'string' ? req.query.startDate : undefined,
        endDate: typeof req.query.endDate === 'string' ? req.query.endDate : undefined,
        paymentMethod: typeof req.query.paymentMethod === 'string' ? req.query.paymentMethod : undefined,
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        limit: req.query.limit ? Number(req.query.limit) : undefined
      });
      res.json(data);
    } catch (err) {
      handleErr(res, err);
    }
  });

  // 7. Payment Receipt Payload (Comprovante de Recebimento)
  router.get('/payments/:id/receipt', authenticateToken, requireFinancialRead, (req, res) => {
    try {
      const receipt = service.getPaymentReceipt(Number(req.params.id));
      res.json(receipt);
    } catch (err) {
      handleErr(res, err);
    }
  });

  // 8. Authorized Full or Partial Reversal (Estorno) — ONLY financial:manage (ADMIN / GERENTE)
  router.post('/payments/:id/reverse', authenticateToken, requirePermission('financial:manage'), (req, res) => {
    try {
      const result = service.reversePayment({
        payment_id: Number(req.params.id),
        reason: req.body.reason,
        amount: req.body.amount,
        operator_user_id: req.user!.id,
        operator_username: req.user!.username,
        operator_name: req.user!.name || req.user!.username,
        operator_role: req.user!.role
      });
      res.json(result);
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Explicitly block deletion of payments (Section 10: Não permitir exclusão definitiva de pagamentos)
  router.delete('/payments/:id', authenticateToken, (_req, res) => {
    res.status(403).json({
      error: 'Exclusão definitiva de pagamentos não é permitida. Utilize a operação de Estorno com justificativa (apenas usuários autorizados).'
    });
  });

  // 9. Unified Cash Flow (differentiated by Dinheiro, Pix, Débito, Crédito)
  router.get('/cashflow', authenticateToken, requireFinancialRead, (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const data = service.getCashFlow({
        startDate: typeof req.query.startDate === 'string' ? req.query.startDate : undefined,
        endDate: typeof req.query.endDate === 'string' ? req.query.endDate : undefined,
        paymentMethod: typeof req.query.paymentMethod === 'string' ? req.query.paymentMethod : undefined,
        category: typeof req.query.category === 'string' ? req.query.category : undefined
      });
      res.json(data);
    } catch (err) {
      handleErr(res, err);
    }
  });

  // 10. Financial Reports & Integrity Audit
  router.get('/reports', authenticateToken, requireFinancialRead, (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const data = service.getFinancialReports({
        startDate: typeof req.query.startDate === 'string' ? req.query.startDate : undefined,
        endDate: typeof req.query.endDate === 'string' ? req.query.endDate : undefined
      });
      res.json(data);
    } catch (err) {
      handleErr(res, err);
    }
  });

  // 11. Live Integrity Audit & Migration Divergences
  router.get('/audit-divergences', authenticateToken, requireFinancialRead, (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      res.json(service.runIntegrityAudit());
    } catch (err) {
      handleErr(res, err);
    }
  });

  return router;
}
