// server/modules/financial/customer-closing.service.ts
// Read-Only Customer Closing Statement Engine — Kombat Moto Peças
// Strictly read-only: NEVER modifies credits, sales, stock, balances, or payments.

import Database from "better-sqlite3";
import {
  toCents,
  fromCents,
  getTodayYMD,
  normalizeDateYMD,
  computeDueStatus,
  computePaymentStatus
} from "./financial.migration.js";

export type ClosingStatusFilter =
  | 'all'
  | 'open'
  | 'paid'
  | 'partial'
  | 'previous_debts';

export interface CustomerClosingListItem {
  id: number;
  name: string;
  nickname: string;
  cpf: string;
  cnpj: string;
  whatsapp: string;
  phone: string;
  current_debt_balance: number;
  open_notes_count: number;
}

export interface ClosingNoteItemDTO {
  id: number;
  description: string;
  variant_description: string;
  quantity: number;
  unit_price: number;
  total_price: number;
  type: 'Peça' | 'Serviço';
}

export interface ClosingNotePaymentDTO {
  payment_id: number;
  receipt_number: string;
  payment_date: string;
  payment_method: string;
  amount_applied: number;
  observation: string;
}

export interface ClosingNoteDTO {
  key: string;
  origin_type: 'VENDA' | 'OS' | 'MANUAL';
  sale_id: string | null;
  os_id: number | null;
  credit_ids: number[];
  note_number: string;
  date: string;
  date_ymd: string;
  due_date: string | null;
  moto_details: string;
  service_description: string;
  payment_method: string;
  situation: 'PAGO' | 'PENDENTE' | 'PARCIAL' | 'VENCIDO';
  is_previous_period: boolean;
  parts: ClosingNoteItemDTO[];
  services: ClosingNoteItemDTO[];
  parts_total: number;
  services_total: number;
  gross_total: number;
  discounts: number;
  additions: number;
  paid_total: number;
  remaining_balance: number;
  payments: ClosingNotePaymentDTO[];
}

export interface ClosingPaymentHistoryDTO {
  id: number;
  receipt_number: string;
  payment_date: string;
  created_at: string;
  amount: number;
  payment_method: string;
  observation: string;
  linked_notes: {
    credit_id: number;
    identifier: string;
    sale_id: string | null;
    amount_applied: number;
  }[];
}

export interface CustomerClosingReportDTO {
  customer: {
    id: number;
    name: string;
    nickname: string;
    cpf: string;
    cnpj: string;
    whatsapp: string;
    phone: string;
    address: string;
    neighborhood: string;
    city: string;
  };
  period: {
    startDate: string;
    endDate: string;
    statusFilter: ClosingStatusFilter;
    generatedAt: string;
  };
  summary: {
    previous_balance: number;
    previous_open_now: number;
    total_purchases: number;
    total_parts: number;
    total_services: number;
    total_payments: number;
    total_credit_payments: number;
    total_cash_payments: number;
    total_discounts: number;
    notes_count: number;
    current_debt_balance: number;
  };
  notes: ClosingNoteDTO[];
  payments_history: ClosingPaymentHistoryDTO[];
}

const normalizeSearchText = (str?: string | null): string =>
  String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

const onlyDigits = (str?: string | null): string => String(str || '').replace(/\D/g, '');

export class CustomerClosingService {
  private db: Database.Database;

  constructor(db: Database.Database) {
    this.db = db;
  }

  private getCreditBalanceCents(cr: any) {
    const isCancelled =
      cr.payment_status === 'CANCELADO' ||
      cr.status === 'Cancelado' ||
      cr.status === 'Negociado' ||
      !!cr.cancelled_at;
    const originalCents =
      cr.original_cents !== null && cr.original_cents !== undefined
        ? Number(cr.original_cents)
        : toCents(cr.original_value);
    const additionsCents =
      cr.additions_cents !== null && cr.additions_cents !== undefined
        ? Number(cr.additions_cents)
        : toCents(cr.fine_applied) + toCents(cr.interest_applied);
    const discountsCents =
      cr.discounts_cents !== null && cr.discounts_cents !== undefined
        ? Number(cr.discounts_cents)
        : toCents(cr.discount_applied);
    const paidCents =
      cr.paid_cents !== null && cr.paid_cents !== undefined
        ? Number(cr.paid_cents)
        : toCents(cr.paid_value);
    const balanceCents = isCancelled
      ? 0
      : Math.max(0, originalCents + additionsCents - discountsCents - paidCents);
    return { originalCents, additionsCents, discountsCents, paidCents, balanceCents, isCancelled };
  }

