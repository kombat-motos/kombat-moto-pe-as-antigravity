// server/modules/fees/fees.migration.ts
// Additive, idempotent migration + official InfinitePay seed for Kombat Moto Peças

import Database from "better-sqlite3";
import { CARD_BRANDS, CardBrand, CardChannel } from "./fees.types.js";

const VISA_MASTER_POS_CREDIT = [3.15, 5.39, 6.12, 6.85, 7.57, 8.28, 8.99, 9.69, 10.38, 11.06, 11.74, 12.40];
const ELO_AMEX_HIPER_POS_CREDIT = [4.91, 6.47, 7.20, 7.92, 8.63, 9.33, 10.03, 10.72, 11.41, 12.08, 12.75, 13.41];
const LINK_CREDIT = [4.20, 6.09, 7.01, 7.91, 8.80, 9.67, 12.59, 13.42, 14.25, 15.06, 15.87, 16.66];

function getInitialDebitRate(channel: CardChannel, brand: CardBrand): number | null {
  if (channel === 'LINK') return null; // Indisponível no Link de Pagamento
  if (brand === 'Visa' || brand === 'Mastercard') return 1.37;
  if (brand === 'Elo') return 2.58;
  return null; // American Express e Hipercard indisponíveis no débito
}

function getInitialCreditRates(channel: CardChannel, brand: CardBrand): number[] {
  if (channel === 'LINK') return LINK_CREDIT;
  if (brand === 'Visa' || brand === 'Mastercard') return VISA_MASTER_POS_CREDIT;
  return ELO_AMEX_HIPER_POS_CREDIT;
}

export function runFeesMigration(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS card_fee_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      operator_name TEXT NOT NULL DEFAULT 'InfinitePay',
      pass_through_default INTEGER NOT NULL DEFAULT 1,
      max_installments INTEGER NOT NULL DEFAULT 12,
      min_installment_cents INTEGER NOT NULL DEFAULT 1000,
      allow_absorb_fee_admin_only INTEGER NOT NULL DEFAULT 1,
      active_version INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      updated_by TEXT
    );

    CREATE TABLE IF NOT EXISTS card_fee_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      operator_name TEXT NOT NULL DEFAULT 'InfinitePay',
      channel TEXT NOT NULL,
      brand TEXT NOT NULL,
      modality TEXT NOT NULL,
      installments INTEGER NOT NULL,
      rate_percent REAL,
      active INTEGER NOT NULL DEFAULT 1,
      version INTEGER NOT NULL DEFAULT 1,
      effective_from TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      updated_by TEXT,
      UNIQUE(operator_name, channel, brand, modality, installments)
    );

    CREATE TABLE IF NOT EXISTS card_fee_audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rule_id INTEGER,
      action TEXT NOT NULL,
      operator_name TEXT NOT NULL DEFAULT 'InfinitePay',
      channel TEXT,
      brand TEXT,
      modality TEXT,
      installments INTEGER,
      old_rate_percent REAL,
      new_rate_percent REAL,
      old_active INTEGER,
      new_active INTEGER,
      version INTEGER NOT NULL DEFAULT 1,
      reason TEXT,
      changed_by TEXT NOT NULL,
      changed_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS card_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      origin_type TEXT NOT NULL,
      origin_id INTEGER,
      sale_id INTEGER,
      os_id INTEGER,
      payment_id INTEGER,
      customer_id INTEGER,
      customer_name TEXT,
      operator_name TEXT NOT NULL DEFAULT 'InfinitePay',
      channel TEXT NOT NULL,
      brand TEXT NOT NULL,
      modality TEXT NOT NULL,
      installments INTEGER NOT NULL DEFAULT 1,
      pass_through INTEGER NOT NULL DEFAULT 1,
      rate_percent REAL NOT NULL,
      rule_version INTEGER NOT NULL DEFAULT 1,
      original_amount_cents INTEGER NOT NULL,
      gross_charged_cents INTEGER NOT NULL,
      surcharge_cents INTEGER NOT NULL DEFAULT 0,
      expected_fee_cents INTEGER NOT NULL,
      expected_net_cents INTEGER NOT NULL,
      actual_received_cents INTEGER,
      reconciliation_status TEXT NOT NULL DEFAULT 'PENDENTE',
      reconciled_at TEXT,
      reconciled_by TEXT,
      reconciliation_note TEXT,
      absorb_reason TEXT,
      nsu_code TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_card_fee_rules_lookup
      ON card_fee_rules (operator_name, channel, brand, modality, installments);
    CREATE INDEX IF NOT EXISTS idx_card_tx_created
      ON card_transactions (created_at);
    CREATE INDEX IF NOT EXISTS idx_card_tx_status
      ON card_transactions (reconciliation_status);
    CREATE INDEX IF NOT EXISTS idx_card_tx_origin
      ON card_transactions (origin_type, origin_id);
  `);

  const now = new Date().toISOString();

  // Seed default settings if missing
  const existingSettings = db.prepare(`SELECT id FROM card_fee_settings WHERE id = 1`).get();
  if (!existingSettings) {
    db.prepare(`
      INSERT INTO card_fee_settings (
        id, operator_name, pass_through_default, max_installments,
        min_installment_cents, allow_absorb_fee_admin_only, active_version, updated_at, updated_by
      ) VALUES (1, 'InfinitePay', 1, 12, 1000, 1, 1, ?, 'Sistema (Seed Oficial InfinitePay)')
    `).run(now);
  }

  // Seed official InfinitePay rules if table is empty
  const rulesCount = (db.prepare(`SELECT COUNT(*) as c FROM card_fee_rules`).get() as any)?.c || 0;
  if (rulesCount === 0) {
    const insertRule = db.prepare(`
      INSERT INTO card_fee_rules (
        operator_name, channel, brand, modality, installments,
        rate_percent, active, version, effective_from, updated_at, updated_by
      ) VALUES ('InfinitePay', ?, ?, ?, ?, ?, ?, 1, ?, ?, 'Sistema (Seed Oficial InfinitePay)')
    `);

    const channels: CardChannel[] = ['POS', 'INFINITETAP', 'LINK'];
    const seedTx = db.transaction(() => {
      for (const channel of channels) {
        for (const brand of CARD_BRANDS) {
          // Débito (1x)
          const debitRate = getInitialDebitRate(channel, brand);
          insertRule.run(channel, brand, 'DEBITO', 1, debitRate, debitRate !== null ? 1 : 0, now, now);

          // Crédito (1x..12x)
          const creditRates = getInitialCreditRates(channel, brand);
          for (let i = 1; i <= 12; i++) {
            const rate = creditRates[i - 1] ?? null;
            insertRule.run(channel, brand, 'CREDITO', i, rate, rate !== null ? 1 : 0, now, now);
          }
        }
      }
    });
    seedTx();
  }
}
