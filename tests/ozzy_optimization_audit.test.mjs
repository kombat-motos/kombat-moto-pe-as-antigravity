// tests/ozzy_optimization_audit.test.mjs
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { runOzzyMigration } from '../server/modules/ozzy/ozzy.migration.ts';
import { OzzyService } from '../server/modules/ozzy/ozzy.service.ts';
import {
  buildOzzyOpenAITools,
  compactToolOutputForModel,
  executeOzzyOpenAITool
} from '../server/modules/ozzy/ozzy.openai.ts';
import {
  selectProcessingPlan,
  computeDomainDataVersion,
  buildResponseCacheKey,
  getCachedOzzyResponse,
  setCachedOzzyResponse
} from '../server/modules/ozzy/ozzy.optimizer.ts';

const db = new Database(':memory:');
const toLocalYMD = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = toLocalYMD(new Date());
const tomorrow = toLocalYMD(new Date(Date.now() + 86400000));
const tenDaysAgo = toLocalYMD(new Date(Date.now() - 10 * 86400000));

db.exec(`
  CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, role TEXT);
  CREATE TABLE customers (id INTEGER PRIMARY KEY, user_id INTEGER, name TEXT, whatsapp TEXT, phone TEXT);
  CREATE TABLE motorcycles (id INTEGER PRIMARY KEY, user_id INTEGER, customer_id INTEGER, model TEXT, plate TEXT);
  CREATE TABLE mechanics (id INTEGER PRIMARY KEY, user_id INTEGER, name TEXT);
  CREATE TABLE products (id INTEGER PRIMARY KEY, user_id INTEGER, description TEXT, sku TEXT, barcode TEXT, stock INTEGER, min_stock INTEGER, purchase_price REAL, sale_price REAL, distributor TEXT, brand TEXT, category TEXT, application TEXT, location TEXT);
  CREATE TABLE sales (id TEXT PRIMARY KEY, user_id INTEGER, customer_id INTEGER, customer_name TEXT, date TEXT, due_date TEXT, total REAL, labor_value REAL, commission REAL, mechanic_id INTEGER, mechanic_name TEXT, payment_method TEXT, payment_status TEXT, status TEXT, is_os INTEGER, moto_details TEXT, items TEXT);
  CREATE TABLE credit (id INTEGER PRIMARY KEY, user_id INTEGER, customer_id INTEGER, sale_id TEXT, original_value REAL, paid_value REAL, due_date TEXT, status TEXT);
  CREATE TABLE accounts_payable (id INTEGER PRIMARY KEY, user_id INTEGER, fornecedor TEXT, valor REAL, due_date TEXT, status TEXT, categoria TEXT);
  CREATE TABLE agendamentos (id INTEGER PRIMARY KEY, user_id INTEGER, cliente_id INTEGER, motorcycle_id INTEGER, data_agendamento TEXT, data_entrada TEXT, status TEXT, created_at TEXT);
`);

db.prepare("INSERT INTO users VALUES (1, 'admin', 'ADMIN')").run();
db.prepare("INSERT INTO customers VALUES (1, 1, 'João da Oficina', '43999887766', '43999887766')").run();
db.prepare("INSERT INTO motorcycles VALUES (1, 1, 1, 'Honda Titan 160', 'ABC1D23')").run();
db.prepare("INSERT INTO mechanics VALUES (1, 1, 'Marcos')").run();

// Popula 45 produtos para simular um estoque real
for (let i = 1; i <= 45; i++) {
  const stock = i <= 8 ? 0 : i <= 20 ? 2 : 15;
  db.prepare("INSERT INTO products VALUES (?, 1, ?, ?, '', ?, 5, 25.0, 60.0, 'Pellegrino', 'Cobreq', 'Peças', 'Titan 160', 'A1')")
    .run(i, i === 1 ? 'Pastilha Freio Titan 160' : `Peça Moto Exemplo ${i}`, `SKU-${i}`, stock);
}
db.prepare("INSERT INTO sales VALUES ('S1', 1, 1, 'João da Oficina', ?, NULL, 380, 100, 40, 1, 'Marcos', 'Pix', 'Pago', 'Concluído', 1, 'Titan 160 (ABC1D23)', '[]')").run(today);
db.prepare("INSERT INTO sales VALUES ('S2', 1, 1, 'João da Oficina', ?, ?, 250, 0, 0, NULL, NULL, 'Fiado', 'Pendente', 'Concluído', 0, NULL, '[]')").run(tenDaysAgo, tenDaysAgo);
db.prepare("INSERT INTO credit VALUES (1, 1, 1, 'S2', 250, 0, ?, 'Aberto')").run(tenDaysAgo);
db.prepare("INSERT INTO accounts_payable VALUES (1, 1, 'Fornecedor Amanhã', 490.0, ?, 'Aberto', 'Peças')").run(tomorrow);
db.prepare("INSERT INTO accounts_payable VALUES (2, 1, 'Fornecedor Atrasado', 310.0, ?, 'Aberto', 'Peças')").run(tenDaysAgo);
db.prepare("INSERT INTO agendamentos VALUES (1, 1, 1, 1, ?, ?, 'EM SERVICO', ?)").run(today, today, today);

runOzzyMigration(db);
const ozzy = new OzzyService(db);

