// src/components/catalog/types.ts

export interface PublicVariant {
  id: number;
  sku: string;
  barcode: string;
  name: string;
  attributes: Record<string, string>;
  sale_price: number;
  available: boolean;
  stock?: number;
  image_url: string | null;
}

export interface PublicApplication {
  id: number;
  brand: string;
  model: string;
  engine_cc: string;
  year_start: number | null;
  year_end: number | null;
  notes: string;
}

export interface PublicProduct {
  id: number;
  slug: string;
  name: string;
  sku: string;
  barcode: string;
  alt_code: string;
  brand: string;
  category: string;
  raw_category: string;
  unit: string;
  application: string;
  application_summary: string;
  applications: PublicApplication[];
  images: string[];
  image_url: string | null;
  has_variants: boolean;
  variants: PublicVariant[];
  availability_status: 'DISPONIVEL' | 'SOB_ENCOMENDA' | 'INDISPONIVEL';
  available: boolean;
  accept_order: boolean;
  price_on_request: boolean;
  stock?: number;
  price: number;
  original_price: number | null;
  is_promo: boolean;
  is_featured: boolean;
  pix_price: number | null;
  pix_discount_percent: number;
  max_installments: number;
  installment_value: number;
  card_interest_percent: number;
  views: number;
  shares: number;
  sold_count: number;
  created_at: string;
  compatibility_status?: 'CONFIRMADA' | 'NAO_CONFIRMADA';
}

export interface DeliveryArea {
  name: string;
  fee: number;
  free_above: number;
  manual_quote: boolean;
}

export interface CatalogSettings {
  store_name: string;
  store_tagline: string;
  whatsapp_number: string;
  phone_display: string;
  address: string;
  business_hours: string;
  instagram_url: string;
  facebook_url: string;
  tiktok_url: string;
  banner_title: string;
  banner_subtitle: string;
  banner_badge: string;
  banner_cta: string;
  banner_active: boolean;
  pix_discount_percent: number;
  max_installments: number;
  card_interest_percent: number;
  hide_30_days_price: boolean;
  disable_fiado_after_date: string;
  show_exact_stock: boolean;
  pickup_info: string;
  delivery_info: string;
  delivery_areas: DeliveryArea[];
  fiado_disabled: boolean;
}

export interface CartItem {
  key: string; // `${product_id}_${variant_id || 0}`
  product_id: number;
  slug: string;
  name: string;
  sku: string;
  brand: string;
  image_url: string | null;
  variant_id?: number;
  variant_name?: string;
  unit_price: number;
  quantity: number;
}

export interface SavedMoto {
  brand: string;
  model: string;
  year?: number;
}

export const formatBRL = (val: number) =>
  Number(val || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export const getProductPublicUrl = (slug: string) => {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return `${origin}/catalogo/produto/${slug}`;
};

export const getQrCodeImageUrl = (url: string, size = 240) =>
  `https://api.qrserver.com/v1/create-qr-code/?size=${size}x${size}&data=${encodeURIComponent(url)}`;

export const buildProductWhatsAppMessage = (
  product: PublicProduct,
  settings: CatalogSettings,
  mode: 'cliente' | 'vendedor' = 'cliente'
): string => {
  const url = getProductPublicUrl(product.slug);
  const availLabel =
    product.availability_status === 'DISPONIVEL'
      ? 'Disponível em estoque'
      : product.availability_status === 'SOB_ENCOMENDA'
        ? 'Sob encomenda'
        : 'Indisponível no momento';

  const cardText = product.max_installments > 1
    ? `Até ${product.max_installments}x de ${formatBRL(product.installment_value)}${product.card_interest_percent === 0 ? ' sem juros' : ''}`
    : 'Consulte condições';

  const header = mode === 'cliente'
    ? `Olá! Tenho interesse neste produto da *${settings.store_name || 'KOMBAT MOTO PEÇAS'}*:`
    : `🏍️ *${settings.store_name || 'KOMBAT MOTO PEÇAS'}*`;

  return [
    header,
    '',
    `📦 *Produto:* ${product.name}`,
    product.brand ? `🏷️ Marca: ${product.brand}` : '',
    product.sku ? `🔢 SKU: ${product.sku}` : '',
    product.application_summary ? `🔧 Aplicação: ${product.application_summary}` : '',
    `💰 Preço à vista: ${product.price_on_request ? 'Sob consulta' : formatBRL(product.price)}`,
    product.pix_price ? `⚡ No Pix (${product.pix_discount_percent}% OFF): ${formatBRL(product.pix_price)}` : '',
    `💳 Cartão: ${cardText}`,
    `📍 Disponibilidade: ${availLabel}`,
    '',
    `🔗 Veja fotos e detalhes:`,
    url
  ].filter(Boolean).join('\n');
};
