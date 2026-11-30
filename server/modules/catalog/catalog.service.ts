// server/modules/catalog/catalog.service.ts
// Kombat Shop 3.0 — Public & Admin Catalog Engine (Zero private data leakage!)

import Database from "better-sqlite3";
import { FeesService } from "../fees/fees.service.js";
import { CardBrand, CardChannel, CardModality } from "../fees/fees.types.js";
import { slugifyProduct } from "./catalog.migration.js";

export const CANONICAL_CATEGORIES = [
  'Revisão e manutenção',
  'Motor',
  'Kit relação e transmissão',
  'Freios',
  'Suspensão',
  'Elétrica',
  'Pneus e câmaras',
  'Rodas e cubos',
  'Carenagens e plásticos',
  'Cabos e comandos',
  'Rolamentos e retentores',
  'Lubrificantes e filtros',
  'Alimentação e carburadores',
  'Capacetes',
  'Acessórios',
  'Ferramentas',
  'Outros'
] as const;

const ABBREVIATIONS: Record<string, string[]> = {
  cab: ['cabo'],
  acel: ['acelerador'],
  embr: ['embreagem'],
  tit: ['titan'],
  past: ['pastilha'],
  rel: ['relacao', 'transmissao'],
  amort: ['amortecedor'],
  ret: ['retentor'],
  rol: ['rolamento'],
  cil: ['cilindro'],
  bat: ['bateria'],
  vel: ['vela'],
  car: ['carburador', 'carenagem'],
  lub: ['lubrificante', 'oleo'],
  filt: ['filtro'],
  pne: ['pneu'],
  cam: ['camara'],
  cap: ['capacete'],
  fer: ['ferramenta']
};

export const normalizeText = (s?: string | null): string =>
  String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s./-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export function mapToCanonicalCategory(rawCategory?: string | null, description?: string | null): string {
  const text = normalizeText(`${rawCategory || ''} ${description || ''}`);
  if (/revisao|manutencao|kit revisao/.test(text)) return 'Revisão e manutenção';
  if (/relacao|corrente|coroa|pinhao|transmissao|embreagem/.test(text)) return 'Kit relação e transmissão';
  if (/pastilha|lona|freio|disco de freio|burrinho|patim/.test(text)) return 'Freios';
  if (/amortecedor|suspensao|bengala|mola|pro-link/.test(text)) return 'Suspensão';
  if (/bateria|vela|bobina|estator|cdi|chicote|farol|lampada|pisca|seta|rele|eletric/.test(text)) return 'Elétrica';
  if (/pneu|camara de ar|camara/.test(text)) return 'Pneus e câmaras';
  if (/roda|cubo|aro|raio|eixo/.test(text)) return 'Rodas e cubos';
  if (/carenagem|plastico|paralama|rabeta|aba tanque|tampa lateral/.test(text)) return 'Carenagens e plásticos';
  if (/cabo|acelerador|manete|manopla|guidao|comando|retrovisor/.test(text)) return 'Cabos e comandos';
  if (/rolamento|retentor|junta|guarnicao/.test(text)) return 'Rolamentos e retentores';
  if (/oleo|lubrificante|filtro|aditivo|fluido|mobil|motul|yamalube/.test(text)) return 'Lubrificantes e filtros';
  if (/carburador|bico injetor|bomba combustivel|torneira|alimentacao/.test(text)) return 'Alimentação e carburadores';
  if (/capacete|viseira/.test(text)) return 'Capacetes';
  if (/ferramenta|chave|extrator|sacador/.test(text)) return 'Ferramentas';
  if (/pistao|anel|biela|cilindro|cabecote|valvula|comando valvula|motor/.test(text)) return 'Motor';
  if (/bau|baul|capa|cadeado|trava|suporte|protetor|acessorio|antena/.test(text)) return 'Acessórios';
  return 'Outros';
}

// Fast Levenshtein distance <= 1 check for small typo tolerance
function isFuzzyMatch(token: string, word: string): boolean {
  if (token.length < 4 || word.length < 4) return false;
  if (Math.abs(token.length - word.length) > 1) return false;
  let mismatches = 0;
  let i = 0, j = 0;
  while (i < token.length && j < word.length) {
    if (token[i] === word[j]) {
      i++; j++;
    } else {
      mismatches++;
      if (mismatches > 1) return false;
      if (token.length > word.length) i++;
      else if (word.length > token.length) j++;
      else { i++; j++; }
    }
  }
  return true;
}

export class CatalogService {
  private db: Database.Database;
  private cache: { timestamp: number; products: any[] } | null = null;
  private CACHE_TTL_MS = 15_000;

  constructor(db: Database.Database) {
    this.db = db;
  }

  public invalidateCache() {
    this.cache = null;
  }

  public getSettings() {
    let row = this.db.prepare("SELECT * FROM catalog_settings WHERE id = 1").get() as any;
    if (!row) {
      this.db.prepare("INSERT OR IGNORE INTO catalog_settings (id) VALUES (1)").run();
      row = this.db.prepare("SELECT * FROM catalog_settings WHERE id = 1").get() as any;
    }
    let delivery_areas: any[] = [];
    try { delivery_areas = JSON.parse(row.delivery_areas_json || '[]'); } catch {}
    const today = new Date().toISOString().slice(0, 10);
    const fiado_disabled = row.disable_fiado_after_date ? today >= row.disable_fiado_after_date : false;
    return {
      ...row,
      banner_active: !!row.banner_active,
      hide_30_days_price: !!row.hide_30_days_price,
      show_exact_stock: !!row.show_exact_stock,
      delivery_areas,
      fiado_disabled
    };
  }