  /**
   * Lists customers sorted alphabetically (A-Z) with optional search by name, CPF, CNPJ or phone.
   */
  public listCustomers(search?: string): CustomerClosingListItem[] {
    const customers = this.db.prepare(`
      SELECT id, name, nickname, cpf, cnpj, whatsapp, secondary_phone
      FROM customers
      ORDER BY name COLLATE NOCASE ASC
    `).all() as any[];

    const credits = this.db.prepare(`
      SELECT customer_id, original_cents, original_value, additions_cents, fine_applied, interest_applied,
             discounts_cents, discount_applied, paid_cents, paid_value, payment_status, status, cancelled_at
      FROM credit
      WHERE (status IS NULL OR status NOT IN ('Cancelado', 'Negociado'))
        AND (payment_status IS NULL OR payment_status != 'CANCELADO')
        AND cancelled_at IS NULL
    `).all() as any[];

    const debtByCustomer = new Map<number, { balanceCents: number; openCount: number }>();
    for (const cr of credits) {
      const cId = Number(cr.customer_id);
      if (!cId) continue;
      const b = this.getCreditBalanceCents(cr);
      if (b.isCancelled || b.balanceCents <= 0) continue;
      const cur = debtByCustomer.get(cId) || { balanceCents: 0, openCount: 0 };
      cur.balanceCents += b.balanceCents;
      cur.openCount += 1;
      debtByCustomer.set(cId, cur);
    }

    const q = normalizeSearchText(search);
    const qDigits = onlyDigits(search);

    const list: CustomerClosingListItem[] = [];
    for (const c of customers) {
      if (q) {
        const nameMatch = normalizeSearchText(c.name).includes(q) || normalizeSearchText(c.nickname).includes(q);
        const docMatch = qDigits.length >= 2 && (
          onlyDigits(c.cpf).includes(qDigits) ||
          onlyDigits(c.cnpj).includes(qDigits) ||
          onlyDigits(c.whatsapp).includes(qDigits) ||
          onlyDigits(c.secondary_phone).includes(qDigits)
        );
        if (!nameMatch && !docMatch) continue;
      }

      const debt = debtByCustomer.get(Number(c.id)) || { balanceCents: 0, openCount: 0 };
      list.push({
        id: Number(c.id),
        name: c.name || 'Cliente',
        nickname: c.nickname || '',
        cpf: c.cpf || '',
        cnpj: c.cnpj || '',
        whatsapp: c.whatsapp || '',
        phone: c.secondary_phone || '',
        current_debt_balance: fromCents(debt.balanceCents),
        open_notes_count: debt.openCount
      });
    }

    list.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' }));
    return list;
  }

