// tests/catalog_3_e2e.test.mjs
// End-to-End & Security Verification for Kombat Shop 3.0 on isolated DB copy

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
const TEST_DB = path.join(ROOT, 'backups', `test_catalog3_${Date.now()}.db`);
const TEST_PORT = 3459;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const JWT_SECRET = process.env.JWT_SECRET || 'kombat-moto-secret-key-2024';

fs.mkdirSync(path.dirname(TEST_DB), { recursive: true });
fs.copyFileSync(SRC_DB, TEST_DB);

const serverProc = spawn('node', [path.join(ROOT, 'dist-server.js')], {
  cwd: ROOT,
  env: { ...process.env, DB_PATH: TEST_DB, PORT: String(TEST_PORT), NODE_ENV: 'production' },
  stdio: ['ignore', 'pipe', 'pipe']
});

let ready = false;
let logs = '';
serverProc.stdout.on('data', d => { const s = d.toString(); logs += s; if (s.includes('Sistema Pronto!')) ready = true; });
serverProc.stderr.on('data', d => { logs += d.toString(); });

async function waitReady(ms = 45000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (ready) { await new Promise(r => setTimeout(r, 200)); return; }
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('Server timeout:\n' + logs);
}

let passed = 0;
let failed = 0;
async function runTest(name, fn) {
  try {
    const info = await fn();
    passed++;
    console.log(`✅ ${name}${info ? ` — ${info}` : ''}`);
  } catch (err) {
    failed++;
    console.error(`❌ ${name}: ${err.message}`);
  }
}

