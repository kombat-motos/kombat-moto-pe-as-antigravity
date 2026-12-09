// server/modules/financial/financial.service.ts
// Unified Single Source of Truth Financial Engine — Kombat Moto Peças

import Database from "better-sqlite3";
import crypto from "crypto";
import {
  toCents,
  fromCents,
  normalizePaymentMethod,
  getTodayYMD,
  normalizeDateYMD,
  computeDueStatus,
  computePaymentStatus,
  mapPaymentStatusToLegacyCredit
} from "./financial.migration.js";
import {
  ReceivableNoteDTO,
  CustomerFinancialSummaryDTO,
  ReceivePaymentInput,
  ReceivePaymentPreviewDTO,
  AllocationPreviewItem,
  ReversePaymentInput,
  PaymentMode,
  DebtPaymentStatus
} from "./financial.types.js";

export class FinancialValidationError extends Error {
  statusCode: number;
  code: string;
  constructor(message: string, statusCode = 400, code = 'VALIDATION_ERROR') {
    super(message);
    this.name = 'FinancialValidationError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

const normalizeSearchText = (str?: string | null): string =>
  String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

const onlyDigits = (str?: string | null): string => String(str || '').replace(/\D/g, '');

const matchesInitials = (fullName: string, query: string): boolean => {
  const normQ = normalizeSearchText(query).replace(/\s+/g, '');
  if (!normQ || normQ.length > 8) return false;
  const words = normalizeSearchText(fullName).split(/\s+/).filter(Boolean);
  if (words.length < 2) return false;
  const initials = words.map(w => w[0]).join('');
  return initials.startsWith(normQ);
};

export class FinancialService {
  private db: Database.Database;
  private onAuditLog?: (entry: any) => void;
  private onCreditEngineRefresh?: () => void;

  constructor(
    db: Database.Database,
    hooks?: { onAuditLog?: (entry: any) => void; onCreditEngineRefresh?: () => void }
  ) {
    this.db = db;
    this.onAuditLog = hooks?.onAuditLog;
    this.onCreditEngineRefresh = hooks?.onCreditEngineRefresh;
  }

  private generateReceiptNumber(): string {
    const today = getTodayYMD().replace(/-/g, '');
    const rand = crypto.randomBytes(2).toString('hex').toUpperCase();
    const seqRow = this.db.prepare("SELECT COUNT(*) as cnt FROM financial_payments").get() as any;
    const seq = String((seqRow?.cnt || 0) + 1).padStart(4, '0');
    return `REC-${today}-${seq}-${rand}`;
  }

  private getCreditBalanceCents(cr: any): {
    originalCents: number;
    additionsCents: number;
    discountsCents: number;
    paidCents: number;
    balanceCents: number;
    isCancelled: boolean;
  } {
    const isCancelled = cr.payment_status === 'CANCELADO' || cr.status === 'Cancelado' || cr.status === 'Negociado' || !!cr.cancelled_at;
    const originalCents = cr.original_cents !== null && cr.original_cents !== undefined
      ? Number(cr.original_cents)
      : toCents(cr.original_value);
    const additionsCents = cr.additions_cents !== null && cr.additions_cents !== undefined
      ? Number(cr.additions_cents)
      : (toCents(cr.fine_applied) + toCents(cr.interest_applied));
    const discountsCents = cr.discounts_cents !== null && cr.discounts_cents !== undefined
      ? Number(cr.discounts_cents)
      : toCents(cr.discount_applied);
    const paidCents = cr.paid_cents !== null && cr.paid_cents !== undefined
      ? Number(cr.paid_cents)
      : toCents(cr.paid_value);
    const balanceCents = isCancelled
      ? 0
      : Math.max(0, originalCents + additionsCents - discountsCents - paidCents);
    return { originalCents, additionsCents, discountsCents, paidCents, balanceCents, isCancelled };
  }

  /**
   * Synchronizes `sales` paid_total / payment_status / paid_date from its active `credit` rows.
   * Must be called inside an active transaction.
   */
  public syncSaleFromCredits(saleId: string | null | undefined, paymentDate?: string) {
    if (!saleId) return;
    const credits = this.db.prepare(`
      SELECT * FROM credit
      WHERE sale_id = ? AND (payment_status IS NULL OR payment_status != 'CANCELADO') AND status NOT IN ('Cancelado', 'Negociado')
    `).all(saleId) as any[];

    if (credits.length === 0) return;

    let totalPaidCents = 0;
    let totalBalCents = 0;
    for (const cr of credits) {
      const b = this.getCreditBalanceCents(cr);
      totalPaidCents += b.paidCents;
      totalBalCents += b.balanceCents;
    }

    const isFullyPaid = totalBalCents <= 0;
    this.db.prepare(`
      UPDATE sales
      SET paid_total = ?,
          payment_status = ?,
          paid_date = ?
      WHERE id = ?
    `).run(
      fromCents(totalPaidCents),
      isFullyPaid ? 'Pago' : 'Pendente',
      isFullyPaid ? (paymentDate || new Date().toISOString()) : null,
      saleId
    );
  }

  /**
   * Ensures a credit/fiado sale has accurate, non-duplicated `credit` row(s),
   * preserving `paid_cents` when editing an OS or Sale!
   */
  public syncCreditOnSaleWrite(params: {
    saleId: string;
    userId: number;
    customerId: number | null;
    total: number;
    paidTotal?: number;
    paymentMethod: string;
    paymentStatus: string;
    chargeType?: string;
    dueDate?: string | null;
    issueDate?: string | null;
    saleType?: string;
    installments?: number;
    osId?: number | null;
  }) {
    const {
      saleId, userId, customerId, total, paidTotal = 0,
      paymentMethod, paymentStatus, chargeType = 'vista',
      dueDate, issueDate, saleType = 'Balcão', installments = 1, osId = null
    } = params;

    const isCreditSale = chargeType === 'credito_30_dias' || paymentMethod === 'Fiado' || paymentStatus === 'Pendente';
    const totalCents = toCents(total);

    if (!isCreditSale || !customerId || totalCents <= 0) {
      // Only cancel open credits with zero payments if switched to non-credit paid sale
      if (!isCreditSale) {
        const existing = this.db.prepare("SELECT * FROM credit WHERE sale_id = ?").all(saleId) as any[];
        for (const cr of existing) {
          const b = this.getCreditBalanceCents(cr);
          if (b.paidCents === 0) {
            this.db.prepare(`
              UPDATE credit
              SET payment_status = 'CANCELADO', due_status = 'SEM_SALDO', status = 'Cancelado', balance_cents = 0,
                  cancelled_at = CURRENT_TIMESTAMP, cancel_reason = 'Venda alterada para pagamento à vista'
              WHERE id = ?
            `).run(cr.id);
          }
        }
      }
      return;
    }

    // Prevent double debt if an OS already created a credit for this sale or os_id
    const existingBySale = this.db.prepare(`
      SELECT * FROM credit
      WHERE sale_id = ? AND (payment_status IS NULL OR payment_status != 'CANCELADO') AND status NOT IN ('Cancelado', 'Negociado')
      ORDER BY parcel_number ASC, id ASC
    `).all(saleId) as any[];

    if (existingBySale.length === 0 && osId) {
      const existingByOs = this.db.prepare(`
        SELECT * FROM credit
        WHERE os_id = ? AND (payment_status IS NULL OR payment_status != 'CANCELADO') AND status NOT IN ('Cancelado', 'Negociado')
      `).all(osId) as any[];
      if (existingByOs.length > 0) {
        // Link existing OS credit to this sale rather than duplicating debt!
        for (const cr of existingByOs) {
          this.db.prepare("UPDATE credit SET sale_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(saleId, cr.id);
        }
        return;
      }
    }

    const todayYMD = getTodayYMD();
    const normIssue = normalizeDateYMD(issueDate);
    const originType = saleType === 'Oficina' || osId ? 'OS' : 'VENDA';

    if (existingBySale.length === 0) {
      const numParcels = Math.max(1, parseInt(String(installments)) || 1);
      const baseCents = Math.floor(totalCents / numParcels);
      const remainderCents = totalCents - baseCents * numParcels;

      // Resolve effective due date using customer's billing_day if not explicitly provided
      let effectiveDue = dueDate ? normalizeDateYMD(dueDate) : '';
      if (!effectiveDue) {
        const custRow = this.db.prepare("SELECT billing_day FROM customers WHERE id = ?").get(customerId) as any;
        const bDay = custRow?.billing_day;
        const now = new Date();
        if (bDay && bDay >= 1 && bDay <= 31) {
          let tY = now.getFullYear();
          let tM = now.getDate() <= bDay ? now.getMonth() + 1 : now.getMonth() + 2;
          if (tM > 12) { tM = 1; tY++; }
          const maxD = new Date(tY, tM, 0).getDate();
          effectiveDue = `${tY}-${String(tM).padStart(2, '0')}-${String(Math.min(bDay, maxD)).padStart(2, '0')}`;
        } else {
          const def = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
          effectiveDue = normalizeDateYMD(def.toISOString());
        }
      }

      const [startY, startM, startD] = effectiveDue.split('-').map(Number);
      let remainingUpfrontPaid = paymentStatus === 'Pago' ? totalCents : Math.min(totalCents, Math.max(0, toCents(paidTotal)));

      for (let i = 1; i <= numParcels; i++) {
        const parcelCents = i === numParcels ? baseCents + remainderCents : baseCents;
        const appliedUpfront = Math.min(remainingUpfrontPaid, parcelCents);
        remainingUpfrontPaid -= appliedUpfront;

        const balCents = Math.max(0, parcelCents - appliedUpfront);
        const pStatus = computePaymentStatus(balCents, appliedUpfront, false);

        // Compute monthly due date
        const targetMonthOffset = (startM - 1) + (i - 1);
        const tY = startY + Math.floor(targetMonthOffset / 12);
        const tM = (targetMonthOffset % 12) + 1;
        const maxD = new Date(tY, tM, 0).getDate();
        const parcelDue = `${tY}-${String(tM).padStart(2, '0')}-${String(Math.min(startD, maxD)).padStart(2, '0')}`;

        const dueInfo = computeDueStatus(parcelDue, balCents, pStatus, todayYMD);
        const legacyStatus = mapPaymentStatusToLegacyCredit(pStatus, dueInfo.is_overdue);
        const identifier = `${originType === 'OS' ? 'OS' : 'VENDA'}-${String(saleId).substring(0, 8).toUpperCase()}-${String(i).padStart(2, '0')}`;

        this.db.prepare(`
          INSERT INTO credit (
            user_id, customer_id, original_value, due_date, status, sale_id, os_id,
            parcel_number, total_parcels, identifier, paid_value,
            origin_type, issue_date, original_cents, additions_cents, discounts_cents,
            paid_cents, balance_cents, payment_status, due_status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        `).run(
          userId, customerId, fromCents(parcelCents), parcelDue, legacyStatus, saleId, osId,
          i, numParcels, identifier, fromCents(appliedUpfront),
          originType, normIssue, parcelCents,
          appliedUpfront, balCents, pStatus, dueInfo.due_status
        );
      }

      // Sync sale paid_total cleanly
      this.syncSaleFromCredits(saleId, paymentStatus === 'Pago' ? new Date().toISOString() : undefined);
    } else if (existingBySale.length === 1) {
      // Single-parcel sale edited (e.g. OS updated): PRESERVE existing paid_cents!
      const cr = existingBySale[0];
      const existingBal = this.getCreditBalanceCents(cr);
      const preservedPaidCents = existingBal.paidCents;
      const nextDueDate = dueDate ? normalizeDateYMD(dueDate) : normalizeDateYMD(cr.due_date);
      const nextBalCents = Math.max(0, totalCents + existingBal.additionsCents - existingBal.discountsCents - preservedPaidCents);
      const pStatus = computePaymentStatus(nextBalCents, preservedPaidCents, false);
      const dueInfo = computeDueStatus(nextDueDate, nextBalCents, pStatus, todayYMD);
      const legacyStatus = mapPaymentStatusToLegacyCredit(pStatus, dueInfo.is_overdue);

      this.db.prepare(`
        UPDATE credit
        SET customer_id = ?,
            original_value = ?,
            original_cents = ?,
            due_date = ?,
            balance_cents = ?,
            payment_status = ?,
            due_status = ?,
            status = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(
        customerId, fromCents(totalCents), totalCents, nextDueDate,
        nextBalCents, pStatus, dueInfo.due_status, legacyStatus, cr.id
      );

      this.syncSaleFromCredits(saleId);
    } else {
      // Multi-parcel: update customer_id and re-sync sale totals without clobbering payments
      this.db.prepare("UPDATE credit SET customer_id = ?, updated_at = CURRENT_TIMESTAMP WHERE sale_id = ?").run(customerId, saleId);
      this.syncSaleFromCredits(saleId);
    }
  }

  /**
   * Build a map of customer financial summaries from the SINGLE SOURCE OF TRUTH (`credit`).
   */
  public getCustomerDebtMap(): Map<number, {
    total_original_cents: number;
    total_paid_cents: number;
    debt_balance_cents: number;
    overdue_balance_cents: number;
    upcoming_balance_cents: number;
    open_notes_count: number;
    partial_notes_count: number;
    max_overdue_days: number;
    total_original: number;
    total_paid: number;
    debt_balance: number;
    overdue_balance: number;
    upcoming_balance: number;
  }> {
    const todayYMD = getTodayYMD();
    const rows = this.db.prepare(`
      SELECT id, customer_id, original_value, original_cents, additions_cents, discounts_cents,
             fine_applied, interest_applied, discount_applied, paid_value, paid_cents, balance_cents,
             due_date, status, payment_status, cancelled_at
      FROM credit
      WHERE (payment_status IS NULL OR payment_status != 'CANCELADO')
        AND status NOT IN ('Cancelado', 'Negociado')
        AND cancelled_at IS NULL
    `).all() as any[];

    const map = new Map<number, any>();
    for (const cr of rows) {
      const cId = Number(cr.customer_id);
      if (!cId) continue;
      const b = this.getCreditBalanceCents(cr);
      const pStatus = computePaymentStatus(b.balanceCents, b.paidCents, b.isCancelled);
      const due = computeDueStatus(cr.due_date, b.balanceCents, pStatus, todayYMD);

      if (!map.has(cId)) {
        map.set(cId, {
          total_original_cents: 0,
          total_paid_cents: 0,
          debt_balance_cents: 0,
          overdue_balance_cents: 0,
          upcoming_balance_cents: 0,
          open_notes_count: 0,
          partial_notes_count: 0,
          max_overdue_days: 0
        });
      }
      const acc = map.get(cId);
      if (pStatus === 'EM_ABERTO' || pStatus === 'PARCIALMENTE_PAGO') {
        acc.total_original_cents += b.originalCents;
        acc.total_paid_cents += b.paidCents;
        acc.debt_balance_cents += b.balanceCents;
        acc.open_notes_count++;
        if (pStatus === 'PARCIALMENTE_PAGO') acc.partial_notes_count++;
        if (due.is_overdue) {
          acc.overdue_balance_cents += b.balanceCents;
          if (due.days_overdue > acc.max_overdue_days) acc.max_overdue_days = due.days_overdue;
        } else {
          acc.upcoming_balance_cents += b.balanceCents;
        }
      }
    }

    map.forEach((v) => {
      v.total_original = fromCents(v.total_original_cents);
      v.total_paid = fromCents(v.total_paid_cents);
      v.debt_balance = fromCents(v.debt_balance_cents);
      v.overdue_balance = fromCents(v.overdue_balance_cents);
      v.upcoming_balance = fromCents(v.upcoming_balance_cents);
    });
    return map;
  }

  /**
   * Returns all receivables grouped by customer (alphabetical A-Z default),
   * including per-note payment history and separated payment/due statuses.
   */
  public getReceivablesGrouped(filters?: {
    search?: string;
    status?: string; // 'todos' | 'em_aberto' | 'parcial' | 'vencidos' | 'a_vencer' | 'quitados' | 'bloqueados'
    sort?: string; // 'az' | 'za' | 'maior_divida' | 'maior_atraso' | 'vencimento_asc'
    includePaidOnlyCustomers?: boolean;
  }): CustomerFinancialSummaryDTO[] {
    const todayYMD = getTodayYMD();

    const credits = this.db.prepare(`
      SELECT cr.*,
             c.name as customer_name, c.nickname, c.whatsapp, c.secondary_phone,
             c.cpf, c.cnpj, c.address, c.neighborhood, c.city, c.billing_day,
             c.credit_limit, c.credit_status, c.credit_block_reason, c.blocked_for_sales,
             s.date as sale_date, s.moto_details, s.service_description, s.type as sale_type
      FROM credit cr
      JOIN customers c ON cr.customer_id = c.id
      LEFT JOIN sales s ON cr.sale_id = s.id
      WHERE (cr.status IS NULL OR cr.status != 'Negociado')
      ORDER BY cr.due_date ASC, cr.id ASC
    `).all() as any[];

    // Load payment allocations grouped by credit_id
    const allocRows = this.db.prepare(`
      SELECT a.*, p.receipt_number, p.payment_date, p.created_at as pay_created_at,
             p.payment_method, p.received_by, p.status as payment_record_status, p.observation
      FROM financial_payment_allocations a
      JOIN financial_payments p ON a.payment_id = p.id
      ORDER BY p.payment_date DESC, p.id DESC
    `).all() as any[];

    const allocByCredit = new Map<number, any[]>();
    const lastPaymentByCustomer = new Map<number, string>();
    const lastPaymentByCredit = new Map<number, string>();

    for (const a of allocRows) {
      if (!allocByCredit.has(a.credit_id)) allocByCredit.set(a.credit_id, []);
      const netAppliedCents = Math.max(0, (a.amount_applied_cents || 0) - (a.reversed_cents || 0));
      allocByCredit.get(a.credit_id)!.push({
        allocation_id: a.id,
        payment_id: a.payment_id,
        receipt_number: a.receipt_number,
        payment_date: a.payment_date,
        created_at: a.pay_created_at || a.created_at,
        payment_method: a.payment_method,
        received_by: a.received_by,
        amount_applied_cents: a.amount_applied_cents,
        amount_applied: fromCents(a.amount_applied_cents),
        reversed_cents: a.reversed_cents || 0,
        reversed_amount: fromCents(a.reversed_cents || 0),
        net_applied_cents: netAppliedCents,
        net_applied: fromCents(netAppliedCents),
        note_balance_before: fromCents(a.note_balance_before_cents),
        note_balance_after: fromCents(a.note_balance_after_cents),
        status: a.payment_record_status,
        observation: a.observation || ''
      });
      if (a.payment_record_status !== 'ESTORNADO') {
        if (!lastPaymentByCredit.has(a.credit_id)) {
          lastPaymentByCredit.set(a.credit_id, a.pay_created_at || a.payment_date);
        }
      }
    }

    const lastPayCustomerRows = this.db.prepare(`
      SELECT customer_id, MAX(created_at) as last_pay
      FROM financial_payments
      WHERE status != 'ESTORNADO'
      GROUP BY customer_id
    `).all() as any[];
    for (const r of lastPayCustomerRows) {
      lastPaymentByCustomer.set(Number(r.customer_id), r.last_pay);
    }

    const customerMap = new Map<number, CustomerFinancialSummaryDTO>();

    for (const cr of credits) {
      const cId = Number(cr.customer_id);
      if (!cId) continue;

      const b = this.getCreditBalanceCents(cr);
      const pStatus = computePaymentStatus(b.balanceCents, b.paidCents, b.isCancelled);
      const due = computeDueStatus(cr.due_date, b.balanceCents, pStatus, todayYMD);

      const noteDTO: ReceivableNoteDTO = {
        id: cr.id,
        customer_id: cId,
        customer_name: cr.customer_name || 'Cliente',
        sale_id: cr.sale_id || null,
        os_id: cr.os_id || null,
        origin_type: cr.origin_type || (cr.sale_type === 'Oficina' ? 'OS' : cr.sale_id ? 'VENDA' : 'MANUAL'),
        identifier: cr.identifier || `NOTA-${cr.id}`,
        issue_date: normalizeDateYMD(cr.issue_date || cr.sale_date || cr.created_at || cr.due_date),
        due_date: normalizeDateYMD(cr.due_date),
        parcel_number: cr.parcel_number || 1,
        total_parcels: cr.total_parcels || 1,
        original_cents: b.originalCents,
        additions_cents: b.additionsCents,
        discounts_cents: b.discountsCents,
        paid_cents: b.paidCents,
        balance_cents: b.balanceCents,
        original_value: fromCents(b.originalCents),
        additions_value: fromCents(b.additionsCents),
        discounts_value: fromCents(b.discountsCents),
        paid_value: fromCents(b.paidCents),
        balance: fromCents(b.balanceCents),
        payment_status: pStatus,
        due_status: due.due_status,
        legacy_status: cr.status || mapPaymentStatusToLegacyCredit(pStatus, due.is_overdue),
        days_overdue: due.days_overdue,
        is_overdue: due.is_overdue,
        is_due_today: due.is_due_today,
        moto_details: cr.moto_details || '',
        service_description: cr.service_description || '',
        collection_status: cr.collection_status || (pStatus === 'QUITADO' ? 'QUITADA' : pStatus === 'PARCIALMENTE_PAGO' ? 'PARCIALMENTE_PAGA' : 'PENDENTE'),
        last_collection_at: cr.last_collection_at || null,
        next_collection_at: cr.next_collection_at || null,
        promise_date: cr.promise_date || null,
        promise_amount: cr.promise_amount !== null && cr.promise_amount !== undefined ? Number(cr.promise_amount) : null,
        last_payment_at: lastPaymentByCredit.get(cr.id) || null,
        payments_history: allocByCredit.get(cr.id) || []
      };

      if (!customerMap.has(cId)) {
        const isBlocked = cr.blocked_for_sales === 1 || String(cr.credit_status || '').includes('BLOQUEADO');
        customerMap.set(cId, {
          customer_id: cId,
          customer_name: (cr.customer_name || 'Cliente Sem Nome').trim(),
          nickname: cr.nickname || '',
          whatsapp: cr.whatsapp || '',
          phone: cr.secondary_phone || cr.whatsapp || '',
          cpf: cr.cpf || '',
          cnpj: cr.cnpj || '',
          address: cr.address || '',
          neighborhood: cr.neighborhood || '',
          city: cr.city || 'Andirá - PR',
          billing_day: cr.billing_day || null,
          credit_limit: Number(cr.credit_limit || 0),
          remaining_credit_limit: Number(cr.credit_limit || 0),
          credit_status: cr.credit_status || 'LIBERADO',
          credit_block_reason: cr.credit_block_reason || '',
          blocked_for_sales: isBlocked,
          total_original_cents: 0,
          total_additions_cents: 0,
          total_discounts_cents: 0,
          total_paid_cents: 0,
          total_balance_cents: 0,
          total_overdue_cents: 0,
          total_upcoming_cents: 0,
          total_due_today_cents: 0,
          total_original: 0,
          total_additions: 0,
          total_discounts: 0,
          total_paid: 0,
          total_balance: 0,
          total_overdue: 0,
          total_upcoming: 0,
          total_due_today: 0,
          open_notes_count: 0,
          partial_notes_count: 0,
          overdue_notes_count: 0,
          paid_notes_count: 0,
          max_overdue_days: 0,
          has_overdue: false,
          has_due_today: false,
          last_payment_at: lastPaymentByCustomer.get(cId) || null,
          last_collection_at: null,
          notes: []
        });
      }

      const grp = customerMap.get(cId)!;
      grp.notes.push(noteDTO);

      if (noteDTO.last_collection_at && (!grp.last_collection_at || noteDTO.last_collection_at > grp.last_collection_at)) {
        grp.last_collection_at = noteDTO.last_collection_at;
      }

      if (pStatus === 'EM_ABERTO' || pStatus === 'PARCIALMENTE_PAGO') {
        grp.total_original_cents += b.originalCents;
        grp.total_additions_cents += b.additionsCents;
        grp.total_discounts_cents += b.discountsCents;
        grp.total_paid_cents += b.paidCents;
        grp.total_balance_cents += b.balanceCents;
        grp.open_notes_count++;
        if (pStatus === 'PARCIALMENTE_PAGO') grp.partial_notes_count++;
        if (due.is_overdue) {
          grp.total_overdue_cents += b.balanceCents;
          grp.overdue_notes_count++;
          grp.has_overdue = true;
          if (due.days_overdue > grp.max_overdue_days) grp.max_overdue_days = due.days_overdue;
        } else {
          grp.total_upcoming_cents += b.balanceCents;
          if (due.is_due_today) {
            grp.total_due_today_cents += b.balanceCents;
            grp.has_due_today = true;
          }
        }
      } else if (pStatus === 'QUITADO') {
        grp.paid_notes_count++;
      }
    }

    let list = Array.from(customerMap.values()).map(g => {
      g.total_original = fromCents(g.total_original_cents);
      g.total_additions = fromCents(g.total_additions_cents);
      g.total_discounts = fromCents(g.total_discounts_cents);
      g.total_paid = fromCents(g.total_paid_cents);
      g.total_balance = fromCents(g.total_balance_cents);
      g.total_overdue = fromCents(g.total_overdue_cents);
      g.total_upcoming = fromCents(g.total_upcoming_cents);
      g.total_due_today = fromCents(g.total_due_today_cents);
      g.remaining_credit_limit = Math.max(0, Number((g.credit_limit - g.total_balance).toFixed(2)));
      g.notes.sort((a, b) => a.due_date.localeCompare(b.due_date) || a.id - b.id);
      return g;
    });

    // Filter by status
    const statusFilter = (filters?.status || 'todos').toLowerCase();
    if (statusFilter === 'quitados') {
      list = list.filter(g => g.open_notes_count === 0 && g.paid_notes_count > 0);
    } else if (statusFilter === 'vencidos') {
      list = list.filter(g => g.has_overdue && g.total_balance_cents > 0);
    } else if (statusFilter === 'a_vencer') {
      list = list.filter(g => !g.has_overdue && g.total_balance_cents > 0);
    } else if (statusFilter === 'parcial') {
      list = list.filter(g => g.partial_notes_count > 0);
    } else if (statusFilter === 'em_aberto') {
      list = list.filter(g => g.total_balance_cents > 0);
    } else if (statusFilter === 'bloqueados') {
      list = list.filter(g => g.blocked_for_sales);
    } else if (!filters?.includePaidOnlyCustomers) {
      // 'todos': show all customers with open balance, plus allow toggling paid
    }

    // Smart search (name, initials, nickname, phone, CPF/CNPJ, note identifier)
    if (filters?.search && filters.search.trim()) {
      const q = normalizeSearchText(filters.search);
      const qDigits = onlyDigits(filters.search);
      list = list.filter(g => {
        if (normalizeSearchText(g.customer_name).includes(q)) return true;
        if (matchesInitials(g.customer_name, q)) return true;
        if (g.nickname && normalizeSearchText(g.nickname).includes(q)) return true;
        if (qDigits.length >= 2) {
          if (onlyDigits(g.whatsapp).includes(qDigits) || onlyDigits(g.phone).includes(qDigits)) return true;
          if (onlyDigits(g.cpf).includes(qDigits) || onlyDigits(g.cnpj).includes(qDigits)) return true;
        }
        if (g.notes.some(n => normalizeSearchText(n.identifier).includes(q) || normalizeSearchText(n.sale_id).includes(q))) {
          return true;
        }
        return false;
      });
    }

    // Sort: Alphabetical A-Z by default (Section 12)
    const sortMode = filters?.sort || 'az';
    list.sort((a, b) => {
      if (sortMode === 'za') return b.customer_name.localeCompare(a.customer_name, 'pt-BR', { sensitivity: 'base' });
      if (sortMode === 'maior_divida') return b.total_balance_cents - a.total_balance_cents || a.customer_name.localeCompare(b.customer_name, 'pt-BR');
      if (sortMode === 'maior_atraso') return b.max_overdue_days - a.max_overdue_days || b.total_overdue_cents - a.total_overdue_cents;
      if (sortMode === 'vencimento_asc') {
        const dA = a.notes.find(n => n.balance_cents > 0)?.due_date || '9999-99-99';
        const dB = b.notes.find(n => n.balance_cents > 0)?.due_date || '9999-99-99';
        return dA.localeCompare(dB);
      }
      return a.customer_name.localeCompare(b.customer_name, 'pt-BR', { sensitivity: 'base' });
    });

    return list;
  }

  /**
   * Individual customer Conta Corrente (Section 4 & 5)
   */
  public getCustomerAccount(customerId: number) {
    const cust = this.db.prepare("SELECT * FROM customers WHERE id = ?").get(customerId) as any;
    if (!cust) {
      throw new FinancialValidationError('Cliente não encontrado.', 404, 'CUSTOMER_NOT_FOUND');
    }

    const grouped = this.getReceivablesGrouped({ includePaidOnlyCustomers: true });
    let summary = grouped.find(g => g.customer_id === Number(customerId));
    if (!summary) {
      const isBlocked = cust.blocked_for_sales === 1 || String(cust.credit_status || '').includes('BLOQUEADO');
      summary = {
        customer_id: cust.id,
        customer_name: cust.name,
        nickname: cust.nickname || '',
        whatsapp: cust.whatsapp || '',
        phone: cust.secondary_phone || cust.whatsapp || '',
        cpf: cust.cpf || '',
        cnpj: cust.cnpj || '',
        address: cust.address || '',
        neighborhood: cust.neighborhood || '',
        city: cust.city || 'Andirá - PR',
        billing_day: cust.billing_day || null,
        credit_limit: Number(cust.credit_limit || 0),
        remaining_credit_limit: Number(cust.credit_limit || 0),
        credit_status: cust.credit_status || 'LIBERADO',
        credit_block_reason: cust.credit_block_reason || '',
        blocked_for_sales: isBlocked,
        total_original_cents: 0,
        total_additions_cents: 0,
        total_discounts_cents: 0,
        total_paid_cents: 0,
        total_balance_cents: 0,
        total_overdue_cents: 0,
        total_upcoming_cents: 0,
        total_due_today_cents: 0,
        total_original: 0,
        total_additions: 0,
        total_discounts: 0,
        total_paid: 0,
        total_balance: 0,
        total_overdue: 0,
        total_upcoming: 0,
        total_due_today: 0,
        open_notes_count: 0,
        partial_notes_count: 0,
        overdue_notes_count: 0,
        paid_notes_count: 0,
        max_overdue_days: 0,
        has_overdue: false,
        has_due_today: false,
        last_payment_at: null,
        last_collection_at: null,
        notes: []
      };
    }

    const payments = this.getPaymentsHistory({ customerId });
    const collections = this.db.prepare(`
      SELECT * FROM collection_history
      WHERE customer_id = ?
      ORDER BY created_at DESC LIMIT 50
    `).all(customerId);

    return {
      ...summary,
      payments,
      collection_history: collections
    };
  }

  /**
   * Pure preview & target resolution for receiving payment (Single Note OR FIFO General Balance).
   */
  public previewReceivePayment(input: {
    customer_id: number;
    amount: number;
    mode: PaymentMode;
    credit_id?: number;
    selected_credit_ids?: number[];
    additions?: number;
    discounts?: number;
  }): ReceivePaymentPreviewDTO {
    const customerId = Number(input.customer_id);
    if (!customerId) {
      throw new FinancialValidationError('Cliente obrigatório.', 400, 'MISSING_CUSTOMER');
    }
    const cust = this.db.prepare("SELECT id, name FROM customers WHERE id = ?").get(customerId) as any;
    if (!cust) {
      throw new FinancialValidationError('Cliente não encontrado.', 404, 'CUSTOMER_NOT_FOUND');
    }

    const amountCents = toCents(input.amount);
    const additionsCents = Math.max(0, toCents(input.additions || 0));
    const discountsCents = Math.max(0, toCents(input.discounts || 0));

    if (amountCents <= 0) {
      throw new FinancialValidationError('O valor recebido deve ser maior que zero.', 400, 'INVALID_AMOUNT');
    }

    const todayYMD = getTodayYMD();

    // Load all active open/partial credits for this customer ordered FIFO by due_date ASC, issue_date ASC, id ASC
    const allOpenCredits = this.db.prepare(`
      SELECT * FROM credit
      WHERE customer_id = ?
        AND (payment_status IS NULL OR payment_status IN ('EM_ABERTO', 'PARCIALMENTE_PAGO'))
        AND status NOT IN ('Pago', 'Cancelado', 'Negociado')
        AND cancelled_at IS NULL
      ORDER BY due_date ASC, COALESCE(issue_date, due_date) ASC, id ASC
    `).all(customerId) as any[];

    const openWithBal = allOpenCredits
      .map(cr => ({ cr, b: this.getCreditBalanceCents(cr) }))
      .filter(x => !x.b.isCancelled && x.b.balanceCents > 0);

    const customerBalanceBeforeCents = openWithBal.reduce((acc, x) => acc + x.b.balanceCents, 0);

    if (openWithBal.length === 0 || customerBalanceBeforeCents <= 0) {
      throw new FinancialValidationError('Este cliente não possui dívidas em aberto para receber pagamento.', 400, 'NO_OPEN_DEBTS');
    }

    let targets = openWithBal;
    const mode: PaymentMode = input.mode || 'SALDO_GERAL';

    if (mode === 'NOTA_ESPECIFICA') {
      const targetId = Number(input.credit_id);
      if (!targetId) {
        throw new FinancialValidationError('Selecione a nota específica para o pagamento.', 400, 'MISSING_CREDIT_ID');
      }
      const found = openWithBal.find(x => x.cr.id === targetId);
      if (!found) {
        throw new FinancialValidationError('A nota selecionada não está em aberto ou não pertence a este cliente.', 400, 'CREDIT_NOT_OPEN');
      }
      targets = [found];
    } else if (mode === 'LOTE' && Array.isArray(input.selected_credit_ids) && input.selected_credit_ids.length > 0) {
      const idSet = new Set(input.selected_credit_ids.map(Number));
      targets = openWithBal.filter(x => idSet.has(x.cr.id));
      if (targets.length === 0) {
        throw new FinancialValidationError('Nenhuma das notas selecionadas possui saldo em aberto.', 400, 'NO_SELECTED_OPEN_DEBTS');
      }
    }

    const targetBalanceBeforeCents = targets.reduce((acc, x) => acc + x.b.balanceCents, 0);
    const maxPayableCents = Math.max(0, targetBalanceBeforeCents + additionsCents - discountsCents);

    if (amountCents > maxPayableCents) {
      throw new FinancialValidationError(
        `Valor recebido (R$ ${fromCents(amountCents).toFixed(2)}) excede o saldo devedor disponível (R$ ${fromCents(maxPayableCents).toFixed(2)}).`,
        400,
        'OVERPAYMENT_NOT_ALLOWED'
      );
    }

    // Distribute additions/discounts/payment across targets in FIFO order
    let remAdditions = additionsCents;
    let remDiscounts = discountsCents;
    let remPay = amountCents;
    const allocations: AllocationPreviewItem[] = [];

    for (let i = 0; i < targets.length; i++) {
      const { cr, b } = targets[i];
      const isLast = i === targets.length - 1;

      // Apply additions to first note (or proportionally if needed, here first target absorbs authorized addition)
      const addForThis = i === 0 ? remAdditions : 0;
      if (i === 0) remAdditions = 0;

      // Effective balance before discount/payment
      const grossBeforeDiscount = b.balanceCents + addForThis;
      const discForThis = Math.min(remDiscounts, grossBeforeDiscount);
      remDiscounts -= discForThis;

      const netPayableForThis = Math.max(0, grossBeforeDiscount - discForThis);
      const applyPay = isLast ? Math.min(remPay, netPayableForThis) : Math.min(remPay, netPayableForThis);
      remPay -= applyPay;

      const balAfterCents = Math.max(0, netPayableForThis - applyPay);
      const paidAfterCents = b.paidCents + applyPay;
      const statusAfter = computePaymentStatus(balAfterCents, paidAfterCents, false);
      const dueAfter = computeDueStatus(cr.due_date, balAfterCents, statusAfter, todayYMD);

      if (applyPay > 0 || addForThis > 0 || discForThis > 0) {
        allocations.push({
          credit_id: cr.id,
          sale_id: cr.sale_id || null,
          identifier: cr.identifier || `NOTA-${cr.id}`,
          due_date: normalizeDateYMD(cr.due_date),
          original_value: fromCents(b.originalCents),
          paid_before: fromCents(b.paidCents),
          balance_before_cents: b.balanceCents,
          balance_before: fromCents(b.balanceCents),
          additions_applied_cents: addForThis,
          additions_applied: fromCents(addForThis),
          discounts_applied_cents: discForThis,
          discounts_applied: fromCents(discForThis),
          amount_applied_cents: applyPay,
          amount_applied: fromCents(applyPay),
          balance_after_cents: balAfterCents,
          balance_after: fromCents(balAfterCents),
          status_after: statusAfter,
          due_status_after: dueAfter.due_status
        });
      }

      if (remPay <= 0 && remDiscounts <= 0 && remAdditions <= 0) break;
    }

    const totalAppliedCents = allocations.reduce((acc, a) => acc + a.amount_applied_cents, 0);
    const totalDiscAppliedCents = allocations.reduce((acc, a) => acc + a.discounts_applied_cents, 0);
    const totalAddAppliedCents = allocations.reduce((acc, a) => acc + a.additions_applied_cents, 0);

    const targetBalanceAfterCents = Math.max(0, targetBalanceBeforeCents + totalAddAppliedCents - totalDiscAppliedCents - totalAppliedCents);
    const customerBalanceAfterCents = Math.max(0, customerBalanceBeforeCents + totalAddAppliedCents - totalDiscAppliedCents - totalAppliedCents);

    return {
      customer_id: customerId,
      customer_name: cust.name,
      mode,
      amount_cents: amountCents,
      amount: fromCents(amountCents),
      additions_cents: totalAddAppliedCents,
      additions: fromCents(totalAddAppliedCents),
      discounts_cents: totalDiscAppliedCents,
      discounts: fromCents(totalDiscAppliedCents),
      customer_balance_before_cents: customerBalanceBeforeCents,
      customer_balance_before: fromCents(customerBalanceBeforeCents),
      customer_balance_after_cents: customerBalanceAfterCents,
      customer_balance_after: fromCents(customerBalanceAfterCents),
      target_balance_before_cents: targetBalanceBeforeCents,
      target_balance_before: fromCents(targetBalanceBeforeCents),
      target_balance_after_cents: targetBalanceAfterCents,
      target_balance_after: fromCents(targetBalanceAfterCents),
      allocations
    };
  }

  /**
   * ATOMIC, IDEMPOTENT, CONCURRENCY-SAFE PAYMENT RECEIPT (BEGIN IMMEDIATE)
   */
  public receivePayment(input: ReceivePaymentInput) {
    const idempotencyKey = input.idempotency_key ? String(input.idempotency_key).trim() : null;
    const canonicalMethod = normalizePaymentMethod(input.payment_method);
    const paymentDate = normalizeDateYMD(input.payment_date || getTodayYMD());
    const receivedBy = (input.received_by || input.operator_username || 'Operador').trim();
    const observation = String(input.observation || '').trim();

    const executeTx = this.db.transaction(() => {
      // 1. Idempotency check INSIDE immediate transaction (prevents double-click & concurrent retries!)
      if (idempotencyKey) {
        const existingPay = this.db.prepare("SELECT * FROM financial_payments WHERE idempotency_key = ?").get(idempotencyKey) as any;
        if (existingPay) {
          return {
            idempotent_replay: true,
            payment_id: existingPay.id,
            receipt_number: existingPay.receipt_number
          };
        }
      }

      // 2. Recompute allocations atomically inside write lock
      const preview = this.previewReceivePayment({
        customer_id: input.customer_id,
        amount: input.amount,
        mode: input.mode || 'SALDO_GERAL',
        credit_id: input.credit_id,
        selected_credit_ids: input.selected_credit_ids,
        additions: input.additions,
        discounts: input.discounts
      });

      const receiptNumber = this.generateReceiptNumber();
      const nowIso = new Date().toISOString();

      // 3. Insert permanent payment record
      const payInfo = this.db.prepare(`
        INSERT INTO financial_payments (
          receipt_number, idempotency_key, user_id, received_by,
          customer_id, customer_name, payment_date, created_at,
          payment_method, mode, amount_cents, additions_cents, discounts_cents,
          balance_before_cents, balance_after_cents, observation, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ATIVO')
      `).run(
        receiptNumber,
        idempotencyKey,
        input.operator_user_id,
        receivedBy,
        preview.customer_id,
        preview.customer_name,
        paymentDate,
        nowIso,
        canonicalMethod,
        preview.mode,
        preview.amount_cents,
        preview.additions_cents,
        preview.discounts_cents,
        preview.customer_balance_before_cents,
        preview.customer_balance_after_cents,
        observation
      );
      const paymentId = Number(payInfo.lastInsertRowid);

      // 4. Apply each allocation to `credit` (NEVER overwriting original_value or due_date!) & sync `sales`
      const touchedSaleIds = new Set<string>();
      const settledLegacyJson: any[] = [];

      for (const alloc of preview.allocations) {
        const cr = this.db.prepare("SELECT * FROM credit WHERE id = ?").get(alloc.credit_id) as any;
        const b = this.getCreditBalanceCents(cr);

        const newPaidCents = b.paidCents + alloc.amount_applied_cents;
        const newAddCents = b.additionsCents + alloc.additions_applied_cents;
        const newDiscCents = b.discountsCents + alloc.discounts_applied_cents;
        const newBalCents = Math.max(0, b.originalCents + newAddCents - newDiscCents - newPaidCents);
        const newPStatus = computePaymentStatus(newBalCents, newPaidCents, false);
        const newDue = computeDueStatus(cr.due_date, newBalCents, newPStatus);
        const newLegacyStatus = mapPaymentStatusToLegacyCredit(newPStatus, newDue.is_overdue);
        const newColStatus = newPStatus === 'QUITADO' ? 'QUITADA' : 'PARCIALMENTE_PAGA';

        // Optimistic lock update (never modifies original_value, original_cents, or due_date!)
        this.db.prepare(`
          UPDATE credit
          SET paid_cents = ?,
              paid_value = ?,
              additions_cents = ?,
              discounts_cents = ?,
              fine_applied = ?,
              discount_applied = ?,
              balance_cents = ?,
              payment_status = ?,
              due_status = ?,
              status = ?,
              collection_status = ?,
              version = COALESCE(version, 1) + 1,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(
          newPaidCents,
          fromCents(newPaidCents),
          newAddCents,
          newDiscCents,
          fromCents(newAddCents),
          fromCents(newDiscCents),
          newBalCents,
          newPStatus,
          newDue.due_status,
          newLegacyStatus,
          newColStatus,
          cr.id
        );

        this.db.prepare(`
          INSERT INTO financial_payment_allocations (
            payment_id, credit_id, sale_id, note_identifier,
            amount_applied_cents, additions_applied_cents, discounts_applied_cents,
            note_balance_before_cents, note_balance_after_cents, note_status_after
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          paymentId,
          cr.id,
          cr.sale_id || null,
          alloc.identifier,
          alloc.amount_applied_cents,
          alloc.additions_applied_cents,
          alloc.discounts_applied_cents,
          alloc.balance_before_cents,
          newBalCents,
          newPStatus
        );

        if (cr.sale_id) touchedSaleIds.add(String(cr.sale_id));

        settledLegacyJson.push({
          credit_id: cr.id,
          sale_id: cr.sale_id || null,
          identifier: alloc.identifier,
          amount_applied: alloc.amount_applied,
          balance_before: alloc.balance_before,
          balance_after: fromCents(newBalCents),
          is_fully_paid: newPStatus === 'QUITADO'
        });
      }

      // Sync all linked `sales` atomically
      for (const sId of touchedSaleIds) {
        this.syncSaleFromCredits(sId, nowIso);
      }

      // 5. Insert SINGLE linked Cash Flow entry (`cash_transactions`) — NEVER creates a new sale!
      const openSession = this.db.prepare(`
        SELECT id FROM cash_sessions WHERE status = 'Aberto' ORDER BY opened_at DESC LIMIT 1
      `).get() as any;

      const notesLabel = preview.allocations.map(a => a.identifier).join(', ');
      const cashDesc = `Recebimento #${receiptNumber} - ${preview.customer_name} (${canonicalMethod}) [${notesLabel}]`;

      const cashAmountToInsert =
        (input as any).cash_amount_cents && Number((input as any).cash_amount_cents) > 0
          ? fromCents(Math.round(Number((input as any).cash_amount_cents)))
          : preview.amount;

      const cashInfo = this.db.prepare(`
        INSERT INTO cash_transactions (
          user_id, session_id, type, amount, description, created_at,
          payment_method, category, payment_id, operator_name
        ) VALUES (?, ?, 'Entrada', ?, ?, ?, ?, 'RECEBIMENTO_DIVIDA', ?, ?)
      `).run(
        input.operator_user_id,
        openSession ? openSession.id : null,
        cashAmountToInsert,
        cashDesc,
        nowIso,
        canonicalMethod,
        paymentId,
        receivedBy
      );
      const cashTxId = Number(cashInfo.lastInsertRowid);

      this.db.prepare("UPDATE financial_payments SET cash_transaction_id = ? WHERE id = ?").run(cashTxId, paymentId);

      // 6. Backwards-compatible mirror into `credit_payments` + `collection_history`
      try {
        this.db.prepare(`
          INSERT INTO credit_payments (
            user_id, customer_id, amount_paid, discount_applied, fine_applied, interest_applied,
            payment_method, payment_date, received_by, receipt_number, observation, notes_settled
          ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)
        `).run(
          input.operator_user_id,
          preview.customer_id,
          preview.amount,
          preview.discounts,
          preview.additions,
          canonicalMethod,
          nowIso,
          receivedBy,
          receiptNumber,
          observation,
          JSON.stringify(settledLegacyJson)
        );
      } catch (e) {}

      try {
        this.db.prepare(`
          INSERT INTO collection_history (user_id, customer_id, credit_id, action_type, message, channel, status, metadata)
          VALUES (?, ?, ?, ?, ?, ?, 'Concluído', ?)
        `).run(
          input.operator_user_id,
          preview.customer_id,
          preview.allocations.length === 1 ? preview.allocations[0].credit_id : null,
          preview.customer_balance_after_cents === 0 ? 'PAGAMENTO_QUITACAO' : 'PAGAMENTO_PARCIAL',
          `Recebimento #${receiptNumber} de R$ ${preview.amount.toFixed(2)} via ${canonicalMethod}. Saldo restante: R$ ${preview.customer_balance_after.toFixed(2)}.`,
          canonicalMethod,
          JSON.stringify({
            payment_id: paymentId,
            receipt_number: receiptNumber,
            amount: preview.amount,
            balance_before: preview.customer_balance_before,
            balance_after: preview.customer_balance_after,
            allocations: preview.allocations
          })
        );
      } catch (e) {}

      // 7. Auto-unblock customer if all overdue >30d debts are now cleared (respecting manual block)
      this.reconcileCustomerCreditBlock(preview.customer_id);

      return {
        idempotent_replay: false,
        payment_id: paymentId,
        receipt_number: receiptNumber,
        cash_transaction_id: cashTxId,
        preview
      };
    });

    // Use SQLite BEGIN IMMEDIATE lock for strict serializability under concurrent operators!
    const txResult = executeTx.immediate();

    if (!txResult.idempotent_replay && this.onAuditLog) {
      try {
        this.onAuditLog({
          user_id: input.operator_user_id,
          username: input.operator_username,
          role: input.operator_role,
          action: 'FINANCIAL_RECEIVE_PAYMENT',
          module: 'Financeiro',
          record_id: String(txResult.payment_id),
          before_state: { balance: txResult.preview?.customer_balance_before },
          after_state: {
            receipt_number: txResult.receipt_number,
            amount: txResult.preview?.amount,
            balance_after: txResult.preview?.customer_balance_after,
            allocations: txResult.preview?.allocations
          },
          reason: observation || 'Recebimento de dívida'
        });
      } catch (e) {}
    }

    if (!txResult.idempotent_replay && this.onCreditEngineRefresh) {
      try { this.onCreditEngineRefresh(); } catch (e) {}
    }

    const receipt = this.getPaymentReceipt(txResult.payment_id);
    const updatedAccount = this.getCustomerAccount(receipt.customer_id);

    return {
      success: true,
      idempotent_replay: txResult.idempotent_replay,
      payment_id: txResult.payment_id,
      cash_transaction_id: receipt?.cash_transaction_id ?? null,
      receipt_number: txResult.receipt_number,
      receipt,
      customer_account: updatedAccount
    };
  }

  /**
   * Authorized FULL or PARTIAL Payment Reversal (Estorno) — Section 10 & 14.
   * Requires justification, recomposes debt balances, creates inverse cashflow entry, preserves original history!
   */
  public reversePayment(input: ReversePaymentInput) {
    const reason = String(input.reason || '').trim();
    if (reason.length < 3) {
      throw new FinancialValidationError('Justificativa obrigatória para realizar o estorno (mínimo 3 caracteres).', 400, 'MISSING_REVERSAL_REASON');
    }

    const executeTx = this.db.transaction(() => {
      const payment = this.db.prepare("SELECT * FROM financial_payments WHERE id = ?").get(input.payment_id) as any;
      if (!payment) {
        throw new FinancialValidationError('Pagamento não encontrado.', 404, 'PAYMENT_NOT_FOUND');
      }

      const remainingActiveCents = Math.max(0, Number(payment.amount_cents) - Number(payment.reversed_amount_cents || 0));
      if (payment.status === 'ESTORNADO' || remainingActiveCents <= 0) {
        throw new FinancialValidationError('Este pagamento já foi estornado integralmente.', 400, 'ALREADY_REVERSED');
      }

      const reverseAmountCents = input.amount !== undefined && input.amount !== null && String(input.amount) !== ''
        ? toCents(input.amount)
        : remainingActiveCents;

      if (reverseAmountCents <= 0 || reverseAmountCents > remainingActiveCents) {
        throw new FinancialValidationError(
          `Valor de estorno inválido. Disponível para estorno: R$ ${fromCents(remainingActiveCents).toFixed(2)}.`,
          400,
          'INVALID_REVERSAL_AMOUNT'
        );
      }

      // Walk allocations in reverse order (LIFO — inverse of FIFO!)
      const allocations = this.db.prepare(`
        SELECT * FROM financial_payment_allocations
        WHERE payment_id = ?
        ORDER BY id DESC
      `).all(payment.id) as any[];

      let remToReverse = reverseAmountCents;
      const reversedAllocations: any[] = [];
      const touchedSaleIds = new Set<string>();
      const todayYMD = getTodayYMD();

      for (const alloc of allocations) {
        if (remToReverse <= 0) break;
        const allocRemaining = Math.max(0, Number(alloc.amount_applied_cents) - Number(alloc.reversed_cents || 0));
        if (allocRemaining <= 0) continue;

        const revForAlloc = Math.min(remToReverse, allocRemaining);
        remToReverse -= revForAlloc;

        const newAllocReversed = Number(alloc.reversed_cents || 0) + revForAlloc;
        const allocFullyReversed = newAllocReversed >= Number(alloc.amount_applied_cents);

        // If fully reversing the allocation, also reverse its additions/discounts proportionally (only when full payment is reversed)
        const isFullPaymentReversal = (Number(payment.reversed_amount_cents || 0) + reverseAmountCents) >= Number(payment.amount_cents);
        const revAdd = isFullPaymentReversal && allocFullyReversed ? Number(alloc.additions_applied_cents || 0) : 0;
        const revDisc = isFullPaymentReversal && allocFullyReversed ? Number(alloc.discounts_applied_cents || 0) : 0;

        this.db.prepare(`
          UPDATE financial_payment_allocations
          SET reversed_cents = ?,
              is_reversed = ?
          WHERE id = ?
        `).run(newAllocReversed, allocFullyReversed ? 1 : 0, alloc.id);

        const cr = this.db.prepare("SELECT * FROM credit WHERE id = ?").get(alloc.credit_id) as any;
        if (cr) {
          const b = this.getCreditBalanceCents(cr);
          const newPaidCents = Math.max(0, b.paidCents - revForAlloc);
          const newAddCents = Math.max(0, b.additionsCents - revAdd);
          const newDiscCents = Math.max(0, b.discountsCents - revDisc);
          const newBalCents = Math.max(0, b.originalCents + newAddCents - newDiscCents - newPaidCents);
          const newPStatus = computePaymentStatus(newBalCents, newPaidCents, false);
          const newDue = computeDueStatus(cr.due_date, newBalCents, newPStatus, todayYMD);
          const newLegacyStatus = mapPaymentStatusToLegacyCredit(newPStatus, newDue.is_overdue);
          const newColStatus = newPStatus === 'QUITADO' ? 'QUITADA' : newPStatus === 'PARCIALMENTE_PAGO' ? 'PARCIALMENTE_PAGA' : 'PENDENTE';

          this.db.prepare(`
            UPDATE credit
            SET paid_cents = ?,
                paid_value = ?,
                additions_cents = ?,
                discounts_cents = ?,
                fine_applied = ?,
                discount_applied = ?,
                balance_cents = ?,
                payment_status = ?,
                due_status = ?,
                status = ?,
                collection_status = ?,
                version = COALESCE(version, 1) + 1,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
          `).run(
            newPaidCents,
            fromCents(newPaidCents),
            newAddCents,
            newDiscCents,
            fromCents(newAddCents),
            fromCents(newDiscCents),
            newBalCents,
            newPStatus,
            newDue.due_status,
            newLegacyStatus,
            newColStatus,
            cr.id
          );

          if (cr.sale_id) touchedSaleIds.add(String(cr.sale_id));

          reversedAllocations.push({
            allocation_id: alloc.id,
            credit_id: cr.id,
            note_identifier: alloc.note_identifier,
            reversed_cents: revForAlloc,
            reversed_amount: fromCents(revForAlloc),
            new_balance: fromCents(newBalCents),
            new_status: newPStatus
          });
        }
      }

      for (const sId of touchedSaleIds) {
        this.syncSaleFromCredits(sId);
      }

      // Inverse cashflow transaction (`type = 'Saída'`, `category = 'ESTORNO_RECEBIMENTO'`)
      const openSession = this.db.prepare(`
        SELECT id FROM cash_sessions WHERE status = 'Aberto' ORDER BY opened_at DESC LIMIT 1
      `).get() as any;

      const nowIso = new Date().toISOString();
      const operatorLabel = (input.operator_name || input.operator_username || 'Administrador').trim();
      const isFull = (Number(payment.reversed_amount_cents || 0) + reverseAmountCents) >= Number(payment.amount_cents);
      const revDesc = `[ESTORNO ${isFull ? 'INTEGRAL' : 'PARCIAL'}] Recibo #${payment.receipt_number} - ${payment.customer_name} (${payment.payment_method}) | Motivo: ${reason}`;

      // Padronização financeira: estorna exatamente o valor registrado na movimentação original de caixa (bruto para novos cartões, original para legados)
      let cashReverseCents = reverseAmountCents;
      if (payment.cash_transaction_id) {
        const origCash = this.db.prepare("SELECT amount FROM cash_transactions WHERE id = ?").get(payment.cash_transaction_id) as any;
        if (origCash && Number(origCash.amount) > 0) {
          const origCashCents = Math.round(Number(origCash.amount) * 100);
          const alreadyRevCashRow = this.db.prepare(
            "SELECT COALESCE(SUM(amount), 0) as s FROM cash_transactions WHERE reversed_from_id = ? AND type = 'Saída'"
          ).get(payment.cash_transaction_id) as any;
          const alreadyRevCashCents = Math.round(Number(alreadyRevCashRow?.s || 0) * 100);
          const remainingCashCents = Math.max(0, origCashCents - alreadyRevCashCents);
          if (isFull) {
            cashReverseCents = remainingCashCents > 0 ? remainingCashCents : origCashCents;
          } else if (Number(payment.amount_cents) > 0) {
            cashReverseCents = Math.min(
              remainingCashCents,
              Math.round((reverseAmountCents / Number(payment.amount_cents)) * origCashCents)
            );
          }
        }
      }

      const revCashInfo = this.db.prepare(`
        INSERT INTO cash_transactions (
          user_id, session_id, type, amount, description, created_at,
          reversed_from_id, payment_method, category, payment_id, operator_name
        ) VALUES (?, ?, 'Saída', ?, ?, ?, ?, ?, 'ESTORNO_RECEBIMENTO', ?, ?)
      `).run(
        input.operator_user_id,
        openSession ? openSession.id : null,
        fromCents(cashReverseCents),
        revDesc,
        nowIso,
        payment.cash_transaction_id || null,
        payment.payment_method,
        payment.id,
        operatorLabel
      );
      const revCashTxId = Number(revCashInfo.lastInsertRowid);

      const newTotalReversedCents = Number(payment.reversed_amount_cents || 0) + reverseAmountCents;
      const newPayStatus = newTotalReversedCents >= Number(payment.amount_cents) ? 'ESTORNADO' : 'PARCIALMENTE_ESTORNADO';

      if (newPayStatus === 'ESTORNADO' && payment.cash_transaction_id) {
        this.db.prepare("UPDATE cash_transactions SET is_reversed = 1 WHERE id = ?").run(payment.cash_transaction_id);
      }

      // Integração atômica InfinitePay: cancela card_transactions no estorno integral ou registra nota de auditoria no estorno parcial
      if (newPayStatus === 'ESTORNADO') {
        this.db.prepare(`
          UPDATE card_transactions
          SET reconciliation_status = 'CANCELADO',
              reconciled_at = ?,
              reconciled_by = ?,
              reconciliation_note = ?
          WHERE payment_id = ?
            AND reconciliation_status != 'CANCELADO'
        `).run(nowIso, operatorLabel, `Estorno integral do recibo #${payment.receipt_number}: ${reason}`, payment.id);
      } else {
        const remainingDebtCents = Math.max(0, Number(payment.amount_cents) - newTotalReversedCents);
        const cardTx = this.db.prepare(
          `SELECT id, original_amount_cents, gross_charged_cents, surcharge_cents, expected_fee_cents, expected_net_cents
           FROM card_transactions WHERE payment_id = ? AND reconciliation_status != 'CANCELADO' LIMIT 1`
        ).get(payment.id) as any;
        if (cardTx && Number(payment.amount_cents) > 0) {
          const remRatio = remainingDebtCents / Number(payment.amount_cents);
          const newOrigCents = remainingDebtCents;
          const newGrossCents = Math.max(0, Math.round(Number(cardTx.gross_charged_cents) * remRatio));
          const newFeeCents = Math.max(0, Math.round(Number(cardTx.expected_fee_cents) * remRatio));
          const newNetCents = Math.max(0, newGrossCents - newFeeCents);
          const newSurchargeCents = Math.max(0, newGrossCents - newOrigCents);
          const partialNote = `Estorno parcial R$ ${fromCents(reverseAmountCents).toFixed(2)} (orig bruto R$ ${fromCents(cardTx.gross_charged_cents).toFixed(2)}, remanescente bruto R$ ${fromCents(newGrossCents).toFixed(2)}, dívida remanescente R$ ${fromCents(remainingDebtCents).toFixed(2)}) | Motivo: ${reason}`;
          this.db.prepare(`
            UPDATE card_transactions
            SET original_amount_cents = ?,
                gross_charged_cents = ?,
                surcharge_cents = ?,
                expected_fee_cents = ?,
                expected_net_cents = ?,
                reconciliation_note = CASE
                  WHEN reconciliation_note IS NULL OR reconciliation_note = '' THEN ?
                  ELSE reconciliation_note || ' | ' || ?
                END
            WHERE id = ?
          `).run(newOrigCents, newGrossCents, newSurchargeCents, newFeeCents, newNetCents, partialNote, partialNote, cardTx.id);
        }
      }

      this.db.prepare(`
        UPDATE financial_payments
        SET reversed_amount_cents = ?,
            status = ?,
            reversed_at = ?,
            reversed_by_user_id = ?,
            reversed_by_name = ?,
            reversal_reason = ?,
            reversal_cash_transaction_id = ?
        WHERE id = ?
      `).run(
        newTotalReversedCents,
        newPayStatus,
        nowIso,
        input.operator_user_id,
        operatorLabel,
        reason,
        revCashTxId,
        payment.id
      );

      const revLogInfo = this.db.prepare(`
        INSERT INTO financial_payment_reversals (
          payment_id, amount_cents, reason, reversed_by_user_id, reversed_by_name,
          cash_transaction_id, allocations_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        payment.id,
        reverseAmountCents,
        reason,
        input.operator_user_id,
        operatorLabel,
        revCashTxId,
        JSON.stringify(reversedAllocations),
        nowIso
      );

      try {
        this.db.prepare(`
          INSERT INTO collection_history (user_id, customer_id, action_type, message, status, metadata)
          VALUES (?, ?, ?, ?, 'Concluído', ?)
        `).run(
          input.operator_user_id,
          payment.customer_id,
          isFull ? 'ESTORNO_INTEGRAL' : 'ESTORNO_PARCIAL',
          `Estorno de R$ ${fromCents(reverseAmountCents).toFixed(2)} do recibo #${payment.receipt_number}. Motivo: ${reason}`,
          JSON.stringify({
            reversal_id: Number(revLogInfo.lastInsertRowid),
            payment_id: payment.id,
            receipt_number: payment.receipt_number,
            amount_reversed: fromCents(reverseAmountCents),
            allocations: reversedAllocations
          })
        );
      } catch (e) {}

      this.reconcileCustomerCreditBlock(payment.customer_id);

      return {
        reversal_id: Number(revLogInfo.lastInsertRowid),
        payment_id: payment.id,
        receipt_number: payment.receipt_number,
        customer_id: payment.customer_id,
        reversed_amount: fromCents(reverseAmountCents),
        total_reversed_amount: fromCents(newTotalReversedCents),
        payment_status: newPayStatus,
        reversal_cash_transaction_id: revCashTxId,
        reversed_allocations: reversedAllocations
      };
    });

    const result = executeTx.immediate();

    if (this.onAuditLog) {
      try {
        this.onAuditLog({
          user_id: input.operator_user_id,
          username: input.operator_username,
          role: input.operator_role,
          action: 'FINANCIAL_REVERSE_PAYMENT',
          module: 'Financeiro',
          record_id: String(result.payment_id),
          after_state: result,
          reason
        });
      } catch (e) {}
    }

    const updatedAccount = this.getCustomerAccount(result.customer_id);
    return {
      success: true,
      ...result,
      customer_account: updatedAccount
    };
  }

  /**
   * Reconciles customer automatic credit block (>30 days overdue) using unified `credit`.
   */
  public reconcileCustomerCreditBlock(customerId: number) {
    try {
      const cust = this.db.prepare("SELECT id, credit_status, blocked_for_sales, manual_unblocked FROM customers WHERE id = ?").get(customerId) as any;
      if (!cust) return;
      if (cust.credit_status === 'BLOQUEADO_MANUAL' || cust.credit_status === 'BLOQUEADO') return; // preserve explicit manual block

      const todayYMD = getTodayYMD();
      const openCredits = this.db.prepare(`
        SELECT * FROM credit
        WHERE customer_id = ?
          AND (payment_status IS NULL OR payment_status IN ('EM_ABERTO', 'PARCIALMENTE_PAGO'))
          AND status NOT IN ('Pago', 'Cancelado', 'Negociado')
          AND cancelled_at IS NULL
      `).all(customerId) as any[];

      const hasOverdueOver30 = openCredits.some(cr => {
        const b = this.getCreditBalanceCents(cr);
        if (b.balanceCents <= 0) return false;
        const due = computeDueStatus(cr.due_date, b.balanceCents, 'EM_ABERTO', todayYMD);
        return due.days_overdue > 30;
      });

      if (!hasOverdueOver30 && (cust.credit_status === 'BLOQUEADO_AUTOMATICAMENTE' || cust.credit_status === 'BLOQUEADO_AUTOMATICO')) {
        this.db.prepare(`
          UPDATE customers
          SET credit_status = 'LIBERADO', blocked_for_sales = 0, credit_block_reason = NULL, credit_blocked_at = NULL
          WHERE id = ?
        `).run(customerId);
      } else if (hasOverdueOver30 && cust.manual_unblocked !== 1 && cust.credit_status !== 'DESBLOQUEADO' && cust.credit_status !== 'BLOQUEADO_AUTOMATICAMENTE') {
        this.db.prepare(`
          UPDATE customers
          SET credit_status = 'BLOQUEADO_AUTOMATICAMENTE',
              blocked_for_sales = 1,
              credit_block_reason = 'Bloqueio automático: dívida vencida há mais de 30 dias',
              credit_blocked_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(customerId);
      }
    } catch (e) {}
  }

  /**
   * Permanent payment history (Section 10)
   */
  public getPaymentsHistory(filters?: {
    customerId?: number;
    startDate?: string;
    endDate?: string;
    paymentMethod?: string;
    status?: string;
    search?: string;
    limit?: number;
  }) {
    let sql = "SELECT * FROM financial_payments WHERE 1=1";
    const params: any[] = [];

    if (filters?.customerId) {
      sql += " AND customer_id = ?";
      params.push(Number(filters.customerId));
    }
    if (filters?.startDate) {
      sql += " AND payment_date >= ?";
      params.push(normalizeDateYMD(filters.startDate));
    }
    if (filters?.endDate) {
      sql += " AND payment_date <= ?";
      params.push(normalizeDateYMD(filters.endDate));
    }
    if (filters?.paymentMethod && filters.paymentMethod !== 'todos') {
      sql += " AND payment_method = ?";
      params.push(filters.paymentMethod);
    }
    if (filters?.status && filters.status !== 'todos') {
      sql += " AND status = ?";
      params.push(filters.status);
    }
    sql += " ORDER BY created_at DESC, id DESC";
    if (filters?.limit) {
      sql += " LIMIT ?";
      params.push(Number(filters.limit));
    }

    const payments = this.db.prepare(sql).all(...params) as any[];
    if (payments.length === 0) return [];

    const payIds = payments.map(p => p.id);
    const placeholders = payIds.map(() => '?').join(',');
    const allocs = this.db.prepare(`SELECT * FROM financial_payment_allocations WHERE payment_id IN (${placeholders}) ORDER BY id ASC`).all(...payIds) as any[];
    const reversals = this.db.prepare(`SELECT * FROM financial_payment_reversals WHERE payment_id IN (${placeholders}) ORDER BY id ASC`).all(...payIds) as any[];

    const allocMap = new Map<number, any[]>();
    for (const a of allocs) {
      if (!allocMap.has(a.payment_id)) allocMap.set(a.payment_id, []);
      allocMap.get(a.payment_id)!.push({
        id: a.id,
        credit_id: a.credit_id,
        sale_id: a.sale_id,
        note_identifier: a.note_identifier,
        amount_applied: fromCents(a.amount_applied_cents),
        reversed_amount: fromCents(a.reversed_cents || 0),
        net_applied: fromCents(Math.max(0, a.amount_applied_cents - (a.reversed_cents || 0))),
        note_balance_before: fromCents(a.note_balance_before_cents),
        note_balance_after: fromCents(a.note_balance_after_cents),
        note_status_after: a.note_status_after,
        is_reversed: !!a.is_reversed
      });
    }

    const revMap = new Map<number, any[]>();
    for (const r of reversals) {
      if (!revMap.has(r.payment_id)) revMap.set(r.payment_id, []);
      revMap.get(r.payment_id)!.push({
        id: r.id,
        amount: fromCents(r.amount_cents),
        reason: r.reason,
        reversed_by_name: r.reversed_by_name,
        created_at: r.created_at,
        cash_transaction_id: r.cash_transaction_id
      });
    }

    let mapped = payments.map(p => ({
      id: p.id,
      receipt_number: p.receipt_number,
      customer_id: p.customer_id,
      customer_name: p.customer_name,
      payment_date: p.payment_date,
      created_at: p.created_at,
      payment_method: p.payment_method,
      mode: p.mode,
      amount: fromCents(p.amount_cents),
      amount_cents: p.amount_cents,
      additions: fromCents(p.additions_cents || 0),
      discounts: fromCents(p.discounts_cents || 0),
      reversed_amount: fromCents(p.reversed_amount_cents || 0),
      net_amount: fromCents(Math.max(0, p.amount_cents - (p.reversed_amount_cents || 0))),
      balance_before: fromCents(p.balance_before_cents),
      balance_after: fromCents(p.balance_after_cents),
      received_by: p.received_by,
      observation: p.observation || '',
      status: p.status,
      reversed_at: p.reversed_at,
      reversed_by_name: p.reversed_by_name,
      reversal_reason: p.reversal_reason,
      cash_transaction_id: p.cash_transaction_id,
      allocations: allocMap.get(p.id) || [],
      reversals: revMap.get(p.id) || []
    }));

    if (filters?.search && filters.search.trim()) {
      const q = normalizeSearchText(filters.search);
      mapped = mapped.filter(p =>
        normalizeSearchText(p.customer_name).includes(q) ||
        normalizeSearchText(p.receipt_number).includes(q) ||
        normalizeSearchText(p.received_by).includes(q) ||
        normalizeSearchText(p.observation).includes(q) ||
        p.allocations.some(a => normalizeSearchText(a.note_identifier).includes(q))
      );
    }

    return mapped;
  }

  /**
   * Receipt payload for Section 11 (Comprovante de Recebimento)
   */
  public getPaymentReceipt(paymentId: number) {
    const payment = this.db.prepare("SELECT * FROM financial_payments WHERE id = ?").get(paymentId) as any;
    if (!payment) {
      throw new FinancialValidationError('Comprovante não encontrado.', 404, 'RECEIPT_NOT_FOUND');
    }
    const cust = this.db.prepare("SELECT id, name, cpf, cnpj, whatsapp, address, neighborhood, city FROM customers WHERE id = ?").get(payment.customer_id) as any;
    const allocs = this.db.prepare("SELECT * FROM financial_payment_allocations WHERE payment_id = ? ORDER BY id ASC").all(payment.id) as any[];
    const reversals = this.db.prepare("SELECT * FROM financial_payment_reversals WHERE payment_id = ? ORDER BY id ASC").all(payment.id) as any[];

    return {
      payment_id: payment.id,
      receipt_number: payment.receipt_number,
      customer_id: payment.customer_id,
      customer_name: cust?.name || payment.customer_name,
      customer_document: cust?.cpf || cust?.cnpj || '',
      customer_whatsapp: cust?.whatsapp || '',
      payment_date: payment.payment_date,
      created_at: payment.created_at,
      payment_method: payment.payment_method,
      mode: payment.mode,
      balance_before: fromCents(payment.balance_before_cents),
      amount_received: fromCents(payment.amount_cents),
      additions: fromCents(payment.additions_cents || 0),
      discounts: fromCents(payment.discounts_cents || 0),
      balance_after: fromCents(payment.balance_after_cents),
      reversed_amount: fromCents(payment.reversed_amount_cents || 0),
      status: payment.status,
      received_by: payment.received_by,
      observation: payment.observation || '',
      allocations: allocs.map(a => ({
        credit_id: a.credit_id,
        sale_id: a.sale_id,
        note_identifier: a.note_identifier,
        amount_applied: fromCents(a.amount_applied_cents),
        balance_before: fromCents(a.note_balance_before_cents),
        balance_after: fromCents(a.note_balance_after_cents),
        status_after: a.note_status_after,
        reversed_amount: fromCents(a.reversed_cents || 0)
      })),
      reversals: reversals.map(r => ({
        id: r.id,
        amount: fromCents(r.amount_cents),
        reason: r.reason,
        reversed_by_name: r.reversed_by_name,
        created_at: r.created_at
      }))
    };
  }

  /**
   * Unified Overview KPIs (Section 12)
   */
  public getOverviewStats() {
    const todayYMD = getTodayYMD();
    const monthPrefix = todayYMD.slice(0, 7);

    const groups = this.getReceivablesGrouped({ includePaidOnlyCustomers: false });

    let totalReceivableCents = 0;
    let totalOverdueCents = 0;
    let totalUpcomingCents = 0;
    let totalDueTodayCents = 0;
    let overdueCustomersCount = 0;
    let blockedCustomersCount = 0;
    let partialNotesCount = 0;
    let openNotesCount = 0;

    const agingCents = { d1_15: 0, d16_30: 0, d31_60: 0, d60_plus: 0 };

    for (const g of groups) {
      totalReceivableCents += g.total_balance_cents;
      totalOverdueCents += g.total_overdue_cents;
      totalUpcomingCents += g.total_upcoming_cents;
      totalDueTodayCents += g.total_due_today_cents;
      partialNotesCount += g.partial_notes_count;
      openNotesCount += g.open_notes_count;
      if (g.has_overdue && g.total_balance_cents > 0) overdueCustomersCount++;

      for (const n of g.notes) {
        if (n.balance_cents > 0 && n.is_overdue) {
          if (n.days_overdue <= 15) agingCents.d1_15 += n.balance_cents;
          else if (n.days_overdue <= 30) agingCents.d16_30 += n.balance_cents;
          else if (n.days_overdue <= 60) agingCents.d31_60 += n.balance_cents;
          else agingCents.d60_plus += n.balance_cents;
        }
      }
    }

    const blockedRow = this.db.prepare(`
      SELECT COUNT(*) as cnt FROM customers
      WHERE blocked_for_sales = 1 OR credit_status LIKE '%BLOQUEADO%'
    `).get() as any;
    blockedCustomersCount = blockedRow?.cnt || 0;

    // Net debt receipts today & this month (subtracting any reversed amounts!)
    const payTodayRow = this.db.prepare(`
      SELECT COALESCE(SUM(amount_cents - COALESCE(reversed_amount_cents, 0)), 0) as net_cents,
             COUNT(*) as cnt
      FROM financial_payments
      WHERE payment_date = ? AND status != 'ESTORNADO'
    `).get(todayYMD) as any;

    const payMonthRow = this.db.prepare(`
      SELECT COALESCE(SUM(amount_cents - COALESCE(reversed_amount_cents, 0)), 0) as net_cents,
             COUNT(*) as cnt
      FROM financial_payments
      WHERE payment_date LIKE ? AND status != 'ESTORNADO'
    `).get(`${monthPrefix}%`) as any;

    // Direct cash/Pix/card paid sales (NOT Fiado, NOT cancelled) today & this month
    const directSalesTodayRow = this.db.prepare(`
      SELECT COALESCE(SUM(ROUND(total * 100)), 0) as total_cents
      FROM sales
      WHERE payment_status = 'Pago'
        AND payment_method != 'Fiado'
        AND (charge_type IS NULL OR charge_type != 'credito_30_dias')
        AND (status IS NULL OR status != 'Cancelado')
        AND cancelled_at IS NULL
        AND substr(COALESCE(paid_date, date), 1, 10) = ?
    `).get(todayYMD) as any;

    const directSalesMonthRow = this.db.prepare(`
      SELECT COALESCE(SUM(ROUND(total * 100)), 0) as total_cents
      FROM sales
      WHERE payment_status = 'Pago'
        AND payment_method != 'Fiado'
        AND (charge_type IS NULL OR charge_type != 'credito_30_dias')
        AND (status IS NULL OR status != 'Cancelado')
        AND cancelled_at IS NULL
        AND substr(COALESCE(paid_date, date), 1, 7) = ?
    `).get(monthPrefix) as any;

    const receivedTodayDebtsCents = Number(payTodayRow?.net_cents || 0);
    const receivedMonthDebtsCents = Number(payMonthRow?.net_cents || 0);
    const receivedTodayTotalCents = receivedTodayDebtsCents + Number(directSalesTodayRow?.total_cents || 0);
    const receivedMonthTotalCents = receivedMonthDebtsCents + Number(directSalesMonthRow?.total_cents || 0);

    // Accounts Payable (excluding cancelled)
    const payables = this.db.prepare(`
      SELECT valor, due_date, status FROM accounts_payable
      WHERE cancelled_at IS NULL AND (status IS NULL OR status != 'Cancelado')
    `).all() as any[];

    let payablePendingCents = 0;
    let payableOverdueCents = 0;
    let payablePaidMonthCents = 0;
    for (const p of payables) {
      const valCents = toCents(p.valor);
      if (p.status !== 'Pago') {
        payablePendingCents += valCents;
        if (p.due_date && normalizeDateYMD(p.due_date) < todayYMD) {
          payableOverdueCents += valCents;
        }
      } else if (p.due_date && normalizeDateYMD(p.due_date).startsWith(monthPrefix)) {
        payablePaidMonthCents += valCents;
      }
    }

    // Cash Flow summary by payment method
    const cashFlow = this.getCashFlow({});
    const auditDivergencesRow = this.db.prepare("SELECT COUNT(*) as cnt FROM financial_migration_audits WHERE resolved = 0").get() as any;

    return {
      total_receivable: fromCents(totalReceivableCents),
      total_overdue: fromCents(totalOverdueCents),
      total_upcoming: fromCents(totalUpcomingCents),
      total_due_today: fromCents(totalDueTodayCents),
      received_today: fromCents(receivedTodayTotalCents),
      received_today_debts: fromCents(receivedTodayDebtsCents),
      received_today_count: payTodayRow?.cnt || 0,
      received_month: fromCents(receivedMonthTotalCents),
      received_month_debts: fromCents(receivedMonthDebtsCents),
      received_month_count: payMonthRow?.cnt || 0,
      total_payable_pending: fromCents(payablePendingCents),
      total_payable_overdue: fromCents(payableOverdueCents),
      total_payable_paid_month: fromCents(payablePaidMonthCents),
      cash_balance_total: cashFlow.totals.net_balance,
      cash_physical_balance: cashFlow.by_method['Dinheiro']?.net || 0,
      cash_by_method: cashFlow.by_method,
      is_cash_open: !!cashFlow.active_session,
      overdue_customers_count: overdueCustomersCount,
      total_customers_with_debt: groups.filter(g => g.total_balance_cents > 0).length,
      blocked_customers_count: blockedCustomersCount,
      partial_notes_count: partialNotesCount,
      open_notes_count: openNotesCount,
      aging: {
        d1_15: fromCents(agingCents.d1_15),
        d16_30: fromCents(agingCents.d16_30),
        d31_60: fromCents(agingCents.d31_60),
        d60_plus: fromCents(agingCents.d60_plus)
      },
      unresolved_migration_audits: auditDivergencesRow?.cnt || 0
    };
  }

  /**
   * Unified Cash Flow (Section 8) — differentiates Dinheiro, Pix, Cartão de Débito, Cartão de Crédito
   */
  public getCashFlow(filters?: {
    startDate?: string;
    endDate?: string;
    paymentMethod?: string;
    category?: string;
  }) {
    const sessions = this.db.prepare("SELECT * FROM cash_sessions ORDER BY opened_at DESC").all() as any[];
    const activeSession = sessions.find(s => s.status === 'Aberto') || null;

    let sql = "SELECT * FROM cash_transactions WHERE 1=1";
    const params: any[] = [];
    if (filters?.startDate) {
      sql += " AND substr(created_at, 1, 10) >= ?";
      params.push(normalizeDateYMD(filters.startDate));
    }
    if (filters?.endDate) {
      sql += " AND substr(created_at, 1, 10) <= ?";
      params.push(normalizeDateYMD(filters.endDate));
    }
    if (filters?.paymentMethod && filters.paymentMethod !== 'todos') {
      sql += " AND COALESCE(payment_method, 'Dinheiro') = ?";
      params.push(filters.paymentMethod);
    }
    if (filters?.category && filters.category !== 'todos') {
      sql += " AND COALESCE(category, 'MOVIMENTACAO') = ?";
      params.push(filters.category);
    }
    sql += " ORDER BY created_at DESC, id DESC";

    const rawTx = this.db.prepare(sql).all(...params) as any[];

    const methods = ['Dinheiro', 'Pix', 'Cartão de Débito', 'Cartão de Crédito'] as const;
    const byMethodCents: Record<string, { inflow_cents: number; outflow_cents: number; net_cents: number; count: number }> = {};
    for (const m of methods) {
      byMethodCents[m] = { inflow_cents: 0, outflow_cents: 0, net_cents: 0, count: 0 };
    }

    let totalInflowCents = 0;
    let totalOutflowCents = 0;

    const transactions = rawTx.map(t => {
      const normType = (t.type === 'Entrada' || t.type === 'Suprimento') ? 'Entrada' : 'Saída';
      const normMethod = normalizePaymentMethod(t.payment_method || 'Dinheiro');
      const amtCents = toCents(t.amount);

      if (normType === 'Entrada') {
        totalInflowCents += amtCents;
        byMethodCents[normMethod].inflow_cents += amtCents;
      } else {
        totalOutflowCents += amtCents;
        byMethodCents[normMethod].outflow_cents += amtCents;
      }
      byMethodCents[normMethod].count++;

      return {
        id: t.id,
        session_id: t.session_id,
        type: normType,
        original_type: t.type,
        amount: fromCents(amtCents),
        payment_method: normMethod,
        category: t.category || (t.type === 'Suprimento' ? 'SUPRIMENTO' : t.type === 'Sangria' ? 'SANGRIA' : 'MOVIMENTACAO'),
        description: t.description || '',
        payment_id: t.payment_id || null,
        sale_id: t.sale_id || null,
        payable_id: t.payable_id || null,
        reversed_from_id: t.reversed_from_id || null,
        is_reversed: !!t.is_reversed,
        operator_name: t.operator_name || '',
        created_at: t.created_at
      };
    });

    const openingCents = activeSession ? toCents(activeSession.opening_balance) : 0;
    const by_method: Record<string, { inflow: number; outflow: number; net: number; count: number }> = {};
    for (const m of methods) {
      const b = byMethodCents[m];
      const baseOpening = m === 'Dinheiro' ? openingCents : 0;
      const netCents = baseOpening + b.inflow_cents - b.outflow_cents;
      by_method[m] = {
        inflow: fromCents(b.inflow_cents),
        outflow: fromCents(b.outflow_cents),
        net: fromCents(netCents),
        count: b.count
      };
    }

    return {
      active_session: activeSession ? {
        id: activeSession.id,
        opened_at: activeSession.opened_at,
        opening_balance: fromCents(openingCents),
        status: activeSession.status,
        notes: activeSession.notes || ''
      } : null,
      sessions: sessions.map(s => ({
        id: s.id,
        opened_at: s.opened_at,
        closed_at: s.closed_at,
        opening_balance: Number(s.opening_balance || 0),
        closing_balance: s.closing_balance !== null ? Number(s.closing_balance) : null,
        expected_balance: Number(s.expected_balance || 0),
        status: s.status,
        notes: s.notes || ''
      })),
      totals: {
        opening_balance: fromCents(openingCents),
        inflow: fromCents(totalInflowCents),
        outflow: fromCents(totalOutflowCents),
        net_balance: fromCents(openingCents + totalInflowCents - totalOutflowCents)
      },
      by_method,
      transactions
    };
  }

  /**
   * Financial Reports & Live Consistency Audit (Section 2, 13, 15)
   */
  public getFinancialReports(filters?: { startDate?: string; endDate?: string }) {
    const overview = this.getOverviewStats();
    const groups = this.getReceivablesGrouped({ sort: 'maior_divida' });
    const payments = this.getPaymentsHistory({
      startDate: filters?.startDate,
      endDate: filters?.endDate
    });
    const cashflow = this.getCashFlow({
      startDate: filters?.startDate,
      endDate: filters?.endDate
    });

    const receiptsByMethodCents: Record<string, number> = {
      'Dinheiro': 0,
      'Pix': 0,
      'Cartão de Débito': 0,
      'Cartão de Crédito': 0
    };
    let totalPeriodReceivedCents = 0;
    let totalPeriodReversedCents = 0;

    for (const p of payments) {
      const net = toCents(p.net_amount);
      const rev = toCents(p.reversed_amount);
      totalPeriodReceivedCents += net;
      totalPeriodReversedCents += rev;
      const m = normalizePaymentMethod(p.payment_method);
      receiptsByMethodCents[m] = (receiptsByMethodCents[m] || 0) + net;
    }

    const receipts_by_method = Object.entries(receiptsByMethodCents).map(([method, cents]) => ({
      method,
      total: fromCents(cents)
    }));

    const top_debtors = groups
      .filter(g => g.total_balance_cents > 0)
      .slice(0, 20)
      .map(g => ({
        customer_id: g.customer_id,
        customer_name: g.customer_name,
        whatsapp: g.whatsapp,
        open_notes_count: g.open_notes_count,
        total_original: g.total_original,
        total_paid: g.total_paid,
        total_balance: g.total_balance,
        total_overdue: g.total_overdue,
        max_overdue_days: g.max_overdue_days,
        credit_status: g.credit_status
      }));

    const consistency = this.runIntegrityAudit();

    return {
      overview,
      period_summary: {
        start_date: filters?.startDate || null,
        end_date: filters?.endDate || null,
        payments_count: payments.filter(p => p.status !== 'ESTORNADO').length,
        total_received: fromCents(totalPeriodReceivedCents),
        total_reversed: fromCents(totalPeriodReversedCents),
        receipts_by_method
      },
      cashflow_summary: cashflow.totals,
      cashflow_by_method: cashflow.by_method,
      top_debtors,
      consistency
    };
  }

  /**
   * Live Consistency Audit: compares `sales` vs `credit` vs `financial_payment_allocations`
   */
  public runIntegrityAudit() {
    const migrationAudits = this.db.prepare("SELECT * FROM financial_migration_audits ORDER BY id DESC").all() as any[];

    const salesCreditsDivergences: any[] = [];
    const salesWithCredits = this.db.prepare(`
      SELECT s.id as sale_id, s.customer_id, s.customer_name, s.total, s.paid_total, s.payment_status,
             COALESCE(SUM(CASE WHEN cr.payment_status != 'CANCELADO' AND cr.status NOT IN ('Cancelado','Negociado') THEN COALESCE(cr.paid_cents, ROUND(cr.paid_value*100)) ELSE 0 END), 0) as sum_credit_paid_cents,
             COALESCE(SUM(CASE WHEN cr.payment_status != 'CANCELADO' AND cr.status NOT IN ('Cancelado','Negociado') THEN COALESCE(cr.balance_cents, 0) ELSE 0 END), 0) as sum_credit_bal_cents,
             COUNT(cr.id) as credit_count
      FROM sales s
      JOIN credit cr ON cr.sale_id = s.id
      WHERE (s.status IS NULL OR s.status != 'Cancelado') AND s.cancelled_at IS NULL
      GROUP BY s.id
    `).all() as any[];

    for (const row of salesWithCredits) {
      const salePaidCents = toCents(row.paid_total);
      if (Math.abs(salePaidCents - Number(row.sum_credit_paid_cents)) > 1) {
        salesCreditsDivergences.push({
          sale_id: row.sale_id,
          customer_name: row.customer_name,
          sale_paid_total: row.paid_total,
          credit_paid_sum: fromCents(Number(row.sum_credit_paid_cents))
        });
      }
    }

    const negativeBalances = this.db.prepare("SELECT id, identifier, balance_cents FROM credit WHERE balance_cents < 0").all();
    const duplicateCashForPayment = this.db.prepare(`
      SELECT payment_id, COUNT(*) as cnt
      FROM cash_transactions
      WHERE payment_id IS NOT NULL AND category = 'RECEBIMENTO_DIVIDA'
      GROUP BY payment_id HAVING COUNT(*) > 1
    `).all();

    return {
      is_consistent: salesCreditsDivergences.length === 0 && negativeBalances.length === 0 && duplicateCashForPayment.length === 0,
      sales_vs_credit_mismatches: salesCreditsDivergences,
      negative_balances: negativeBalances,
      duplicate_cash_entries: duplicateCashForPayment,
      migration_audits: migrationAudits.map(a => ({
        ...a,
        details: (() => { try { return JSON.parse(a.details_json || '{}'); } catch { return {}; } })()
      }))
    };
  }
}
