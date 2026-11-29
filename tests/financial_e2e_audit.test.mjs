// tests/financial_e2e_audit.test.mjs
// Bateria Completa dos 16 Cenários Obrigatórios — Módulo Financeiro Unificado Kombat Moto Peças
// Executa em cópia ISOLADA do banco real (zero impacto na produção) contra o servidor Express real.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import Database from 'better-sqlite3';
import jwt from 'jsonwebtoken';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const SRC_DB = path.join(ROOT, 'kombat_moto_backup.db');
const TEST_DB = path.join(ROOT, 'backups', `test_isolated_financial_${Date.now()}.db`);
const TEST_PORT = 3457;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const JWT_SECRET = process.env.JWT_SECRET || 'kombat-moto-secret-key-2024';

fs.mkdirSync(path.dirname(TEST_DB), { recursive: true });
fs.copyFileSync(SRC_DB, TEST_DB);

// Snapshot BEFORE migration on isolated copy
const preDb = new Database(TEST_DB, { readonly: true });
const preSnapshot = {
  customers: preDb.prepare('SELECT COUNT(*) as c FROM customers').get().c,
  sales: preDb.prepare('SELECT COUNT(*) as c FROM sales').get().c,
  credits: preDb.prepare('SELECT COUNT(*) as c FROM credit').get().c,
  products: preDb.prepare('SELECT COUNT(*) as c FROM products').get().c,
  credit_sum: preDb.prepare("SELECT SUM(original_value - COALESCE(paid_value,0)) as s FROM credit WHERE status IN ('Aberto','Pendente','Atrasado')").get().s,
  sales_sum: preDb.prepare("SELECT SUM(total - COALESCE(paid_total,0)) as s FROM sales WHERE payment_status='Pendente'").get().s
};
preDb.close();

// Start server in isolated mode using compiled dist-server.js or tsx
const serverProc = spawn('node', [path.join(ROOT, 'dist-server.js')], {
  cwd: ROOT,
  env: {
    ...process.env,
    DB_PATH: TEST_DB,
    PORT: String(TEST_PORT),
    NODE_ENV: 'production'
  },
  stdio: ['ignore', 'pipe', 'pipe']
});

let serverLogs = '';
let serverReady = false;
serverProc.stdout.on('data', d => {
  const s = d.toString();
  serverLogs += s;
  if (s.includes('Sistema Pronto!')) serverReady = true;
});
serverProc.stderr.on('data', d => { serverLogs += d.toString(); });

async function waitForServer(timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (serverReady) {
      await new Promise(r => setTimeout(r, 200));
      return;
    }
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('Server failed to start in time. Logs:\n' + serverLogs);
}

const results = [];
async function testScenario(num, name, fn) {
  try {
    const details = await fn();
    results.push({ num, name, status: 'PASS', details: details || 'OK' });
    console.log(`✅ [${String(num).padStart(2, '0')}] ${name}${details ? ` — ${details}` : ''}`);
  } catch (err) {
    results.push({ num, name, status: 'FAIL', error: err.message });
    console.error(`❌ [${String(num).padStart(2, '0')}] ${name}: ${err.message}`);
  }
}