  public updateSettings(body: any) {
    const current = this.getSettings();
    const deliveryAreasJson = Array.isArray(body.delivery_areas)
      ? JSON.stringify(body.delivery_areas)
      : (typeof body.delivery_areas_json === 'string' ? body.delivery_areas_json : current.delivery_areas_json);

    this.db.prepare(`
      UPDATE catalog_settings SET
        store_name = ?,
        store_tagline = ?,
        whatsapp_number = ?,
        phone_display = ?,
        address = ?,
        business_hours = ?,
        instagram_url = ?,
        facebook_url = ?,
        tiktok_url = ?,
        banner_title = ?,
        banner_subtitle = ?,
        banner_badge = ?,
        banner_cta = ?,
        banner_active = ?,
        pix_discount_percent = ?,
        max_installments = ?,
        card_interest_percent = ?,
        hide_30_days_price = ?,
        disable_fiado_after_date = ?,
        show_exact_stock = ?,
        pickup_info = ?,
        delivery_info = ?,
        delivery_areas_json = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = 1
    `).run(
      body.store_name ?? current.store_name,
      body.store_tagline ?? current.store_tagline,
      String(body.whatsapp_number ?? current.whatsapp_number).replace(/\D/g, ''),
      body.phone_display ?? current.phone_display,
      body.address ?? current.address,
      body.business_hours ?? current.business_hours,
      body.instagram_url ?? current.instagram_url,
      body.facebook_url ?? current.facebook_url,
      body.tiktok_url ?? current.tiktok_url,
      body.banner_title ?? current.banner_title,
      body.banner_subtitle ?? current.banner_subtitle,
      body.banner_badge ?? current.banner_badge,
      body.banner_cta ?? current.banner_cta,
      body.banner_active !== undefined ? (body.banner_active ? 1 : 0) : (current.banner_active ? 1 : 0),
      Number(body.pix_discount_percent ?? current.pix_discount_percent) || 0,
      Math.max(1, Number(body.max_installments ?? current.max_installments) || 1),
      Number(body.card_interest_percent ?? current.card_interest_percent) || 0,
      body.hide_30_days_price !== undefined ? (body.hide_30_days_price ? 1 : 0) : (current.hide_30_days_price ? 1 : 0),
      body.disable_fiado_after_date ?? current.disable_fiado_after_date,
      body.show_exact_stock !== undefined ? (body.show_exact_stock ? 1 : 0) : (current.show_exact_stock ? 1 : 0),
      body.pickup_info ?? current.pickup_info,
      body.delivery_info ?? current.delivery_info,
      deliveryAreasJson
    );
    this.invalidateCache();
    return this.getSettings();
  }

