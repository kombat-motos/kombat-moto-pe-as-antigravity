import Database from 'better-sqlite3';

export function runInventoryProMigrations(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS inventory_pro_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      scope_type TEXT NOT NULL DEFAULT 'completo',
      scope_value TEXT DEFAULT '',
      count_mode TEXT NOT NULL DEFAULT 'manual',
      status TEXT NOT NULL DEFAULT 'aberto',
      created_by TEXT NOT NULL DEFAULT 'Sistema',
      approved_by TEXT,
      notes TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      finished_at DATETIME,
      last_sync_at DATETIME
    );

    CREATE INDEX IF NOT EXISTS idx_inv_pro_sessions_user
      ON inventory_pro_sessions(user_id, status);

    CREATE TABLE IF NOT EXISTS inventory_pro_counts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      session_id INTEGER NOT NULL,
      operation_id TEXT NOT NULL,
      product_id INTEGER NOT NULL,
      variant_id INTEGER,
      expected_qty REAL NOT NULL DEFAULT 0,
      counted_qty REAL NOT NULL DEFAULT 0,
      divergence_qty REAL NOT NULL DEFAULT 0,
      unit_cost REAL NOT NULL DEFAULT 0,
      divergence_value REAL NOT NULL DEFAULT 0,
      location_expected TEXT DEFAULT '',
      location_found TEXT DEFAULT '',
      wrong_location INTEGER DEFAULT 0,
      recount_round INTEGER DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'conferido',
      conflict_reason TEXT DEFAULT '',
      counted_by TEXT NOT NULL DEFAULT 'Operador',
      counted_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      synced_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      notes TEXT DEFAULT '',
      UNIQUE(user_id, operation_id)
    );

    CREATE INDEX IF NOT EXISTS idx_inv_pro_counts_session
      ON inventory_pro_counts(session_id, product_id, variant_id);

    CREATE TABLE IF NOT EXISTS inventory_pro_audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      session_id INTEGER,
      operation_id TEXT NOT NULL,
      product_id INTEGER NOT NULL,
      variant_id INTEGER,
      previous_qty REAL NOT NULL DEFAULT 0,
      counted_qty REAL NOT NULL DEFAULT 0,
      adjusted_qty REAL NOT NULL DEFAULT 0,
      reason TEXT NOT NULL DEFAULT '',
      responsible TEXT NOT NULL DEFAULT 'Sistema',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, operation_id)
    );

    CREATE INDEX IF NOT EXISTS idx_inv_pro_audit_user
      ON inventory_pro_audit_logs(user_id, created_at);
  `);
}