  /**
   * Builds the complete, strictly read-only Customer Closing Report for a customer & period.
   */
  public getCustomerClosing(params: {
    customerId: number;
    startDate?: string;
    endDate?: string;
    statusFilter?: ClosingStatusFilter;
  }): CustomerClosingReportDTO {
    const todayYMD = getTodayYMD();
    const defaultStart = `${todayYMD.slice(0, 7)}-01`;
    const startDate = normalizeDateYMD(params.startDate || defaultStart);
    const endDate = normalizeDateYMD(params.endDate || todayYMD);
    const statusFilter: ClosingStatusFilter = params.statusFilter || 'all';

    const customer = this.db.prepare(`
      SELECT id, name, nickname, cpf, cnpj, whatsapp, secondary_phone, address, neighborhood, city
      FROM customers
      WHERE id = ?
    `).get(params.customerId) as any;

    if (!customer) {
      throw new Error('Cliente não encontrado.');
    }

    // 1. Load all non-cancelled sales for this customer (never include cancelled/reversed sales)
    const sales = this.db.prepare(`
      SELECT id, customer_id, labor_value, total, payment_method, payment_status,
             due_date, paid_date, type, date, moto_details, service_description,
             status, paid_total, cancelled_at, charge_type
      FROM sales
      WHERE customer_id = ?
        AND cancelled_at IS NULL
        AND (status IS NULL OR LOWER(status) NOT IN ('cancelado', 'cancelada', 'estornado', 'estornada'))
      ORDER BY date ASC, id ASC
    `).all(params.customerId) as any[];

    const saleIds = sales.map(s => String(s.id));
    const itemsBySale = new Map<string, any[]>();
    if (saleIds.length > 0) {
      const placeholders = saleIds.map(() => '?').join(',');
      const saleItems = this.db.prepare(`
        SELECT id, sale_id, product_id, description, variant_description, quantity, price, type
        FROM sale_items
        WHERE sale_id IN (${placeholders})
        ORDER BY id ASC
      `).all(...saleIds) as any[];
      for (const it of saleItems) {
        const sid = String(it.sale_id);
        if (!itemsBySale.has(sid)) itemsBySale.set(sid, []);
        itemsBySale.get(sid)!.push(it);
      }
    }

    // 2. Load all active (non-cancelled, non-negotiated) credit rows for this customer
    const credits = this.db.prepare(`
      SELECT *
      FROM credit
      WHERE customer_id = ?
        AND (status IS NULL OR status NOT IN ('Cancelado', 'Negociado'))
        AND (payment_status IS NULL OR payment_status != 'CANCELADO')
        AND cancelled_at IS NULL
      ORDER BY issue_date ASC, due_date ASC, id ASC
    `).all(params.customerId) as any[];

    // 3. Load all non-reversed financial payments for this customer (each payment counted ONCE)
    const allPayments = this.db.prepare(`
      SELECT id, receipt_number, payment_date, created_at, amount_cents, discounts_cents, additions_cents,
             payment_method, status, observation
      FROM financial_payments
      WHERE customer_id = ?
        AND (status IS NULL OR status != 'ESTORNADO')
      ORDER BY payment_date DESC, id DESC
    `).all(params.customerId) as any[];

    const paymentIds = allPayments.map(p => Number(p.id));
    const allocsByPayment = new Map<number, any[]>();
    const allocsByCredit = new Map<number, any[]>();
    const creditById = new Map<number, any>();
    for (const cr of credits) {
      creditById.set(Number(cr.id), cr);
    }

    if (paymentIds.length > 0) {
      const placeholders = paymentIds.map(() => '?').join(',');
      const allocs = this.db.prepare(`
        SELECT a.*, p.receipt_number, p.payment_date, p.payment_method, p.observation, p.status as payment_status
        FROM financial_payment_allocations a
        JOIN financial_payments p ON a.payment_id = p.id
        WHERE a.payment_id IN (${placeholders})
          AND (p.status IS NULL OR p.status != 'ESTORNADO')
        ORDER BY p.payment_date ASC, a.id ASC
      `).all(...paymentIds) as any[];

      for (const a of allocs) {
        const netCents = Math.max(0, Number(a.amount_applied_cents || 0) - Number(a.reversed_cents || 0));
        if (netCents <= 0) continue;
        const enriched = { ...a, net_applied_cents: netCents };

        const pid = Number(a.payment_id);
        if (!allocsByPayment.has(pid)) allocsByPayment.set(pid, []);
        allocsByPayment.get(pid)!.push(enriched);

        const cid = Number(a.credit_id);
        if (!allocsByCredit.has(cid)) allocsByCredit.set(cid, []);
        allocsByCredit.get(cid)!.push(enriched);
      }
    }

    // 4. Compute exact REAL current debt balance (100% aligned with Contas a Receber)
    let currentDebtBalanceCents = 0;
    let previousOpenNowCents = 0;
    let previousPaidDuringOrAfterStartCents = 0;

    const creditsBySaleId = new Map<string, any[]>();
    const standaloneCredits: any[] = [];
    const saleIdSet = new Set(saleIds);

    for (const cr of credits) {
      const b = this.getCreditBalanceCents(cr);
      if (b.isCancelled) continue;

      currentDebtBalanceCents += b.balanceCents;

      const issueYMD = normalizeDateYMD(cr.issue_date || cr.created_at || cr.due_date);
      if (issueYMD < startDate) {
        previousOpenNowCents += b.balanceCents;
        // Add back payments applied on/after startDate to reconstruct balance at start of period
        const cAllocs = allocsByCredit.get(Number(cr.id)) || [];
        for (const a of cAllocs) {
          const payYMD = normalizeDateYMD(a.payment_date);
          if (payYMD >= startDate) {
            previousPaidDuringOrAfterStartCents += Number(a.net_applied_cents || 0);
          }
        }
      }

      if (cr.sale_id && saleIdSet.has(String(cr.sale_id))) {
        const sid = String(cr.sale_id);
        if (!creditsBySaleId.has(sid)) creditsBySaleId.set(sid, []);
        creditsBySaleId.get(sid)!.push(cr);
      } else {
        standaloneCredits.push(cr);
      }
    }

    const previousBalanceCents = previousOpenNowCents + previousPaidDuringOrAfterStartCents;

    // 5. Build unified notes list (Sales + standalone Credits — NEVER double-counting OS linked to a sale)
    const allNotes: ClosingNoteDTO[] = [];

    // 5a. Process sales
    for (const s of sales) {
      const sid = String(s.id);
      const saleYMD = normalizeDateYMD(s.date);
      const isInPeriod = saleYMD >= startDate && saleYMD <= endDate;
      const isPrevious = saleYMD < startDate;

      const linkedCredits = creditsBySaleId.get(sid) || [];
      const rawItems = itemsBySale.get(sid) || [];

      const parts: ClosingNoteItemDTO[] = [];
      const services: ClosingNoteItemDTO[] = [];

      let partsTotalCents = 0;
      let servicesTotalCents = 0;

      for (const it of rawItems) {
        const qty = Number(it.quantity || 1);
        const unitPrice = Number(it.price || 0);
        const lineCents = toCents(qty * unitPrice);
        const isService = String(it.type || '').toLowerCase().includes('servi');
        const dto: ClosingNoteItemDTO = {
          id: Number(it.id),
          description: String(it.description || 'Item'),
          variant_description: String(it.variant_description || ''),
          quantity: qty,
          unit_price: unitPrice,
          total_price: fromCents(lineCents),
          type: isService ? 'Serviço' : 'Peça'
        };
        if (isService) {
          services.push(dto);
          servicesTotalCents += lineCents;
        } else {
          parts.push(dto);
          partsTotalCents += lineCents;
        }
      }

      // Include labor_value as a service line if not already represented in service items
      const laborCents = toCents(s.labor_value || 0);
      if (laborCents > 0 && servicesTotalCents === 0) {
        services.push({
          id: -1,
          description: s.service_description ? `Mão de Obra: ${s.service_description}` : 'Mão de Obra / Serviços',
          variant_description: '',
          quantity: 1,
          unit_price: fromCents(laborCents),
          total_price: fromCents(laborCents),
          type: 'Serviço'
        });
        servicesTotalCents += laborCents;
      }

      const saleTotalCents = toCents(s.total || 0);
      // If no items were recorded (legacy sale), attribute to parts or services
      if (parts.length === 0 && services.length === 0 && saleTotalCents > 0) {
        if (s.type === 'Oficina') {
          servicesTotalCents = saleTotalCents;
        } else {
          partsTotalCents = saleTotalCents;
        }
      }

      let discountsCents = 0;
      let additionsCents = 0;
      let paidCents = 0;
      let remainingCents = 0;
      let earliestDueDate: string | null = s.due_date ? normalizeDateYMD(s.due_date) : null;
      let hasOverdue = false;
      const creditIds: number[] = [];
      const notePaymentsMap = new Map<number, ClosingNotePaymentDTO>();

      if (linkedCredits.length > 0) {
        let creditOrigCents = 0;
        for (const cr of linkedCredits) {
          creditIds.push(Number(cr.id));
          const b = this.getCreditBalanceCents(cr);
          creditOrigCents += b.originalCents;
          discountsCents += b.discountsCents;
          additionsCents += b.additionsCents;
          paidCents += b.paidCents;
          remainingCents += b.balanceCents;

          const pStatus = computePaymentStatus(b.balanceCents, b.paidCents, b.isCancelled);
          const due = computeDueStatus(cr.due_date, b.balanceCents, pStatus, todayYMD);
          if (due.is_overdue) hasOverdue = true;
          const crDue = normalizeDateYMD(cr.due_date);
          if (!earliestDueDate || crDue < earliestDueDate) earliestDueDate = crDue;

          const cAllocs = allocsByCredit.get(Number(cr.id)) || [];
          for (const a of cAllocs) {
            const pid = Number(a.payment_id);
            const existing = notePaymentsMap.get(pid);
            const applied = fromCents(a.net_applied_cents);
            if (existing) {
              existing.amount_applied = fromCents(toCents(existing.amount_applied) + a.net_applied_cents);
            } else {
              notePaymentsMap.set(pid, {
                payment_id: pid,
                receipt_number: a.receipt_number || `PAG-${pid}`,
                payment_date: a.payment_date,
                payment_method: a.payment_method || 'Pix',
                amount_applied: applied,
                observation: a.observation || ''
              });
            }
          }
        }
        // If sale had an upfront discount before credit creation
        if (partsTotalCents + servicesTotalCents > saleTotalCents) {
          discountsCents += (partsTotalCents + servicesTotalCents) - saleTotalCents;
        }
        // If upfront cash part was paid at POS before remaining went to credit
        if (saleTotalCents > creditOrigCents) {
          paidCents += (saleTotalCents - creditOrigCents);
        }
      } else {
        // Cash / Pix / Card sale without credit entry
        const isPaidSale =
          String(s.payment_status || '').toLowerCase() === 'pago' ||
          String(s.charge_type || '').toLowerCase() === 'vista' ||
          toCents(s.paid_total || 0) >= saleTotalCents;
        paidCents = isPaidSale ? saleTotalCents : Math.min(saleTotalCents, toCents(s.paid_total || 0));
        remainingCents = Math.max(0, saleTotalCents - paidCents);
        if (partsTotalCents + servicesTotalCents > saleTotalCents) {
          discountsCents = (partsTotalCents + servicesTotalCents) - saleTotalCents;
        }
      }

      let situation: ClosingNoteDTO['situation'] = 'PAGO';
      if (remainingCents <= 0) {
        situation = 'PAGO';
      } else if (hasOverdue) {
        situation = 'VENCIDO';
      } else if (paidCents > 0) {
        situation = 'PARCIAL';
      } else {
        situation = 'PENDENTE';
      }

      const originType: ClosingNoteDTO['origin_type'] = s.type === 'Oficina' ? 'OS' : 'VENDA';
      const osId = linkedCredits.find(c => c.os_id)?.os_id || null;
      const noteNumber =
        originType === 'OS'
          ? (osId ? `O.S. #${osId}` : `O.S. ${sid.slice(0, 8).toUpperCase()}`)
          : `VENDA #${sid.slice(0, 8).toUpperCase()}`;

      // Include if in period OR if previous period with open balance
      if (isInPeriod || (isPrevious && remainingCents > 0)) {
        allNotes.push({
          key: `sale-${sid}`,
          origin_type: originType,
          sale_id: sid,
          os_id: osId ? Number(osId) : null,
          credit_ids: creditIds,
          note_number: noteNumber,
          date: s.date,
          date_ymd: saleYMD,
          due_date: earliestDueDate,
          moto_details: s.moto_details || '',
          service_description: s.service_description || '',
          payment_method: s.payment_method || 'Crediário',
          situation,
          is_previous_period: isPrevious,
          parts,
          services,
          parts_total: fromCents(partsTotalCents),
          services_total: fromCents(servicesTotalCents),
          gross_total: fromCents(saleTotalCents),
          discounts: fromCents(discountsCents),
          additions: fromCents(additionsCents),
          paid_total: fromCents(paidCents),
          remaining_balance: fromCents(remainingCents),
          payments: Array.from(notePaymentsMap.values())
        });
      }
    }

    // 5b. Process standalone credits (manual/legacy entries without a matching sale row)
    for (const cr of standaloneCredits) {
      const b = this.getCreditBalanceCents(cr);
      if (b.isCancelled) continue;

      const issueYMD = normalizeDateYMD(cr.issue_date || cr.created_at || cr.due_date);
      const isInPeriod = issueYMD >= startDate && issueYMD <= endDate;
      const isPrevious = issueYMD < startDate;

      if (!isInPeriod && !(isPrevious && b.balanceCents > 0)) continue;

      const pStatus = computePaymentStatus(b.balanceCents, b.paidCents, b.isCancelled);
      const due = computeDueStatus(cr.due_date, b.balanceCents, pStatus, todayYMD);
      let situation: ClosingNoteDTO['situation'] = 'PAGO';
      if (b.balanceCents <= 0) situation = 'PAGO';
      else if (due.is_overdue) situation = 'VENCIDO';
      else if (b.paidCents > 0) situation = 'PARCIAL';
      else situation = 'PENDENTE';

      const cAllocs = allocsByCredit.get(Number(cr.id)) || [];
      const payments: ClosingNotePaymentDTO[] = cAllocs.map(a => ({
        payment_id: Number(a.payment_id),
        receipt_number: a.receipt_number || `PAG-${a.payment_id}`,
        payment_date: a.payment_date,
        payment_method: a.payment_method || 'Pix',
        amount_applied: fromCents(a.net_applied_cents),
        observation: a.observation || ''
      }));

      const originType: ClosingNoteDTO['origin_type'] =
        cr.origin_type === 'OS' || cr.os_id ? 'OS' : cr.origin_type === 'VENDA' ? 'VENDA' : 'MANUAL';

      allNotes.push({
        key: `credit-${cr.id}`,
        origin_type: originType,
        sale_id: cr.sale_id || null,
        os_id: cr.os_id ? Number(cr.os_id) : null,
        credit_ids: [Number(cr.id)],
        note_number: cr.identifier || `NOTA #${cr.id}`,
        date: cr.issue_date || cr.created_at || cr.due_date,
        date_ymd: issueYMD,
        due_date: cr.due_date ? normalizeDateYMD(cr.due_date) : null,
        moto_details: '',
        service_description: '',
        payment_method: 'Crediário',
        situation,
        is_previous_period: isPrevious,
        parts: [],
        services: [],
        parts_total: fromCents(b.originalCents),
        services_total: 0,
        gross_total: fromCents(b.originalCents),
        discounts: fromCents(b.discountsCents),
        additions: fromCents(b.additionsCents),
        paid_total: fromCents(b.paidCents),
        remaining_balance: fromCents(b.balanceCents),
        payments
      });
    }

    // Sort notes chronologically
    allNotes.sort((a, b) => a.date_ymd.localeCompare(b.date_ymd) || a.note_number.localeCompare(b.note_number));

    // 6. Compute period summary (only notes IN the period compose period purchases/parts/services/discounts)
    const periodNotes = allNotes.filter(n => !n.is_previous_period);
    let totalPurchasesCents = 0;
    let totalPartsCents = 0;
    let totalServicesCents = 0;
    let totalDiscountsCents = 0;
    let totalCashPaymentsCents = 0;

    for (const n of periodNotes) {
      totalPurchasesCents += toCents(n.gross_total);
      totalPartsCents += toCents(n.parts_total);
      totalServicesCents += toCents(n.services_total);
      totalDiscountsCents += toCents(n.discounts);
      // Cash sales (no credit_ids) paid immediately at POS
      if (n.credit_ids.length === 0 && n.paid_total > 0) {
        totalCashPaymentsCents += toCents(n.paid_total);
      }
    }

    // 7. Build deduplicated Payment History for the period (strictly 1 row per financial_payments record)
    const paymentsHistory: ClosingPaymentHistoryDTO[] = [];
    let totalCreditPaymentsCents = 0;

    for (const p of allPayments) {
      const payYMD = normalizeDateYMD(p.payment_date || p.created_at);
      if (payYMD < startDate || payYMD > endDate) continue;

      const pAllocs = allocsByPayment.get(Number(p.id)) || [];
      const netPaymentCents =
        pAllocs.length > 0
          ? pAllocs.reduce((acc, a) => acc + Number(a.net_applied_cents || 0), 0)
          : Number(p.amount_cents || 0);

      if (netPaymentCents <= 0) continue;

      totalCreditPaymentsCents += netPaymentCents;
      totalDiscountsCents += Number(p.discounts_cents || 0);

      paymentsHistory.push({
        id: Number(p.id),
        receipt_number: p.receipt_number || `REC-${p.id}`,
        payment_date: p.payment_date || p.created_at,
        created_at: p.created_at || p.payment_date,
        amount: fromCents(netPaymentCents),
        payment_method: p.payment_method || 'Pix',
        observation: p.observation || '',
        linked_notes: pAllocs.map(a => {
          const cr = creditById.get(Number(a.credit_id));
          return {
            credit_id: Number(a.credit_id),
            identifier: cr?.identifier || `NOTA #${a.credit_id}`,
            sale_id: cr?.sale_id || null,
            amount_applied: fromCents(a.net_applied_cents)
          };
        })
      });
    }

    // 8. Apply requested statusFilter to the returned notes list
    let filteredNotes = allNotes;
    if (statusFilter === 'previous_debts') {
      filteredNotes = allNotes.filter(n => n.is_previous_period && n.remaining_balance > 0);
    } else if (statusFilter === 'open') {
      filteredNotes = allNotes.filter(n => n.remaining_balance > 0);
    } else if (statusFilter === 'paid') {
      filteredNotes = periodNotes.filter(n => n.situation === 'PAGO');
    } else if (statusFilter === 'partial') {
      filteredNotes = allNotes.filter(n => n.situation === 'PARCIAL');
    } else {
      // 'all': show all period notes + any open previous-period debts so nothing is hidden
      filteredNotes = allNotes;
    }

    return {
      customer: {
        id: Number(customer.id),
        name: customer.name || 'Cliente',
        nickname: customer.nickname || '',
        cpf: customer.cpf || '',
        cnpj: customer.cnpj || '',
        whatsapp: customer.whatsapp || '',
        phone: customer.secondary_phone || '',
        address: customer.address || '',
        neighborhood: customer.neighborhood || '',
        city: customer.city || ''
      },
      period: {
        startDate,
        endDate,
        statusFilter,
        generatedAt: new Date().toISOString()
      },
      summary: {
        previous_balance: fromCents(previousBalanceCents),
        previous_open_now: fromCents(previousOpenNowCents),
        total_purchases: fromCents(totalPurchasesCents),
        total_parts: fromCents(totalPartsCents),
        total_services: fromCents(totalServicesCents),
        total_payments: fromCents(totalCreditPaymentsCents + totalCashPaymentsCents),
        total_credit_payments: fromCents(totalCreditPaymentsCents),
        total_cash_payments: fromCents(totalCashPaymentsCents),
        total_discounts: fromCents(totalDiscountsCents),
        notes_count: filteredNotes.length,
        current_debt_balance: fromCents(currentDebtBalanceCents)
      },
      notes: filteredNotes,
      payments_history: paymentsHistory
    };
  }
}
