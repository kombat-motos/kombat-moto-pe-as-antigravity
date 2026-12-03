import assert from 'assert';
import Database from 'better-sqlite3';
import { DueTodayService, getBrasiliaDateYMD, addDaysYMD } from '../server/modules/financial/due-today.service.js';

const db = new Database(':memory:');
db.exec(`
  CREATE TABLE customers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT,
    whatsapp TEXT,
    phone TEXT,
    billing_day INTEGER
  );
  CREATE TABLE credit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER,
    sale_id INTEGER,
    original_value REAL,
    paid_value REAL DEFAULT 0,
    due_date TEXT,
    status TEXT
  );
`);

const service = new DueTodayService(db);
const today = getBrasiliaDateYMD();
const yesterday = addDaysYMD(today, -1);
const tomorrow = addDaysYMD(today, 1);

// Clientes fora de ordem alfabética para testar ordenação A-Z
const cCarlos = Number(db.prepare("INSERT INTO customers (name, whatsapp) VALUES ('Carlos Motos', '11999991111')").run().lastInsertRowid);
const cAna = Number(db.prepare("INSERT INTO customers (name, whatsapp) VALUES ('Ana Paula', '11988882222')").run().lastInsertRowid);
const cBruno = Number(db.prepare("INSERT INTO customers (name, whatsapp) VALUES ('Bruno Sem Zap', '')").run().lastInsertRowid);
const cDiego = Number(db.prepare("INSERT INTO customers (name, whatsapp) VALUES ('Diego Quitado', '11977773333')").run().lastInsertRowid);

// Ana: 2 notas vencendo hoje (agrupadas: 100 + 80 = 180)
db.prepare("INSERT INTO credit (customer_id, sale_id, original_value, paid_value, due_date, status) VALUES (?, 101, 100, 0, ?, 'Pendente')").run(cAna, today);
db.prepare("INSERT INTO credit (customer_id, sale_id, original_value, paid_value, due_date, status) VALUES (?, 102, 80, 0, ?, 'Pendente')").run(cAna, today);

// Carlos: 1 nota vencendo hoje com pagamento parcial (200 original, 50 pago -> 150 pendente)
db.prepare("INSERT INTO credit (customer_id, sale_id, original_value, paid_value, due_date, status) VALUES (?, 103, 200, 50, ?, 'Parcial')").run(cCarlos, today);

// Bruno: 1 nota vencendo hoje sem WhatsApp (70)
db.prepare("INSERT INTO credit (customer_id, sale_id, original_value, paid_value, due_date, status) VALUES (?, 104, 70, 0, ?, 'Pendente')").run(cBruno, today);

// Diego: 1 nota vencendo hoje já paga integralmente (120) — deve sair da lista pendente e somar no recebido hoje
db.prepare("INSERT INTO credit (customer_id, sale_id, original_value, paid_value, due_date, status) VALUES (?, 105, 120, 120, ?, 'Pago')").run(cDiego, today);

// Nota vencida ontem (Carlos) e nota amanhã (Ana)
db.prepare("INSERT INTO credit (customer_id, sale_id, original_value, paid_value, due_date, status) VALUES (?, 106, 90, 0, ?, 'Pendente')").run(cCarlos, yesterday);
db.prepare("INSERT INTO credit (customer_id, sale_id, original_value, paid_value, due_date, status) VALUES (?, 107, 60, 0, ?, 'Pendente')").run(cAna, tomorrow);

// 1. Validar KPIs reais e agrupamento A-Z de hoje
const resHoje = service.getDueSummaryAndList({ preset: 'hoje' });
assert.strictEqual(resHoje.kpis.customers_due_today_count, 3, 'Devem existir 3 clientes pendentes hoje (Ana, Bruno, Carlos)');
assert.strictEqual(resHoje.kpis.total_to_receive_today, 400, 'Total a receber hoje: 180 + 150 + 70 = 400');
assert.strictEqual(resHoje.kpis.total_received_from_today_dues, 170, 'Recebido dos vencimentos de hoje: 50 (parcial) + 120 (quitado) = 170');
assert.strictEqual(resHoje.kpis.customers_collected_today_count, 0);

// Ordem alfabética: Ana Paula, Bruno Sem Zap, Carlos Motos
assert.deepStrictEqual(resHoje.customers.map(c => c.customer_name), ['Ana Paula', 'Bruno Sem Zap', 'Carlos Motos']);
assert.strictEqual(resHoje.customers[0].notes.length, 2, 'Ana deve ter 2 notas agrupadas');
assert.strictEqual(resHoje.customers[0].total_pending, 180);
assert.strictEqual(resHoje.customers[1].collection_status, 'Sem WhatsApp cadastrado');
assert.strictEqual(resHoje.customers[2].collection_status, 'Pagamento parcial');

// 2. Confirmar cobrança de Ana Paula
service.confirmCollection({
  customer_id: cAna,
  due_date_ref: today,
  credit_ids: [1, 2],
  amount_charged: 180,
  status: 'Cobrança realizada',
  message_text: 'Olá Ana!'
}, 'Financeiro Kombat');

const afterCharge = service.getDueSummaryAndList({ preset: 'hoje' });
assert.strictEqual(afterCharge.kpis.customers_collected_today_count, 1);
assert.strictEqual(afterCharge.customers[0].collection_status, 'Cobrança realizada');
assert.strictEqual(afterCharge.customers[0].already_collected_today, true);

// 3. Filtros: cobrados, não cobrados, vencidos e amanhã
assert.strictEqual(service.getDueSummaryAndList({ preset: 'hoje', collectionFilter: 'cobrados' }).customers.length, 1);
assert.strictEqual(service.getDueSummaryAndList({ preset: 'hoje', collectionFilter: 'nao_cobrados' }).customers.length, 2);
assert.strictEqual(service.getDueSummaryAndList({ preset: 'vencidos' }).customers.length, 1);
assert.strictEqual(service.getDueSummaryAndList({ preset: 'amanha' }).customers.length, 1);

// 4. Personalização de template
const savedTpl = service.saveTemplate('Olá {nome_cliente}, saldo R$ {saldo_pendente} em {data_vencimento}.');
assert.ok(savedTpl.includes('{saldo_pendente}'));
assert.strictEqual(service.getTemplate(), savedTpl);

console.log('✅ TODOS OS TESTES E2E DA CENTRAL DE VENCIMENTOS DO DIA PASSARAM COM SUCESSO!');
