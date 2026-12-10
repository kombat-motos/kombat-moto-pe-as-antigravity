// tests/customer_closing.test.mjs
// Automated validation for CustomerClosingService against all required scenarios.

import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { CustomerClosingService } from '../server/modules/financial/customer-closing.service.ts';

function createTestDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      nickname TEXT,
      cpf TEXT,
      cnpj TEXT,
      whatsapp TEXT,
      secondary_phone TEXT,
      address TEXT,
      neighborhood TEXT,
      city TEXT
    );
    CREATE TABLE sales (
      id TEXT PRIMARY KEY,
      user_id INTEGER DEFAULT 1,
      customer_id INTEGER,
      customer_name TEXT,
      labor_value REAL DEFAULT 0,
      commission REAL DEFAULT 0,
      total REAL NOT NULL,
      payment_method TEXT,
      payment_status TEXT,
      due_date TEXT,
      paid_date TEXT,
      type TEXT DEFAULT 'Balcão',
      date TEXT,
      moto_details TEXT,
      service_description TEXT,
      status TEXT DEFAULT 'Concluído',
      paid_total REAL DEFAULT 0,
      cancelled_at TEXT,
      charge_type TEXT DEFAULT 'vista'
    );
    CREATE TABLE sale_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_id TEXT NOT NULL,
      product_id INTEGER,
      description TEXT,
      variant_description TEXT,
      quantity INTEGER NOT NULL,
      price REAL NOT NULL,
      type TEXT DEFAULT 'Peça'
    );
    CREATE TABLE credit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER DEFAULT 1,
      customer_id INTEGER NOT NULL,
      original_value REAL DEFAULT 0,
      due_date TEXT,
      status TEXT DEFAULT 'Pendente',
      sale_id TEXT,
      os_id INTEGER,
      parcel_number INTEGER DEFAULT 1,
      total_parcels INTEGER DEFAULT 1,
      identifier TEXT,
      paid_value REAL DEFAULT 0,
      fine_applied REAL DEFAULT 0,
      interest_applied REAL DEFAULT 0,
      discount_applied REAL DEFAULT 0,
      origin_type TEXT DEFAULT 'VENDA',
      issue_date TEXT,
      original_cents INTEGER,
      additions_cents INTEGER DEFAULT 0,
      discounts_cents INTEGER DEFAULT 0,
      paid_cents INTEGER DEFAULT 0,
      balance_cents INTEGER,
      payment_status TEXT DEFAULT 'ABERTO',
      due_status TEXT DEFAULT 'NO_PRAZO',
      cancelled_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE financial_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL,
      receipt_number TEXT,
      payment_date TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      amount_cents INTEGER NOT NULL,
      discounts_cents INTEGER DEFAULT 0,
      additions_cents INTEGER DEFAULT 0,
      payment_method TEXT,
      status TEXT DEFAULT 'CONFIRMADO',
      observation TEXT
    );
    CREATE TABLE financial_payment_allocations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payment_id INTEGER NOT NULL,
      credit_id INTEGER NOT NULL,
      amount_applied_cents INTEGER NOT NULL,
      reversed_cents INTEGER DEFAULT 0,
      note_balance_before_cents INTEGER DEFAULT 0,
      note_balance_after_cents INTEGER DEFAULT 0
    );
  `);
  return db;
}

const db = createTestDb();
const svc = new CustomerClosingService(db);

// Seed customers (out of order to verify A-Z sorting)
db.prepare("INSERT INTO customers (id, name, cpf, whatsapp) VALUES (1, 'Zeca Motos', '11122233344', '11999990001')").run();
db.prepare("INSERT INTO customers (id, name, cpf, whatsapp) VALUES (2, 'Ana Silva', '55566677788', '11988880002')").run();

// Scenario 1: Previous period open debt (Nov 2026) — R$ 200,00 (partially paid R$ 50,00 in Dec 2026 -> R$ 150,00 open)
db.prepare(`
  INSERT INTO sales (id, customer_id, total, payment_method, payment_status, due_date, type, date, status, charge_type)
  VALUES ('SALE-NOV-1', 2, 200, 'Crediário', 'Parcial', '2026-11-25', 'Balcão', '2026-11-10T10:00:00', 'Concluído', 'prazo')
