// tests/ozzy_production_schema_e2e.test.mjs
// Testa os 5 cenários obrigatórios usando EXATAMENTE o schema real de produção (kombat_moto.db no Railway),
// SEM colunas inexistentes (sem sales.is_os, sem sales.items, sem products.min_stock, sem accounts_payable.categoria).
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { runOzzyMigration } from '../server/modules/ozzy/ozzy.migration.ts';
import { OzzyService } from '../server/modules/ozzy/ozzy.service.ts';
import { getBrasiliaYMD, addDaysYMD } from '../server/modules/ozzy/ozzy.analytics.ts';

const db = new Database(':memory:');
const todayBrt = getBrasiliaYMD();
const tomorrowBrt = addDaysYMD(todayBrt, 1);
const fiveDaysAgoBrt = addDaysYMD(todayBrt, -5);

// Schema IDÊNTICO ao kombat_moto.db real de produção!
db.exec(`
  CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, role TEXT);
  CREATE TABLE customers (id INTEGER PRIMARY KEY, user_id INTEGER, name TEXT, cpf TEXT, whatsapp TEXT, address TEXT, neighborhood TEXT, zip_code TEXT, image_url TEXT, created_at TEXT);
  CREATE TABLE motorcycles (id INTEGER PRIMARY KEY, user_id INTEGER, customer_id INTEGER, plate TEXT, model TEXT, current_km INTEGER, created_at TEXT);
  CREATE TABLE mechanics (id INTEGER PRIMARY KEY, user_id INTEGER, name TEXT);
  CREATE TABLE products (id INTEGER PRIMARY KEY, user_id INTEGER, description TEXT, sku TEXT, barcode TEXT, purchase_price REAL, sale_price REAL, stock INTEGER, unit TEXT, category TEXT, brand TEXT, location TEXT, application TEXT, distributor TEXT, alt_code TEXT);
  CREATE TABLE sales (id TEXT PRIMARY KEY, user_id INTEGER, customer_id INTEGER, customer_name TEXT, labor_value REAL, commission REAL, mechanic_id INTEGER, total REAL, payment_method TEXT, payment_status TEXT, due_date TEXT, paid_date TEXT, type TEXT, date TEXT, moto_details TEXT, service_description TEXT, status TEXT, paid_total REAL, motorcycle_id INTEGER, motorcycle_km INTEGER, whatsapp TEXT, mechanic_name TEXT, charge_type TEXT);
  CREATE TABLE sale_items (id INTEGER PRIMARY KEY, sale_id TEXT, product_id INTEGER, description TEXT, quantity INTEGER, price REAL, type TEXT);
  CREATE TABLE credit (id INTEGER PRIMARY KEY, user_id INTEGER, customer_id INTEGER, original_value REAL, due_date TEXT, status TEXT, sale_id TEXT, paid_value REAL);
  CREATE TABLE accounts_payable (id INTEGER PRIMARY KEY, user_id INTEGER, fornecedor TEXT, valor REAL, due_date TEXT, linha_digitavel TEXT, codigo_pix TEXT, status TEXT, paid_date TEXT, created_at TEXT);
  CREATE TABLE agendamentos (id INTEGER PRIMARY KEY, user_id INTEGER, cliente_id INTEGER, motorcycle_id INTEGER, data_agendamento TEXT, status TEXT, sale_id TEXT, data_entrada TEXT, data_saida TEXT, created_at TEXT);
`);

db.prepare("INSERT INTO users VALUES (1, 'admin', 'ADMIN')").run();
db.prepare("INSERT INTO customers (id, user_id, name, whatsapp) VALUES (1, 1, 'Carlos Oficina', '43999112233')").run();
db.prepare("INSERT INTO motorcycles (id, user_id, customer_id, plate, model, current_km) VALUES (1, 1, 1, 'BRA2E19', 'Honda CG 160', 12000)").run();
db.prepare("INSERT INTO mechanics VALUES (1, 1, 'Marcos')").run();
db.prepare("INSERT INTO products (id, user_id, description, sku, purchase_price, sale_price, stock, brand, distributor) VALUES (1, 1, 'Kit Relação CG 160', 'KR160', 60, 120, 0, 'Riffel', 'Pellegrino')").run();
db.prepare("INSERT INTO products (id, user_id, description, sku, purchase_price, sale_price, stock, brand, distributor) VALUES (2, 1, 'Óleo Mobil 10W30', 'OL1030', 22, 45, 2, 'Mobil', 'Mobil')").run();

// Venda de hoje (horário de Brasília) + OS aberta + venda cancelada (não deve somar!)
db.prepare("INSERT INTO sales (id, user_id, customer_id, customer_name, labor_value, commission, mechanic_id, total, payment_method, payment_status, type, date, status, mechanic_name) VALUES ('V1', 1, 1, 'Carlos Oficina', 100, 40, 1, 220, 'Pix', 'Pago', 'Oficina', ?, 'Em Andamento', 'Marcos')").run(`${todayBrt}T14:30:00-03:00`);
db.prepare("INSERT INTO sales (id, user_id, customer_id, customer_name, labor_value, commission, total, payment_method, payment_status, type, date, status) VALUES ('V2', 1, 1, 'Carlos Oficina', 0, 0, 90, 'Dinheiro', 'Pago', 'Balcão', ?, 'Concluído')").run(`${todayBrt}T16:00:00-03:00`);
db.prepare("INSERT INTO sales (id, user_id, customer_id, customer_name, labor_value, commission, total, payment_method, payment_status, type, date, status) VALUES ('V3-CANC', 1, 1, 'Cancelada', 0, 0, 999, 'Pix', 'Pago', 'Balcão', ?, 'Cancelado')").run(`${todayBrt}T17:00:00-03:00`);
db.prepare("INSERT INTO sale_items VALUES (1, 'V2', 2, 'Óleo Mobil 10W30', 2, 45, 'Peça')").run();

