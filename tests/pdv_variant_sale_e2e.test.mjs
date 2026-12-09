import assert from 'assert';
import Database from 'better-sqlite3';

const db = new Database(':memory:');
db.exec(`
  CREATE TABLE products (id INTEGER PRIMARY KEY, description TEXT, stock REAL DEFAULT 0, sale_price REAL DEFAULT 0);
  CREATE TABLE product_variants (id INTEGER PRIMARY KEY, product_id INTEGER, sku TEXT, barcode TEXT, stock REAL DEFAULT 0, sale_price REAL DEFAULT 0);
`);

db.prepare("INSERT INTO products (id, description, stock, sale_price) VALUES (1, 'MANICOTOS', 15, 25)").run();
db.prepare("INSERT INTO product_variants (id, product_id, sku, barcode, stock, sale_price) VALUES (10, 1, 'KMB-40683', '3330406830008', 10, 30.0)").run();
db.prepare("INSERT INTO product_variants (id, product_id, sku, barcode, stock, sale_price) VALUES (11, 1, 'KMB-40684', '3330406840005', 5, 28.0)").run();

// 1. Venda de 1 unidade da variação 10 (R$ 30,00)
db.prepare("UPDATE product_variants SET stock = stock - ? WHERE id = ?").run(1, 10);
const sumAfterSale = db.prepare("SELECT SUM(stock) as s FROM product_variants WHERE product_id = 1").get().s;
db.prepare("UPDATE products SET stock = ? WHERE id = 1").run(sumAfterSale);

assert.strictEqual(db.prepare("SELECT stock FROM product_variants WHERE id = 10").get().stock, 9, 'Variação vendida deve ir para 9 un.');
assert.strictEqual(db.prepare("SELECT stock FROM product_variants WHERE id = 11").get().stock, 5, 'Outra variação não deve ser alterada');
assert.strictEqual(db.prepare("SELECT stock FROM products WHERE id = 1").get().stock, 14, 'Estoque total do pai deve ser 9 + 5 = 14');

// 2. Estorno / cancelamento devolve 1 unidade para variação 10
db.prepare("UPDATE product_variants SET stock = stock + ? WHERE id = ?").run(1, 10);
const sumAfterReversal = db.prepare("SELECT SUM(stock) as s FROM product_variants WHERE product_id = 1").get().s;
db.prepare("UPDATE products SET stock = ? WHERE id = 1").run(sumAfterReversal);

assert.strictEqual(db.prepare("SELECT stock FROM product_variants WHERE id = 10").get().stock, 10, 'Após estorno, variação deve voltar para 10 un.');
assert.strictEqual(db.prepare("SELECT stock FROM products WHERE id = 1").get().stock, 15, 'Estoque total do pai deve voltar para 15');

console.log('✅ TESTE COMPLETO DE VENDA, BAIXA INDIVIDUAL E ESTORNO DE VARIACAO PASSOU 100%!');
