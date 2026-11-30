// server/modules/catalog/catalog.migration.ts
// Safe, idempotent, non-destructive migration for Kombat Shop 3.0

import Database from "better-sqlite3";

export function slugifyProduct(name: string, id: number): string {
  const base = String(name || 'produto')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${base || 'peca'}-${id}`;
}

export function runCatalogMigration(db: Database.Database) {
  const safeAlter = (sql: string) => {
    try {
      db.exec(sql);
    } catch (e: any) {
      // Ignore duplicate column errors
    }
  };

  // 1. Additive columns on `products` (preserves 100% of existing products, prices, images, stock, variants)
  const productCols = [
    "ALTER TABLE products ADD COLUMN catalog_visible INTEGER DEFAULT 1",
    "ALTER TABLE products ADD COLUMN catalog_featured INTEGER DEFAULT 0",
    "ALTER TABLE products ADD COLUMN catalog_promo INTEGER DEFAULT 0",
    "ALTER TABLE products ADD COLUMN catalog_promo_price REAL",
    "ALTER TABLE products ADD COLUMN catalog_accept_order INTEGER DEFAULT 0",
    "ALTER TABLE products ADD COLUMN catalog_price_on_request INTEGER DEFAULT 0",
    "ALTER TABLE products ADD COLUMN catalog_slug TEXT",
    "ALTER TABLE products ADD COLUMN catalog_views INTEGER DEFAULT 0",
    "ALTER TABLE products ADD COLUMN catalog_shares INTEGER DEFAULT 0",
    "ALTER TABLE products ADD COLUMN catalog_whatsapp_clicks INTEGER DEFAULT 0",
    "ALTER TABLE products ADD COLUMN wholesale_price REAL",
    "ALTER TABLE products ADD COLUMN brand TEXT",
    "ALTER TABLE products ADD COLUMN image_url2 TEXT",
    "ALTER TABLE products ADD COLUMN image_url3 TEXT",
    "ALTER TABLE products ADD COLUMN image_url4 TEXT",
    "ALTER TABLE products ADD COLUMN created_at TEXT"
  ];
  productCols.forEach(safeAlter);

  // 2. New tables for Kombat Shop 3.0
  db.exec(`
    CREATE TABLE IF NOT EXISTS catalog_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      store_name TEXT NOT NULL DEFAULT 'KOMBAT MOTO PEÇAS',
      store_tagline TEXT DEFAULT 'Peças, Acessórios e Oficina Especializada',
      whatsapp_number TEXT DEFAULT '554335384537',
      phone_display TEXT DEFAULT '(43) 3538-4537',
      address TEXT DEFAULT 'Andirá - PR',
      business_hours TEXT DEFAULT 'Seg a Sex: 08h às 18h | Sáb: 08h às 12h',
      instagram_url TEXT DEFAULT '',
      facebook_url TEXT DEFAULT '',
      tiktok_url TEXT DEFAULT '',
      banner_title TEXT DEFAULT 'KOMBAT SHOP 3.0 — PEÇAS E ACESSÓRIOS',
      banner_subtitle TEXT DEFAULT 'Encontre a peça certa para sua moto com agilidade e garantia Kombat Moto Peças.',
      banner_badge TEXT DEFAULT 'CATÁLOGO OFICIAL',
      banner_cta TEXT DEFAULT 'Explorar Ofertas',
      banner_active INTEGER DEFAULT 1,
      pix_discount_percent REAL DEFAULT 0,
      max_installments INTEGER DEFAULT 6,
      card_interest_percent REAL DEFAULT 0,
      hide_30_days_price INTEGER DEFAULT 1,
      disable_fiado_after_date TEXT DEFAULT '2027-01-04',
      show_exact_stock INTEGER DEFAULT 0,
      pickup_info TEXT DEFAULT 'Retire grátis em nossa loja física em Andirá - PR.',
      delivery_info TEXT DEFAULT 'Entregamos na região — consulte taxa por bairro no checkout.',
      delivery_areas_json TEXT DEFAULT '[{"name":"Centro (Andirá)","fee":5,"free_above":150,"manual_quote":false},{"name":"Bairros de Andirá","fee":8,"free_above":200,"manual_quote":false},{"name":"Outras Cidades / Região","fee":0,"free_above":0,"manual_quote":true}]',
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS catalog_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_number TEXT UNIQUE NOT NULL,
      customer_name TEXT NOT NULL,
      customer_phone TEXT NOT NULL,
      delivery_method TEXT NOT NULL DEFAULT 'RETIRADA',
      address_json TEXT,
      payment_method TEXT NOT NULL DEFAULT 'Pix',
      change_for REAL,
      installments INTEGER DEFAULT 1,
      subtotal REAL NOT NULL DEFAULT 0,
      discount REAL NOT NULL DEFAULT 0,
      delivery_fee REAL NOT NULL DEFAULT 0,
      delivery_fee_pending INTEGER DEFAULT 0,
      total REAL NOT NULL DEFAULT 0,
      items_json TEXT NOT NULL,
      observation TEXT DEFAULT '',
      origin TEXT DEFAULT 'CATALOGO_PUBLICO',
      status TEXT NOT NULL DEFAULT 'Aguardando atendimento',
      converted_quote_id INTEGER,
      converted_sale_id TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS catalog_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_type TEXT NOT NULL,
      product_id INTEGER,
      query_text TEXT,
      source TEXT DEFAULT 'direto',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // Ensure default settings row exists
  db.prepare("INSERT OR IGNORE INTO catalog_settings (id) VALUES (1)").run();

  // Indexes for fast pagination & search across thousands of products
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_products_catalog_visible ON products(catalog_visible, category);
    CREATE INDEX IF NOT EXISTS idx_products_catalog_slug ON products(catalog_slug);
    CREATE INDEX IF NOT EXISTS idx_catalog_orders_status ON catalog_orders(status, created_at);
    CREATE INDEX IF NOT EXISTS idx_catalog_events_type ON catalog_events(event_type, created_at);
  `);

  // Backfill unique slugs for any products missing catalog_slug (fast single transaction)
  const missingSlugs = db.prepare("SELECT id, description FROM products WHERE catalog_slug IS NULL OR catalog_slug = ''").all() as any[];
  if (missingSlugs.length > 0) {
    const upd = db.prepare("UPDATE products SET catalog_slug = ? WHERE id = ?");
    const tx = db.transaction(() => {
      for (const p of missingSlugs) {
        upd.run(slugifyProduct(p.description, p.id), p.id);
      }
    });
    tx();
  }

  return {
    backfilledSlugs: missingSlugs.length
  };
}