  /**
   * Loads & caches all visible products with their variants & applications (STRICTLY PUBLIC FIELDS ONLY!).
   */
  private loadPublicProducts(baseUrl: string) {
    const now = Date.now();
    if (this.cache && now - this.cache.timestamp < this.CACHE_TTL_MS) {
      return this.cache.products;
    }

    const settings = this.getSettings();

    const rows = this.db.prepare(`
      SELECT id, description, sku, barcode, alt_code, sale_price, stock, unit,
             category, brand, application, image_url, image_url2, image_url3, image_url4,
             catalog_visible, catalog_featured, catalog_promo, catalog_promo_price,
             catalog_accept_order, catalog_price_on_request, catalog_slug,
             catalog_views, catalog_shares, catalog_whatsapp_clicks, created_at
      FROM products
      WHERE COALESCE(catalog_visible, 1) = 1
      ORDER BY id DESC
    `).all() as any[];

    // Load all active variants (using actual schema columns: attribute_combination, status)
    const variantRows = this.db.prepare(`
      SELECT id, product_id, sku, barcode, attribute_combination, sale_price, stock, image_url, status
      FROM product_variants
      WHERE COALESCE(status, 'Ativo') = 'Ativo'
      ORDER BY id ASC
    `).all() as any[];

    const variantsByProduct = new Map<number, any[]>();
    for (const v of variantRows) {
      if (!variantsByProduct.has(v.product_id)) variantsByProduct.set(v.product_id, []);
      let attrs: Record<string, string> = {};
      let label = v.attribute_combination || '';
      try {
        const parsed = JSON.parse(v.attribute_combination || '{}');
        if (parsed && typeof parsed === 'object') {
          attrs = parsed;
          label = Object.values(parsed).join(' / ');
        }
      } catch {}
      const vStock = Number(v.stock || 0);
      variantsByProduct.get(v.product_id)!.push({
        id: v.id,
        sku: v.sku || '',
        barcode: v.barcode || '',
        name: label || `Variação #${v.id}`,
        attributes: attrs,
        sale_price: Number(v.sale_price || 0),
        available: vStock > 0,
        stock: settings.show_exact_stock ? vStock : undefined,
        _real_stock: vStock,
        image_url: v.image_url ? (v.image_url.startsWith('http') || v.image_url.startsWith('/') ? v.image_url : null) : null
      });
    }

    // Load all structured applications
    const appRows = this.db.prepare(`
      SELECT id, product_id, brand, model, engine_cc, year_start, year_end, notes
      FROM product_applications
      ORDER BY id ASC
    `).all() as any[];

    const appsByProduct = new Map<number, any[]>();
    for (const a of appRows) {
      if (!appsByProduct.has(a.product_id)) appsByProduct.set(a.product_id, []);
      appsByProduct.get(a.product_id)!.push({
        id: a.id,
        brand: a.brand || '',
        model: a.model || '',
        engine_cc: a.engine_cc || '',
        year_start: a.year_start ? Number(a.year_start) : null,
        year_end: a.year_end ? Number(a.year_end) : null,
        notes: a.notes || ''
      });
    }

    // Best-sellers count from sale_items
    const soldCounts = new Map<number, number>();
    try {
      const sRows = this.db.prepare(`
        SELECT product_id, SUM(quantity) as qty
        FROM sale_items
        WHERE product_id IS NOT NULL
        GROUP BY product_id
      `).all() as any[];
      for (const r of sRows) soldCounts.set(Number(r.product_id), Number(r.qty || 0));
    } catch {}

    const products = rows.map(p => {
      const slug = p.catalog_slug || slugifyProduct(p.description, p.id);
      const images: string[] = [];
      if (p.image_url) images.push(`${baseUrl}/api/public/img/${p.id}/1`);
      if (p.image_url2) images.push(`${baseUrl}/api/public/img/${p.id}/2`);
      if (p.image_url3) images.push(`${baseUrl}/api/public/img/${p.id}/3`);
      if (p.image_url4) images.push(`${baseUrl}/api/public/img/${p.id}/4`);

      const variants = variantsByProduct.get(p.id) || [];
      const applications = appsByProduct.get(p.id) || [];

      const rawStock = variants.length > 0
        ? variants.reduce((acc, v) => acc + v._real_stock, 0)
        : Number(p.stock || 0);

      const acceptOrder = !!p.catalog_accept_order;
      const availability_status = rawStock > 0
        ? 'DISPONIVEL'
        : acceptOrder
          ? 'SOB_ENCOMENDA'
          : 'INDISPONIVEL';

      const basePrice = Number(p.sale_price || 0);
      const isPromo = !!p.catalog_promo && Number(p.catalog_promo_price) > 0 && Number(p.catalog_promo_price) < basePrice;
      const effectivePrice = isPromo ? Number(p.catalog_promo_price) : basePrice;
      const pixDiscount = Number(settings.pix_discount_percent || 0);
      const pixPrice = pixDiscount > 0 ? Number((effectivePrice * (1 - pixDiscount / 100)).toFixed(2)) : null;

      const maxInst = Math.max(1, Number(settings.max_installments || 1));
      const cardInterest = Number(settings.card_interest_percent || 0);
      const cardTotal = cardInterest > 0 ? Number((effectivePrice * (1 + cardInterest / 100)).toFixed(2)) : effectivePrice;
      const installmentValue = Number((cardTotal / maxInst).toFixed(2));

      const canonicalCategory = mapToCanonicalCategory(p.category, p.description);
      const appSummary = applications.length > 0
        ? applications.map(a => `${a.brand} ${a.model}${a.year_start ? ` ${a.year_start}${a.year_end ? `-${a.year_end}` : '+'}` : ''}`).slice(0, 3).join(' • ')
        : (p.application || '');

      const searchBlob = normalizeText([
        p.description, p.sku, p.barcode, p.alt_code, p.brand,
        p.category, canonicalCategory, p.application, appSummary,
        ...variants.map(v => `${v.name} ${v.sku} ${v.barcode}`),
        ...applications.map(a => `${a.brand} ${a.model} ${a.engine_cc} ${a.year_start || ''} ${a.year_end || ''}`)
      ].join(' '));

      return {
        id: p.id,
        slug,
        name: p.description,
        sku: p.sku || '',
        barcode: p.barcode || '',
        alt_code: p.alt_code || '',
        brand: p.brand || '',
        category: canonicalCategory,
        raw_category: p.category || '',
        unit: p.unit || 'UN',
        application: p.application || '',
        application_summary: appSummary,
        applications,
        images,
        image_url: images[0] || null,
        has_variants: variants.length > 0,
        variants: variants.map(({ _real_stock, ...pubV }) => pubV),
        availability_status,
        available: availability_status !== 'INDISPONIVEL',
        accept_order: acceptOrder,
        price_on_request: !!p.catalog_price_on_request,
        stock: settings.show_exact_stock ? rawStock : undefined,
        price: effectivePrice,
        original_price: isPromo ? basePrice : null,
        is_promo: isPromo,
        is_featured: !!p.catalog_featured,
        pix_price: pixPrice,
        pix_discount_percent: pixDiscount,
        max_installments: maxInst,
        installment_value: installmentValue,
        card_interest_percent: cardInterest,
        views: Number(p.catalog_views || 0),
        shares: Number(p.catalog_shares || 0),
        sold_count: soldCounts.get(p.id) || 0,
        created_at: p.created_at || '',
        _search_blob: searchBlob,
        _code_exact: normalizeText(`${p.sku || ''} ${p.barcode || ''} ${p.alt_code || ''}`)
      };
    });

    this.cache = { timestamp: now, products };
    return products;
  }

