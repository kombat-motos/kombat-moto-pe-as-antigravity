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
 * REGRA: usa o código de barras próprio da variação, NUNCA substitui pelo barcode do produto principal.
 */
export function buildVariantLabelItem(product: any, variant: any): LabelPrintableItem {
  const attrs = parseVariantAttrs(variant.attribute_combination);
  const attrsLabel = formatVariantAttrsLabel(attrs);
  const brand = attrs.MARCA || attrs.Marca || attrs.marca || variant.brand || product.brand || '';
  const application =
    attrs['APLICAÇÃO'] ||
    attrs['Aplicação'] ||
    attrs.aplicacao ||
    attrs.MODELO ||
    attrs.Modelo ||
    variant.application ||
    product.application ||
    '';
  const location =
    variant.location ||
    [variant.sector, variant.shelf].filter(Boolean).join(' / ') ||
    product.location ||
    '';

  const fullDesc = attrsLabel ? `${product.description} — ${attrsLabel}` : `${product.description} (${variant.sku || 'Variação'})`;

  return {
    id: `var-${product.id}-${variant.id}`,
    description: fullDesc,
    sku: variant.sku || '',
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
    variant_label: attrsLabel || variant.sku || 'Variação',
    search_text: `${product.description} ${attrsLabel} ${variant.sku || ''} ${variant.barcode || ''} ${brand} ${application} ${location}`.toLowerCase()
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
