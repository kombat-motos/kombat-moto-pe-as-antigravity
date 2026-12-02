import assert from 'assert';
import Database from 'better-sqlite3';
import { SmartCadastroService } from '../server/modules/smart-cadastro/smart-cadastro.service.js';
import { parseNfeXml, sanitizeGtin } from '../server/modules/smart-cadastro/smart-cadastro.xml.js';
import { validateGtinCheckDigit, parseLabelOcrText } from '../src/utils/smartCadastroEngine.ts';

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
    unit TEXT,
    distributor TEXT,
    purchase_price REAL DEFAULT 0,
    sale_price REAL DEFAULT 0,
    stock REAL DEFAULT 0,
    ncm TEXT,
    cest TEXT
  );
  CREATE TABLE ozzy_config (
    user_id INTEGER PRIMARY KEY,
    model TEXT,
    usd_to_brl REAL,
    monthly_limit_brl REAL,
    daily_limit_usd REAL,
    max_daily_requests INTEGER
  );
  CREATE TABLE ozzy_usage_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    model TEXT,
    input_tokens INTEGER,
    output_tokens INTEGER,
    total_tokens INTEGER,
    estimated_cost_usd REAL,
    estimated_cost_brl REAL,
    status TEXT,
    endpoint TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

const service = new SmartCadastroService(db);
const userId = 1;

// Seed produto existente
db.prepare(`
  INSERT INTO products (user_id, description, sku, barcode, alt_code, brand, category, unit, purchase_price, sale_price, stock, ncm)
  VALUES (?, 'Pastilha de Freio Dianteira CG 160', 'PAS-160', '7891234567895', 'N-912', 'COBREQ', 'Freios', 'Jogo', 18.5, 38.0, 12, '87141000')
`).run(userId);

// 1. Validação GS1 (EAN-13 / EAN-8)
assert.strictEqual(validateGtinCheckDigit('7891234567895'), true, 'EAN-13 válido deve passar');
assert.strictEqual(validateGtinCheckDigit('7891234567890'), false, 'EAN-13 inválido deve falhar');
assert.strictEqual(sanitizeGtin('SEM GTIN'), '', 'SEM GTIN deve retornar vazio');
assert.strictEqual(sanitizeGtin('00789123456789'), '00789123456789', 'Deve preservar zeros à esquerda');

// 2. Nível 2 OCR gratuito (etiqueta real de fabricante, 0 tokens OpenAI)
const ocrSample = `
PASTILHA DE FREIO DIANTEIRA CG 160 TITAN
MARCA: COBREQ
REF.: N-912
EAN: 7891234567895
APLICAÇÃO: HONDA CG 160 / FAN 160
COR: PRETO
NCM: 8714.10.00
QTD: 2
`;
const parsedOcr = parseLabelOcrText(ocrSample);
assert.strictEqual(parsedOcr.fields.brand, 'COBREQ');
assert.strictEqual(parsedOcr.fields.alt_code, 'N-912');
assert.strictEqual(parsedOcr.fields.barcode, '7891234567895');
assert.strictEqual(parsedOcr.fields.ncm, '87141000');
assert.strictEqual(parsedOcr.fields.color, 'PRETO');
assert.strictEqual(parsedOcr.provenance.barcode.confidence, 'green');

// 3. Consulta interna + prevenção de duplicados
const lookup = service.lookupBarcode(userId, '7891234567895');
assert.strictEqual(lookup.found, true, 'Deve encontrar EAN no banco interno antes da IA');

const dups = service.checkDuplicates(userId, {
  barcode: '7891234567895',
  alt_code: 'N-912',
  brand: 'COBREQ',
  description: 'Pastilha de Freio Dianteira CG 160'
});
assert.ok(dups.length >= 1 && dups[0].score >= 100, 'Deve detectar duplicidade com score alto');