  /**
   * Smart search + combined filters + Minha Moto compatibility + pagination
   */
  public queryPublicProducts(baseUrl: string, params: {
    q?: string;
    category?: string;
    brand?: string;
    motoBrand?: string;
    motoModel?: string;
    motoYear?: number;
    minPrice?: number;
    maxPrice?: number;
    availability?: string; // 'todos' | 'disponivel' | 'encomenda'
    promoOnly?: boolean;
    featuredOnly?: boolean;
    sort?: string; // 'relevancia' | 'menor_preco' | 'maior_preco' | 'az' | 'mais_vendidos' | 'novidades'
    page?: number;
    pageSize?: number;
  }) {
    const all = this.loadPublicProducts(baseUrl);
    let list = [...all];

    // Category filter
    if (params.category && params.category !== 'Todas') {
      const normCat = normalizeText(params.category);
      list = list.filter(p => normalizeText(p.category) === normCat || normalizeText(p.raw_category) === normCat);
    }

    // Brand filter
    if (params.brand && params.brand !== 'Todas') {
      const normB = normalizeText(params.brand);
      list = list.filter(p => normalizeText(p.brand) === normB);
    }

    // Availability filter
    if (params.availability === 'disponivel') {
      list = list.filter(p => p.availability_status === 'DISPONIVEL');
    } else if (params.availability === 'encomenda') {
      list = list.filter(p => p.availability_status === 'SOB_ENCOMENDA');
    }

    // Promo / Featured
    if (params.promoOnly) list = list.filter(p => p.is_promo);
    if (params.featuredOnly) list = list.filter(p => p.is_featured);

    // Price range
    if (params.minPrice !== undefined && Number.isFinite(params.minPrice)) {
      list = list.filter(p => p.price >= params.minPrice!);
    }
    if (params.maxPrice !== undefined && Number.isFinite(params.maxPrice)) {
      list = list.filter(p => p.price <= params.maxPrice!);
    }

    // Minha Moto filter (strictly registered compatibility — never guesses!)
    const hasMotoFilter = !!(params.motoBrand || params.motoModel || params.motoYear);
    if (hasMotoFilter) {
      const mBrand = normalizeText(params.motoBrand);
      const mModel = normalizeText(params.motoModel);
      const mYear = params.motoYear ? Number(params.motoYear) : null;

      list = list.map(p => {
        let confirmed = false;
        if (p.applications && p.applications.length > 0) {
          confirmed = p.applications.some((a: any) => {
            const bOk = !mBrand || normalizeText(a.brand).includes(mBrand);
            const modOk = !mModel || normalizeText(a.model).includes(mModel);
            const yOk = !mYear || ((!a.year_start || mYear >= a.year_start) && (!a.year_end || mYear <= a.year_end));
            return bOk && modOk && yOk;
          });
        } else if (p.application) {
          const appNorm = normalizeText(p.application);
          const bOk = !mBrand || appNorm.includes(mBrand);
          const modOk = !mModel || appNorm.includes(mModel);
          const yOk = !mYear || appNorm.includes(String(mYear));
          if (bOk && modOk && yOk) confirmed = true;
        }
        return { ...p, compatibility_status: confirmed ? 'CONFIRMADA' : 'NAO_CONFIRMADA' };
      }).filter(p => p.compatibility_status === 'CONFIRMADA');
    }

    // Smart Search scoring (codes, abbreviations, out-of-order, accent-insensitive, typo tolerance)
    const scores = new Map<number, number>();
    if (params.q && params.q.trim()) {
      const normQ = normalizeText(params.q);
      const tokens = normQ.split(/\s+/).filter(Boolean);

      list = list.filter(p => {
        let score = 0;
        // Exact SKU / Barcode / Alt Code match gets top priority
        if (p._code_exact && (p._code_exact === normQ || p._code_exact.split(/\s+/).includes(normQ))) {
          score += 100;
        } else if (p._code_exact.includes(normQ) && normQ.length >= 3) {
          score += 50;
        }

        const words = p._search_blob.split(/\s+/);
        let matchedTokens = 0;
        for (const t of tokens) {
          const expanded = [t, ...(ABBREVIATIONS[t] || [])];
          let tokenHit = false;
          for (const exp of expanded) {
            if (p._search_blob.includes(exp)) {
              tokenHit = true;
              score += normalizeText(p.name).includes(exp) ? 15 : 8;
              break;
            }
            if (words.some((w: string) => isFuzzyMatch(exp, w))) {
              tokenHit = true;
              score += 5;
              break;
            }
          }
          if (tokenHit) matchedTokens++;
        }

        if (matchedTokens === tokens.length) {
          scores.set(p.id, score + (p.availability_status === 'DISPONIVEL' ? 5 : 0));
          return true;
        }
        return false;
      });
    }

    // Sort
    const sortMode = params.sort || (params.q ? 'relevancia' : 'relevancia');
    list.sort((a, b) => {
      if (sortMode === 'menor_preco') return a.price - b.price;
      if (sortMode === 'maior_preco') return b.price - a.price;
      if (sortMode === 'az') return a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' });
      if (sortMode === 'mais_vendidos') return b.sold_count - a.sold_count || b.views - a.views;
      if (sortMode === 'novidades') return b.id - a.id;
      // Default: relevance (search score -> available -> featured -> sold)
      const sA = scores.get(a.id) || 0;
      const sB = scores.get(b.id) || 0;
      if (sB !== sA) return sB - sA;
      if (a.available !== b.available) return a.available ? -1 : 1;
      if (a.is_featured !== b.is_featured) return a.is_featured ? -1 : 1;
      return b.sold_count - a.sold_count || b.id - a.id;
    });

    const total = list.length;
    const pageSize = Math.min(60, Math.max(1, Number(params.pageSize) || 24));
    const page = Math.max(1, Number(params.page) || 1);
    const offset = (page - 1) * pageSize;
    const items = list.slice(offset, offset + pageSize).map(({ _search_blob, _code_exact, ...pub }) => pub);

    return {
      items,
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize))
    };
  }

  public getPublicProductBySlugOrId(baseUrl: string, slugOrId: string) {
    const all = this.loadPublicProducts(baseUrl);
    const numId = Number(slugOrId);
    const found = all.find(p => p.slug === slugOrId || (Number.isInteger(numId) && p.id === numId) || p.slug.endsWith(`-${slugOrId}`));
    if (!found) return null;

    // Increment view counter
    try {
      this.db.prepare("UPDATE products SET catalog_views = COALESCE(catalog_views, 0) + 1 WHERE id = ?").run(found.id);
    } catch {}

    // Related products in same category
    const related = all
      .filter(p => p.id !== found.id && p.category === found.category && p.available)
      .slice(0, 6)
      .map(({ _search_blob, _code_exact, ...pub }) => pub);

    const { _search_blob, _code_exact, ...pubProduct } = found;
    return { product: pubProduct, related };
  }

  public getFiltersMetadata(baseUrl: string) {
    const all = this.loadPublicProducts(baseUrl);
    const catCounts = new Map<string, number>();
    const brands = new Set<string>();
    const motoMap = new Map<string, Map<string, Set<number>>>();

    for (const p of all) {
      catCounts.set(p.category, (catCounts.get(p.category) || 0) + 1);
      if (p.brand) brands.add(p.brand);
      for (const a of p.applications || []) {
        if (!a.brand || !a.model) continue;
        if (!motoMap.has(a.brand)) motoMap.set(a.brand, new Map());
        const mMap = motoMap.get(a.brand)!;
        if (!mMap.has(a.model)) mMap.set(a.model, new Set());
        if (a.year_start) {
          const yEnd = a.year_end || a.year_start;
          for (let y = a.year_start; y <= Math.min(yEnd, 2030); y++) {
            mMap.get(a.model)!.add(y);
          }
        }
      }
    }

    const motos = Array.from(motoMap.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([brand, modelsMap]) => ({
        brand,
        models: Array.from(modelsMap.entries())
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([model, yearsSet]) => ({
            model,
            years: Array.from(yearsSet).sort((a, b) => b - a)
          }))
      }));

    return {
      categories: CANONICAL_CATEGORIES.map(name => ({ name, count: catCounts.get(name) || 0 })),
      brands: Array.from(brands).sort((a, b) => a.localeCompare(b)),
      motos
    };
  }

  public getSearchSuggestions(baseUrl: string, q: string) {
    if (!q || q.trim().length < 2) return [];
    const res = this.queryPublicProducts(baseUrl, { q, page: 1, pageSize: 6 });
    return res.items.map(p => ({
      id: p.id,
      slug: p.slug,
      name: p.name,
      sku: p.sku,
      brand: p.brand,
      price: p.price,
      image_url: p.image_url,
      availability_status: p.availability_status
    }));
  }

  public trackEvent(eventType: string, productId?: number | null, queryText?: string | null, source?: string | null) {
    try {
      this.db.prepare(`
        INSERT INTO catalog_events (event_type, product_id, query_text, source)
        VALUES (?, ?, ?, ?)
      `).run(eventType, productId || null, queryText || null, source || 'direto');

      if (productId) {
        if (eventType === 'SHARE') {
          this.db.prepare("UPDATE products SET catalog_shares = COALESCE(catalog_shares, 0) + 1 WHERE id = ?").run(productId);
        } else if (eventType === 'WHATSAPP_CLICK') {
          this.db.prepare("UPDATE products SET catalog_whatsapp_clicks = COALESCE(catalog_whatsapp_clicks, 0) + 1 WHERE id = ?").run(productId);
        }
      }
    } catch {}
  }

  /**
   * Revalidates real prices, variants, and stock before creating a catalog order!
   * NEVER deducts stock automatically — stock only changes on ERP sale conversion.
   */
  public createPublicOrder(body: any) {
    const customerName = String(body.customer_name || '').trim();
    const customerPhone = String(body.customer_phone || '').trim();
    const deliveryMethod = body.delivery_method === 'ENTREGA' ? 'ENTREGA' : 'RETIRADA';
    const paymentMethod = String(body.payment_method || 'Pix').trim();
    const items = Array.isArray(body.items) ? body.items : [];

    if (!customerName) throw new Error('Informe seu nome para finalizar o pedido.');
    if (!customerPhone) throw new Error('Informe seu telefone/WhatsApp.');
    if (items.length === 0) throw new Error('Seu carrinho está vazio.');

    const settings = this.getSettings();
    const validatedItems: any[] = [];
    let subtotalCents = 0;

    for (const item of items) {
      const prodId = Number(item.product_id);
      const qty = Math.max(1, parseInt(String(item.quantity)) || 1);
      const prod = this.db.prepare("SELECT * FROM products WHERE id = ? AND COALESCE(catalog_visible, 1) = 1").get(prodId) as any;
      if (!prod) {
        throw new Error(`Produto #${prodId} não está mais disponível no catálogo.`);
      }

      let unitPrice = (prod.catalog_promo && Number(prod.catalog_promo_price) > 0 && Number(prod.catalog_promo_price) < Number(prod.sale_price))
        ? Number(prod.catalog_promo_price)
        : Number(prod.sale_price || 0);
      let sku = prod.sku || '';
      let variantName = '';
      let variantId: number | null = null;

      if (item.variant_id) {
        const v = this.db.prepare("SELECT * FROM product_variants WHERE id = ? AND product_id = ? AND COALESCE(status, 'Ativo') = 'Ativo'").get(Number(item.variant_id), prodId) as any;
        if (!v) throw new Error(`Variação selecionada de "${prod.description}" não encontrada.`);
        const vLabel = v.attribute_combination || `Variação #${v.id}`;
        if (Number(v.stock || 0) < qty && !prod.catalog_accept_order) {
          throw new Error(`Variação "${vLabel}" de "${prod.description}" está indisponível para a quantidade solicitada.`);
        }
        variantId = v.id;
        variantName = vLabel;
        sku = v.sku || sku;
        if (Number(v.sale_price) > 0) unitPrice = Number(v.sale_price);
      } else {
        const hasVariants = (this.db.prepare("SELECT COUNT(*) as c FROM product_variants WHERE product_id = ? AND COALESCE(status, 'Ativo') = 'Ativo'").get(prodId) as any)?.c > 0;
        if (hasVariants) {
          throw new Error(`Selecione uma variação para "${prod.description}" antes de finalizar.`);
        }
        if (Number(prod.stock || 0) < qty && !prod.catalog_accept_order) {
          throw new Error(`Produto "${prod.description}" está indisponível no momento.`);
        }
      }

      const itemSubCents = Math.round(unitPrice * 100) * qty;
      subtotalCents += itemSubCents;
      validatedItems.push({
        product_id: prod.id,
        variant_id: variantId,
        variant_name: variantName,
        description: prod.description,
        sku,
        quantity: qty,
        unit_price: Number(unitPrice.toFixed(2)),
        subtotal: Number((itemSubCents / 100).toFixed(2))
      });
    }

    const subtotal = Number((subtotalCents / 100).toFixed(2));
    const pixDiscountPct = paymentMethod === 'Pix' ? Number(settings.pix_discount_percent || 0) : 0;
    const discount = pixDiscountPct > 0 ? Number((subtotal * (pixDiscountPct / 100)).toFixed(2)) : 0;

    let deliveryFee = 0;
    let deliveryFeePending = 0;
    if (deliveryMethod === 'ENTREGA') {
      const areaName = body.address?.area_name || '';
      const area = (settings.delivery_areas || []).find((a: any) => a.name === areaName);
      if (area) {
        if (area.manual_quote) {
          deliveryFee = 0;
          deliveryFeePending = 1;
        } else if (area.free_above > 0 && subtotal >= area.free_above) {
          deliveryFee = 0;
        } else {
          deliveryFee = Number(area.fee || 0);
        }
      } else {
        deliveryFeePending = 1;
      }
    }

    const baseTotal = Number(Math.max(0, subtotal - discount + deliveryFee).toFixed(2));
    let total = baseTotal;
    let cardFeeSummary: any = null;
    const isCardPayment = paymentMethod === 'Cartão de Crédito' || paymentMethod === 'Cartão de Débito';
    if (isCardPayment && baseTotal > 0) {
      const feesSvc = new FeesService(this.db);
      const modality: CardModality = paymentMethod === 'Cartão de Débito' ? 'DEBITO' : 'CREDITO';
      const defaultChannel: CardChannel = deliveryMethod === 'RETIRADA' ? 'POS' : 'LINK';
      const channel: CardChannel = (body.card_channel || defaultChannel) as CardChannel;
      const brand: CardBrand = (body.card_brand || 'Visa') as CardBrand;
      const installments = modality === 'DEBITO' ? 1 : Math.max(1, Math.min(12, Number(body.installments) || 1));

      cardFeeSummary = feesSvc.simulate({
        net_amount: baseTotal,
        channel,
        brand,
        modality,
        installments,
        pass_through: true
      });

      if (!cardFeeSummary.available) {
        throw new Error(cardFeeSummary.unavailable_reason || 'Modalidade de cartão indisponível.');
      }

      total = cardFeeSummary.gross_total;
    }

    const seqRow = this.db.prepare("SELECT COUNT(*) as c FROM catalog_orders").get() as any;
    const orderNumber = `#${String((seqRow?.c || 0) + 1).padStart(6, '0')}`;

    const info = this.db.prepare(`
      INSERT INTO catalog_orders (
        order_number, customer_name, customer_phone, delivery_method, address_json,
        payment_method, change_for, installments, subtotal, discount, delivery_fee,
        delivery_fee_pending, total, items_json, observation, origin, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Aguardando atendimento')
    `).run(
      orderNumber,
      customerName,
      customerPhone,
      deliveryMethod,
      deliveryMethod === 'ENTREGA' ? JSON.stringify(body.address || {}) : null,
      paymentMethod,
      body.change_for ? Number(body.change_for) : null,
      Math.max(1, Number(body.installments) || 1),
      subtotal,
      discount,
      deliveryFee,
      deliveryFeePending,
      total,
      JSON.stringify(validatedItems),
      String(body.observation || '').trim(),
      String(body.origin || 'CATALOGO_PUBLICO')
    );

    this.trackEvent('ORDER_CREATED', null, orderNumber, body.origin || 'CATALOGO_PUBLICO');

    const fmt = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    const itemsText = validatedItems.map((it, idx) =>
      `${idx + 1}. ${it.description}${it.variant_name ? ` (${it.variant_name})` : ''}\nSKU: ${it.sku || '-'}\nQuantidade: ${it.quantity}\nValor unitário: ${fmt(it.unit_price)}\nSubtotal: ${fmt(it.subtotal)}`
    ).join('\n\n');

    const addressLines = deliveryMethod === 'ENTREGA' && body.address
      ? `\n📍 Endereço: ${body.address.street || ''}, ${body.address.number || ''} - ${body.address.neighborhood || ''} - ${body.address.city || ''} (CEP: ${body.address.zip || ''})${body.address.complement ? ` | Comp.: ${body.address.complement}` : ''}${body.address.reference ? ` | Ref.: ${body.address.reference}` : ''}`
      : '';

    const deliveryLine = deliveryMethod === 'RETIRADA'
      ? 'Retirada na loja'
      : `Entrega${deliveryFeePending ? ' (Frete a combinar)' : ` (${fmt(deliveryFee)})`}${addressLines}`;

    const paymentLine = paymentMethod === 'Dinheiro' && body.change_for
      ? `Dinheiro (Troco para ${fmt(Number(body.change_for))})`
      : cardFeeSummary
        ? `${paymentMethod} — ${cardFeeSummary.operator_name} (${cardFeeSummary.channel_label})\n🏷️ Bandeira: ${cardFeeSummary.brand}\n📊 Parcelamento: ${cardFeeSummary.modality === 'DEBITO' ? 'Débito à vista' : cardFeeSummary.installment_summary}\n➕ Acréscimo do cartão: ${fmt(cardFeeSummary.surcharge_amount)}`
        : paymentMethod;

    const whatsappMessage = [
      `🏍️ *NOVO PEDIDO – ${settings.store_name}*`,
      '',
      `📋 Pedido: ${orderNumber}`,
      `👤 Cliente: ${customerName}`,
      `📱 Telefone: ${customerPhone}`,
      '',
      '*PRODUTOS:*',
      '',
      itemsText,
      '',
      '*RESUMO DO PEDIDO*',
      `Subtotal: ${fmt(subtotal)}`,
      discount > 0 ? `Desconto: ${fmt(discount)}` : '',
      `Entrega: ${deliveryFeePending ? 'A combinar' : fmt(deliveryFee)}`,
      cardFeeSummary ? `Acréscimo cartão (${cardFeeSummary.brand}): ${fmt(cardFeeSummary.surcharge_amount)}` : '',
      `*Total final: ${fmt(total)}*`,
      cardFeeSummary && cardFeeSummary.modality === 'CREDITO' ? `Parcelas: ${cardFeeSummary.installment_summary}` : '',
      '',
      `📦 Recebimento: ${deliveryLine}`,
      `💳 Pagamento: ${paymentLine}`,
      body.observation ? `📝 Observações: ${body.observation}` : '',
      '',
      'Aguardo confirmação do pedido.'
    ].filter(Boolean).join('\n');

    const waPhone = String(settings.whatsapp_number || '554335384537').replace(/\D/g, '');
    const waFullPhone = waPhone.startsWith('55') ? waPhone : `55${waPhone}`;
    const whatsappUrl = `https://wa.me/${waFullPhone}?text=${encodeURIComponent(whatsappMessage)}`;

    return {
      id: Number(info.lastInsertRowid),
      order_number: orderNumber,
      subtotal,
      discount,
      delivery_fee: deliveryFee,
      delivery_fee_pending: !!deliveryFeePending,
      card_surcharge: cardFeeSummary ? cardFeeSummary.surcharge_amount : 0,
      card_fee_summary: cardFeeSummary,
      total,
      items: validatedItems,
      whatsapp_message: whatsappMessage,
      whatsapp_url: whatsappUrl
    };
  }

  /**
   * Public Ozzy Virtual assistant — strictly grounded in registered products/applications!
   */
  public askOzzy(baseUrl: string, message: string, moto?: { brand?: string; model?: string; year?: number }) {
    const q = String(message || '').trim();
    const res = this.queryPublicProducts(baseUrl, {
      q,
      motoBrand: moto?.brand,
      motoModel: moto?.model,
      motoYear: moto?.year,
      page: 1,
      pageSize: 5
    });

    if (res.items.length === 0) {
      return {
        reply: `Não encontrei nenhuma peça cadastrada com "${q}"${moto?.model ? ` com compatibilidade confirmada para ${moto.brand || ''} ${moto.model} ${moto.year || ''}` : ''}. Não posso presumir compatibilidade sem cadastro — clique abaixo para falar direto com nossa equipe no WhatsApp!`,
        products: []
      };
    }

    const lines = res.items.map((p, i) =>
      `${i + 1}. **${p.name}** (${p.brand || 'Kombat'}) — ${p.price_on_request ? 'Sob consulta' : `R$ ${p.price.toFixed(2)}`} [${p.availability_status === 'DISPONIVEL' ? 'Disponível' : p.availability_status === 'SOB_ENCOMENDA' ? 'Sob encomenda' : 'Indisponível'}]`
    ).join('\n');

    return {
      reply: `Encontrei **${res.total}** opção(ões) cadastrada(s) no estoque da **KOMBAT MOTO PEÇAS**:\n\n${lines}\n\nVocê pode clicar em qualquer item abaixo para ver detalhes ou adicionar ao carrinho!`,
      products: res.items
    };
  }

  // ==================== ADMIN METHODS ====================

  public getAdminOrders(status?: string) {
    const sql = status && status !== 'Todos'
      ? "SELECT * FROM catalog_orders WHERE status = ? ORDER BY id DESC"
      : "SELECT * FROM catalog_orders ORDER BY id DESC";
    const rows = (status && status !== 'Todos' ? this.db.prepare(sql).all(status) : this.db.prepare(sql).all()) as any[];
    return rows.map(r => ({
      ...r,
      items: (() => { try { return JSON.parse(r.items_json || '[]'); } catch { return []; } })(),
      address: (() => { try { return r.address_json ? JSON.parse(r.address_json) : null; } catch { return null; } })(),
      delivery_fee_pending: !!r.delivery_fee_pending
    }));
  }

  public updateOrderStatus(orderId: number, status: string) {
    const allowed = [
      'Aguardando atendimento', 'Em negociação', 'Confirmado', 'Em separação',
      'Pronto para retirada', 'Saiu para entrega', 'Concluído', 'Cancelado'
    ];
    if (!allowed.includes(status)) throw new Error('Situação inválida.');
    this.db.prepare("UPDATE catalog_orders SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(status, orderId);
    return { success: true, status };
  }

  public convertOrderToQuote(orderId: number, userId: number) {
    const order = this.db.prepare("SELECT * FROM catalog_orders WHERE id = ?").get(orderId) as any;
    if (!order) throw new Error('Pedido do catálogo não encontrado.');
    const items = JSON.parse(order.items_json || '[]');

    const quoteInfo = this.db.prepare(`
      INSERT INTO quotes (user_id, customer_name, total, items_json, status, notes, date)
      VALUES (?, ?, ?, ?, 'Aberto', ?, CURRENT_TIMESTAMP)
    `).run(
      userId,
      order.customer_name,
      order.total,
      JSON.stringify(items.map((it: any) => ({
        product_id: it.product_id,
        description: it.description,
        quantity: it.quantity,
        price: it.unit_price,
        type: 'Peça'
      }))),
      `Convertido do Pedido Catálogo ${order.order_number} | Tel: ${order.customer_phone}`
    );
    const quoteId = Number(quoteInfo.lastInsertRowid);
    this.db.prepare("UPDATE catalog_orders SET converted_quote_id = ?, status = 'Em negociação', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(quoteId, orderId);
    return { success: true, quote_id: quoteId };
  }

  public convertOrderToSale(orderId: number, userId: number, username: string) {
    const order = this.db.prepare("SELECT * FROM catalog_orders WHERE id = ?").get(orderId) as any;
    if (!order) throw new Error('Pedido do catálogo não encontrado.');
    if (order.converted_sale_id) {
      return { success: true, sale_id: order.converted_sale_id, already_converted: true };
    }

    const items = JSON.parse(order.items_json || '[]');
    const saleId = `CAT-${Date.now().toString(36).toUpperCase()}`;

    const tx = this.db.transaction(() => {
      this.db.prepare(`
        INSERT INTO sales (id, user_id, customer_name, total, payment_method, payment_status, type, date, status, paid_total, whatsapp, charge_type)
        VALUES (?, ?, ?, ?, ?, 'Pago', 'Balcão', CURRENT_TIMESTAMP, 'Concluído', ?, ?, 'vista')
      `).run(saleId, userId, order.customer_name, order.total, order.payment_method, order.total, order.customer_phone);

      const insItem = this.db.prepare("INSERT INTO sale_items (sale_id, product_id, description, quantity, price, type, variant_id, variant_description) VALUES (?, ?, ?, ?, ?, 'Peça', ?, ?)");
      const decProd = this.db.prepare("UPDATE products SET stock = stock - ? WHERE id = ?");
      const decVar = this.db.prepare("UPDATE product_variants SET stock = stock - ? WHERE id = ?");

      for (const it of items) {
        insItem.run(saleId, it.product_id || null, it.description, it.quantity, it.unit_price, it.variant_id || null, it.variant_name || null);
        if (it.product_id) {
          if (it.variant_id) decVar.run(it.quantity, it.variant_id);
          decProd.run(it.quantity, it.product_id);
        }
      }

      this.db.prepare("UPDATE catalog_orders SET converted_sale_id = ?, status = 'Concluído', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(saleId, orderId);
    });
    tx();

    this.trackEvent('ORDER_CONVERTED', null, order.order_number, username);
    this.invalidateCache();
    return { success: true, sale_id: saleId };
  }

  public updateAdminProductFlags(productId: number, body: any) {
    const current = this.db.prepare("SELECT * FROM products WHERE id = ?").get(productId) as any;
    if (!current) throw new Error('Produto não encontrado.');

    this.db.prepare(`
      UPDATE products SET
        catalog_visible = ?,
        catalog_featured = ?,
        catalog_promo = ?,
        catalog_promo_price = ?,
        catalog_accept_order = ?,
        catalog_price_on_request = ?,
        wholesale_price = ?
      WHERE id = ?
    `).run(
      body.catalog_visible !== undefined ? (body.catalog_visible ? 1 : 0) : (current.catalog_visible ?? 1),
      body.catalog_featured !== undefined ? (body.catalog_featured ? 1 : 0) : (current.catalog_featured ?? 0),
      body.catalog_promo !== undefined ? (body.catalog_promo ? 1 : 0) : (current.catalog_promo ?? 0),
      body.catalog_promo_price !== undefined ? (body.catalog_promo_price ? Number(body.catalog_promo_price) : null) : current.catalog_promo_price,
      body.catalog_accept_order !== undefined ? (body.catalog_accept_order ? 1 : 0) : (current.catalog_accept_order ?? 0),
      body.catalog_price_on_request !== undefined ? (body.catalog_price_on_request ? 1 : 0) : (current.catalog_price_on_request ?? 0),
      body.wholesale_price !== undefined ? (body.wholesale_price ? Number(body.wholesale_price) : null) : current.wholesale_price,
      productId
    );
    this.invalidateCache();
    return { success: true };
  }

  public getAdminStats() {
    const countEvent = (type: string) =>
      (this.db.prepare("SELECT COUNT(*) as c FROM catalog_events WHERE event_type = ?").get(type) as any)?.c || 0;

    const topViewed = this.db.prepare(`
      SELECT id, description, sku, catalog_views as views, catalog_shares as shares, catalog_whatsapp_clicks as whatsapp_clicks
      FROM products WHERE COALESCE(catalog_views, 0) > 0 ORDER BY catalog_views DESC LIMIT 10
    `).all();

    const topShared = this.db.prepare(`
      SELECT id, description, sku, catalog_shares as shares
      FROM products WHERE COALESCE(catalog_shares, 0) > 0 ORDER BY catalog_shares DESC LIMIT 10
    `).all();

    const topSearches = this.db.prepare(`
      SELECT query_text, COUNT(*) as count FROM catalog_events
      WHERE event_type = 'SEARCH' AND query_text IS NOT NULL AND query_text != ''
      GROUP BY LOWER(query_text) ORDER BY count DESC LIMIT 10
    `).all();

    const emptySearches = this.db.prepare(`
      SELECT query_text, COUNT(*) as count FROM catalog_events
      WHERE event_type = 'SEARCH_EMPTY' AND query_text IS NOT NULL AND query_text != ''
      GROUP BY LOWER(query_text) ORDER BY count DESC LIMIT 10
    `).all();

    const ordersTotal = (this.db.prepare("SELECT COUNT(*) as c FROM catalog_orders").get() as any)?.c || 0;
    const ordersConverted = (this.db.prepare("SELECT COUNT(*) as c FROM catalog_orders WHERE converted_sale_id IS NOT NULL").get() as any)?.c || 0;
    const sources = this.db.prepare(`
      SELECT COALESCE(source, 'direto') as source, COUNT(*) as count
      FROM catalog_events WHERE event_type = 'VIEW_CATALOG'
      GROUP BY source ORDER BY count DESC LIMIT 10
    `).all();

    return {
      visits: countEvent('VIEW_CATALOG'),
      product_views: countEvent('VIEW_PRODUCT'),
      shares: countEvent('SHARE'),
      whatsapp_clicks: countEvent('WHATSAPP_CLICK'),
      carts_started: countEvent('CART_START'),
      orders_requested: ordersTotal,
      orders_converted: ordersConverted,
      top_viewed: topViewed,
      top_shared: topShared,
      top_searches: topSearches,
      empty_searches: emptySearches,
      sources
    };
  }
}