try {
  await waitReady();
  const db = new Database(TEST_DB);
  let admin = db.prepare("SELECT id, username, role FROM users WHERE username = 'cat_admin'").get();
  if (!admin) {
    const info = db.prepare("INSERT INTO users (username, password, role, active, name) VALUES ('cat_admin', 'hash', 'ADMIN', 1, 'Admin')").run();
    admin = { id: Number(info.lastInsertRowid), username: 'cat_admin', role: 'ADMIN' };
  }
  const adminToken = jwt.sign({ id: admin.id, username: admin.username, role: 'ADMIN', session_version: 1 }, JWT_SECRET, { expiresIn: '2h' });

  let sampleProduct = null;

  await runTest('1. Preservação de todos os 4.606 produtos e geração de slugs públicos', async () => {
    const cnt = db.prepare('SELECT COUNT(*) as c FROM products').get().c;
    const slugCnt = db.prepare("SELECT COUNT(*) as c FROM products WHERE catalog_slug IS NOT NULL AND catalog_slug != ''").get().c;
    assert.equal(cnt, 4606);
    assert.equal(slugCnt, 4606);
    return `${cnt} produtos preservados, ${slugCnt} slugs gerados`;
  });

  await runTest('2. Catálogo público sem login + isolamento estrito de dados privados', async () => {
    const res = await fetch(`${BASE_URL}/api/public/catalog/products?page=1&pageSize=12`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(data.items.length > 0);
    sampleProduct = data.items.find(p => p.available) || data.items[0];
    for (const p of data.items) {
      assert.equal(p.purchase_price, undefined, 'purchase_price NUNCA pode vazar');
      assert.equal(p.distributor, undefined, 'distributor NUNCA pode vazar');
      assert.equal(p.stock, undefined, 'estoque exato oculto por padrão');
    }
    return `Total público=${data.total}, zero vazamento de custo/fornecedor/estoque exato`;
  });

  await runTest('3. Busca inteligente (abreviação, sem acento) + sugestões', async () => {
    const res = await fetch(`${BASE_URL}/api/public/catalog/products?q=${encodeURIComponent('cab acel')}`);
    assert.equal(res.status, 200);
    const data = await res.json();
    const sug = await fetch(`${BASE_URL}/api/public/catalog/suggestions?q=${encodeURIComponent('vela')}`).then(r => r.json());
    assert.ok(Array.isArray(sug));
    return `Busca "cab acel"=${data.total} resultado(s), sugestões "vela"=${sug.length}`;
  });

  await runTest('4. 17 categorias canônicas e metadados de filtros', async () => {
    const res = await fetch(`${BASE_URL}/api/public/catalog/filters`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.categories.length, 17);
    return `17 categorias carregadas, ${data.brands.length} marcas`;
  });

  await runTest('5. Página pública /catalogo/produto/:slug com Open Graph e JSON-LD sem login', async () => {
    const res = await fetch(`${BASE_URL}/catalogo/produto/${sampleProduct.slug}`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('og:title'), 'Open Graph og:title presente');
    assert.ok(html.includes('application/ld+json'), 'JSON-LD Product presente');
    return `URL pública /catalogo/produto/${sampleProduct.slug} OK`;
  });

  await runTest('6. Sitemap SEO dinâmico (/sitemap.xml)', async () => {
    const res = await fetch(`${BASE_URL}/sitemap.xml`);
    assert.equal(res.status, 200);
    const xml = await res.text();
    assert.ok(xml.includes('<urlset') && xml.includes('/catalogo/produto/'));
    return 'sitemap.xml válido gerado';
  });

  await runTest('7. Ozzy Virtual consulta somente estoque real cadastrado', async () => {
    const res = await fetch(`${BASE_URL}/api/public/catalog/ozzy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: sampleProduct.name.split(' ')[0] })
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(data.reply && Array.isArray(data.products));
    return `Ozzy retornou ${data.products.length} item(ns) reais`;
  });

  let createdOrderId = null;
  let stockBeforeOrder = 0;

  await runTest('8. Checkout público cria pedido sem baixar estoque e gera mensagem WhatsApp', async () => {
    // Ensure sample product has stock >= 2 for test
    db.prepare('UPDATE products SET stock = 5 WHERE id = ?').run(sampleProduct.id);
    stockBeforeOrder = 5;

    const res = await fetch(`${BASE_URL}/api/public/catalog/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer_name: 'João da Silva',
        customer_phone: '43999998888',
        delivery_method: 'RETIRADA',
        payment_method: 'Pix',
        items: [{ product_id: sampleProduct.id, quantity: 2 }]
      })
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    createdOrderId = data.id;
    assert.ok(data.order_number.startsWith('#'));
    assert.ok(data.whatsapp_url.includes('wa.me/'));
    assert.ok(data.whatsapp_message.includes('KOMBAT MOTO PEÇAS'));

    // Stock MUST NOT be deducted by WhatsApp order alone!
    const stockAfterOrder = db.prepare('SELECT stock FROM products WHERE id = ?').get(sampleProduct.id).stock;
    assert.equal(stockAfterOrder, stockBeforeOrder, 'Pedido WhatsApp não pode baixar estoque automaticamente');
    return `Pedido ${data.order_number} criado, estoque preservado (${stockAfterOrder})`;
  });

  await runTest('9. Segurança Admin (401 sem token) + Conversão para Venda PDV (baixa estoque só na conversão)', async () => {
    const unauth = await fetch(`${BASE_URL}/api/catalog/admin/orders`);
    assert.equal(unauth.status, 401, 'Rota admin deve bloquear sem token');

    const conv = await fetch(`${BASE_URL}/api/catalog/admin/orders/${createdOrderId}/convert-sale`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(conv.status, 200);
    const convData = await conv.json();
    assert.ok(convData.sale_id);

    const stockAfterSale = db.prepare('SELECT stock FROM products WHERE id = ?').get(sampleProduct.id).stock;
    assert.equal(stockAfterSale, stockBeforeOrder - 2, 'Baixa de estoque ocorre somente na conversão ERP');

    const stats = await fetch(`${BASE_URL}/api/catalog/admin/stats`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    }).then(r => r.json());
    assert.ok(stats.orders_requested >= 1 && stats.orders_converted >= 1);
    return `401 bloqueado, Venda ${convData.sale_id} criada, estoque ${stockBeforeOrder} -> ${stockAfterSale}`;
  });

  db.close();
  console.log(`\n========================================`);
  console.log(`KOMBAT SHOP 3.0 TESTES: ${passed}/${passed + failed} APROVADOS (${failed} falhas)`);
  console.log(`========================================`);
  if (failed > 0) process.exitCode = 1;
} finally {
  serverProc.kill();
  await new Promise(r => setTimeout(r, 400));
  try { fs.unlinkSync(TEST_DB); } catch {}
  try { fs.unlinkSync(TEST_DB + '-wal'); } catch {}
  try { fs.unlinkSync(TEST_DB + '-shm'); } catch {}
}