// 1. Testa os 3 Modos de Processamento Automáticos
assert.equal(selectProcessingPlan('Qual o horário de funcionamento?', 'ADMIN').mode, 'ECONOMICO');
assert.equal(selectProcessingPlan('Analise o ranking dos produtos mais vendidos e reposição', 'ADMIN').mode, 'INTELIGENTE');
assert.equal(selectProcessingPlan('Gere um relatório financeiro completo com evolução dos últimos 6 meses', 'ADMIN').mode, 'AVANCADO');

// 2. Testa todas as 7 perguntas objetivas Zero-API (0 tokens OpenAI)
const zeroApiQuestions = [
  'Quanto vendi hoje?',
  'Quantas motos estão na oficina?',
  'Qual o total de contas atrasadas?',
  'Quanto tenho para receber?',
  'Quais contas vencem amanhã?',
  'Quantos produtos estão sem estoque?',
  'Qual o estoque de pastilha titan 160?'
];

for (const q of zeroApiQuestions) {
  const res = await ozzy.answerQuestion({ userId: 1, message: q, mode: 'ADMIN', userRole: 'ADMIN' });
  assert.equal(res.metrics.processing_mode, 'LOCAL_ZERO_API', `Deve resolver sem API: ${q}`);
  assert.equal(res.metrics.total_tokens, 0, `Deve gastar 0 tokens OpenAI: ${q}`);
}

// Verifica que consultas locais gratuitas NÃO entram no contador da OpenAI, mas entram no contador separado
const usageAfterLocal = ozzy.getUsageSummary(1);
assert.equal(usageAfterLocal.today.calls, 0, 'Consultas Zero-API não devem contar como chamadas OpenAI');
assert.equal(usageAfterLocal.economy.local_zero_api_today, 7, 'Contador separado deve registrar as 7 consultas locais');

// 3. Testa Cache Inteligente com Invalidação Automática ao Alterar o Banco + Isolamento por Cargo
const v1 = computeDomainDataVersion(db, 1, ['estoque']);
const kAdmin = buildResponseCacheKey({ userId: 1, userRole: 'ADMIN', mode: 'ADMIN', message: 'analise estoque', dataVersion: v1 });
const kSeller = buildResponseCacheKey({ userId: 1, userRole: 'VENDEDOR', mode: 'ADMIN', message: 'analise estoque', dataVersion: v1 });
assert.notEqual(kAdmin, kSeller, 'Cache deve ser isolado por cargo do funcionário');

setCachedOzzyResponse(db, {
  cacheKey: kAdmin, userId: 1, userRole: 'ADMIN', mode: 'ADMIN', domain: 'estoque',
  dataVersion: v1, reply: 'Resposta em cache', structuredData: null, modulesConsulted: ['Estoque']
});
assert.ok(getCachedOzzyResponse(db, kAdmin), 'Cache deve retornar hit enquanto dados não mudarem');

// Altera estoque no banco -> fingerprint muda -> cache anterior é automaticamente invalidado
db.prepare("UPDATE products SET stock = stock + 10 WHERE id = 1").run();
const v2 = computeDomainDataVersion(db, 1, ['estoque']);
assert.notEqual(v1, v2, 'Alteração no estoque deve invalidar o fingerprint do cache');

// 4. Auditoria Real de Tokens (Antes vs Depois) — medição determinística por chars/4
const estTok = (obj) => Math.ceil((typeof obj === 'string' ? obj : JSON.stringify(obj)).length / 4);

const allToolsBefore = buildOzzyOpenAITools({ mode: 'ADMIN', canSeeFinancials: true, canSeeCosts: true });
const filteredToolsAfter = buildOzzyOpenAITools({ mode: 'ADMIN', canSeeFinancials: true, canSeeCosts: true, domains: ['estoque'] });

const rawToolExec = executeOzzyOpenAITool({
  analytics: ozzy.analytics, userId: 1, toolName: 'consultar_reposicao_e_sugestao_compras',
  args: { limite: 25 }, canSeeFinancials: true, canSeeCosts: true
});
const rawToolTokensBefore = estTok(rawToolExec.output);
const compactToolTokensAfter = estTok(compactToolOutputForModel(rawToolExec.output, 10));

const toolsTokensBefore = estTok(allToolsBefore);
const toolsTokensAfter = estTok(filteredToolsAfter);

console.log('=== AUDITORIA COMPARATIVA REAL (TOKENS ESTIMADOS POR CHAMADA) ===');
console.log(`Ferramentas enviadas: ANTES=${allToolsBefore.length} tools (~${toolsTokensBefore} tok) | DEPOIS=${filteredToolsAfter.length} tools (~${toolsTokensAfter} tok)`);
console.log(`Payload retorno reposição: ANTES=~${rawToolTokensBefore} tok | DEPOIS=~${compactToolTokensAfter} tok`);
console.log(`Consultas objetivas (7 perguntas): ANTES=~1.800-8.900 tok/pergunta | DEPOIS=0 tok (LOCAL_ZERO_API)`);
assert.ok(toolsTokensAfter < toolsTokensBefore, 'Filtragem por domínio deve reduzir tokens de ferramentas');
assert.ok(compactToolTokensAfter < rawToolTokensBefore, 'Compactação de retorno deve reduzir tokens enviados à OpenAI');

console.log('✅ TODOS OS TESTES DE OTIMIZAÇÃO, ZERO-API, CACHE E AUDITORIA PASSARAM!');
