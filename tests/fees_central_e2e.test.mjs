// tests/fees_central_e2e.test.mjs
// Isolated E2E Audit Suite — Central Unificada de Taxas InfinitePay (Kombat Moto Peças)

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const ROOT = process.cwd();
const SRC_DB = path.join(ROOT, 'kombat_moto_backup.db');
const TEST_DB = path.join(ROOT, 'tests', 'tmp_fees_e2e.db');
const PORT = 3459;
const BASE = `http://127.0.0.1:${PORT}`;

if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB);
fs.copyFileSync(SRC_DB, TEST_DB);

const serverProc = spawn('node', ['dist-server.js'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), DB_PATH: TEST_DB, NODE_ENV: 'production' },
  stdio: ['ignore', 'pipe', 'pipe']
});

async function waitForServer() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${BASE}/api/public/fees/table`);
      if (r.ok) return;
    } catch {}
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('Server failed to start on port ' + PORT);
}

async function run() {
  await waitForServer();
  let passed = 0;
  const check = async (name, fn) => {
    await fn();
    passed++;
    console.log(`  ✅ [${passed}] ${name}`);
  };

  console.log('\n🧪 Running Central Unificada de Taxas InfinitePay E2E Audit...\n');

  await check('1. Public fee table exposes official InfinitePay rates (POS, InfiniteTap, Link)', async () => {
    const res = await fetch(`${BASE}/api/public/fees/table`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.operator_name, 'InfinitePay');
    assert.equal(data.pass_through_default, true);
    assert.equal(data.max_installments, 12);
    assert.ok(Array.isArray(data.rules) && data.rules.length === 3 * 5 * 13); // 3 channels * 5 brands * (1 debit + 12 credit)
  });

  await check('2. Pass-through formula exact cent check: R$ 100,00 @ 3,15% (1x Visa POS) -> R$ 103,26', async () => {
    const res = await fetch(`${BASE}/api/public/fees/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ net_amount: 100, channel: 'POS', brand: 'Visa', modality: 'CREDITO', installments: 1 })
    });
    const sim = await res.json();
    assert.equal(sim.available, true);
    assert.equal(sim.rate_percent, 3.15);
    assert.equal(sim.gross_total_cents, 10326);
    assert.ok(sim.estimated_store_net_cents >= 10000);
  });

  await check('3. Exact installment split: R$ 1.000,00 @ 8,28% (6x Visa POS) -> R$ 1.090,28 (4x 181,71 + 2x 181,72)', async () => {
    const res = await fetch(`${BASE}/api/public/fees/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ net_amount: 1000, channel: 'POS', brand: 'Visa', modality: 'CREDITO', installments: 6 })
    });
    const sim = await res.json();
    assert.equal(sim.available, true);
    assert.equal(sim.gross_total_cents, 109028);
    assert.equal(sim.fee_cents, 9028);
    assert.equal(sim.estimated_store_net_cents, 100000);
    const sumParts = sim.installment_parts.reduce((acc, p) => acc + p.count * p.value_cents, 0);
    assert.equal(sumParts, 109028);
    assert.equal(sim.installment_parts.length, 2);
  });

  await check('4. Debit rates: Visa/Master 1.37%, Elo 2.58%; Amex/Hipercard/Link Debit UNAVAILABLE (never 0%)', async () => {
    const rVisa = await (await fetch(`${BASE}/api/public/fees/simulate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ net_amount: 100, channel: 'POS', brand: 'Visa', modality: 'DEBITO', installments: 1 })
    })).json();
    assert.equal(rVisa.available, true);
    assert.equal(rVisa.rate_percent, 1.37);

    const rElo = await (await fetch(`${BASE}/api/public/fees/simulate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ net_amount: 100, channel: 'POS', brand: 'Elo', modality: 'DEBITO', installments: 1 })
    })).json();
    assert.equal(rElo.available, true);
    assert.equal(rElo.rate_percent, 2.58);

    for (const [ch, br] of [['POS', 'American Express'], ['POS', 'Hipercard'], ['LINK', 'Visa']]) {
      const r = await (await fetch(`${BASE}/api/public/fees/simulate`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ net_amount: 100, channel: ch, brand: br, modality: 'DEBITO', installments: 1 })
      })).json();
      assert.equal(r.available, false, `${ch} ${br} DEBITO must be unavailable`);
    }
  });

  await check('5. Link de Pagamento 12x rate (16,66%) and Elo POS 12x rate (13,41%)', async () => {
    const rLink = await (await fetch(`${BASE}/api/public/fees/simulate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ net_amount: 500, channel: 'LINK', brand: 'Visa', modality: 'CREDITO', installments: 12 })
    })).json();
    assert.equal(rLink.available, true);
    assert.equal(rLink.rate_percent, 16.66);
    assert.ok(rLink.estimated_store_net_cents >= 50000);

    const rElo = await (await fetch(`${BASE}/api/public/fees/simulate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ net_amount: 500, channel: 'POS', brand: 'Elo', modality: 'CREDITO', installments: 12 })
    })).json();
    assert.equal(rElo.available, true);
    assert.equal(rElo.rate_percent, 13.41);
    assert.ok(rElo.estimated_store_net_cents >= 50000);
  });

  await check('6. Catalog Checkout via Card revalidates fee server-side & updates WhatsApp message', async () => {
    const prodRes = await (await fetch(`${BASE}/api/public/catalog/products?pageSize=5`)).json();
    const prod = prodRes.items.find(p => p.available && p.price >= 30 && !p.has_variants) || prodRes.items[0];
    assert.ok(prod, 'Need an available product');

    const orderRes = await fetch(`${BASE}/api/public/catalog/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer_name: 'Cliente Teste Cartao',
        customer_phone: '43999998888',
        delivery_method: 'RETIRADA',
        payment_method: 'Cartão de Crédito',
        card_channel: 'POS',
        card_brand: 'Visa',
        installments: 3,
        items: [{ product_id: prod.id, quantity: 1 }]
      })
    });
    assert.equal(orderRes.status, 200);
    const order = await orderRes.json();
    assert.ok(order.card_surcharge > 0, 'Card surcharge must be > 0');
    assert.ok(order.total > order.subtotal, 'Total must include card surcharge');
    assert.ok(order.whatsapp_message.includes('InfinitePay'));
    assert.ok(order.whatsapp_message.includes('Visa'));
    assert.ok(!order.whatsapp_message.toLowerCase().includes('sem juros'));
  });

  await check('7. Catalog Checkout blocks unavailable card modality (Amex Debit)', async () => {
    const prodRes = await (await fetch(`${BASE}/api/public/catalog/products?pageSize=5`)).json();
    const prod = prodRes.items.find(p => p.available && !p.has_variants) || prodRes.items[0];
    const orderRes = await fetch(`${BASE}/api/public/catalog/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer_name: 'Cliente Teste Bloqueio',
        customer_phone: '43999998888',
        delivery_method: 'RETIRADA',
        payment_method: 'Cartão de Débito',
        card_channel: 'POS',
        card_brand: 'American Express',
        installments: 1,
        items: [{ product_id: prod.id, quantity: 1 }]
      })
    });
    assert.equal(orderRes.status, 400);
  });

  console.log(`\n🎉 ALL ${passed}/${passed} CENTRAL DE TAXAS E2E CHECKS PASSED!\n`);
}

run()
  .catch(err => {
    console.error('❌ E2E FAILED:', err);
    process.exitCode = 1;
  })
  .finally(() => {
    serverProc.kill();
    setTimeout(() => {
      try { if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB); } catch {}
    }, 500);
  });
