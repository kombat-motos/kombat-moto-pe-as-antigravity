// tests/services_center_e2e.test.mjs
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { runServicesMigration } from '../server/modules/services/services.migration.ts';
import { ServicesService } from '../server/modules/services/services.service.ts';
import { calculateServiceEconomics, distributeMechanicPayout } from '../server/modules/services/services.types.ts';

const db = new Database(':memory:');

// Bootstrap minimal core schema matching server.ts
db.exec(`
  CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT);
  CREATE TABLE mechanics (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, name TEXT, commission_rate REAL DEFAULT 50, active INTEGER DEFAULT 1);
  CREATE TABLE registered_services (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, name TEXT, description TEXT, base_price REAL DEFAULT 0, category TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE fixed_services (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, name TEXT, price REAL DEFAULT 0, payout REAL DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE sales (id TEXT PRIMARY KEY, user_id INTEGER, is_os INTEGER DEFAULT 0, date TEXT, labor_value REAL DEFAULT 0, commission REAL DEFAULT 0, mechanic_id INTEGER, items TEXT, status TEXT, payment_status TEXT);
`);

db.prepare("INSERT INTO users (id, username) VALUES (1, 'admin')").run();
db.prepare("INSERT INTO mechanics (id, user_id, name) VALUES (10, 1, 'Carlos Mecânico')").run();
db.prepare("INSERT INTO mechanics (id, user_id, name) VALUES (11, 1, 'João Mecânico')").run();

// Seed legacy data to test non-destructive migration + manual conference
db.prepare("INSERT INTO registered_services (user_id, name, base_price, category) VALUES (1, 'REM PNEU', 25, 'Pneus e câmaras')").run();
db.prepare("INSERT INTO fixed_services (user_id, name, price, payout) VALUES (1, 'REM PNEU', 25, 10)").run(); // exact match -> auto migrate
db.prepare("INSERT INTO fixed_services (user_id, name, price, payout) VALUES (1, 'LIMPESA BICO INJETOR', 80, 30)").run(); // unmatched -> manual conference

const migReport = runServicesMigration(db);
assert.equal(migReport.categoriesSeeded, 23, 'Deve semear exatamente as 23 categorias profissionais');
assert.equal(migReport.exactRepassesLinked, 1, 'Deve migrar automaticamente apenas correspondência exata');
assert.equal(migReport.pendingManualConference, 1, 'Deve manter repasses sem correspondência exata para conferência manual');

const svc = new ServicesService(db);

// 1. Cadastro de serviço simples (padrão 50% percentual)
const sSimple = svc.createService(1, {
  name: 'Troca de óleo do motor CG 160',
  category: 'Lubrificação',
  base_price: 40,
  consumables_cost: 5
});
assert.equal(sSimple.payout_mode, 'PERCENTUAL');
assert.equal(sSimple.payout_percent, 50);
assert.equal(sSimple.economics.mechanic_payout, 20);
assert.equal(sSimple.economics.company_revenue_after_payout, 20);
assert.equal(sSimple.economics.contribution_margin_brl, 15);

// 2. Cadastro com variações
const sCarb = svc.createService(1, {
  name: 'Limpeza de Carburador',
  category: 'Carburador',
  base_price: 60,
  payout_mode: 'PERCENTUAL',
  payout_percent: 50,
  variants: [
    { brand: 'Honda', model: 'Biz 100/125', sale_price: 60, payout_mode: 'FIXO', payout_fixed: 25, estimated_minutes: 40 },
    { brand: 'Honda', model: 'Titan 125/150', sale_price: 65, payout_mode: 'PERCENTUAL', payout_percent: 50, estimated_minutes: 45 },
    { brand: 'Honda', model: 'Twister 250', sale_price: 110, payout_mode: 'FIXO', payout_fixed: 45, estimated_minutes: 60 }
  ]
});
assert.equal(sCarb.variants.length, 3);
assert.equal(sCarb.variants[0].model, 'Biz 100/125');

