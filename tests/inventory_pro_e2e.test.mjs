import assert from 'assert';
import Database from 'better-sqlite3';
import { InventoryProService } from '../server/modules/inventory-pro/inventory-pro.service.js';

const db = new Database(':memory:');
db.exec(`
  CREATE TABLE products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    description TEXT,
    sku TEXT,
    barcode TEXT,
    alt_code TEXT,
    brand TEXT,
    category TEXT,
    application TEXT,
    location TEXT,
    stock REAL DEFAULT 0,
    purchase_price REAL DEFAULT 0,
    sale_price REAL DEFAULT 0,
    image_url TEXT
  );
  CREATE TABLE product_variants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL,
    sku TEXT,
    barcode TEXT,
    stock REAL DEFAULT 0,
    purchase_price REAL DEFAULT 0,
    location TEXT
  );
  CREATE TABLE sales (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    date TEXT,
    status TEXT
  );
  CREATE TABLE sale_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sale_id INTEGER NOT NULL,
    product_id INTEGER NOT NULL,
    quantity REAL
  );
`);

const service = new InventoryProService(db);
const userId = 1;
const admin = { id: 1, name: 'Admin Kombat', role: 'admin', isAdmin: true };
const estoquista = { id: 2, name: 'João Estoquista', role: 'estoquista', isAdmin: false };

// Seed produtos
const p1 = db.prepare(`
  INSERT INTO products (user_id, description, sku, barcode, alt_code, brand, category, location, stock, purchase_price, sale_price)
  VALUES (1, 'Pastilha Freio Dianteira CG 160', 'PF-160', '7891234567895', 'N-912', 'COBREQ', 'Freios', 'PRAT-A1', 12, 20.0, 45.0)
`).run().lastInsertRowid;

const p2 = db.prepare(`
  INSERT INTO products (user_id, description, sku, barcode, brand, category, location, stock, purchase_price, sale_price)
  VALUES (1, 'Capacete Pro Tork Sport', 'CAP-01', '', 'PRO TORK', 'Capacetes', 'PRAT-B2', 10, 80.0, 160.0)
`).run().lastInsertRowid;

const v1 = db.prepare(`
  INSERT INTO product_variants (product_id, sku, barcode, stock, purchase_price, location)
  VALUES (?, 'CAP-01-PRETO-58', '7899999999991', 5, 80.0, 'PRAT-B2')
`).run(p2).lastInsertRowid;

const p3Pending = db.prepare(`
  INSERT INTO products (user_id, description, sku, barcode, brand, category, location, stock, purchase_price, sale_price)
  VALUES (1, 'Vela Ignição NGK CPR8EA', 'VEL-01', '7890000000011', 'NGK', 'Motor', 'PRAT-C1', 30, 12.0, 28.0)
`).run().lastInsertRowid;

// 1. Busca por iniciais e sem código de barras
const byInitials = service.searchProducts(userId, 'pfd');
assert.ok(byInitials.some(p => Number(p.id) === Number(p1)), 'Busca por iniciais deve localizar Pastilha Freio Dianteira');
const withoutBarcode = service.getProductsWithoutBarcode(userId);
assert.strictEqual(withoutBarcode.length, 1, 'Deve listar exatamente 1 produto sem código de barras');

// 2. Criar sessão e contar com divergência (12 -> 8 = -4 un, -R$ 80,00)
const session = service.createSession(userId, estoquista, { scope_type: 'completo', count_mode: 'manual' });
const c1 = service.recordCount(userId, estoquista, {
  session_id: session.id,
  operation_id: 'OP-TEST-1',
  product_id: Number(p1),
  counted_qty: 8,
  location_found: 'PRAT-A1'
});
assert.strictEqual(c1.record.divergence_qty, -4);
assert.strictEqual(c1.record.divergence_value, -80);
assert.strictEqual(db.prepare('SELECT stock FROM products WHERE id = ?').get(p1).stock, 12, 'Não deve dar baixa automática durante a sessão');

// 3. Idempotência (mesmo operation_id não duplica)
const c1Dup = service.recordCount(userId, estoquista, {
  session_id: session.id,
  operation_id: 'OP-TEST-1',
  product_id: Number(p1),
  counted_qty: 8
});
assert.strictEqual(c1Dup.deduplicated, true, 'Operação repetida deve ser deduplicada');

// 4. Contagem em variação específica (5 -> 0 contagem zerada) sem mexer no saldo principal de p2
service.recordCount(userId, estoquista, {
  session_id: session.id,
  operation_id: 'OP-TEST-VAR',
  product_id: Number(p2),
  variant_id: Number(v1),
  counted_qty: 0
});

// 5. Permissão: Estoquista NÃO pode aprovar sessão nem fazer ajuste direto
let blockedEstoquista = false;
try {
  service.approveSession(userId, estoquista, session.id);
} catch (e) {
  blockedEstoquista = String(e.message).includes('administradores');
}
assert.strictEqual(blockedEstoquista, true, 'Estoquista não pode aprovar sessão');

// 6. Simular venda simultânea de 2 unidades de p1 durante o inventário (12 -> 10)
db.prepare('UPDATE products SET stock = 10 WHERE id = ?').run(p1);

// Aprovação sem reconcile_movements deve detectar conflito!
const conflictRes = service.approveSession(userId, admin, session.id, { reconcile_movements: false });
assert.strictEqual(conflictRes.approved, false);
assert.strictEqual(conflictRes.conflicts.length, 1, 'Deve detectar conflito de venda simultânea');

// Aprovação COM reconcile_movements reconcilia: contado (8) + delta (-2) = 6
const okRes = service.approveSession(userId, admin, session.id, { reconcile_movements: true });
assert.strictEqual(okRes.approved, true);
assert.strictEqual(db.prepare('SELECT stock FROM products WHERE id = ?').get(p1).stock, 6, 'Deve reconciliar venda simultânea (8 - 2 = 6)');
assert.strictEqual(db.prepare('SELECT stock FROM product_variants WHERE id = ?').get(v1).stock, 0, 'Variação deve ser ajustada para 0');
assert.strictEqual(db.prepare('SELECT stock FROM products WHERE id = ?').get(p2).stock, 10, 'Saldo do produto principal p2 não deve ser corrompido pela variação');
assert.strictEqual(db.prepare('SELECT stock FROM products WHERE id = ?').get(p3Pending).stock, 30, 'Produto pendente NÃO conferido nunca deve ser zerado');

// 7. Histórico imutável e dashboard
const history = service.getAuditHistory(userId);
assert.ok(history.length >= 2, 'Deve registrar trilha imutável de auditoria');
const dash = service.getDashboard(userId, session.id);
assert.strictEqual(dash.total_registered, 3);
assert.strictEqual(dash.without_barcode_count, 1);

console.log('✅ TODOS OS TESTES E2E DO KOMBAT INVENTÁRIO PRO PASSARAM COM SUCESSO!');
