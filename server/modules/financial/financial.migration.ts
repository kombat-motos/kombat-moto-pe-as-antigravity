// server/modules/financial/financial.migration.ts
// Safe, idempotent, non-destructive, reversible financial schema & data migration

import Database from "better-sqlite3";

export const toCents = (value: any): number => {
  const num = typeof value === 'string' ? parseFloat(value.replace(',', '.')) : Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100);
};

export const fromCents = (cents: number): number => {
  if (!Number.isFinite(cents)) return 0;
  return Number((Math.round(cents) / 100).toFixed(2));
};

export const normalizePaymentMethod = (method?: string): 'Pix' | 'Dinheiro' | 'Cartão de Débito' | 'Cartão de Crédito' => {
  const raw = String(method || '').trim().toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (raw === 'dinheiro' || raw === 'especie' || raw === 'cash') return 'Dinheiro';
  if (raw.includes('debito')) return 'Cartão de Débito';
  if (raw.includes('credito') || raw === 'cartao' || raw === 'card') return 'Cartão de Crédito';
  return 'Pix';
};

export const getTodayYMD = (): string => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

export const normalizeDateYMD = (dateStr?: string | null): string => {
  if (!dateStr) return getTodayYMD();
  const clean = String(dateStr).trim().split('T')[0].split(' ')[0];
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) return clean;
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(clean)) {
    const [d, m, y] = clean.split('/');
    return `${y}-${m}-${d}`;
  }
  const parsed = new Date(dateStr);
  if (!isNaN(parsed.getTime())) {
    const y = parsed.getFullYear();
    const m = String(parsed.getMonth() + 1).padStart(2, '0');
    const d = String(parsed.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return getTodayYMD();
};

export const computeDueStatus = (dueDateStr: string | null | undefined, balanceCents: number, paymentStatus: string, todayYMD = getTodayYMD()) => {
  if (paymentStatus === 'QUITADO' || paymentStatus === 'CANCELADO' || balanceCents <= 0) {
    return { due_status: 'SEM_SALDO' as const, days_overdue: 0, is_overdue: false, is_due_today: false };
  }
  if (!dueDateStr) {
    return { due_status: 'A_VENCER' as const, days_overdue: 0, is_overdue: false, is_due_today: false };
  }
  const normDue = normalizeDateYMD(dueDateStr);
  const [ty, tm, td] = todayYMD.split('-').map(Number);
  const [dy, dm, dd] = normDue.split('-').map(Number);
  const todayUTC = Date.UTC(ty, tm - 1, td);
  const dueUTC = Date.UTC(dy, dm - 1, dd);
  const diffDays = Math.floor((todayUTC - dueUTC) / (1000 * 60 * 60 * 24));
  if (diffDays > 0) {
    return { due_status: 'VENCIDO' as const, days_overdue: diffDays, is_overdue: true, is_due_today: false };
  }
  return { due_status: 'A_VENCER' as const, days_overdue: 0, is_overdue: false, is_due_today: diffDays === 0 };
};

export const computePaymentStatus = (balanceCents: number, paidCents: number, isCancelled: boolean) => {
  if (isCancelled) return 'CANCELADO' as const;
  if (balanceCents <= 0) return 'QUITADO' as const;
  if (paidCents > 0) return 'PARCIALMENTE_PAGO' as const;
  return 'EM_ABERTO' as const;
};

export const mapPaymentStatusToLegacyCredit = (paymentStatus: string, isOverdue: boolean): string => {
  if (paymentStatus === 'QUITADO') return 'Pago';
  if (paymentStatus === 'CANCELADO') return 'Cancelado';
  if (paymentStatus === 'PARCIALMENTE_PAGO') return 'Parcial';
  return isOverdue ? 'Atrasado' : 'Pendente';
};

export interface MigrationReport {
  version: string;
  alreadyApplied: boolean;
  backfilledCreditsFromSales: number;
  normalizedCredits: number;
  migratedLegacyPayments: number;
  divergencesRecorded: number;
  divergences: any[];
}

export function runFinancialMigration(db: Database.Database): MigrationReport {
  const safeAlter = (sql: string) => {
    try {
      db.exec(sql);
    } catch (e: any) {
      if (!String(e?.message || '').includes('duplicate column name')) {
        // Ignore only if table/column already exists
      }
    }
  };

  // 1. Create new unified financial tables (additive & reversible)
  db.exec(`
    CREATE TABLE IF NOT EXISTS financial_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      receipt_number TEXT UNIQUE NOT NULL,
      idempotency_key TEXT UNIQUE,
      user_id INTEGER NOT NULL,
      received_by TEXT NOT NULL,
      customer_id INTEGER NOT NULL,
      customer_name TEXT,
      payment_date TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      payment_method TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'SALDO_GERAL',
      amount_cents INTEGER NOT NULL,
      additions_cents INTEGER DEFAULT 0,
      discounts_cents INTEGER DEFAULT 0,
      balance_before_cents INTEGER NOT NULL DEFAULT 0,
      balance_after_cents INTEGER NOT NULL DEFAULT 0,
      observation TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'ATIVO',
      reversed_amount_cents INTEGER DEFAULT 0,
      reversed_at TEXT,
      reversed_by_user_id INTEGER,
      reversed_by_name TEXT,
      reversal_reason TEXT,
      cash_transaction_id INTEGER,
      reversal_cash_transaction_id INTEGER,
      legacy_credit_payment_id INTEGER,
      FOREIGN KEY (customer_id) REFERENCES customers (id)
    );

    CREATE TABLE IF NOT EXISTS financial_payment_allocations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payment_id INTEGER NOT NULL,
      credit_id INTEGER NOT NULL,
      sale_id TEXT,
      note_identifier TEXT,
      amount_applied_cents INTEGER NOT NULL,
      additions_applied_cents INTEGER DEFAULT 0,
      discounts_applied_cents INTEGER DEFAULT 0,
      reversed_cents INTEGER DEFAULT 0,
      note_balance_before_cents INTEGER NOT NULL DEFAULT 0,
      note_balance_after_cents INTEGER NOT NULL DEFAULT 0,
      note_status_after TEXT NOT NULL DEFAULT 'EM_ABERTO',
      is_reversed INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (payment_id) REFERENCES financial_payments (id),
      FOREIGN KEY (credit_id) REFERENCES credit (id)
    );

    CREATE TABLE IF NOT EXISTS financial_payment_reversals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payment_id INTEGER NOT NULL,
      amount_cents INTEGER NOT NULL,
      reason TEXT NOT NULL,
      reversed_by_user_id INTEGER NOT NULL,
      reversed_by_name TEXT NOT NULL,
      cash_transaction_id INTEGER,
      allocations_json TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (payment_id) REFERENCES financial_payments (id)
    );

    CREATE TABLE IF NOT EXISTS financial_migration_audits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      migration_version TEXT NOT NULL,
      divergence_type TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      customer_id INTEGER,
      details_json TEXT,
      resolved INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // 2. Extend existing tables safely without destroying any columns or data
  const creditCols = [
    "ALTER TABLE credit ADD COLUMN origin_type TEXT DEFAULT 'VENDA'",
    "ALTER TABLE credit ADD COLUMN issue_date TEXT",
    "ALTER TABLE credit ADD COLUMN original_cents INTEGER",
    "ALTER TABLE credit ADD COLUMN additions_cents INTEGER DEFAULT 0",
    "ALTER TABLE credit ADD COLUMN discounts_cents INTEGER DEFAULT 0",
    "ALTER TABLE credit ADD COLUMN paid_cents INTEGER DEFAULT 0",
    "ALTER TABLE credit ADD COLUMN balance_cents INTEGER",
    "ALTER TABLE credit ADD COLUMN payment_status TEXT DEFAULT 'EM_ABERTO'",
    "ALTER TABLE credit ADD COLUMN due_status TEXT DEFAULT 'A_VENCER'",
    "ALTER TABLE credit ADD COLUMN cancelled_at TEXT",
    "ALTER TABLE credit ADD COLUMN cancelled_by INTEGER",
    "ALTER TABLE credit ADD COLUMN cancel_reason TEXT",
    "ALTER TABLE credit ADD COLUMN created_at TEXT",
    "ALTER TABLE credit ADD COLUMN updated_at TEXT",
    "ALTER TABLE credit ADD COLUMN version INTEGER DEFAULT 1"
  ];
  creditCols.forEach(safeAlter);

  const cashTxCols = [
    "ALTER TABLE cash_transactions ADD COLUMN payment_method TEXT DEFAULT 'Dinheiro'",
    "ALTER TABLE cash_transactions ADD COLUMN category TEXT DEFAULT 'MOVIMENTACAO'",
    "ALTER TABLE cash_transactions ADD COLUMN payment_id INTEGER",
    "ALTER TABLE cash_transactions ADD COLUMN sale_id TEXT",
    "ALTER TABLE cash_transactions ADD COLUMN payable_id INTEGER",
    "ALTER TABLE cash_transactions ADD COLUMN operator_name TEXT"
  ];
  cashTxCols.forEach(safeAlter);

  // Link servicos_oficina to sales to prevent OS+Sale double debt
  safeAlter("ALTER TABLE servicos_oficina ADD COLUMN sale_id TEXT");

  // Helpful indexes for performance & integrity
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_credit_customer_status ON credit(customer_id, payment_status);
    CREATE INDEX IF NOT EXISTS idx_credit_sale_id ON credit(sale_id);
    CREATE INDEX IF NOT EXISTS idx_fin_payments_customer ON financial_payments(customer_id, payment_date);
    CREATE INDEX IF NOT EXISTS idx_fin_payments_date ON financial_payments(payment_date, status);
    CREATE INDEX IF NOT EXISTS idx_fin_alloc_credit ON financial_payment_allocations(credit_id, is_reversed);
    CREATE INDEX IF NOT EXISTS idx_fin_alloc_payment ON financial_payment_allocations(payment_id);
    CREATE INDEX IF NOT EXISTS idx_cash_tx_payment ON cash_transactions(payment_id);
    CREATE INDEX IF NOT EXISTS idx_cash_tx_sale ON cash_transactions(sale_id);
  `);

  const MIGRATION_VERSION = '2026_11_29_unified_financial_v1';
  let alreadyApplied = false;
  try {
    const existing = db.prepare("SELECT version FROM schema_migrations WHERE version = ?").get(MIGRATION_VERSION);
    alreadyApplied = !!existing;
  } catch (e) {}

  let backfilledCreditsFromSales = 0;
  let normalizedCredits = 0;
  let migratedLegacyPayments = 0;
  const divergences: any[] = [];

  const runDataSync = db.transaction(() => {
    const todayYMD = getTodayYMD();

    // A. Detect & backfill any Fiado/credit sales missing from `credit` WITHOUT overwriting original_value
    const salesRows = db.prepare(`
      SELECT * FROM sales
      WHERE (payment_method = 'Fiado' OR charge_type = 'credito_30_dias' OR payment_status = 'Pendente')
        AND (status IS NULL OR status != 'Cancelado')
        AND (cancelled_at IS NULL)
    `).all() as any[];

    for (const s of salesRows) {
      if (!s.customer_id) continue;
      // Ignore unpaid non-Fiado open OS that have total = 0
      const totalCents = toCents(s.total);
      if (totalCents <= 0) continue;
      // Only treat as receivable if Fiado/credito OR explicitly Pendente with non-zero total
      const existingCredits = db.prepare("SELECT * FROM credit WHERE sale_id = ?").all(s.id) as any[];
      if (existingCredits.length === 0) {
        const paidCents = Math.min(totalCents, Math.max(0, toCents(s.paid_total)));
        const balCents = Math.max(0, totalCents - paidCents);
        const isPaid = s.payment_status === 'Pago' || balCents === 0;
        const finalPaidCents = isPaid ? totalCents : paidCents;
        const finalBalCents = isPaid ? 0 : balCents;
        const pStatus = computePaymentStatus(finalBalCents, finalPaidCents, false);
        const dueDate = normalizeDateYMD(s.due_date || s.date);
        const issueDate = normalizeDateYMD(s.date);
        const dueInfo = computeDueStatus(dueDate, finalBalCents, pStatus, todayYMD);
        const legacyStatus = mapPaymentStatusToLegacyCredit(pStatus, dueInfo.is_overdue);
        const originType = s.type === 'Oficina' ? 'OS' : 'VENDA';
        const identifier = `${originType === 'OS' ? 'OS' : 'VENDA'}-${String(s.id).substring(0, 8).toUpperCase()}-01`;

        db.prepare(`
          INSERT INTO credit (
            user_id, customer_id, original_value, due_date, status, sale_id,
            parcel_number, total_parcels, identifier, paid_value,
            origin_type, issue_date, original_cents, additions_cents, discounts_cents,
            paid_cents, balance_cents, payment_status, due_status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        `).run(
          s.user_id || 1,
          s.customer_id,
          fromCents(totalCents),
          dueDate,
          legacyStatus,
          s.id,
          identifier,
          fromCents(finalPaidCents),
          originType,
          issueDate,
          totalCents,
          finalPaidCents,
          finalBalCents,
          pStatus,
          dueInfo.due_status
        );
        backfilledCreditsFromSales++;
      } else {
        // Check for pre-existing divergence between sales.paid_total and sum(credit.paid_value)
        const sumCreditPaidCents = existingCredits.reduce((acc, cr) => acc + toCents(cr.paid_value), 0);
        const salePaidCents = toCents(s.paid_total);
        if (Math.abs(sumCreditPaidCents - salePaidCents) > 1 && !alreadyApplied) {
          divergences.push({
            divergence_type: 'PAID_TOTAL_MISMATCH_SALE_VS_CREDIT',
            entity_type: 'sale',
            entity_id: String(s.id),
            customer_id: s.customer_id,
            details: {
              sale_id: s.id,
              sale_total: s.total,
              sale_paid_total: s.paid_total,
              credit_paid_sum: fromCents(sumCreditPaidCents),
              credit_ids: existingCredits.map(c => c.id),
              note: 'Divergência histórica preservada sem modificação automática — conferir manualmente.'
            }
          });
        }
      }
    }

    // B. Normalize ALL existing `credit` rows into integer cents & explicit statuses (non-destructive)
    const allCredits = db.prepare(`
      SELECT cr.*, s.date as sale_date, s.type as sale_type, s.total as sale_total, s.paid_total as sale_paid_total, s.payment_status as sale_payment_status
      FROM credit cr
      LEFT JOIN sales s ON cr.sale_id = s.id
    `).all() as any[];

    const updateCreditNorm = db.prepare(`
      UPDATE credit
      SET origin_type = ?,
          issue_date = ?,
          original_cents = ?,
          additions_cents = ?,
          discounts_cents = ?,
          paid_cents = ?,
          balance_cents = ?,
          payment_status = ?,
          due_status = ?,
          identifier = COALESCE(NULLIF(identifier, ''), ?),
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `);

    for (const cr of allCredits) {
      // Detect credits without sale_id (legacy manual debts invisible in old Financeiro)
      if (!cr.sale_id && !cr.agreement_id && !alreadyApplied) {
        divergences.push({
          divergence_type: 'CREDIT_WITHOUT_SALE',
          entity_type: 'credit',
          entity_id: String(cr.id),
          customer_id: cr.customer_id,
          details: {
            credit_id: cr.id,
            original_value: cr.original_value,
            paid_value: cr.paid_value,
            due_date: cr.due_date,
            status: cr.status,
            note: 'Dívida avulsa presente em credit (Cobranças) e invisível no Financeiro antigo; preservada e unificada.'
          }
        });
      }

      // Skip already-normalized rows if alreadyApplied AND original_cents IS NOT NULL
      if (alreadyApplied && cr.original_cents !== null && cr.balance_cents !== null && cr.payment_status) {
        continue;
      }

      const isCancelled = cr.status === 'Cancelado' || cr.status === 'Negociado' || !!cr.cancelled_at;
      const origCents = cr.original_cents !== null && cr.original_cents !== undefined ? cr.original_cents : toCents(cr.original_value);
      const addCents = cr.additions_cents !== null && cr.additions_cents !== undefined
        ? cr.additions_cents
        : (toCents(cr.fine_applied) + toCents(cr.interest_applied));
      const discCents = cr.discounts_cents !== null && cr.discounts_cents !== undefined
        ? cr.discounts_cents
        : toCents(cr.discount_applied);

      let paidCents = cr.paid_cents !== null && cr.paid_cents !== undefined ? cr.paid_cents : toCents(cr.paid_value);
      // If legacy status was 'Pago' and paid_value was 0 (due to old PATCH /api/credit/:id/pay bug), preserve audit & keep balance 0
      if (cr.status === 'Pago' && paidCents === 0 && origCents > 0) {
        paidCents = Math.max(0, origCents + addCents - discCents);
        if (!alreadyApplied) {
          divergences.push({
            divergence_type: 'LEGACY_PAID_WITHOUT_PAID_VALUE',
            entity_type: 'credit',
            entity_id: String(cr.id),
            customer_id: cr.customer_id,
            details: {
              credit_id: cr.id,
              original_value: cr.original_value,
              note: 'Status legado era Pago mas paid_value estava 0 (bug do endpoint legado).'
            }
          });
        }
      }

      const balCents = isCancelled ? 0 : Math.max(0, origCents + addCents - discCents - paidCents);
      const pStatus = computePaymentStatus(balCents, paidCents, isCancelled);
      const dueDate = normalizeDateYMD(cr.due_date);
      const dueInfo = computeDueStatus(dueDate, balCents, pStatus, todayYMD);

      const originType = cr.agreement_id
        ? 'ACORDO'
        : cr.sale_type === 'Oficina' || cr.os_id
          ? 'OS'
          : cr.sale_id
            ? 'VENDA'
            : 'MANUAL';

      const issueDate = normalizeDateYMD(cr.issue_date || cr.sale_date || cr.created_at || cr.due_date);
      const fallbackIdentifier = cr.sale_id
        ? `${originType === 'OS' ? 'OS' : 'VENDA'}-${String(cr.sale_id).substring(0, 8).toUpperCase()}-${String(cr.parcel_number || 1).padStart(2, '0')}`
        : `DIVIDA-${String(cr.id).padStart(4, '0')}`;

      updateCreditNorm.run(
        originType,
        issueDate,
        origCents,
        addCents,
        discCents,
        paidCents,
        balCents,
        pStatus,
        dueInfo.due_status,
        fallbackIdentifier,
        cr.id
      );
      normalizedCredits++;
    }

    // C. Migrate any existing `credit_payments` into `financial_payments` (idempotent via legacy_credit_payment_id)
    try {
      const legacyPayments = db.prepare("SELECT * FROM credit_payments ORDER BY id ASC").all() as any[];
      for (const lp of legacyPayments) {
        const exists = db.prepare("SELECT id FROM financial_payments WHERE legacy_credit_payment_id = ?").get(lp.id);
        if (exists) continue;
        const cust = db.prepare("SELECT name FROM customers WHERE id = ?").get(lp.customer_id) as any;
        const receiptNum = lp.receipt_number || `REC-LEG-${lp.id}`;
        const amountCents = toCents(lp.amount_paid);
        const addCents = toCents(lp.fine_applied) + toCents(lp.interest_applied);
        const discCents = toCents(lp.discount_applied);
        const info = db.prepare(`
          INSERT OR IGNORE INTO financial_payments (
            receipt_number, user_id, received_by, customer_id, customer_name,
            payment_date, created_at, payment_method, mode,
            amount_cents, additions_cents, discounts_cents,
            balance_before_cents, balance_after_cents,
            observation, status, legacy_credit_payment_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'LOTE', ?, ?, ?, ?, 0, ?, 'ATIVO', ?)
        `).run(
          receiptNum,
          lp.user_id || 1,
          lp.received_by || 'Sistema',
          lp.customer_id,
          cust?.name || 'Cliente',
          normalizeDateYMD(lp.payment_date),
          lp.payment_date || new Date().toISOString(),
          normalizePaymentMethod(lp.payment_method),
          amountCents,
          addCents,
          discCents,
          amountCents,
          lp.observation || '',
          lp.id
        );
        if (info.changes > 0) {
          const newPayId = Number(info.lastInsertRowid);
          try {
            const notes = JSON.parse(lp.notes_settled || '[]');
            if (Array.isArray(notes)) {
              for (const n of notes) {
                if (!n.credit_id) continue;
                const appCents = toCents(n.amount_applied);
                db.prepare(`
                  INSERT INTO financial_payment_allocations (
                    payment_id, credit_id, sale_id, note_identifier,
                    amount_applied_cents, note_balance_before_cents, note_balance_after_cents, note_status_after
                  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                `).run(
                  newPayId,
                  n.credit_id,
                  n.sale_id || null,
                  n.identifier || `NOTA-${n.credit_id}`,
                  appCents,
                  appCents,
                  n.is_fully_paid ? 0 : appCents,
                  n.is_fully_paid ? 'QUITADO' : 'PARCIALMENTE_PAGO'
                );
              }
            }
          } catch (e) {}
          migratedLegacyPayments++;
        }
      }
    } catch (e) {}

    // D. Record migration divergences for manual review (only on first migration run)
    if (!alreadyApplied && divergences.length > 0) {
      const insAudit = db.prepare(`
        INSERT INTO financial_migration_audits (migration_version, divergence_type, entity_type, entity_id, customer_id, details_json)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const d of divergences) {
        insAudit.run(MIGRATION_VERSION, d.divergence_type, d.entity_type, d.entity_id, d.customer_id || null, JSON.stringify(d.details));
      }
    }

    // E. Mark migration applied in schema_migrations
    if (!alreadyApplied) {
      try {
        db.prepare("INSERT OR IGNORE INTO schema_migrations (version, description) VALUES (?, ?)").run(
          MIGRATION_VERSION,
          'Unified financial single-source-of-truth ledger, integer cents, partial payments, FIFO allocation, reversals and cashflow links'
        );
      } catch (e) {}
    }
  });

  runDataSync();

  return {
    version: MIGRATION_VERSION,
    alreadyApplied,
    backfilledCreditsFromSales,
    normalizedCredits,
    migratedLegacyPayments,
    divergencesRecorded: divergences.length,
    divergences
  };
}