// 3 & 4. Repasse fixo nunca soma % adicional
const sFixed = svc.createService(1, {
  name: 'Troca caixa de direção Titan 150',
  category: 'Caixa de direção',
  base_price: 80,
  payout_mode: 'FIXO',
  payout_fixed: 30,
  payout_percent: 50
});
assert.equal(sFixed.economics.mechanic_payout, 30, 'Repasse fixo não pode somar percentual adicional');
assert.equal(sFixed.economics.company_revenue_after_payout, 50);

// 5. Repasse personalizado por mecânico
const sCustom = svc.createService(1, {
  name: 'Troca Kit Relação Bros 160',
  category: 'Kit relação',
  base_price: 70,
  payout_mode: 'PERSONALIZADO',
  mechanic_rules: [
    { mechanic_id: 10, payout_mode: 'FIXO', payout_fixed: 35, payout_percent: 0 },
    { mechanic_id: 11, payout_mode: 'PERCENTUAL', payout_percent: 40, payout_fixed: 0 }
  ]
});
assert.equal(sCustom.mechanic_rules.length, 2);
const econMech10 = calculateServiceEconomics({
  base_price: 70,
  payout_mode: 'PERSONALIZADO',
  mechanic_rule: sCustom.mechanic_rules[0]
});
assert.equal(econMech10.mechanic_payout, 35);

// 6. Serviço sem repasse
const sNoPayout = svc.createService(1, {
  name: 'Diagnóstico Scanner Eletrônico',
  category: 'Diagnóstico',
  base_price: 50,
  payout_mode: 'SEM_REPASSE'
});
assert.equal(sNoPayout.economics.mechanic_payout, 0);
assert.equal(sNoPayout.economics.company_revenue_after_payout, 50);

// 7. Descontos
const econDiscountAffects = calculateServiceEconomics({
  base_price: 100,
  discount_value: 20,
  payout_mode: 'PERCENTUAL',
  payout_percent: 50,
  discount_affects_payout: 1
});
assert.equal(econDiscountAffects.final_price, 80);
assert.equal(econDiscountAffects.mechanic_payout, 40);

// 8. Reajuste em lote (preserva repasse fixo sem autorização + registra histórico)
const preview = svc.previewBatchAdjust(1, {
  scope: 'all',
  price_action: 'increase_pct',
  price_value: 10,
  rounding: 'nearest_1',
  authorize_fixed_payout_change: false
});
const fixedPreview = preview.find(p => p.id === sFixed.id);
assert.equal(fixedPreview.new_price, 88);
assert.equal(fixedPreview.new_payout, 30, 'Reajuste sem autorização não deve alterar repasse fixo');
const batchRes = svc.applyBatchAdjust(1, {
  scope: 'all',
  price_action: 'increase_pct',
  price_value: 10,
  rounding: 'nearest_1',
  authorize_fixed_payout_change: false,
  reason: 'Reajuste teste E2E'
}, 'admin');
assert.ok(batchRes.updatedCount >= 4);
const hist = svc.getPriceHistory(1, sFixed.id);
assert.ok(hist.length >= 2, 'Deve registrar histórico de preço');

// 9. Distribuição entre múltiplos mecânicos sem duplicar total
const split = distributeMechanicPayout(100, [
  { mechanic_id: 10, mechanic_name: 'Carlos', share_percent: 60 },
  { mechanic_id: 11, mechanic_name: 'João', share_percent: 40 }
]);
assert.equal(split[0].payout_amount + split[1].payout_amount, 100);
assert.equal(split[0].payout_amount, 60);
assert.equal(split[1].payout_amount, 40);

// 10. Pesquisa inteligente por abreviações e palavras fora de ordem
const q1 = svc.listServices(1, { search: 'LIMP CARB BIZ' });
assert.ok(q1.some(s => s.id === sCarb.id), 'Busca LIMP CARB BIZ deve encontrar Limpeza de Carburador');
const q2 = svc.listServices(1, { search: 'TRO CX DIR TITAN' });
assert.ok(q2.some(s => s.id === sFixed.id), 'Busca TRO CX DIR TITAN deve encontrar Troca caixa de direção Titan 150');
const q3 = svc.listServices(1, { search: 'REM PNEU' });
assert.ok(q3.length >= 1, 'Busca REM PNEU deve encontrar Remendo Pneu');
const q4 = svc.listServices(1, { search: 'TRO OLEO 160' });
assert.ok(q4.some(s => s.id === sSimple.id), 'Busca TRO OLEO 160 deve encontrar Troca de óleo CG 160');
const q5 = svc.listServices(1, { search: 'KIT REL BROS' });
assert.ok(q5.some(s => s.id === sCustom.id), 'Busca KIT REL BROS deve encontrar Kit Relação Bros 160');