// 4. Parser e Importação de XML da NF-e (preservando zeros à esquerda, SEM GTIN e bloqueio de duplicidade)
const sampleXml = `
<nfeProc>
  <NFe>
    <infNFe Id="NFe35261212345678000199550010000012341000012345">
      <ide><nNF>1234</nNF><serie>1</serie><dhEmi>2026-12-02T10:00:00-03:00</dhEmi></ide>
      <emit><CNPJ>12345678000199</CNPJ><xNome>DISTRIBUIDORA KOMBAT TESTE LTDA</xNome></emit>
      <det nItem="1">
        <prod>
          <cProd>0004512</cProd>
          <cEAN>SEM GTIN</cEAN>
          <xProd>OLEO MOTOR 10W30 SEMISSINTETICO 1L</xProd>
          <NCM>27101932</NCM>
          <CEST>0600500</CEST>
          <CFOP>5405</CFOP>
          <uCom>UN</uCom>
          <qCom>10.0000</qCom>
          <vUnCom>24.50</vUnCom>
          <vProd>245.00</vProd>
          <cEANTrib>SEM GTIN</cEANTrib>
        </prod>
      </det>
      <total><ICMSTot><vNF>245.00</vNF></ICMSTot></total>
    </infNFe>
  </NFe>
</nfeProc>
`;
const parsedXml = parseNfeXml(sampleXml);
assert.strictEqual(parsedXml.items[0].cProd, '0004512', 'cProd deve preservar zeros iniciais');
assert.strictEqual(parsedXml.items[0].barcode, '', 'SEM GTIN deve resultar em barcode vazio');
assert.strictEqual(parsedXml.items[0].ncm, '27101932');
assert.strictEqual(parsedXml.items[0].cest, '0600500');

const matchRes = service.parseAndMatchNfeXml(userId, sampleXml);
assert.strictEqual(matchRes.already_imported, false);

// Importar SEM autorizar entrada de estoque
const impRes = service.confirmXmlImport(userId, {
  nfe_key: parsedXml.nfe_key,
  nfe_number: parsedXml.nfe_number,
  supplier_name: parsedXml.supplier_name,
  total_value: parsedXml.total_value,
  register_stock_entry: false,
  items: [{
    action: 'create_new',
    cProd: parsedXml.items[0].cProd,
    xProd: parsedXml.items[0].xProd,
    barcode: '',
    ncm: parsedXml.items[0].ncm,
    cest: parsedXml.items[0].cest,
    uCom: 'UN',
    qCom: 10,
    vUnCom: 24.5,
    sale_price: 42.0
  }]
});
assert.strictEqual(impRes.created_count, 1);
const createdProd = db.prepare('SELECT * FROM products WHERE id = ?').get(impRes.created_ids[0]);
assert.strictEqual(createdProd.stock, 0, 'Não deve registrar entrada de estoque sem aprovação');

// Tentar reimportar a mesma chave NF-e (deve bloquear!)
let dupBlocked = false;
try {
  service.confirmXmlImport(userId, {
    nfe_key: parsedXml.nfe_key,
    register_stock_entry: false,
    items: []
  });
} catch (err) {
  dupBlocked = String(err.message).includes('já foi importada');
}
assert.strictEqual(dupBlocked, true, 'Deve bloquear reimportação pela mesma chave da NF-e');

// 5. Teste de limite financeiro da IA atingido
db.prepare(`INSERT INTO ozzy_config (user_id, model, usd_to_brl, monthly_limit_brl, daily_limit_usd, max_daily_requests) VALUES (?, 'gpt-4.1-mini', 5.8, 30, 0.25, 100)`).run(userId);
db.prepare(`INSERT INTO ozzy_usage_logs (user_id, model, input_tokens, output_tokens, total_tokens, estimated_cost_usd, estimated_cost_brl, status, endpoint) VALUES (?, 'gpt-4.1-mini', 1000, 500, 1500, 0.30, 31.0, 'success', 'chat')`).run(userId);

let budgetBlocked = false;
try {
  await service.interpretWithOzzyIA(userId, { ocr_text: 'ETIQUETA TESTE SEM CACHE' });
} catch (err) {
  budgetBlocked = String(err.message).includes('Limite');
}
assert.strictEqual(budgetBlocked, true, 'Deve bloquear chamada à OpenAI quando limite financeiro for atingido');

// 6. Estatísticas
service.recordEvent(userId, { source: 'scanner', barcode: '7891234567895' });
service.recordEvent(userId, { source: 'ocr', barcode: '7891234567895' });
const stats = service.getStats(userId);
assert.strictEqual(stats.scanner_count, 1);
assert.strictEqual(stats.ocr_count, 1);
assert.strictEqual(stats.xml_count, 1);

console.log('✅ TODOS OS TESTES E2E DO KOMBAT SMART CADASTRO PASSARAM COM SUCESSO!');
console.log('Stats:', JSON.stringify(stats));
