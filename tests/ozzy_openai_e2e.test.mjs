// tests/ozzy_openai_e2e.test.mjs
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { runOzzyMigration } from '../server/modules/ozzy/ozzy.migration.ts';
import { OzzyService } from '../server/modules/ozzy/ozzy.service.ts';
import {
  encryptApiKey,
  decryptApiKey,
  maskKeyHint,
  filterCompatibleResponsesModels,
  estimateCallCost,
  executeOzzyOpenAITool,
  buildOzzyOpenAITools
} from '../server/modules/ozzy/ozzy.openai.ts';

const db = new Database(':memory:');
const toLocalYMD = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const now = new Date();
const today = toLocalYMD(now);
const tenDaysAgo = toLocalYMD(new Date(now.getTime() - 10 * 86400000));
const fortyDaysAgo = toLocalYMD(new Date(now.getTime() - 40 * 86400000));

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
db.prepare("INSERT INTO customers VALUES (1, 1, 'Carlos Motos', '43999990000', '43999990000')").run();
db.prepare("INSERT INTO motorcycles VALUES (1, 1, 1, 'Honda Titan 160', 'BRA2E19')").run();
db.prepare("INSERT INTO mechanics VALUES (1, 1, 'Marcos')").run();
db.prepare("INSERT INTO products VALUES (1, 1, 'Pastilha Freio Cobreq Titan 160', 'PF-160', '7890001', 2, 6, 18.0, 45.0, 'Pellegrino', 'Cobreq', 'Freios', 'Titan 160', 'A1')").run();
db.prepare("INSERT INTO products VALUES (2, 1, 'Óleo Mobil 10W30 Semissintético', 'OL-1030', '7890002', 20, 5, 24.0, 48.0, 'Mobil', 'Mobil', 'Lubrificantes', 'Universal', 'B2')").run();

const saleItems = JSON.stringify([
  { product_id: 2, description: 'Óleo Mobil 10W30 Semissintético', quantity: 5, price: 48, total: 240, type: 'Peça' },
  { product_id: 1, description: 'Pastilha Freio Cobreq Titan 160', quantity: 2, price: 45, total: 90, type: 'Peça' }
]);
db.prepare("INSERT INTO sales VALUES ('OS-101', 1, 1, 'Carlos Motos', ?, NULL, 430, 100, 40, 1, 'Marcos', 'Pix', 'Pago', 'Em Andamento', 1, 'Titan 160 (BRA2E19)', ?)").run(today, saleItems);
db.prepare("INSERT INTO sales VALUES ('VD-102', 1, 1, 'Carlos Motos', ?, ?, 220, 0, 0, NULL, NULL, 'Fiado', 'Pendente', 'Concluído', 0, NULL, '[]')").run(fortyDaysAgo, tenDaysAgo);
db.prepare("INSERT INTO credit VALUES (1, 1, 1, 'VD-102', 220.0, 20.0, ?, 'Aberto')").run(tenDaysAgo);
db.prepare("INSERT INTO accounts_payable VALUES (1, 1, 'Pellegrino Distribuidora', 1250.0, ?, 'Aberto', 'Fornecedor')").run(tenDaysAgo);

runOzzyMigration(db);
const ozzy = new OzzyService(db);

// 1. Criptografia AES-256-GCM e ocultação estrita da chave API
const fakeKey = 'sk-proj-TestSecretKeyForVault9876';
const enc = encryptApiKey(fakeKey);
assert.ok(!enc.includes(fakeKey), 'Chave criptografada nunca pode conter o texto plano');
assert.equal(decryptApiKey(enc), fakeKey, 'Descriptografia deve recuperar a chave exata');
assert.equal(maskKeyHint(fakeKey), 'sk-proj••••••••9876');

await ozzy.updateEngineConfig(1, {
  provider: 'openai',
  api_key: fakeKey,
  model: 'gpt-4o-mini',
  daily_limit: 50,
  monthly_limit: 1000,
  daily_budget_usd: 2.5,
  monthly_budget_brl: 120,
  usd_to_brl_rate: 5.80
});

const publicCfg = ozzy.getEngineConfig(1);
assert.equal(publicCfg.api_key_configured, true);
assert.equal(publicCfg.key_hint, 'sk-proj••••••••9876');
assert.equal(publicCfg.encrypted_api_key, undefined, 'Nunca deve enviar encrypted_api_key ao frontend');
assert.ok(!JSON.stringify(publicCfg).includes(fakeKey), 'Payload de configuração nunca pode expor a chave real');

