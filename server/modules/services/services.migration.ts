// server/modules/services/services.migration.ts
import type Database from 'better-sqlite3';
import { DEFAULT_SERVICE_CATEGORIES, normalizeSearchText } from './services.types.js';

export interface ServicesMigrationReport {
  columnsAdded: number;
  tablesCreated: number;
  categoriesSeeded: number;
  codesBackfilled: number;
  exactRepassesLinked: number;
  pendingManualConference: number;
}

export function runServicesMigration(db: Database.Database): ServicesMigrationReport {
  const report: ServicesMigrationReport = {
    columnsAdded: 0,
    tablesCreated: 0,
    categoriesSeeded: 0,
    codesBackfilled: 0,
    exactRepassesLinked: 0,
    pendingManualConference: 0
  };

  // 1. Extensão não destrutiva da tabela registered_services
  const alterStatements = [
    "ALTER TABLE registered_services ADD COLUMN code TEXT",
    "ALTER TABLE registered_services ADD COLUMN short_name TEXT",
    "ALTER TABLE registered_services ADD COLUMN category_id INTEGER",
    "ALTER TABLE registered_services ADD COLUMN subcategory TEXT",
    "ALTER TABLE registered_services ADD COLUMN brand TEXT",
    "ALTER TABLE registered_services ADD COLUMN compatible_models TEXT",
    "ALTER TABLE registered_services ADD COLUMN year_start TEXT",
    "ALTER TABLE registered_services ADD COLUMN year_end TEXT",
    "ALTER TABLE registered_services ADD COLUMN is_universal INTEGER DEFAULT 1",
    "ALTER TABLE registered_services ADD COLUMN estimated_minutes INTEGER DEFAULT 30",
    "ALTER TABLE registered_services ADD COLUMN difficulty TEXT DEFAULT 'MEDIA'",
    "ALTER TABLE registered_services ADD COLUMN warranty_days INTEGER DEFAULT 90",
    "ALTER TABLE registered_services ADD COLUMN internal_notes TEXT",
    "ALTER TABLE registered_services ADD COLUMN active INTEGER DEFAULT 1",
    "ALTER TABLE registered_services ADD COLUMN min_price REAL DEFAULT 0",
    "ALTER TABLE registered_services ADD COLUMN promo_price REAL DEFAULT 0",
    "ALTER TABLE registered_services ADD COLUMN consumables_cost REAL DEFAULT 0",
    "ALTER TABLE registered_services ADD COLUMN other_direct_costs REAL DEFAULT 0",
    "ALTER TABLE registered_services ADD COLUMN max_discount_pct REAL DEFAULT 10",
    "ALTER TABLE registered_services ADD COLUMN payout_mode TEXT DEFAULT 'PERCENTUAL'",
    "ALTER TABLE registered_services ADD COLUMN payout_percent REAL DEFAULT 50",
    "ALTER TABLE registered_services ADD COLUMN payout_fixed REAL DEFAULT 0",
    "ALTER TABLE registered_services ADD COLUMN discount_affects_payout INTEGER DEFAULT 1",
    "ALTER TABLE registered_services ADD COLUMN legacy_fixed_service_id INTEGER",
    "ALTER TABLE registered_services ADD COLUMN updated_at TEXT",
    "ALTER TABLE fixed_services ADD COLUMN migrated_to_service_id INTEGER",
    "ALTER TABLE fixed_services ADD COLUMN migration_status TEXT DEFAULT 'PENDENTE'"
  ];

  for (const sql of alterStatements) {
    try {
      db.prepare(sql).run();
      report.columnsAdded++;
    } catch {
      // Coluna já existe
    }
  }

  // 2. Novas tabelas auxiliares (não destrutivas)
  const createStatements = [
    `CREATE TABLE IF NOT EXISTS service_categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      icon TEXT DEFAULT 'Wrench',
      subcategories_json TEXT DEFAULT '[]',
      sort_order INTEGER DEFAULT 0,
      active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS service_variants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      service_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      code TEXT,
      brand TEXT,
      model TEXT NOT NULL,
      application_label TEXT,
      sale_price REAL DEFAULT 0,
      payout_mode TEXT DEFAULT 'PERCENTUAL',
      payout_percent REAL DEFAULT 50,
      payout_fixed REAL DEFAULT 0,
      estimated_minutes INTEGER DEFAULT 30,
      active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (service_id) REFERENCES registered_services (id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS service_mechanic_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      service_id INTEGER NOT NULL,
      mechanic_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      payout_mode TEXT DEFAULT 'PERCENTUAL',
      payout_percent REAL DEFAULT 50,
      payout_fixed REAL DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(service_id, mechanic_id),
      FOREIGN KEY (service_id) REFERENCES registered_services (id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS service_price_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      service_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      previous_price REAL DEFAULT 0,
      new_price REAL DEFAULT 0,
      previous_payout_summary TEXT,
      new_payout_summary TEXT,
      changed_by TEXT,
      reason TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (service_id) REFERENCES registered_services (id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS service_os_executions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      sale_id TEXT,
      service_id INTEGER,
      variant_id INTEGER,
      service_name_snapshot TEXT NOT NULL,
      variant_label_snapshot TEXT,
      category_snapshot TEXT,
      quantity INTEGER DEFAULT 1,
      unit_price_snapshot REAL DEFAULT 0,
      discount_value REAL DEFAULT 0,
      final_price REAL DEFAULT 0,
      payout_mode_snapshot TEXT DEFAULT 'PERCENTUAL',
      payout_percent_snapshot REAL DEFAULT 50,
      payout_fixed_snapshot REAL DEFAULT 0,
      total_payout REAL DEFAULT 0,
      company_revenue REAL DEFAULT 0,
      direct_costs REAL DEFAULT 0,
      estimated_minutes_snapshot INTEGER DEFAULT 30,
      actual_minutes INTEGER,
      mechanics_split_json TEXT DEFAULT '[]',
      status TEXT DEFAULT 'ATIVO',
      commission_release_rule TEXT DEFAULT 'OS_PAGA',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS service_commission_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      mechanic_id INTEGER NOT NULL,
      amount REAL NOT NULL,
      type TEXT DEFAULT 'PAGAMENTO',
      notes TEXT,
      reference_period TEXT,
      created_by TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS service_settings (
      user_id INTEGER PRIMARY KEY,
      commission_release_trigger TEXT DEFAULT 'OS_PAGA',
      default_payout_percent REAL DEFAULT 50,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`
  ];

  for (const sql of createStatements) {
    db.prepare(sql).run();
    report.tablesCreated++;
  }

  // Índices de performance
  const indexes = [
    "CREATE INDEX IF NOT EXISTS idx_srv_user_active ON registered_services(user_id, active)",
    "CREATE INDEX IF NOT EXISTS idx_srv_variants_service ON service_variants(service_id)",
    "CREATE INDEX IF NOT EXISTS idx_srv_history_service ON service_price_history(service_id, created_at)",
    "CREATE INDEX IF NOT EXISTS idx_srv_os_exec_user ON service_os_executions(user_id, created_at)",
    "CREATE INDEX IF NOT EXISTS idx_srv_os_exec_sale ON service_os_executions(sale_id)",
    "CREATE INDEX IF NOT EXISTS idx_srv_comm_pay_user ON service_commission_payments(user_id, mechanic_id)"
  ];
  for (const idx of indexes) {
    try { db.prepare(idx).run(); } catch {}
  }

  // 3. Seed das 23 categorias profissionais para cada usuário existente que ainda não tem categorias
  const users = db.prepare("SELECT DISTINCT id FROM users").all() as { id: number }[];
  const insertCat = db.prepare(
    "INSERT INTO service_categories (user_id, name, icon, subcategories_json, sort_order, active) VALUES (?, ?, ?, ?, ?, 1)"
  );
  for (const u of users) {
    const existingCount = (db.prepare("SELECT COUNT(*) as c FROM service_categories WHERE user_id = ?").get(u.id) as any)?.c || 0;
    if (existingCount === 0) {
      DEFAULT_SERVICE_CATEGORIES.forEach((cat, idx) => {
        insertCat.run(u.id, cat.name, cat.icon, JSON.stringify(cat.subcategories), idx + 1);
        report.categoriesSeeded++;
      });
    }
  }

  // 4. Backfill de códigos internos (SRV-0001) e defaults seguros para serviços já existentes
  const servicesWithoutCode = db.prepare(
    "SELECT id, user_id, payout_mode, payout_percent FROM registered_services WHERE code IS NULL OR code = ''"
  ).all() as any[];
  const updateCode = db.prepare(
    "UPDATE registered_services SET code = ?, active = COALESCE(active, 1), payout_mode = COALESCE(payout_mode, 'PERCENTUAL'), payout_percent = COALESCE(payout_percent, 50), is_universal = COALESCE(is_universal, 1), estimated_minutes = COALESCE(estimated_minutes, 30), difficulty = COALESCE(difficulty, 'MEDIA'), warranty_days = COALESCE(warranty_days, 90) WHERE id = ?"
  );
  for (const s of servicesWithoutCode) {
    const code = `SRV-${String(s.id).padStart(4, '0')}`;
    updateCode.run(code, s.id);
    report.codesBackfilled++;
  }

  // 5. Migração SEGURA de repasses fixos existentes (fixed_services -> registered_services)
  // Apenas vincula automaticamente quando há correspondência EXATA normalizada.
  // Nomes diferentes ou ambíguos ficam pendentes na tela de conferência manual.
  // Nunca exclui registros antigos de fixed_services!
  const unmigratedFixed = db.prepare(
    "SELECT * FROM fixed_services WHERE migrated_to_service_id IS NULL AND COALESCE(migration_status, 'PENDENTE') = 'PENDENTE'"
  ).all() as any[];

  for (const fs of unmigratedFixed) {
    const normFs = normalizeSearchText(fs.name);
    if (!normFs) continue;

    const userServices = db.prepare(
      "SELECT id, name, payout_mode, legacy_fixed_service_id FROM registered_services WHERE user_id = ?"
    ).all(fs.user_id) as any[];

    const exactMatches = userServices.filter(s => normalizeSearchText(s.name) === normFs);
    if (exactMatches.length === 1 && !exactMatches[0].legacy_fixed_service_id) {
      const target = exactMatches[0];
      db.prepare(`
        UPDATE registered_services
        SET payout_mode = 'FIXO',
            payout_fixed = ?,
            legacy_fixed_service_id = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND user_id = ?
      `).run(Number(fs.payout) || 0, fs.id, target.id, fs.user_id);

      db.prepare(`
        UPDATE fixed_services
        SET migrated_to_service_id = ?, migration_status = 'MIGRADO_AUTO'
        WHERE id = ?
      `).run(target.id, fs.id);
      report.exactRepassesLinked++;
    } else {
      report.pendingManualConference++;
    }
  }

  return report;
}
