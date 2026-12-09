export interface LabelPrintableItem {
  id?: number | string;
  description: string;
  sku?: string;
  barcode?: string;
  brand?: string;
  application?: string;
  location?: string;
  sale_price?: number;
  sale_price_credit?: number;
  sale_price_wholesale?: number;
  stock?: number;
  is_variant?: boolean;
  variant_id?: number | string;
  parent_product_id?: number | string;
  parent_description?: string;
  variant_label?: string;
  search_text?: string;
}

export function parseVariantAttrs(raw: any): Record<string, string> {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) || {};
    } catch {
      return {};
    }
  }
  return {};
}

export function formatVariantAttrsLabel(raw: any): string {
  const obj = parseVariantAttrs(raw);
  const parts = Object.entries(obj)
    .filter(([, v]) => String(v || '').trim() !== '')
    .map(([k, v]) => `${k}: ${v}`);
  return parts.join(' | ');
}

/**
 * Gera um código de barras interno EAN-13 exclusivo (prefixo 200 de uso interno GS1)
 * para variações sem código de barras cadastrado, sem nunca reutilizar o código do produto pai.
 */
export function generateInternalVariantBarcode(productId: number | string, variantId: number | string): string {
  const pNum = String(productId || 0).replace(/\D/g, '').padStart(4, '0').slice(-4);
  const vNum = String(variantId || 0).replace(/\D/g, '').padStart(5, '0').slice(-5);
  const base12 = `200${pNum}${vNum}`.slice(0, 12);
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += Number(base12[i]) * (i % 2 === 0 ? 1 : 3);
  }
  const check = (10 - (sum % 10)) % 10;
  return `${base12}${check}`;
}

/**
 * Converte uma variação de produto em item pronto para o módulo de etiquetas.
 * REGRAS:
 * - Usa exclusivamente o nome comercial individual da variação (sem concatenar o nome do produto principal).
 * - Nunca imprime rótulos técnicos internos (Variacao:, Marca:, Modelo:, attribute_combination).
 * - Usa o código de barras e SKU próprios da variação, NUNCA herdando barcode/SKU do produto principal.
 * - Não herda aplicação incompatível do produto principal quando a variação possui nome próprio.
 */
export function buildVariantLabelItem(product: any, variant: any): LabelPrintableItem {
  const attrs = parseVariantAttrs(variant.attribute_combination);
  const attrsLabel = formatVariantAttrsLabel(attrs);

  const rawVariantName = String(
    attrs.Variacao ||
    attrs.variacao ||
    attrs.VARIAÇÃO ||
    attrs['Variação'] ||
    attrs.Nome ||
    attrs.nome ||
    variant.name ||
    variant.description ||
    ''
  ).trim();

  const color = String(attrs.Cor || attrs.cor || attrs.COR || '').trim();
  const size = String(attrs.Medida || attrs.medida || attrs.Tamanho || attrs.tamanho || '').trim();
  const side = String(attrs.Lado || attrs.lado || '').trim();

  const brand = String(
    attrs.MARCA || attrs.Marca || attrs.marca || variant.brand || ''
  ).trim();

  const ownApplication = String(
    attrs['APLICAÇÃO'] ||
    attrs['Aplicação'] ||
    attrs.aplicacao ||
    attrs.MODELO ||
    attrs.Modelo ||
    attrs.modelo ||
    variant.application ||
    ''
  ).trim();

  // Só herda aplicação do pai se a variação NÃO tiver nome comercial próprio (ex.: variação apenas de cor/tamanho)
  const application = ownApplication || (!rawVariantName ? String(product.application || '').trim() : '');

  const location = String(
    variant.location ||
    [variant.sector, variant.shelf].filter(Boolean).join(' / ') ||
    ''
  ).trim();

  // Composição limpa da descrição comercial da variação (sem prefixos técnicos e sem concatenar o pai!)
  let cleanDesc = rawVariantName;
  if (cleanDesc) {
    // Complementa com cor/medida/lado apenas se ainda não constarem no nome comercial da variação
    const upperDesc = cleanDesc.toUpperCase();
    for (const extra of [color, size, side]) {
      if (extra && !upperDesc.includes(extra.toUpperCase())) {
        cleanDesc = `${cleanDesc} ${extra}`.trim();
      }
    }
  } else {
    // Sem nome comercial explícito: usa atributos limpos (sem rótulos técnicos)
    const cleanValues = [color, size, side].filter(Boolean);
    cleanDesc = cleanValues.length > 0
      ? cleanValues.join(' ')
      : String(variant.sku || 'VARIAÇÃO SEM NOME');
  }

  return {
    id: `var-${product.id}-${variant.id}`,
    description: cleanDesc,
    sku: String(variant.sku || '').trim(),
    // NUNCA herda product.barcode!
    barcode: String(variant.barcode || '').trim(),
    brand,
    application,
    location,
    sale_price: Number(variant.sale_price) || Number(product.sale_price) || 0,
    sale_price_credit: Number(variant.sale_price_credit) || Number(product.sale_price_credit) || 0,
    sale_price_wholesale: Number(variant.sale_price_wholesale) || Number(product.sale_price_wholesale) || 0,
    stock: Number(variant.stock || 0),
    is_variant: true,
    variant_id: variant.id,
    parent_product_id: product.id,
    parent_description: product.description,
    variant_label: cleanDesc,
    search_text: `${cleanDesc} ${product.description || ''} ${attrsLabel} ${variant.sku || ''} ${variant.barcode || ''} ${brand} ${application} ${location}`.toLowerCase()
  };
}

/**
 * Expande a lista de produtos + todas as suas variações como itens individuais pesquisáveis no módulo de etiquetas.
 */
export function flattenProductsAndVariantsForLabels(products: any[]): LabelPrintableItem[] {
  const result: LabelPrintableItem[] = [];
  for (const p of products || []) {
    if (!p) continue;
    result.push({
      id: `prod-${p.id}`,
      parent_product_id: p.id,
      description: p.description,
      sku: p.sku,
      barcode: p.barcode,
      brand: p.brand,
      application: p.application,
      location: p.location,
      sale_price: Number(p.sale_price || 0),
      sale_price_credit: Number(p.sale_price_credit || 0),
      sale_price_wholesale: Number(p.sale_price_wholesale || 0),
      stock: Number(p.stock || 0),
      is_variant: false,
      search_text: `${p.description || ''} ${p.sku || ''} ${p.barcode || ''} ${p.brand || ''} ${p.application || ''} ${p.location || ''}`.toLowerCase()
    });

    if (Array.isArray(p.variants) && p.variants.length > 0) {
      for (const v of p.variants) {
        result.push(buildVariantLabelItem(p, v));
      }
    }
  }
  return result;
}