`).run();
db.prepare(`
  INSERT INTO sale_items (sale_id, description, quantity, price, type)
  VALUES ('SALE-NOV-1', 'Pneu Traseiro 90/90-18', 1, 200, 'Peça')
`).run();
db.prepare(`
  INSERT INTO credit (id, customer_id, original_value, due_date, sale_id, identifier, paid_value, issue_date, original_cents, paid_cents, balance_cents, payment_status, due_status)
  VALUES (10, 2, 200, '2026-11-25', 'SALE-NOV-1', 'VENDA-NOV-01', 50, '2026-11-10', 20000, 5000, 15000, 'PARCIALMENTE_PAGO', 'VENCIDO')
`).run();

// Scenario 2: OS (Oficina) in Dec 2026 with parts (variation) + labor + discount (linked to credit via sale_id & os_id — must NOT double count)
db.prepare(`
  INSERT INTO sales (id, customer_id, labor_value, total, payment_method, payment_status, due_date, type, date, moto_details, service_description, status, charge_type)
  VALUES ('SALE-OS-1', 2, 80, 220, 'Crediário', 'Pendente', '2026-12-28', 'Oficina', '2026-12-02T14:30:00', 'Honda CG 160 • ABC-1D23', 'Troca de relação completa', 'Concluído', 'prazo')
`).run();
db.prepare(`
  INSERT INTO sale_items (sale_id, description, variant_description, quantity, price, type)
  VALUES ('SALE-OS-1', 'Kit Relação CG 160', 'Aço 1045 Reforçado', 1, 150, 'Peça')
`).run();
// Total items = 150 + 80 = 230, sale.total = 220 -> R$ 10 discount!
db.prepare(`
  INSERT INTO credit (id, customer_id, original_value, due_date, sale_id, os_id, identifier, paid_value, issue_date, original_cents, paid_cents, balance_cents, payment_status, due_status, origin_type)
  VALUES (11, 2, 220, '2026-12-28', 'SALE-OS-1', 501, 'OS-501-01', 100, '2026-12-02', 22000, 10000, 12000, 'PARCIALMENTE_PAGO', 'NO_PRAZO', 'OS')
`).run();

// Scenario 3: Paid cash sale in Dec 2026 (R$ 60,00)
db.prepare(`
  INSERT INTO sales (id, customer_id, total, payment_method, payment_status, type, date, status, paid_total, charge_type)
  VALUES ('SALE-CASH-1', 2, 60, 'Pix', 'Pago', 'Balcão', '2026-12-04T09:15:00', 'Concluído', 60, 'vista')
`).run();
db.prepare(`
  INSERT INTO sale_items (sale_id, description, quantity, price, type)
  VALUES ('SALE-CASH-1', 'Óleo Mobil 20W50', 2, 30, 'Peça')
`).run();

// Scenario 4: Cancelled sale in Dec 2026 (R$ 500,00) — MUST NOT compose debt or purchases
db.prepare(`
  INSERT INTO sales (id, customer_id, total, payment_method, payment_status, type, date, status, cancelled_at, charge_type)
  VALUES ('SALE-CANCEL-1', 2, 500, 'Crediário', 'Cancelado', 'Balcão', '2026-12-05T11:00:00', 'Cancelado', '2026-12-05T12:00:00', 'prazo')
`).run();
db.prepare(`
  INSERT INTO credit (id, customer_id, original_value, due_date, sale_id, identifier, issue_date, original_cents, paid_cents, balance_cents, payment_status, status, cancelled_at)
  VALUES (12, 2, 500, '2026-12-30', 'SALE-CANCEL-1', 'VENDA-CANC-01', '2026-12-05', 50000, 0, 0, 'CANCELADO', 'Cancelado', '2026-12-05T12:00:00')