// 11. Integração com OS (snapshot imutável + proteção contra exclusão definitiva)
const today = new Date().toISOString().slice(0, 10);
db.prepare("INSERT INTO sales (id, user_id, is_os, date, status, payment_status) VALUES ('OS-100', 1, 1, ?, 'Pronto', 'Pago')").run(today);
const execs = svc.recordOSExecutions(1, 'OS-100', [
  {
    service_id: sCarb.id,
    variant_id: sCarb.variants[0].id,
    service_name: 'Limpeza de Carburador',
    variant_label: 'Honda Biz 100/125',
    unit_price: 60,
    payout_mode: 'FIXO',
    payout_fixed: 25,
    mechanics: [
      { mechanic_id: 10, mechanic_name: 'Carlos', share_percent: 50 },
      { mechanic_id: 11, mechanic_name: 'João', share_percent: 50 }
    ]
  }
]);
assert.equal(execs[0].mechanic_payout, 25);
assert.equal(execs[0].split[0].payout_amount, 12.5);
assert.equal(execs[0].split[1].payout_amount, 12.5);

// 14. Bloqueio de exclusão definitiva de serviço com histórico em OS
const delBlocked = svc.deleteService(1, sCarb.id);
assert.equal(delBlocked.deleted, false, 'Serviço com histórico em OS não pode ser excluído definitivamente');

// 12 & 13. Integração financeira, comissões, pagamentos e estornos
const commBefore = svc.getCommissionsSummary(1, { startDate: today, endDate: today });
const carlosBefore = commBefore.mechanics.find(m => m.mechanic_id === 10);
assert.equal(carlosBefore.pending_amount, 12.5);

svc.recordCommissionPayment(1, { mechanic_id: 10, amount: 12.5, type: 'PAGAMENTO', notes: 'Pix' }, 'admin');
const commAfterPay = svc.getCommissionsSummary(1, { startDate: today, endDate: today });
assert.equal(commAfterPay.mechanics.find(m => m.mechanic_id === 10).pending_amount, 0);

// Cancelamento de OS zera comissão daquela OS
svc.cancelOSExecutions(1, 'OS-100');
const kpisAfterCancel = svc.getKPIs(1, { startDate: today, endDate: today });
assert.equal(kpisAfterCancel.executed_in_period, 0);

// 15. Importação com detecção de duplicidade
const impPreview = svc.previewImport(1, [
  { 'Nome do serviço': 'Limpeza de Carburador', 'Categoria': 'Carburador', 'Preço de venda': 75 },
  { 'Nome do serviço': 'Troca de Lona de Freio', 'Categoria': 'Freios', 'Preço de venda': 35, 'Tipo de repasse': 'PERCENTUAL', 'Valor ou percentual de repasse': 50 }
]);
assert.equal(impPreview[0].is_duplicate, true);
assert.equal(impPreview[1].is_duplicate, false);
const impApply = svc.applyImport(1, [
  { 'Nome do serviço': 'Limpeza de Carburador', 'Categoria': 'Carburador', 'Preço de venda': 75 },
  { 'Nome do serviço': 'Troca de Lona de Freio', 'Categoria': 'Freios', 'Preço de venda': 35 }
], 'skip', 'admin');
assert.equal(impApply.created, 1);
assert.equal(impApply.skipped, 1);

// 16. Permissões (includeFinancials = false oculta margens e repasses para perfis restritos)
const restrictedList = svc.listServices(1, { includeFinancials: false });
assert.equal(restrictedList[0].economics.contribution_margin_brl, 0);
assert.equal(restrictedList[0].payout_percent, 0);

console.log('✅ TODOS OS 16 TESTES E2E DA CENTRAL DE SERVIÇOS PASSARAM COM SUCESSO!');
