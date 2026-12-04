import assert from 'assert';
import {
  buildVariantLabelItem,
  flattenProductsAndVariantsForLabels,
  generateInternalVariantBarcode
} from '../src/utils/variantLabelHelper.ts';
import { validateGtinCheckDigit } from '../src/utils/smartCadastroEngine.ts';

const sampleProducts = [
  {
    id: 42,
    description: 'PARALAMA DIANTEIRO BIZ 100',
    sku: 'WP2944',
    barcode: '7898512734130',
    brand: 'WESTER',
    application: 'BIZ 100',
    location: 'PRAT.SUPERIOR B',
    sale_price: 103.55,
    stock: 10,
    variants: [
      {
        id: 101,
        sku: 'WP2912',
        barcode: '7898512734000',
        sale_price: 103.55,
        stock: 2,
        location: 'PRAT-B1',
        attribute_combination: JSON.stringify({ Cor: 'VERMELHO MACEIO' })
      },
      {
        id: 102,
        sku: 'WP2920',
        barcode: '', // Sem código de barras próprio
        sale_price: 109.90,
        stock: 3,
        location: '',
        attribute_combination: { Cor: 'PRETO', Marca: 'PROTORK' }
      }
    ]
  }
];

// 1. Expansão de produtos + variações
const flat = flattenProductsAndVariantsForLabels(sampleProducts);
assert.strictEqual(flat.length, 3, 'Deve retornar 1 produto principal + 2 variações');

const var1 = flat.find(i => i.variant_id === 101);
const var2 = flat.find(i => i.variant_id === 102);

assert.ok(var1 && var1.is_variant);
assert.strictEqual(var1.barcode, '7898512734000', 'Deve usar o código de barras individual da variação');
assert.strictEqual(var1.location, 'PRAT-B1');
assert.ok(var1.search_text.includes('vermelho maceio'), 'Busca deve encontrar pela cor da variação');

// 2. NUNCA substituir pelo código de barras do produto principal quando a variação não tem barcode
assert.ok(var2 && var2.is_variant);
assert.strictEqual(var2.barcode, '', 'Variação sem código NÃO deve herdar barcode do produto principal');
assert.strictEqual(var2.brand, 'PROTORK', 'Deve usar marca própria da variação quando informada');
assert.strictEqual(var2.sale_price, 109.90, 'Deve usar preço individual da variação');
assert.strictEqual(var2.location, 'PRAT.SUPERIOR B', 'Deve herdar localização do pai quando vazia na variação');

// 3. Geração de código de barras interno exclusivo e válido (EAN-13 GS1)
const gen1 = generateInternalVariantBarcode(42, 101);
const gen2 = generateInternalVariantBarcode(42, 102);
assert.notStrictEqual(gen1, gen2, 'Códigos internos gerados devem ser exclusivos por variação');
assert.strictEqual(gen1.length, 13);
assert.strictEqual(validateGtinCheckDigit(gen1), true, 'Código interno gerado deve ter dígito verificador EAN-13 válido');
assert.strictEqual(validateGtinCheckDigit(gen2), true, 'Código interno gerado deve ter dígito verificador EAN-13 válido');

console.log('✅ TODOS OS TESTES DE IMPRESSÃO DE ETIQUETAS PARA VARIAÇÕES PASSARAM COM SUCESSO!');