// Contas a pagar vencida e a vencer amanhã + crédito vencido
db.prepare("INSERT INTO accounts_payable (id, user_id, fornecedor, valor, due_date, status) VALUES (1, 1, 'Pellegrino Atrasada', 450, ?, 'Pendente')").run(fiveDaysAgoBrt);
db.prepare("INSERT INTO accounts_payable (id, user_id, fornecedor, valor, due_date, status) VALUES (2, 1, 'Distribuidora Amanhã', 320, ?, 'Pendente')").run(tomorrowBrt);
db.prepare("INSERT INTO credit (id, user_id, customer_id, original_value, due_date, status, sale_id, paid_value) VALUES (1, 1, 1, 180, ?, 'Aberto', 'V-OLD', 30)").run(fiveDaysAgoBrt);
db.prepare("INSERT INTO agendamentos (id, user_id, cliente_id, motorcycle_id, data_agendamento, status, data_entrada, created_at) VALUES (1, 1, 1, 1, ?, 'EM SERVICO', ?, ?)").run(todayBrt, todayBrt, todayBrt);

runOzzyMigration(db);
const ozzy = new OzzyService(db);

// TESTE 1: Quanto vendi hoje? (deve somar 220 + 90 = 310, ignorando 999 cancelada, 0 tokens OpenAI)
const t1 = await ozzy.answerQuestion({ userId: 1, message: 'Quanto vendi hoje?', mode: 'ADMIN', userRole: 'ADMIN' });
assert.ok(t1.reply.includes('310,00'), `Esperado R$ 310,00, obtido: ${t1.reply}`);
assert.equal(t1.metrics.processing_mode, 'LOCAL_ZERO_API');
assert.equal(t1.metrics.total_tokens, 0);

// TESTE 2: Quais contas estão atrasadas? (450 pagar vencida + 150 receber vencido)
const t2 = await ozzy.answerQuestion({ userId: 1, message: 'Quais contas estão atrasadas?', mode: 'ADMIN', userRole: 'ADMIN' });
assert.ok(t2.reply.includes('450,00') && t2.reply.includes('150,00'), `Esperado 450,00 e 150,00, obtido: ${t2.reply}`);
assert.equal(t2.metrics.processing_mode, 'LOCAL_ZERO_API');
assert.equal(t2.metrics.total_tokens, 0);

// TESTE 3: Quantos produtos estão com estoque zerado? (1 de 2)
const t3 = await ozzy.answerQuestion({ userId: 1, message: 'Quantos produtos estão com estoque zerado?', mode: 'ADMIN', userRole: 'ADMIN' });
assert.ok(t3.reply.includes('1 de 2'), `Esperado 1 de 2, obtido: ${t3.reply}`);
assert.equal(t3.metrics.processing_mode, 'LOCAL_ZERO_API');
assert.equal(t3.metrics.total_tokens, 0);

// TESTE 4: Quantas motos estão na oficina? (1 no pátio, 1 OS aberta)
const t4 = await ozzy.answerQuestion({ userId: 1, message: 'Quantas motos estão na oficina?', mode: 'ADMIN', userRole: 'ADMIN' });
assert.ok(t4.reply.includes('Motos no pátio agora:** 1') && t4.reply.includes('Ordens de serviço abertas:** 1'), `Obtido: ${t4.reply}`);
assert.equal(t4.metrics.processing_mode, 'LOCAL_ZERO_API');
assert.equal(t4.metrics.total_tokens, 0);

// TESTE 5: Olá, você está funcionando? (não quebra, responde normalmente)
const t5 = await ozzy.answerQuestion({ userId: 1, message: 'Olá, você está funcionando?', mode: 'ADMIN', userRole: 'ADMIN' });
assert.ok(t5.reply && t5.reply.length > 10, 'Deve responder normalmente à saudação');

// Confirma 0 chamadas à OpenAI nas consultas locais
const usage = ozzy.getUsageSummary(1);
assert.equal(usage.today.calls, 0, 'Consultas locais não devem consumir cota OpenAI');
assert.equal(usage.economy.local_zero_api_today, 5, 'Deve contabilizar as consultas locais separadamente');

console.log('✅ TODOS OS 5 TESTES OBRIGATÓRIOS NO SCHEMA REAL DE PRODUÇÃO PASSARAM!');
console.log('1) Quanto vendi hoje? -> R$ 310,00 (0 tokens, LOCAL_ZERO_API)');
console.log('2) Quais contas estão atrasadas? -> R$ 450,00 a pagar / R$ 150,00 inadimplentes (0 tokens, LOCAL_ZERO_API)');
console.log('3) Quantos produtos estão com estoque zerado? -> 1 de 2 (0 tokens, LOCAL_ZERO_API)');
console.log('4) Quantas motos estão na oficina? -> 1 no pátio / 1 OS aberta (0 tokens, LOCAL_ZERO_API)');
console.log('5) Olá, você está funcionando? -> Resposta OK sem erro');