`).run();

// Scenario 5: Single payment of R$ 150,00 in Dec 2026 linked to TWO notes (R$ 50 on credit 10 + R$ 100 on credit 11)
db.prepare(`
  INSERT INTO financial_payments (id, customer_id, receipt_number, payment_date, amount_cents, payment_method, status, observation)
  VALUES (100, 2, 'REC-20261206-0001', '2026-12-06', 15000, 'Pix', 'CONFIRMADO', 'Pagamento parcial combinado')
`).run();
db.prepare(`
  INSERT INTO financial_payment_allocations (payment_id, credit_id, amount_applied_cents)
  VALUES (100, 10, 5000), (100, 11, 10000)
`).run();

// Test A-Z customer listing & search
const customersList = svc.listCustomers();
assert.equal(customersList[0].name, 'Ana Silva', 'Customers must be sorted A-Z');
assert.equal(customersList[1].name, 'Zeca Motos');
assert.equal(svc.listCustomers('555666').length, 1, 'Search by CPF must work');
assert.equal(svc.listCustomers('98888').length, 1, 'Search by phone must work');

// Test full closing report for Ana Silva (Dec 2026)
const report = svc.getCustomerClosing({
  customerId: 2,
  startDate: '2026-12-01',
  endDate: '2026-12-31',
  statusFilter: 'all'
});

// Verify exact math!
assert.equal(report.summary.previous_balance, 200, 'Previous balance at start of Dec must be R$ 200,00');
assert.equal(report.summary.previous_open_now, 150, 'Previous debt still open must be R$ 150,00');
assert.equal(report.summary.total_purchases, 280, 'Dec purchases = OS 220 + Cash 60 (cancelled 500 excluded)');
assert.equal(report.summary.total_parts, 210, 'Dec parts = 150 + 60');
assert.equal(report.summary.total_services, 80, 'Dec services = 80');
assert.equal(report.summary.total_discounts, 10, 'Dec discounts = 10');
assert.equal(report.summary.total_credit_payments, 150, 'Single payment across 2 notes counted ONCE = 150');
assert.equal(report.summary.total_cash_payments, 60, 'Cash payment = 60');
assert.equal(report.summary.total_payments, 210, 'Total payments = 150 + 60');
assert.equal(report.summary.current_debt_balance, 270, 'Real current debt = 150 (Nov) + 120 (OS) = 270');

// Verify payment history deduplication
assert.equal(report.payments_history.length, 1, 'Multi-note payment must appear ONCE in history');
assert.equal(report.payments_history[0].linked_notes.length, 2, 'Payment must list both linked notes');

// Verify OS note details (variation + labor + no double count)
const osNote = report.notes.find(n => n.sale_id === 'SALE-OS-1');
assert.ok(osNote, 'OS note must exist');
assert.equal(osNote.parts[0].variant_description, 'Aço 1045 Reforçado', 'Variant description preserved');
assert.equal(osNote.services.length, 1, 'Labor service included');
assert.equal(osNote.remaining_balance, 120, 'OS remaining balance = 120');

// Verify cancelled sale excluded
assert.equal(report.notes.find(n => n.sale_id === 'SALE-CANCEL-1'), undefined, 'Cancelled sale must be excluded');

// Verify previous_debts filter
const prevOnly = svc.getCustomerClosing({
  customerId: 2,
  startDate: '2026-12-01',
  endDate: '2026-12-31',
  statusFilter: 'previous_debts'
});
assert.equal(prevOnly.notes.length, 1);
assert.equal(prevOnly.notes[0].sale_id, 'SALE-NOV-1');

console.log('✅ ALL 11 CUSTOMER CLOSING ASSERTIONS PASSED PERFECTLY!');
