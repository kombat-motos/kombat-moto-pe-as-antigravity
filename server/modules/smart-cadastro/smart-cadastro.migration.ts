import Database from 'better-sqlite3';

export function runSmartCadastroMigrations(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS smart_cadastro_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      source TEXT NOT NULL,
      product_id INTEGER,
      barcode TEXT,
      tokens_input INTEGER DEFAULT 0,
      tokens_output INTEGER DEFAULT 0,
      tokens_total INTEGER DEFAULT 0,
      estimated_cost_usd REAL DEFAULT 0,
      estimated_cost_brl REAL DEFAULT 0,
      cache_hit INTEGER DEFAULT 0,
      model TEXT,
      status TEXT DEFAULT 'success',
      error_message TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_smart_cadastro_logs_user_date
      ON smart_cadastro_logs(user_id, created_at);

    CREATE TABLE IF NOT EXISTS smart_cadastro_xml_imports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      nfe_key TEXT NOT NULL,
      nfe_number TEXT,
      nfe_series TEXT,
      supplier_name TEXT,
      supplier_cnpj TEXT,
      items_count INTEGER DEFAULT 0,
      total_value REAL DEFAULT 0,
      stock_entered INTEGER DEFAULT 0,
      imported_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, nfe_key)
    );

    CREATE TABLE IF NOT EXISTS smart_cadastro_cache (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      request_hash TEXT NOT NULL,
      response_json TEXT NOT NULL,
      model TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, request_hash)
    );
  `);
}
