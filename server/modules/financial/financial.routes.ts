// server/modules/financial/financial.routes.ts
// Unified Financial HTTP API Router — Kombat Moto Peças

import { Router, Request, Response, NextFunction } from "express";
import { FinancialService, FinancialValidationError } from "./financial.service.js";
import { FeesService } from "../fees/fees.service.js";
import { DueTodayService } from "./due-today.service.js";
import { CustomerClosingService, ClosingStatusFilter } from "./customer-closing.service.js";

export interface FinancialRouterDeps {
  service: FinancialService;
  feesService?: FeesService;
  authenticateToken: (req: Request, res: Response, next: NextFunction) => void;
  requirePermission: (permission: string) => (req: Request, res: Response, next: NextFunction) => void;
  hasPermission: (user: any, permission: string) => boolean;
}

export function createFinancialRouter(deps: FinancialRouterDeps): Router {
  const router = Router();
  const { service, feesService, authenticateToken, requirePermission, hasPermission } = deps;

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

      // Optional card fee calculation (pass-through on card payment without reducing debt abatement)
      let cardSimulation: any = null;
      const cardMeta = req.body.card_fee;
      const methodStr = String(req.body.payment_method || 'Pix');
      const isCardMethod = methodStr.toLowerCase().includes('cart') || methodStr.toLowerCase().includes('déb') || methodStr.toLowerCase().includes('créd');

      if (feesService && isCardMethod && cardMeta && cardMeta.brand && cardMeta.channel) {
        const modality = cardMeta.modality || (methodStr.toLowerCase().includes('déb') ? 'DEBITO' : 'CREDITO');
        const requestedPassThrough = cardMeta.pass_through !== undefined ? Boolean(cardMeta.pass_through) : true;
        const canAbsorb = req.user?.role === 'ADMIN' || hasPermission(req.user, 'financial:manage');
        const passThrough = !requestedPassThrough && !canAbsorb ? true : requestedPassThrough;

        cardSimulation = feesService.simulate({
          net_amount: Number(req.body.amount),
          channel: cardMeta.channel,
          brand: cardMeta.brand,
          modality,
          installments: modality === 'DEBITO' ? 1 : Number(cardMeta.installments || 1),
          pass_through: passThrough
        });

        if (!cardSimulation.available) {
          return res.status(400).json({ error: cardSimulation.unavailable_reason || 'Modalidade de cartão indisponível.' });
        }
      }

      const obsBase = String(req.body.observation || '').trim();
      const cardObs = cardSimulation
        ? `[InfinitePay ${cardSimulation.channel_label} | ${cardSimulation.brand} | ${cardSimulation.modality === 'DEBITO' ? 'Débito' : `Crédito ${cardSimulation.installments}x`} | Taxa ${cardSimulation.rate_percent}% | Cobrado R$ ${cardSimulation.gross_total.toFixed(2)} | Abatido R$ ${cardSimulation.net_target.toFixed(2)}]`
        : '';
      const combinedObs = [obsBase, cardObs].filter(Boolean).join(' ');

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
        observation: combinedObs || undefined,
        received_by: req.body.received_by || req.user?.name || req.user?.username,
        idempotency_key: idempotencyKey,
        cash_amount_cents: cardSimulation && cardSimulation.gross_total_cents > 0 ? cardSimulation.gross_total_cents : undefined,
        operator_user_id: req.user!.id,
        operator_username: req.user!.username,
        operator_role: req.user!.role
      } as any);

      if (feesService && cardSimulation && !result.idempotent_replay) {
        feesService.recordCardTransaction({
          origin_type: 'RECEBIMENTO',
          origin_id: result.payment_id,
          payment_id: result.payment_id,
          customer_id: Number(req.body.customer_id),
          customer_name: result.receipt?.customer_name || null,
          operator_name: cardSimulation.operator_name,
          channel: cardSimulation.channel,
          brand: cardSimulation.brand,
          modality: cardSimulation.modality,
          installments: cardSimulation.installments,
          pass_through: cardSimulation.pass_through,
          rate_percent: cardSimulation.rate_percent,
          rule_version: cardSimulation.rule_version,
          original_amount_cents: cardSimulation.net_target_cents,
          gross_charged_cents: cardSimulation.gross_total_cents,
          surcharge_cents: cardSimulation.surcharge_cents,
          expected_fee_cents: cardSimulation.fee_cents,
          expected_net_cents: cardSimulation.estimated_store_net_cents,
          absorb_reason: cardMeta?.absorb_reason || null,
          created_by: req.user?.name || req.user?.username
        });
      }

      res.json({
        ...result,
        card_fee_summary: cardSimulation
      });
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

  // 12. Central de Vencimentos do Dia (integrada à fonte única de Contas a Receber / Cobrança)
  const dueTodayService = new DueTodayService((service as any).db);

  router.get('/due-today', authenticateToken, requireFinancialRead, (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const data = dueTodayService.getDueSummaryAndList({
        preset: (typeof req.query.preset === 'string' ? req.query.preset : 'hoje') as any,
        startDate: typeof req.query.startDate === 'string' ? req.query.startDate : undefined,
        endDate: typeof req.query.endDate === 'string' ? req.query.endDate : undefined,
        collectionFilter: (typeof req.query.collectionFilter === 'string' ? req.query.collectionFilter : 'todos') as any,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        includePaid: req.query.includePaid === 'true'
      });
      res.json(data);
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.post('/due-today/confirm-collection', authenticateToken, requireFinancialRead, (req, res) => {
    try {
      const user = (req as any).user || {};
      const responsible = String(user.name || user.username || user.email || 'Operador');
      const log = dueTodayService.confirmCollection(req.body || {}, responsible);
      res.json({ success: true, log });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.get('/due-today/template', authenticateToken, requireFinancialRead, (_req, res) => {
    try {
      res.json({ template: dueTodayService.getTemplate() });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.put('/due-today/template', authenticateToken, requireFinancialRead, (req, res) => {
    try {
      const saved = dueTodayService.saveTemplate(String(req.body?.template || ''));
      res.json({ success: true, template: saved });
    } catch (err) {
      handleErr(res, err);
    }
  });

  // 13. Fechamento de Clientes (somente leitura — relatório de conferência sem alterações financeiras)
  const customerClosingService = new CustomerClosingService((service as any).db);

  router.get('/customer-closing/customers', authenticateToken, requireFinancialRead, (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      res.json(customerClosingService.listCustomers(search));
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.get('/customer-closing/:customerId', authenticateToken, requireFinancialRead, (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const customerId = Number(req.params.customerId);
      if (!customerId || Number.isNaN(customerId)) {
        return res.status(400).json({ error: 'ID do cliente inválido.' });
      }
      const data = customerClosingService.getCustomerClosing({
        customerId,
        startDate: typeof req.query.startDate === 'string' ? req.query.startDate : undefined,
        endDate: typeof req.query.endDate === 'string' ? req.query.endDate : undefined,
        statusFilter: (typeof req.query.statusFilter === 'string' ? req.query.statusFilter : 'all') as ClosingStatusFilter
      });
      res.json(data);
    } catch (err) {
      handleErr(res, err);
    }
  });

  return router;
}