// 2. Filtro de modelos compatíveis com a Responses API (remove whisper, dall-e, tts, embeddings)
const filteredModels = filterCompatibleResponsesModels([
  { id: 'whisper-1', created: 100 },
  { id: 'dall-e-3', created: 100 },
  { id: 'text-embedding-3-small', created: 100 },
  { id: 'gpt-4o-realtime-preview', created: 100 },
  { id: 'gpt-4o-mini', created: 200 },
  { id: 'gpt-4.1-mini', created: 300 },
  { id: 'o4-mini', created: 250 }
]);
assert.deepEqual(filteredModels.map(m => m.id), ['gpt-4.1-mini', 'gpt-4o-mini', 'o4-mini']);

// 3. Estimativa em USD e BRL + Bloqueio de limite financeiro no backend
const costEst = estimateCallCost('gpt-4o-mini', 100_000, 50_000, 5.80);
assert.ok(costEst.costUsd > 0 && costEst.costBrl > 0);

await ozzy.updateEngineConfig(1, { daily_limit: 1 });
// Simula 1 chamada faturada da OpenAI no dia
db.prepare(`
  INSERT INTO ozzy_telemetry (id, user_id, event_type, provider, model, input_tokens, output_tokens, tokens_estimated, estimated_cost_usd, estimated_cost_brl, success)
  VALUES ('tel-1', 1, 'chat_openai', 'openai', 'gpt-4o-mini', 1000, 500, 1500, 0.0005, 0.0029, 1)
`).run();
const usageBlocked = ozzy.getUsageSummary(1);
assert.equal(usageBlocked.limit_blocked, true, 'Deve bloquear automaticamente ao atingir o limite configurado');

// 4. Validação das 10 capacidades do Ozzy Virtual Empresarial nas ferramentas determinísticas
const adminTools = buildOzzyOpenAITools({ mode: 'ADMIN', canSeeFinancials: true, canSeeCosts: true });
assert.equal(adminTools.length, 9, 'Admin deve ter todas as 9 ferramentas executivas');

const sellerTools = buildOzzyOpenAITools({ mode: 'ADMIN', canSeeFinancials: false, canSeeCosts: false });
assert.equal(sellerTools.length, 5, 'Vendedor sem permissão financeira não recebe ferramentas financeiras');

// Testa execução real de cada ferramenta no SQLite
const tTop = executeOzzyOpenAITool({ analytics: ozzy.analytics, userId: 1, toolName: 'consultar_produtos_mais_vendidos', args: { dias: 60, limite: 10 }, canSeeFinancials: true, canSeeCosts: true });
assert.equal(tTop.output.produtos_mais_vendidos[0].qty_sold, 5);
assert.equal(tTop.artifact.structuredData.type, 'composite', 'Deve retornar gráfico + tabela');

const tStock = executeOzzyOpenAITool({ analytics: ozzy.analytics, userId: 1, toolName: 'consultar_estoque_pecas', args: { busca: 'Pastilha', apenas_estoque_baixo: false, limite: 10 }, canSeeFinancials: false, canSeeCosts: false });
assert.equal(tStock.output.produtos.length, 1);
assert.equal(tStock.output.produtos[0].purchase_price, undefined, 'Não deve expor preço de custo para usuário sem permissão');

const tOverdue = executeOzzyOpenAITool({ analytics: ozzy.analytics, userId: 1, toolName: 'consultar_clientes_inadimplentes', args: { preparar_previa_cobranca: true }, canSeeFinancials: true, canSeeCosts: true });
assert.equal(tOverdue.output.overdue_customers_count, 1);
assert.equal(tOverdue.output.total_overdue_amount, 200);
assert.ok(tOverdue.artifact.actionProposal, 'Deve gerar prévia de cobrança sem alterar ou enviar sem autorização');

const tReport = executeOzzyOpenAITool({ analytics: ozzy.analytics, userId: 1, toolName: 'gerar_relatorio_financeiro_executivo', args: { incluir_grafico_mensal: true }, canSeeFinancials: true, canSeeCosts: true });
assert.equal(tReport.output.faturamento_mes.gross_revenue, 430);
assert.equal(tReport.artifact.structuredData.type, 'composite');

// Limpa variável de ambiente de teste
await ozzy.updateEngineConfig(1, { clear_api_key: true });
assert.equal(process.env.OPENAI_API_KEY, undefined);

console.log('✅ TODOS OS TESTES E2E DA INTEGRAÇÃO OPENAI RESPONSES API + OZZY VIRTUAL PASSARAM COM SUCESSO!');