async function api(method, endpoint, token, body) {
  const res = await fetch(`${BASE_URL}${endpoint}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data };
}

try {
  await waitForServer();

  // Seed test users with distinct roles directly into isolated DB to test RBAC cleanly
  const db = new Database(TEST_DB);
  const ensureUser = (username, role) => {
    let row = db.prepare('SELECT id, username, role FROM users WHERE username = ?').get(username);
    if (!row) {
      const info = db.prepare("INSERT INTO users (username, password, role, active, name) VALUES (?, 'hash', ?, 1, ?)").run(username, role, username);
      row = { id: Number(info.lastInsertRowid), username, role };
    }
    return {
      ...row,
      token: jwt.sign({ id: row.id, username: row.username, role: row.role, session_version: 1 }, JWT_SECRET, { expiresIn: '2h' })
    };
  };

  const admin = ensureUser('test_admin', 'ADMIN');
  const gerente = ensureUser('test_gerente', 'GERENTE');
  const vendedor = ensureUser('test_vendedor', 'VENDEDOR');
  const mecanico = ensureUser('test_mecanico', 'MECANICO');
  const consulta = ensureUser('test_consulta', 'CONSULTA');

  // Helper to create a test customer
  const createCustomer = (name, limit = 1000) => {
    const info = db.prepare("INSERT INTO customers (user_id, name, whatsapp, credit_limit, credit_status) VALUES (?, ?, '43999990000', ?, 'LIBERADO')").run(admin.id, name, limit);
    return Number(info.lastInsertRowid);
  };

  // =========================================================================
  // SCENARIO 15: Preservação de registros antigos & Comparação Antes/Depois
  // =========================================================================
  await testScenario(15, 'Preservação dos registros financeiros antigos e auditoria pré/pós migração', async () => {
    const postCustomers = db.prepare('SELECT COUNT(*) as c FROM customers').get().c - 0;
    const postSales = db.prepare('SELECT COUNT(*) as c FROM sales').get().c;
    const postCredits = db.prepare('SELECT COUNT(*) as c FROM credit').get().c;
    const postProducts = db.prepare('SELECT COUNT(*) as c FROM products').get().c;
    assert.equal(postCustomers, preSnapshot.customers);
    assert.equal(postSales, preSnapshot.sales);
    assert.equal(postCredits, preSnapshot.credits);
    assert.equal(postProducts, preSnapshot.products);

    const ov = await api('GET', '/api/financial/overview', admin.token);
    const cob = await api('GET', '/api/collections/dashboard-v4', admin.token);
    const audit = await api('GET', '/api/financial/audit-divergences', admin.token);
    assert.equal(ov.data.total_receivable, 455, 'Total unificado deve ser R$ 455,00 (150 + 305)');
    assert.equal(cob.data.totalReceivable, 455, 'Cobranças deve exibir o mesmo total R$ 455,00');
    assert.equal(audit.data.is_consistent, true);
    assert.ok(audit.data.migration_audits.length >= 1, 'Divergência histórica credit sem sale deve estar auditada');
    return `Antes: Financeiro=R$${preSnapshot.sales_sum} vs Cobranças=R$${preSnapshot.credit_sum} | Depois Unificado=R$${ov.data.total_receivable} (100% preservado, ${audit.data.migration_audits.length} divergência histórica registrada)`;
  });

  // =========================================================================
  // SCENARIO 1 & 2: Dívida R$ 100 -> Pag. R$ 50 -> Pag. R$ 20 -> Pag. R$ 30
  // =========================================================================
  const cust1 = createCustomer('Carlos Parcial Teste', 500);
  const sale1Id = 'TEST-SALE-100';
  const rSale1 = await api('POST', '/api/sales', admin.token, {
    id: sale1Id,
    customer_id: cust1,
    customer_name: 'Carlos Parcial Teste',
    total: 100,
    payment_method: 'Fiado',
    payment_status: 'Pendente',
    charge_type: 'credito_30_dias',
    due_date: '2026-12-20',
    type: 'Balcão',
    date: '2026-11-29T10:00:00.000Z',
    sale_items: []
  });
  assert.equal(rSale1.ok, true, 'Criar venda R$ 100');

  let payment1Id = null;

  await testScenario(1, 'Dívida de R$ 100,00 com recebimento parcial de R$ 50,00', async () => {
    const pay = await api('POST', '/api/financial/receive-payment', admin.token, {
      customer_id: cust1,
      amount: 50,
      payment_method: 'Dinheiro',
      mode: 'SALDO_GERAL',
      observation: 'Primeiro pagamento parcial'
    });
    assert.equal(pay.status, 200);
    payment1Id = pay.data.payment_id;
    const acc = pay.data.customer_account;
    assert.equal(acc.total_original, 100, 'Valor original preservado');
    assert.equal(acc.total_paid, 50);
    assert.equal(acc.total_balance, 50);
    assert.equal(acc.notes[0].payment_status, 'PARCIALMENTE_PAGO');
    assert.equal(acc.notes[0].original_value, 100);

    const saleRow = db.prepare('SELECT total, paid_total, payment_status FROM sales WHERE id = ?').get(sale1Id);
    assert.equal(saleRow.total, 100);
    assert.equal(saleRow.paid_total, 50);
    assert.equal(saleRow.payment_status, 'Pendente');
    return 'Original=R$100, Pago=R$50, Restante=R$50, Status=PARCIALMENTE_PAGO';
  });

  await testScenario(8, 'Atualização simultânea das telas (Financeiro, Cobranças, Clientes, PDV, Relatórios)', async () => {
    const rec = await api('GET', '/api/financial/receivables?includePaid=true', admin.token);
    const cob = await api('GET', '/api/collections/grouped', admin.token);
    const custs = await api('GET', '/api/customers', admin.token);
    const acc = await api('GET', `/api/financial/customers/${cust1}/account`, admin.token);
    const rep = await api('GET', '/api/financial/reports', admin.token);

    const gRec = rec.data.find(g => g.customer_id === cust1);
    const gCob = cob.data.find(g => g.customer_id === cust1);
    const cRow = custs.data.find(c => c.id === cust1);
    const rDebtor = rep.data.top_debtors.find(d => d.customer_id === cust1);

    assert.equal(gRec.total_balance, 50);
    assert.equal(gCob.total_balance, 50);
    assert.equal(cRow.debt_balance, 50);
    assert.equal(cRow.remaining_credit_limit, 450);
    assert.equal(acc.data.total_balance, 50);
    assert.equal(rDebtor.total_balance, 50);
    return 'Todas as 6 consultas retornaram exatamente R$ 50,00 (limite restante R$ 450,00)';
  });

  await testScenario(2, 'Vários pagamentos parciais (R$ 50 -> R$ 20 -> R$ 30) até quitação exata', async () => {
    // 2nd payment: R$ 20
    const p2 = await api('POST', '/api/financial/receive-payment', admin.token, {
      customer_id: cust1, amount: 20, payment_method: 'Pix', mode: 'SALDO_GERAL'
    });
    assert.equal(p2.status, 200);
    assert.equal(p2.data.customer_account.total_balance, 30);
    assert.equal(p2.data.customer_account.notes[0].payment_status, 'PARCIALMENTE_PAGO');

    // Reject overpayment (R$ 31 > R$ 30) and zero/negative
    const over = await api('POST', '/api/financial/receive-payment', admin.token, {
      customer_id: cust1, amount: 31, payment_method: 'Pix', mode: 'SALDO_GERAL'
    });
    assert.equal(over.status, 400);
    const zero = await api('POST', '/api/financial/receive-payment', admin.token, {
      customer_id: cust1, amount: 0, payment_method: 'Pix', mode: 'SALDO_GERAL'
    });
    assert.equal(zero.status, 400);

    // 3rd payment: R$ 30 (full settlement)
    const p3 = await api('POST', '/api/financial/receive-payment', admin.token, {
      customer_id: cust1, amount: 30, payment_method: 'Cartão de Débito', mode: 'SALDO_GERAL'
    });
    assert.equal(p3.status, 200);
    assert.equal(p3.data.customer_account.total_balance, 0);
    assert.equal(p3.data.customer_account.notes[0].original_value, 100);
    assert.equal(p3.data.customer_account.notes[0].paid_value, 100);
    assert.equal(p3.data.customer_account.notes[0].payment_status, 'QUITADO');
    assert.equal(p3.data.customer_account.notes[0].due_status, 'SEM_SALDO');

    const saleRow = db.prepare('SELECT paid_total, payment_status FROM sales WHERE id = ?').get(sale1Id);
    assert.equal(saleRow.paid_total, 100);
    assert.equal(saleRow.payment_status, 'Pago');
    return '100 -> 50 -> 30 -> 0 (QUITADO, original preservado R$ 100,00, overpayment bloqueado)';
  });

  // =========================================================================
  // SCENARIO 3: Quitação integral
  // =========================================================================
  await testScenario(3, 'Quitação integral de dívida em pagamento único', async () => {
    const custFull = createCustomer('Ana Quitação Integral');
    await api('POST', '/api/sales', admin.token, {
      id: 'SALE-FULL-1', customer_id: custFull, customer_name: 'Ana Quitação Integral',
      total: 250, payment_method: 'Fiado', payment_status: 'Pendente',
      charge_type: 'credito_30_dias', due_date: '2026-12-15', type: 'Balcão', sale_items: []
    });
    const pay = await api('POST', '/api/financial/receive-payment', admin.token, {
      customer_id: custFull, amount: 250, payment_method: 'Cartão de Crédito', mode: 'SALDO_GERAL'
    });
    assert.equal(pay.status, 200);
    assert.equal(pay.data.customer_account.total_balance, 0);
    assert.equal(pay.data.customer_account.notes[0].payment_status, 'QUITADO');
    assert.equal(pay.data.customer_account.notes[0].due_status, 'SEM_SALDO');
    return 'R$ 250,00 quitado integralmente (Cartão de Crédito)';
  });

  // =========================================================================
  // SCENARIO 4 & 5: Múltiplas notas — Distribuição FIFO (100+150+200, pag 180) & Nota Específica
  // =========================================================================
  const custMulti = createCustomer('Roberto Multi Notas', 1000);
  await api('POST', '/api/sales', admin.token, {
    id: 'NOTA-001', customer_id: custMulti, customer_name: 'Roberto Multi Notas',
    total: 100, payment_method: 'Fiado', payment_status: 'Pendente', charge_type: 'credito_30_dias',
    due_date: '2026-12-01', type: 'Balcão', sale_items: []
  });
  await api('POST', '/api/sales', admin.token, {
    id: 'NOTA-002', customer_id: custMulti, customer_name: 'Roberto Multi Notas',
    total: 150, payment_method: 'Fiado', payment_status: 'Pendente', charge_type: 'credito_30_dias',
    due_date: '2026-12-10', type: 'Balcão', sale_items: []
  });
  await api('POST', '/api/sales', admin.token, {
    id: 'NOTA-003', customer_id: custMulti, customer_name: 'Roberto Multi Notas',
    total: 200, payment_method: 'Fiado', payment_status: 'Pendente', charge_type: 'credito_30_dias',
    due_date: '2026-12-20', type: 'Balcão', sale_items: []
  });

  let multiPaymentId = null;

  await testScenario(4, 'Distribuição automática (FIFO) entre várias notas (100+150+200, pag. R$ 180)', async () => {
    const prev = await api('POST', '/api/financial/receive-payment/preview', admin.token, {
      customer_id: custMulti, amount: 180, mode: 'SALDO_GERAL'
    });
    assert.equal(prev.status, 200);
    assert.equal(prev.data.customer_balance_before, 450);
    assert.equal(prev.data.customer_balance_after, 270);
    assert.equal(prev.data.allocations.length, 2);
    assert.equal(prev.data.allocations[0].amount_applied, 100);
    assert.equal(prev.data.allocations[0].balance_after, 0);
    assert.equal(prev.data.allocations[1].amount_applied, 80);
    assert.equal(prev.data.allocations[1].balance_after, 70);

    const pay = await api('POST', '/api/financial/receive-payment', admin.token, {
      customer_id: custMulti, amount: 180, payment_method: 'Pix', mode: 'SALDO_GERAL'
    });
    assert.equal(pay.status, 200);
    multiPaymentId = pay.data.payment_id;
    const notes = pay.data.customer_account.notes;
    const n1 = notes.find(n => n.sale_id === 'NOTA-001');
    const n2 = notes.find(n => n.sale_id === 'NOTA-002');
    const n3 = notes.find(n => n.sale_id === 'NOTA-003');
    assert.equal(n1.balance, 0);
    assert.equal(n1.payment_status, 'QUITADO');
    assert.equal(n2.balance, 70);
    assert.equal(n2.payment_status, 'PARCIALMENTE_PAGO');
    assert.equal(n3.balance, 200);
    assert.equal(n3.payment_status, 'EM_ABERTO');
    assert.equal(pay.data.customer_account.total_balance, 270);
    return 'N1=Quitada(100), N2=Abatida 80/Resta 70, N3=Intacta 200 | Saldo Geral=R$ 270,00';
  });

  await testScenario(5, 'Pagamento de nota específica (R$ 60 apenas na Nota 003)', async () => {
    const accBefore = await api('GET', `/api/financial/customers/${custMulti}/account`, admin.token);
    const n3 = accBefore.data.notes.find(n => n.sale_id === 'NOTA-003');
    const pay = await api('POST', '/api/financial/receive-payment', admin.token, {
      customer_id: custMulti, amount: 60, payment_method: 'Dinheiro',
      mode: 'NOTA_ESPECIFICA', credit_id: n3.id
    });
    assert.equal(pay.status, 200);
    const notes = pay.data.customer_account.notes;
    assert.equal(notes.find(n => n.sale_id === 'NOTA-002').balance, 70, 'Nota 002 não foi tocada');
    assert.equal(notes.find(n => n.sale_id === 'NOTA-003').balance, 140, 'Nota 003 abatida em R$ 60');
    assert.equal(pay.data.customer_account.total_balance, 210);
    return 'Nota 003: 200 -> 140 | Nota 002 permaneceu 70 | Saldo Geral=R$ 210,00';
  });

  // =========================================================================
  // SCENARIO 6: Estorno Parcial e Integral (com justificativa e bloqueio de exclusão)
  // =========================================================================
  await testScenario(6, 'Estorno parcial e integral com justificativa e fluxo inverso', async () => {
    // Delete must be blocked
    const delRes = await api('DELETE', `/api/financial/payments/${multiPaymentId}`, admin.token);
    assert.equal(delRes.status, 403, 'DELETE definitivo deve ser bloqueado');

    // Missing reason must fail
    const noReason = await api('POST', `/api/financial/payments/${multiPaymentId}/reverse`, admin.token, { reason: '' });
    assert.equal(noReason.status, 400);

    // Partial reversal of R$ 30 (from the R$ 180 FIFO payment: reverses R$ 30 from Nota 002 -> 70 becomes 100!)
    const revPartial = await api('POST', `/api/financial/payments/${multiPaymentId}/reverse`, admin.token, {
      amount: 30, reason: 'Estorno parcial de conferência'
    });
    assert.equal(revPartial.status, 200);
    assert.equal(revPartial.data.payment_status, 'PARCIALMENTE_ESTORNADO');
    assert.equal(revPartial.data.customer_account.notes.find(n => n.sale_id === 'NOTA-002').balance, 100);
    assert.equal(revPartial.data.customer_account.total_balance, 240);

    // Remaining integral reversal (R$ 150: reverses remaining R$ 50 from Nota 002 -> 150, and R$ 100 from Nota 001 -> 100!)
    const revFull = await api('POST', `/api/financial/payments/${multiPaymentId}/reverse`, admin.token, {
      reason: 'Estorno integral do saldo remanescente'
    });
    assert.equal(revFull.status, 200);
    assert.equal(revFull.data.payment_status, 'ESTORNADO');
    assert.equal(revFull.data.customer_account.notes.find(n => n.sale_id === 'NOTA-001').balance, 100);
    assert.equal(revFull.data.customer_account.notes.find(n => n.sale_id === 'NOTA-002').balance, 150);
    assert.equal(revFull.data.customer_account.total_balance, 390); // 100 + 150 + 140

    // Verify original payment still exists permanently in history
    const hist = await api('GET', `/api/financial/payments?customerId=${custMulti}`, admin.token);
    const origPay = hist.data.find(p => p.id === multiPaymentId);
    assert.ok(origPay, 'Histórico original preservado');
    assert.equal(origPay.status, 'ESTORNADO');
    assert.equal(origPay.reversals.length, 2);
    return 'Estorno parcial (R$30) + integral (R$150) recompôs N1=100, N2=150, histórico preservado, DELETE=403';
  });

  // =========================================================================
  // SCENARIO 7: Pagamento de dívida vencida (mantém vencimento e status VENCIDO)
  // =========================================================================
  await testScenario(7, 'Pagamento parcial de dívida vencida mantém vencimento e situação VENCIDO', async () => {
    const custOver = createCustomer('Marcos Vencido');
    await api('POST', '/api/sales', admin.token, {
      id: 'SALE-OVERDUE-1', customer_id: custOver, customer_name: 'Marcos Vencido',
      total: 120, payment_method: 'Fiado', payment_status: 'Pendente', charge_type: 'credito_30_dias',
      due_date: '2026-10-01', type: 'Balcão', sale_items: []
    });
    const pay = await api('POST', '/api/financial/receive-payment', admin.token, {
      customer_id: custOver, amount: 40, payment_method: 'Dinheiro', mode: 'SALDO_GERAL'
    });
    assert.equal(pay.status, 200);
    const note = pay.data.customer_account.notes[0];
    assert.equal(note.due_date, '2026-10-01', 'Vencimento NÃO pode ser alterado');
    assert.equal(note.balance, 80);
    assert.equal(note.payment_status, 'PARCIALMENTE_PAGO');
    assert.equal(note.due_status, 'VENCIDO');
    assert.ok(note.days_overdue > 50);
    return `Vencimento mantido (2026-10-01), status=PARCIALMENTE_PAGO + VENCIDO (${note.days_overdue}d)`;
  });

  // =========================================================================
  // SCENARIO 9: Duplo clique na confirmação (Idempotência)
  // =========================================================================
  await testScenario(9, 'Proteção contra duplo clique na confirmação (Idempotency-Key)', async () => {
    const custIdemp = createCustomer('Lucia Duplo Clique');
    await api('POST', '/api/sales', admin.token, {
      id: 'SALE-IDEMP-1', customer_id: custIdemp, customer_name: 'Lucia Duplo Clique',
      total: 100, payment_method: 'Fiado', payment_status: 'Pendente', charge_type: 'credito_30_dias',
      due_date: '2026-12-15', type: 'Balcão', sale_items: []
    });
    const key = `idemp-test-${Date.now()}`;
    const r1 = await api('POST', '/api/financial/receive-payment', admin.token, {
      customer_id: custIdemp, amount: 50, payment_method: 'Pix', mode: 'SALDO_GERAL', idempotency_key: key
    });
    const r2 = await api('POST', '/api/financial/receive-payment', admin.token, {
      customer_id: custIdemp, amount: 50, payment_method: 'Pix', mode: 'SALDO_GERAL', idempotency_key: key
    });
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r1.data.receipt_number, r2.data.receipt_number);
    assert.equal(r2.data.idempotent_replay, true);
    assert.equal(r2.data.customer_account.total_balance, 50, 'Saldo abatido apenas 1 vez');
    const cashCount = db.prepare('SELECT COUNT(*) as c FROM cash_transactions WHERE payment_id = ?').get(r1.data.payment_id).c;
    assert.equal(cashCount, 1, 'Apenas 1 lançamento no fluxo de caixa');
    return `2 envios idênticos -> mesmo recibo ${r1.data.receipt_number}, 1 débito, 1 caixa`;
  });

  // =========================================================================
  // SCENARIO 10: Recebimentos simultâneos por dois operadores
  // =========================================================================
  await testScenario(10, 'Recebimentos simultâneos por dois operadores (controle de concorrência)', async () => {
    const custConc = createCustomer('Pedro Concorrente');
    await api('POST', '/api/sales', admin.token, {
      id: 'SALE-CONC-1', customer_id: custConc, customer_name: 'Pedro Concorrente',
      total: 100, payment_method: 'Fiado', payment_status: 'Pendente', charge_type: 'credito_30_dias',
      due_date: '2026-12-15', type: 'Balcão', sale_items: []
    });

    const [op1, op2] = await Promise.all([
      api('POST', '/api/financial/receive-payment', admin.token, {
        customer_id: custConc, amount: 80, payment_method: 'Dinheiro', mode: 'SALDO_GERAL', idempotency_key: 'conc-op1'
      }),
      api('POST', '/api/financial/receive-payment', vendedor.token, {
        customer_id: custConc, amount: 80, payment_method: 'Pix', mode: 'SALDO_GERAL', idempotency_key: 'conc-op2'
      })
    ]);

    const okCount = [op1, op2].filter(r => r.status === 200).length;
    const failCount = [op1, op2].filter(r => r.status === 400).length;
    assert.equal(okCount, 1, 'Exatamente 1 operador deve conseguir concluir');
    assert.equal(failCount, 1, 'Segundo operador deve receber rejeição de saldo insuficiente');

    const acc = await api('GET', `/api/financial/customers/${custConc}/account`, admin.token);
    assert.equal(acc.data.total_balance, 20, 'Saldo consistente sem negativo');
    return '2 envios simultâneos de R$ 80 sobre R$ 100 -> 1 aprovado, 1 bloqueado (400), saldo=R$ 20,00';
  });

  // =========================================================================
  // SCENARIO 11: Falha de conexão / Retry seguro & atomicidade
  // =========================================================================
  await testScenario(11, 'Falha durante recebimento (rollback atômico + retry seguro com idempotency_key)', async () => {
    const custRetry = createCustomer('Julia Retry');
    await api('POST', '/api/sales', admin.token, {
      id: 'SALE-RETRY-1', customer_id: custRetry, customer_name: 'Julia Retry',
      total: 90, payment_method: 'Fiado', payment_status: 'Pendente', charge_type: 'credito_30_dias',
      due_date: '2026-12-15', type: 'Balcão', sale_items: []
    });
    // Invalid request (non-existent note) must roll back cleanly without side effects
    const bad = await api('POST', '/api/financial/receive-payment', admin.token, {
      customer_id: custRetry, amount: 40, payment_method: 'Pix', mode: 'NOTA_ESPECIFICA', credit_id: 999999
    });
    assert.equal(bad.status, 400);
    const accMid = await api('GET', `/api/financial/customers/${custRetry}/account`, admin.token);
    assert.equal(accMid.data.total_balance, 90);
    assert.equal(accMid.data.payments.length, 0);

    // Retry with same idempotency_key after simulated client timeout (response lost)
    const retryKey = `retry-safe-${Date.now()}`;
    const first = await api('POST', '/api/financial/receive-payment', admin.token, {
      customer_id: custRetry, amount: 40, payment_method: 'Pix', mode: 'SALDO_GERAL', idempotency_key: retryKey
    });
    const retry = await api('POST', '/api/financial/receive-payment', admin.token, {
      customer_id: custRetry, amount: 40, payment_method: 'Pix', mode: 'SALDO_GERAL', idempotency_key: retryKey
    });
    assert.equal(first.status, 200);
    assert.equal(retry.status, 200);
    assert.equal(retry.data.idempotent_replay, true);
    assert.equal(retry.data.customer_account.total_balance, 50);
    return 'Rollback limpo em erro + retry seguro retornou replay idempotente sem duplicar';
  });

  // =========================================================================
  // SCENARIO 12: Venda vinculada a Ordem de Serviço (sem dupla cobrança + preserva paid_total ao editar OS)
  // =========================================================================
  await testScenario(12, 'Venda vinculada a Ordem de Serviço sem dupla contagem e preservando pagamentos na edição', async () => {
    const custOs = createCustomer('Diego Oficina OS', 1000);
    const osRes = await api('POST', '/api/servicos_oficina', admin.token, {
      cliente_id: custOs,
      customer_name: 'Diego Oficina OS',
      whatsapp: '43999990000',
      motorcycle_details: 'Honda CG 160',
      motorcycle_year: '2024',
      motorcycle_plate: 'ABC1D23',
      service_requested: 'Troca de relação',
      labor_value: 80,
      parts_value: 120,
      total_value: 200,
      items: []
    });
    assert.equal(osRes.status, 200, 'POST /api/servicos_oficina failed: ' + JSON.stringify(osRes.data));

    // Check exactly 1 receivable of R$ 200 (not 2!)
    const accOs1 = await api('GET', `/api/financial/customers/${custOs}/account`, admin.token);
    assert.equal(accOs1.data.open_notes_count, 1, 'Deve gerar exatamente 1 dívida para OS+Venda');
    assert.equal(accOs1.data.total_balance, 200);

    // Pay R$ 50 partially
    const payOs = await api('POST', '/api/financial/receive-payment', admin.token, {
      customer_id: custOs, amount: 50, payment_method: 'Pix', mode: 'SALDO_GERAL'
    });
    assert.equal(payOs.status, 200);
    assert.equal(payOs.data.customer_account.total_balance, 150);

    // Now edit the OS via PUT /api/sales/:id (simulating status change -> Pronto, omitting paid_total!)
    const saleIdOs = accOs1.data.notes[0].sale_id;
    const editRes = await api('PUT', `/api/sales/${saleIdOs}`, admin.token, {
      customer_id: custOs, customer_name: 'Diego Oficina OS',
      labor_value: 80, total: 200, payment_method: 'Fiado', payment_status: 'Pendente',
      charge_type: 'credito_30_dias', status: 'Pronto'
    });
    assert.equal(editRes.status, 200);

    const accOs2 = await api('GET', `/api/financial/customers/${custOs}/account`, admin.token);
    assert.equal(accOs2.data.open_notes_count, 1, 'Sem duplicidade após edição');
    assert.equal(accOs2.data.total_paid, 50, 'Pagamento parcial preservado após editar OS');
    assert.equal(accOs2.data.total_balance, 150);
    return 'OS+Venda gerou 1 único título (R$200), pagou R$50 -> editar OS manteve R$50 pagos e R$150 restantes';
  });

  // =========================================================================
  // SCENARIO 13: Conferência do Fluxo de Caixa (separado por forma, sem venda duplicada)
  // =========================================================================
  await testScenario(13, 'Conferência do Fluxo de Caixa (Dinheiro vs Pix vs Débito vs Crédito, sem duplicar venda)', async () => {
    const cf = await api('GET', '/api/financial/cashflow', admin.token);
    assert.equal(cf.status, 200);
    assert.ok(cf.data.by_method['Dinheiro'].inflow > 0, 'Entradas em Dinheiro registradas');
    assert.ok(cf.data.by_method['Pix'].inflow > 0, 'Entradas em Pix registradas');
    assert.ok(cf.data.by_method['Cartão de Débito'].inflow > 0, 'Entradas em Débito registradas');
    assert.ok(cf.data.by_method['Cartão de Crédito'].inflow > 0, 'Entradas em Crédito registradas');
    assert.ok(cf.data.by_method['Pix'].outflow >= 180, 'Estornos de Pix registrados como saída');

    // Verify no receipt created a fake sale
    const receiptLinkedTx = cf.data.transactions.filter(t => t.category === 'RECEBIMENTO_DIVIDA');
    assert.ok(receiptLinkedTx.every(t => t.payment_id && !t.sale_id), 'Recebimentos vinculados ao payment_id e não geram nova venda');

    const audit = await api('GET', '/api/financial/audit-divergences', admin.token);
    assert.equal(audit.data.is_consistent, true);
    assert.equal(audit.data.duplicate_cash_entries.length, 0);
    return `Dinheiro:+${cf.data.by_method['Dinheiro'].inflow} | Pix:+${cf.data.by_method['Pix'].inflow}/-${cf.data.by_method['Pix'].outflow} | Débito:+${cf.data.by_method['Cartão de Débito'].inflow} | Crédito:+${cf.data.by_method['Cartão de Crédito'].inflow}`;
  });

  // =========================================================================
  // SCENARIO 14: Emissão de Comprovante de Recebimento
  // =========================================================================
  await testScenario(14, 'Emissão de comprovante oficial de recebimento com todos os campos obrigatórios', async () => {
    const rec = await api('GET', `/api/financial/payments/${payment1Id}/receipt`, admin.token);
    assert.equal(rec.status, 200);
    const r = rec.data;
    assert.ok(r.receipt_number && r.receipt_number.startsWith('REC-'));
    assert.equal(r.customer_name, 'Carlos Parcial Teste');
    assert.equal(r.balance_before, 100);
    assert.equal(r.amount_received, 50);
    assert.equal(r.payment_method, 'Dinheiro');
    assert.equal(r.balance_after, 50);
    assert.ok(r.received_by);
    assert.equal(r.allocations.length, 1);
    assert.equal(r.allocations[0].amount_applied, 50);
    return `Comprovante ${r.receipt_number} validado (Cliente, Data, Antes=100, Pago=50, Restante=50, Notas, Operador)`;
  });

  // =========================================================================
  // SCENARIO 16: Controle de Permissões dos Funcionários (RBAC)
  // =========================================================================
  await testScenario(16, 'Controle de permissões dos funcionários (ADMIN, GERENTE, VENDEDOR, MECANICO, CONSULTA)', async () => {
    const custRbac = createCustomer('Cliente RBAC');
    await api('POST', '/api/sales', admin.token, {
      id: 'SALE-RBAC-1', customer_id: custRbac, customer_name: 'Cliente RBAC',
      total: 100, payment_method: 'Fiado', payment_status: 'Pendente', charge_type: 'credito_30_dias',
      due_date: '2026-12-20', type: 'Balcão', sale_items: []
    });

    // MECANICO & CONSULTA cannot receive payments or view financial
    const mecPay = await api('POST', '/api/financial/receive-payment', mecanico.token, {
      customer_id: custRbac, amount: 20, payment_method: 'Pix', mode: 'SALDO_GERAL'
    });
    assert.equal(mecPay.status, 403, 'MECANICO bloqueado para receber');

    const consView = await api('GET', '/api/financial/overview', consulta.token);
    assert.equal(consView.status, 403, 'CONSULTA bloqueado no financeiro');

    // VENDEDOR CAN receive payment (200), but CANNOT reverse (403)!
    const vendPay = await api('POST', '/api/financial/receive-payment', vendedor.token, {
      customer_id: custRbac, amount: 40, payment_method: 'Dinheiro', mode: 'SALDO_GERAL'
    });
    assert.equal(vendPay.status, 200, 'VENDEDOR pode receber pagamento');

    const vendRev = await api('POST', `/api/financial/payments/${vendPay.data.payment_id}/reverse`, vendedor.token, {
      reason: 'Tentativa não autorizada'
    });
    assert.equal(vendRev.status, 403, 'VENDEDOR bloqueado para estornar');

    // GERENTE CAN reverse (200)
    const gerRev = await api('POST', `/api/financial/payments/${vendPay.data.payment_id}/reverse`, gerente.token, {
      reason: 'Estorno autorizado pelo gerente'
    });
    assert.equal(gerRev.status, 200, 'GERENTE autorizado para estornar');

    return 'MECANICO=403, CONSULTA=403, VENDEDOR receber=200 / estornar=403, GERENTE estornar=200';
  });

  db.close();

  const passed = results.filter(r => r.status === 'PASS').length;
  const failed = results.filter(r => r.status === 'FAIL').length;
  console.log(`\n========================================`);
  console.log(`RESULTADO FINAL: ${passed}/${results.length} CENÁRIOS APROVADOS (${failed} falhas)`);
  console.log(`========================================`);
  if (failed > 0) process.exitCode = 1;
} finally {
  serverProc.kill();
  await new Promise(r => setTimeout(r, 400));
  try { fs.unlinkSync(TEST_DB); } catch {}
  try { fs.unlinkSync(TEST_DB + '-wal'); } catch {}
  try { fs.unlinkSync(TEST_DB + '-shm'); } catch {}
}
