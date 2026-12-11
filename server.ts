import express, { Request, Response, NextFunction } from "express";
import { createServer as createViteServer } from "vite";
import Database from "better-sqlite3";
import path from "path";
import { fileURLToPath } from "url";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import cookieParser from "cookie-parser";
import { createClient } from "@supabase/supabase-js";
import "dotenv/config";
import fs from "fs";
import * as XLSX from "xlsx";
import cors from 'cors';
import compression from 'compression';
import { GoogleGenAI } from "@google/genai";
import { createAIRouter } from "./server/modules/ai/ai.routes.js";
import { createAIInstructionsRouter } from "./server/modules/ai-instructions/ai-instructions.routes.js";
import { runFinancialMigration, toCents, fromCents, normalizePaymentMethod, computeDueStatus, computePaymentStatus, normalizeDateYMD, getTodayYMD } from "./server/modules/financial/financial.migration.js";
import { FinancialService, FinancialValidationError } from "./server/modules/financial/financial.service.js";
import { createFinancialRouter } from "./server/modules/financial/financial.routes.js";
import { runCatalogMigration } from "./server/modules/catalog/catalog.migration.js";
import { CatalogService } from "./server/modules/catalog/catalog.service.js";
import { createPublicCatalogRouter, createAdminCatalogRouter } from "./server/modules/catalog/catalog.routes.js";
import { runFeesMigration } from "./server/modules/fees/fees.migration.js";
import { FeesService } from "./server/modules/fees/fees.service.js";
import { createPublicFeesRouter, createAdminFeesRouter } from "./server/modules/fees/fees.routes.js";
import { runServicesMigration } from "./server/modules/services/services.migration.js";
import { ServicesService } from "./server/modules/services/services.service.js";
import { createServicesCenterRouter } from "./server/modules/services/services.routes.js";
import { runOzzyMigration } from "./server/modules/ozzy/ozzy.migration.js";
import { OzzyService } from "./server/modules/ozzy/ozzy.service.js";
import { createOzzyRouter } from "./server/modules/ozzy/ozzy.routes.js";
import { createSmartCadastroRouter } from "./server/modules/smart-cadastro/smart-cadastro.routes.js";
import { createInventoryProRouter } from "./server/modules/inventory-pro/inventory-pro.routes.js";
import OpenAI from "openai";
import { sanitizeOpenAIError } from "./server/modules/ozzy/ozzy.openai.js";
import { Jimp } from "jimp";
import jsQR from "jsqr";
import { readBarcodesFromImageFile } from "zxing-wasm";
import crypto from "crypto";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Test if DB is writable and verify volume persistence
try {
  const dbPathTest = process.env.DB_PATH || "./kombat_moto_backup.db";
  const resolvedDbPath = path.resolve(dbPathTest);
  fs.accessSync(path.dirname(resolvedDbPath), fs.constants.W_OK);
  console.log(`[DB] Database path: ${resolvedDbPath}`);
  console.log(`[DB] Persistent volume directory is writable: ${path.dirname(resolvedDbPath)}`);
} catch (e) {
  console.error(`[DB] CRITICAL: Database directory is NOT writable!`, e);
}

const JWT_SECRET = process.env.JWT_SECRET || "kombat-moto-secret-key-2024";

const dbPath = process.env.DB_PATH || "./kombat_moto_backup.db";
const db = new Database(dbPath);

// Otimizações de altíssima performance para SQLite
try {
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('cache_size = -64000'); // 64 MB de cache em memória
  db.pragma('temp_store = MEMORY');
  db.pragma('mmap_size = 268435456'); // 256 MB memory-mapped I/O
  console.log('[DB PERFORMANCE] Pragmas WAL, NORMAL e Cache aplicados com sucesso!');
} catch (pragmaErr) {
  console.warn('[DB PERFORMANCE] Erro ao aplicar pragmas:', pragmaErr);
}

// App Roles & Granular Permissions System
export type AppRole = 'ADMIN' | 'GERENTE' | 'VENDEDOR' | 'MECANICO' | 'CONSULTA';

export const normalizeRole = (role?: any): AppRole => {
  if (!role) return 'CONSULTA';
  const clean = String(role).trim().toUpperCase();
  if (clean === 'ADMIN' || clean === 'ADMINISTRADOR') return 'ADMIN';
  if (clean === 'GERENTE') return 'GERENTE';
  if (clean === 'VENDEDOR' || clean === 'BALCAO' || clean === 'ATENDENTE') return 'VENDEDOR';
  if (clean === 'MECANICO' || clean === 'MECÂNICO') return 'MECANICO';
  if (clean === 'FINANCEIRO') return 'GERENTE';
  if (clean === 'CONSULTA') return 'CONSULTA';
  return 'CONSULTA';
};

export const ROLE_PERMISSIONS: Record<AppRole, string[]> = {
  ADMIN: [
    'sales:create', 'sales:cancel', 'sales:discount',
    'receivables:collect', 'financial:manage', 'financial:view',
    'os:create', 'os:update', 'os:cancel',
    'stock:view', 'stock:adjust', 'stock:view_cost',
    'customers:view_sensitive', 'users:manage', 'settings:manage'
  ],
  GERENTE: [
    'sales:create', 'sales:cancel', 'sales:discount',
    'receivables:collect', 'financial:manage', 'financial:view',
    'os:create', 'os:update',
    'stock:view', 'stock:adjust', 'stock:view_cost',
    'customers:view_sensitive'
  ],
  VENDEDOR: [
    'sales:create', 'sales:cancel', 'sales:discount',
    'receivables:collect',
    'os:create',
    'stock:view',
    'customers:view_sensitive'
  ],
  MECANICO: [
    'os:create', 'os:update',
    'stock:view'
  ],
  CONSULTA: [
    'stock:view'
  ]
};

export const hasPermission = (userOrRole: any, permission: string): boolean => {
  if (!userOrRole) return false;
  const role = typeof userOrRole === 'string' ? userOrRole : userOrRole?.role;
  const normRole = normalizeRole(role);
  if (normRole === 'ADMIN') return true;

  if (typeof userOrRole === 'object' && userOrRole !== null) {
    try {
      const custom = typeof userOrRole.custom_permissions === 'string'
        ? JSON.parse(userOrRole.custom_permissions)
        : userOrRole.custom_permissions;
      if (custom && custom[permission] !== undefined) {
        return !!custom[permission];
      }
    } catch (e) {}
  }

  const permissions = ROLE_PERMISSIONS[normRole] || [];
  if (permissions.includes(permission)) return true;

  // Granular mappings for Cobrança V4.0
  if (permission === 'cobranca:view') return permissions.includes('receivables:collect') || permissions.includes('financial:view');
  if (permission === 'cobranca:send') return permissions.includes('receivables:collect');
  if (permission === 'cobranca:pay') return permissions.includes('receivables:collect') || permissions.includes('financial:manage');
  if (permission === 'cobranca:discount') return permissions.includes('sales:discount') || permissions.includes('financial:manage');
  if (permission === 'cobranca:negotiate') return permissions.includes('financial:manage');
  if (permission === 'cobranca:settings') return permissions.includes('settings:manage');
  if (permission === 'cobranca:export') return permissions.includes('financial:view');

  return false;
};

// Extend Express Request type to include user with AppRole and correlationId
declare global {
  namespace Express {
    interface Request {
      user?: { 
        id: number; 
        username: string; 
        name?: string; 
        role: AppRole; 
        custom_permissions?: any;
      };
      correlationId?: string;
    }
  }
}

// Initialize Database
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS label_configurations (
    id TEXT PRIMARY KEY,
    name TEXT,
    config_json TEXT,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS customers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    cpf TEXT,
    whatsapp TEXT NOT NULL,
    address TEXT,
    neighborhood TEXT,
    zip_code TEXT,
    image_url TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users (id)
  );

  CREATE TABLE IF NOT EXISTS motorcycles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    customer_id INTEGER NOT NULL,
    plate TEXT NOT NULL,
    model TEXT NOT NULL,
    current_km INTEGER DEFAULT 0,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users (id),
    FOREIGN KEY (customer_id) REFERENCES customers (id)
  );

  CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    description TEXT NOT NULL,
    sku TEXT,
    barcode TEXT,
    purchase_price REAL DEFAULT 0,
    sale_price REAL NOT NULL,
    stock INTEGER DEFAULT 0,
    unit TEXT DEFAULT 'Unitário',
    category TEXT,
    image_url TEXT,
    application TEXT,
    distributor TEXT,
    alt_code TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users (id)
  );

  CREATE TABLE IF NOT EXISTS mechanics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    commission_rate REAL DEFAULT 50,
    active BOOLEAN DEFAULT 1,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users (id)
  );

  CREATE TABLE IF NOT EXISTS fixed_services (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    price REAL NOT NULL,
    payout REAL DEFAULT 0,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users (id)
  );

  CREATE TABLE IF NOT EXISTS sales (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    customer_id INTEGER,
    customer_name TEXT,
    labor_value REAL DEFAULT 0,
    commission REAL DEFAULT 0,
    mechanic_id INTEGER,
    mechanic_name TEXT,
    total REAL NOT NULL,
    payment_method TEXT,
    payment_status TEXT,
    due_date TEXT,
    paid_date TEXT,
    type TEXT DEFAULT 'Balcão',
    date TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users (id),
    FOREIGN KEY (customer_id) REFERENCES customers (id),
    FOREIGN KEY (mechanic_id) REFERENCES mechanics (id)
  );

  CREATE TABLE IF NOT EXISTS sale_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sale_id TEXT NOT NULL,
    product_id INTEGER,
    description TEXT,
    quantity INTEGER NOT NULL,
    price REAL NOT NULL,
    type TEXT DEFAULT 'Peça',
    FOREIGN KEY (sale_id) REFERENCES sales (id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS quotes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    customer_id INTEGER,
    motorcycle_details TEXT,
    total_value REAL NOT NULL,
    observations TEXT,
    warranty_terms TEXT,
    validity_days INTEGER DEFAULT 7,
    status TEXT DEFAULT 'Pendente',
    items TEXT, -- Stored as JSON string
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users (id)
  );

  CREATE TABLE IF NOT EXISTS leads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    customer_name TEXT NOT NULL,
    whatsapp TEXT,
    interest TEXT,
    status TEXT DEFAULT 'Novo',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users (id)
  );

  CREATE TABLE IF NOT EXISTS distributors (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    contact TEXT,
    whatsapp TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users (id)
  );

  CREATE TABLE IF NOT EXISTS purchase_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    distributor_id INTEGER,
    total_value REAL DEFAULT 0,
    status TEXT DEFAULT 'Pendente',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users (id),
    FOREIGN KEY (distributor_id) REFERENCES distributors (id)
  );

  CREATE TABLE IF NOT EXISTS purchase_order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    purchase_order_id INTEGER NOT NULL,
    description TEXT,
    quantity INTEGER,
    price REAL,
    FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders (id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS cash_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    opened_at TEXT DEFAULT CURRENT_TIMESTAMP,
    closed_at TEXT,
    opening_balance REAL DEFAULT 0,
    closing_balance REAL,
    status TEXT DEFAULT 'Aberto',
    FOREIGN KEY (user_id) REFERENCES users (id)
  );

  CREATE TABLE IF NOT EXISTS cash_transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    session_id INTEGER,
    type TEXT, -- 'Entrada' or 'Saída'
    amount REAL NOT NULL,
    description TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users (id),
    FOREIGN KEY (session_id) REFERENCES cash_sessions (id)
  );

  CREATE TABLE IF NOT EXISTS registered_services (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    base_price REAL DEFAULT 0,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users (id)
  );

  CREATE TABLE IF NOT EXISTS credit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    customer_id INTEGER NOT NULL,
    original_value REAL NOT NULL,
    due_date TEXT NOT NULL,
    status TEXT DEFAULT 'Aberto',
    FOREIGN KEY (user_id) REFERENCES users (id),
    FOREIGN KEY (customer_id) REFERENCES customers (id)
  );

  CREATE TABLE IF NOT EXISTS accounts_payable (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    fornecedor TEXT NOT NULL,
    valor REAL NOT NULL,
    due_date TEXT NOT NULL,
    linha_digitavel TEXT,
    codigo_pix TEXT,
    status TEXT DEFAULT 'Pendente',
    paid_date TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users (id)
  );

  CREATE TABLE IF NOT EXISTS short_links (
    code TEXT PRIMARY KEY,
    url TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS ai_conversations (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    title TEXT,
    module TEXT,
    status TEXT DEFAULT 'active',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users (id)
  );

  CREATE TABLE IF NOT EXISTS ai_messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT,
    tool_name TEXT,
    metadata TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (conversation_id) REFERENCES ai_conversations (id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS ai_audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    module TEXT,
    action TEXT,
    tool_name TEXT,
    query_summary TEXT,
    result_count INTEGER,
    model TEXT,
    duration_ms INTEGER,
    success BOOLEAN,
    error_message TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users (id)
  );

  CREATE TABLE IF NOT EXISTS ai_instructions (
    id TEXT PRIMARY KEY,
    tenant_id INTEGER,
    company_id INTEGER,
    title TEXT NOT NULL,
    description TEXT,
    content TEXT NOT NULL,
    category TEXT,
    instruction_type TEXT,
    priority TEXT,
    status TEXT DEFAULT 'rascunho',
    is_global BOOLEAN DEFAULT 0,
    valid_from TEXT,
    valid_until TEXT,
    created_by INTEGER,
    updated_by INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    published_at TEXT
  );

  CREATE TABLE IF NOT EXISTS ai_instruction_modules (
    id TEXT PRIMARY KEY,
    instruction_id TEXT NOT NULL,
    module TEXT,
    route TEXT,
    FOREIGN KEY (instruction_id) REFERENCES ai_instructions (id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS ai_instruction_keywords (
    id TEXT PRIMARY KEY,
    instruction_id TEXT NOT NULL,
    keyword TEXT NOT NULL,
    FOREIGN KEY (instruction_id) REFERENCES ai_instructions (id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS ai_instruction_versions (
    id TEXT PRIMARY KEY,
    instruction_id TEXT NOT NULL,
    version_number INTEGER,
    content TEXT NOT NULL,
    changed_by INTEGER,
    change_reason TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (instruction_id) REFERENCES ai_instructions (id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS ai_instruction_usage_logs (
    id TEXT PRIMARY KEY,
    instruction_id TEXT NOT NULL,
    tenant_id INTEGER,
    user_id INTEGER,
    module TEXT,
    route TEXT,
    question TEXT,
    relevance_score REAL,
    used_at TEXT DEFAULT CURRENT_TIMESTAMP,
    success BOOLEAN,
    FOREIGN KEY (instruction_id) REFERENCES ai_instructions (id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS ai_instruction_feedback (
    id TEXT PRIMARY KEY,
    tenant_id INTEGER,
    user_id INTEGER,
    conversation_id TEXT,
    message_id TEXT,
    feedback_type TEXT,
    comment TEXT,
    status TEXT DEFAULT 'pending',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS ai_dictionary (
    id TEXT PRIMARY KEY,
    tenant_id INTEGER,
    term TEXT NOT NULL,
    meaning TEXT NOT NULL,
    synonyms TEXT,
    category TEXT,
    status TEXT DEFAULT 'active',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  -- Novas Tabelas de Auditoria, Segurança e Controle de Migrações
  CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT DEFAULT CURRENT_TIMESTAMP,
    checksum TEXT
  );

  CREATE TABLE IF NOT EXISTS backup_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    backup_name TEXT NOT NULL,
    file_size INTEGER NOT NULL,
    sha256_hash TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS login_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ip_address TEXT UNIQUE NOT NULL,
    attempts_count INTEGER DEFAULT 1,
    locked_until TEXT,
    last_attempt_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    correlation_id TEXT,
    user_id INTEGER,
    username TEXT,
    role TEXT,
    action TEXT NOT NULL,
    module TEXT NOT NULL,
    record_id TEXT,
    before_state TEXT,
    after_state TEXT,
    reason TEXT,
    ip_address TEXT,
    user_agent TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS single_use_tokens (
    id TEXT PRIMARY KEY,
    doc_type TEXT NOT NULL,
    doc_id TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS product_variants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    sku TEXT,
    barcode TEXT,
    original_code TEXT,
    alt_code TEXT,
    purchase_price REAL DEFAULT 0,
    sale_price REAL NOT NULL,
    sale_price_credit REAL DEFAULT 0,
    sale_price_wholesale REAL DEFAULT 0,
    stock INTEGER DEFAULT 0,
    min_stock INTEGER DEFAULT 0,
    location TEXT,
    sector TEXT,
    shelf TEXT,
    image_url TEXT,
    status TEXT DEFAULT 'Ativo',
    attribute_combination TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users (id)
  );

  CREATE TABLE IF NOT EXISTS product_attributes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS product_attribute_values (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    attribute_id INTEGER NOT NULL,
    value TEXT NOT NULL,
    FOREIGN KEY (attribute_id) REFERENCES product_attributes (id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS product_applications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL,
    brand TEXT NOT NULL,
    model TEXT NOT NULL,
    engine_cc TEXT,
    year_start TEXT,
    year_end TEXT,
    version TEXT,
    notes TEXT,
    FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS product_suppliers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL,
    supplier_name TEXT NOT NULL,
    supplier_code TEXT,
    lead_time_days INTEGER DEFAULT 0,
    last_cost REAL DEFAULT 0,
    FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS product_stock_movements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    product_id INTEGER NOT NULL,
    variant_id INTEGER,
    type TEXT NOT NULL, -- 'ENTRADA', 'SAIDA', 'VENDA', 'CANCELAMENTO', 'AJUSTE', 'DEVOLUCAO'
    quantity INTEGER NOT NULL,
    previous_stock INTEGER,
    new_stock INTEGER,
    reason TEXT,
    reference_id TEXT, -- sale_id, os_id, etc.
    username TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE CASCADE,
    FOREIGN KEY (variant_id) REFERENCES product_variants (id) ON DELETE SET NULL,
    FOREIGN KEY (user_id) REFERENCES users (id)
  );
`);

// Helper to perform verifiable pre-migration backup
function performPreMigrationBackup(version: number) {
  try {
    const activeDbPath = process.env.DB_PATH || "./kombat_moto_backup.db";
    const resolvedPath = path.resolve(activeDbPath);
    if (!fs.existsSync(resolvedPath)) return;

    const backupDir = path.dirname(resolvedPath);
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const backupFileName = `kombat_backup_v${version}_${ts}.db`;
    const backupFilePath = path.join(backupDir, backupFileName);

    fs.copyFileSync(resolvedPath, backupFilePath);

    const fileBuffer = fs.readFileSync(backupFilePath);
    const hash = crypto.createHash('sha256').update(fileBuffer).digest('hex');
    const fileSize = fileBuffer.length;

    db.prepare(`
      INSERT INTO backup_logs (backup_name, file_size, sha256_hash, status)
      VALUES (?, ?, ?, 'SUCCESS')
    `).run(backupFileName, fileSize, hash);

    console.log(`[BACKUP] Backup pré-migração v${version} criado: ${backupFileName} (${fileSize} bytes, SHA256: ${hash.substring(0, 16)}...)`);

    // Rotação: manter até 5 cópias locais mais recentes
    try {
      const files = fs.readdirSync(backupDir).filter(f => f.startsWith('kombat_backup_v') && f.endsWith('.db'));
      if (files.length > 5) {
        files.sort().slice(0, files.length - 5).forEach(oldFile => {
          try {
            fs.unlinkSync(path.join(backupDir, oldFile));
            console.log(`[BACKUP ROTATION] Removido backup excedente: ${oldFile}`);
          } catch (e) {}
        });
      }
    } catch (rotErr) {
      console.error("[BACKUP ROTATION ERROR]", rotErr);
    }
  } catch (err) {
    console.error("[BACKUP ERROR] Falha ao criar backup pré-migração:", err);
  }
}

// Helper to safely create indices only if all columns exist
function createIndexSafely(database: any, indexName: string, tableName: string, columns: string[]) {
  try {
    const tableExists = database.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(tableName);
    if (!tableExists) return;
    const tableInfo = database.prepare(`PRAGMA table_info(${tableName})`).all() as any[];
    const colNames = tableInfo.map((c: any) => c.name);
    const allColsExist = columns.every(col => colNames.includes(col));
    if (allColsExist) {
      database.exec(`CREATE INDEX IF NOT EXISTS ${indexName} ON ${tableName}(${columns.join(', ')});`);
      console.log(`[DB INDEX] Índice ${indexName} validado em ${tableName}`);
    } else {
      console.warn(`[DB INDEX] Ignorando índice ${indexName}: Colunas faltantes em ${tableName} (Esperadas: ${columns.join(', ')} / Existentes: ${colNames.join(', ')})`);
    }
  } catch (e: any) {
    console.error(`[DB INDEX ERROR] Erro ao criar índice ${indexName}:`, e.message);
  }
}

// Migration scripts for missing columns
const migrations = [
  "ALTER TABLE sales ADD COLUMN moto_details TEXT",
  "ALTER TABLE sales ADD COLUMN service_description TEXT",
  "ALTER TABLE sales ADD COLUMN status TEXT DEFAULT 'Concluído'",
  "ALTER TABLE sales ADD COLUMN paid_total REAL DEFAULT 0",
  "ALTER TABLE sales ADD COLUMN customer_id INTEGER",
  "ALTER TABLE sales ADD COLUMN customer_name TEXT",
  "ALTER TABLE sales ADD COLUMN labor_value REAL DEFAULT 0",
  "ALTER TABLE sales ADD COLUMN commission REAL DEFAULT 0",
  "ALTER TABLE sales ADD COLUMN mechanic_id INTEGER",
  "ALTER TABLE sales ADD COLUMN mechanic_name TEXT",
  "ALTER TABLE sales ADD COLUMN total REAL DEFAULT 0",
  "ALTER TABLE sales ADD COLUMN payment_method TEXT",
  "ALTER TABLE sales ADD COLUMN payment_status TEXT",
  "ALTER TABLE sales ADD COLUMN due_date TEXT",
  "ALTER TABLE sales ADD COLUMN paid_date TEXT",
  "ALTER TABLE sales ADD COLUMN type TEXT",
  "ALTER TABLE sales ADD COLUMN date TEXT",
  "ALTER TABLE sales ADD COLUMN motorcycle_id INTEGER",
  "ALTER TABLE sales ADD COLUMN motorcycle_km INTEGER",
  "ALTER TABLE sales ADD COLUMN whatsapp TEXT",
  "ALTER TABLE sales ADD COLUMN cancelled_at TEXT",
  "ALTER TABLE sales ADD COLUMN cancelled_by INTEGER",
  "ALTER TABLE sales ADD COLUMN cancel_reason TEXT",
  "ALTER TABLE sale_items ADD COLUMN type TEXT DEFAULT 'Peça'",
  "ALTER TABLE users ADD COLUMN active BOOLEAN DEFAULT 1",
  "ALTER TABLE products ADD COLUMN image_url2 TEXT",
  "ALTER TABLE products ADD COLUMN image_url3 TEXT",
  "ALTER TABLE products ADD COLUMN image_url4 TEXT",
  "ALTER TABLE products ADD COLUMN brand TEXT",
  "ALTER TABLE products ADD COLUMN location TEXT",
  "ALTER TABLE products ADD COLUMN application TEXT",
  "ALTER TABLE products ADD COLUMN category TEXT",
  "ALTER TABLE customers ADD COLUMN nickname TEXT",
  "ALTER TABLE customers ADD COLUMN cnpj TEXT",
  "ALTER TABLE customers ADD COLUMN image_url TEXT",
  "ALTER TABLE registered_services ADD COLUMN category TEXT",
  "ALTER TABLE quotes ADD COLUMN motorcycle_details TEXT",
  "ALTER TABLE quotes ADD COLUMN customer_id INTEGER",
  "ALTER TABLE quotes ADD COLUMN customer_name TEXT",
  "ALTER TABLE quotes ADD COLUMN items TEXT",
  "ALTER TABLE quotes ADD COLUMN cancelled_at TEXT",
  "ALTER TABLE quotes ADD COLUMN cancelled_by INTEGER",
  "ALTER TABLE quotes ADD COLUMN cancel_reason TEXT",
  "ALTER TABLE leads ADD COLUMN company TEXT",
  "ALTER TABLE leads ADD COLUMN value REAL DEFAULT 0",
  "ALTER TABLE leads ADD COLUMN priority TEXT DEFAULT 'Média'",
  "ALTER TABLE leads ADD COLUMN phone TEXT",
  "ALTER TABLE leads ADD COLUMN name TEXT",
  "ALTER TABLE products ADD COLUMN distributor TEXT",
  "ALTER TABLE products ADD COLUMN alt_code TEXT",
  "ALTER TABLE products ADD COLUMN sale_price_credit REAL DEFAULT 0",
  "ALTER TABLE sales ADD COLUMN charge_type TEXT DEFAULT 'vista'",
  "ALTER TABLE quotes ADD COLUMN charge_type TEXT DEFAULT 'vista'",
  "ALTER TABLE orcamentos ADD COLUMN charge_type TEXT DEFAULT 'vista'",
  "ALTER TABLE orcamentos ADD COLUMN cancelled_at TEXT",
  "ALTER TABLE orcamentos ADD COLUMN cancelled_by INTEGER",
  "ALTER TABLE orcamentos ADD COLUMN cancel_reason TEXT",
  "ALTER TABLE servicos_oficina ADD COLUMN charge_type TEXT DEFAULT 'vista'",
  "ALTER TABLE servicos_oficina ADD COLUMN cancelled_at TEXT",
  "ALTER TABLE servicos_oficina ADD COLUMN cancelled_by INTEGER",
  "ALTER TABLE servicos_oficina ADD COLUMN cancel_reason TEXT",
  "ALTER TABLE accounts_payable ADD COLUMN cancelled_at TEXT",
  "ALTER TABLE accounts_payable ADD COLUMN cancelled_by INTEGER",
  "ALTER TABLE accounts_payable ADD COLUMN cancel_reason TEXT",
  "ALTER TABLE credit ADD COLUMN sale_id TEXT",
  "ALTER TABLE credit ADD COLUMN os_id INTEGER",
  "ALTER TABLE credit ADD COLUMN parcel_number INTEGER DEFAULT 1",
  "ALTER TABLE credit ADD COLUMN total_parcels INTEGER DEFAULT 1",
  "ALTER TABLE credit ADD COLUMN identifier TEXT",
  "ALTER TABLE products ADD COLUMN sale_price_wholesale REAL DEFAULT 0",
  "ALTER TABLE products ADD COLUMN has_variants INTEGER DEFAULT 0",
  "ALTER TABLE products ADD COLUMN min_stock INTEGER DEFAULT 0",
  "ALTER TABLE products ADD COLUMN sector TEXT",
  "ALTER TABLE products ADD COLUMN shelf TEXT",
  "ALTER TABLE products ADD COLUMN ncm TEXT",
  "ALTER TABLE products ADD COLUMN cest TEXT",
  "ALTER TABLE products ADD COLUMN cfop TEXT",
  "ALTER TABLE products ADD COLUMN origin TEXT",
  "ALTER TABLE products ADD COLUMN icms_cst TEXT",
  "ALTER TABLE products ADD COLUMN status TEXT DEFAULT 'Ativo'",
  "ALTER TABLE sale_items ADD COLUMN variant_id INTEGER",
  "ALTER TABLE sale_items ADD COLUMN variant_description TEXT",
  "ALTER TABLE orcamento_itens ADD COLUMN variant_id INTEGER",
  "ALTER TABLE orcamento_itens ADD COLUMN variant_description TEXT",
  "ALTER TABLE servico_pecas ADD COLUMN variant_id INTEGER",
  "ALTER TABLE servico_pecas ADD COLUMN variant_description TEXT",
  "ALTER TABLE cash_transactions ADD COLUMN reversed_from_id INTEGER",
  "ALTER TABLE cash_transactions ADD COLUMN is_reversed BOOLEAN DEFAULT 0"
];

// Check version 1 migration status
try {
  const migV1 = db.prepare("SELECT version FROM schema_migrations WHERE version = 1").get();
  if (!migV1) {
    performPreMigrationBackup(1);
    migrations.forEach(m => {
      try { db.exec(m); } catch (e) {}
    });
    db.prepare("INSERT INTO schema_migrations (version, name) VALUES (1, 'Initial Security and Soft-Delete Columns')").run();
    console.log("[MIGRATION] Migração v1 aplicada com sucesso!");
  } else {
    // Already applied, run any safe missing column checks
    migrations.forEach(m => {
      try { db.exec(m); } catch (e) {}
    });
  }
} catch (migErr) {
  console.error("[MIGRATION ERROR]", migErr);
}

// Criação segura de índices inspecionando colunas reais via PRAGMA table_info
createIndexSafely(db, "idx_sales_user_date", "sales", ["user_id", "date"]);
createIndexSafely(db, "idx_sales_customer", "sales", ["customer_id"]);
createIndexSafely(db, "idx_sale_items_sale", "sale_items", ["sale_id"]);
createIndexSafely(db, "idx_credit_customer_status", "credit", ["customer_id", "status"]);
createIndexSafely(db, "idx_products_user_desc", "products", ["user_id", "description"]);
createIndexSafely(db, "idx_products_sku", "products", ["user_id", "sku"]);
createIndexSafely(db, "idx_products_barcode", "products", ["user_id", "barcode"]);
createIndexSafely(db, "idx_products_alt_code", "products", ["user_id", "alt_code"]);
createIndexSafely(db, "idx_products_brand", "products", ["user_id", "brand"]);
createIndexSafely(db, "idx_products_application", "products", ["user_id", "application"]);
createIndexSafely(db, "idx_customers_user_name", "customers", ["user_id", "name"]);
createIndexSafely(db, "idx_customers_whatsapp", "customers", ["user_id", "whatsapp"]);
createIndexSafely(db, "idx_customers_cpf", "customers", ["user_id", "cpf"]);
createIndexSafely(db, "idx_motorcycles_customer", "motorcycles", ["customer_id"]);
createIndexSafely(db, "idx_motorcycles_plate", "motorcycles", ["plate"]);
createIndexSafely(db, "idx_audit_logs_corr", "audit_logs", ["correlation_id"]);
createIndexSafely(db, "idx_single_use_tokens", "single_use_tokens", ["id"]);
createIndexSafely(db, "idx_variants_product", "product_variants", ["product_id"]);
createIndexSafely(db, "idx_variants_user", "product_variants", ["user_id"]);
createIndexSafely(db, "idx_variants_sku", "product_variants", ["user_id", "sku"]);
createIndexSafely(db, "idx_variants_barcode", "product_variants", ["user_id", "barcode"]);
createIndexSafely(db, "idx_applications_product", "product_applications", ["product_id"]);
createIndexSafely(db, "idx_suppliers_product", "product_suppliers", ["product_id"]);
createIndexSafely(db, "idx_stock_mov_product", "product_stock_movements", ["product_id"]);
createIndexSafely(db, "idx_stock_mov_variant", "product_stock_movements", ["variant_id"]);

// Migração rápida para desintoxicar produtos com Base64 gigante na tabela products
try {
  const heavyProducts = db.prepare("SELECT id, image_url, image_url2, image_url3, image_url4 FROM products WHERE (image_url LIKE 'data:%' AND LENGTH(image_url) > 500) OR (image_url2 LIKE 'data:%' AND LENGTH(image_url2) > 500) OR (image_url3 LIKE 'data:%' AND LENGTH(image_url3) > 500) OR (image_url4 LIKE 'data:%' AND LENGTH(image_url4) > 500)").all() as any[];
  if (heavyProducts.length > 0) {
    console.log(`[OPTIMIZATION] Encontrados ${heavyProducts.length} produtos com imagens pesadas. Migrando para short_links...`);
    const insertShort = db.prepare("INSERT OR REPLACE INTO short_links (code, url) VALUES (?, ?)");
    const updateProd = db.prepare("UPDATE products SET image_url = ?, image_url2 = ?, image_url3 = ?, image_url4 = ? WHERE id = ?");
    
    const migrateTransaction = db.transaction((prods: any[]) => {
      for (const p of prods) {
        const processField = (val: string | null) => {
          if (val && val.startsWith('data:') && val.length > 500) {
            const code = crypto.randomBytes(4).toString('hex');
            insertShort.run(code, val);
            return `/s/${code}`;
          }
          return val;
        };

        const u1 = processField(p.image_url);
        const u2 = processField(p.image_url2);
        const u3 = processField(p.image_url3);
        const u4 = processField(p.image_url4);

        updateProd.run(u1, u2, u3, u4, p.id);
      }
    });

    migrateTransaction(heavyProducts);
    console.log(`[OPTIMIZATION] Migração de imagens concluída com sucesso! Banco desintoxicado.`);
  }
} catch (migErr) {
  console.error('[OPTIMIZATION ERROR] Erro na migração de imagens pesadas:', migErr);
}

try { db.exec("UPDATE leads SET name = customer_name WHERE name IS NULL"); } catch (e) {}
try { db.exec("ALTER TABLE customers ADD COLUMN city TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE customers ADD COLUMN credit_limit REAL DEFAULT 0"); } catch (e) {}
try { db.exec("ALTER TABLE customers ADD COLUMN fine_rate REAL DEFAULT 2"); } catch (e) {}
try { db.exec("ALTER TABLE customers ADD COLUMN interest_rate REAL DEFAULT 1"); } catch (e) {}
try { db.exec("ALTER TABLE mechanics ADD COLUMN commission_rate REAL DEFAULT 50"); } catch (e) {}

// Migrações e Integridade da Tabela users (RBAC Granular & Segurança)
try { db.exec("ALTER TABLE users ADD COLUMN name TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE users ADD COLUMN email TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE users ADD COLUMN phone TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE users ADD COLUMN role TEXT DEFAULT 'VENDEDOR'"); } catch (e) {}
try { db.exec("ALTER TABLE users ADD COLUMN active BOOLEAN DEFAULT 1"); } catch (e) {}
try { db.exec("ALTER TABLE users ADD COLUMN custom_permissions TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE users ADD COLUMN session_version INTEGER DEFAULT 1"); } catch (e) {}
try { db.exec("ALTER TABLE users ADD COLUMN last_login_at TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE users ADD COLUMN created_by INTEGER"); } catch (e) {}
try { db.exec("ALTER TABLE users ADD COLUMN updated_at TEXT"); } catch (e) {}

try {
  db.exec(`
    UPDATE users SET role = 'ADMIN' WHERE UPPER(role) IN ('ADMINISTRADOR', 'ADMIN');
    UPDATE users SET role = 'GERENTE' WHERE UPPER(role) = 'GERENTE';
    UPDATE users SET role = 'VENDEDOR' WHERE UPPER(role) IN ('VENDEDOR', 'BALCAO', 'ATENDENTE');
    UPDATE users SET role = 'MECANICO' WHERE UPPER(role) IN ('MECANICO', 'MECÂNICO');
    UPDATE users SET role = 'CONSULTA' WHERE UPPER(role) = 'CONSULTA';
    UPDATE users SET role = 'ADMIN' WHERE role IS NULL OR role = '' OR created_by IS NULL;
    UPDATE users SET active = 1 WHERE active IS NULL;
    UPDATE users SET name = username WHERE name IS NULL OR name = '';
    UPDATE users SET session_version = 1 WHERE session_version IS NULL;
  `);
} catch (e) {}

try { db.exec("ALTER TABLE customers ADD COLUMN credit_status TEXT DEFAULT 'LIBERADO'"); } catch (e) {}
try { db.exec("ALTER TABLE customers ADD COLUMN blocked_for_sales INTEGER DEFAULT 0"); } catch (e) {}
try { db.exec("ALTER TABLE customers ADD COLUMN manual_unblocked INTEGER DEFAULT 0"); } catch (e) {}
try {
  // Garante que o cliente Bruno Sargi e clientes liberados fiquem desbloqueados de imediato
  db.exec("UPDATE customers SET manual_unblocked = 1, credit_status = 'DESBLOQUEADO', blocked_for_sales = 0 WHERE name LIKE '%BRUNO SARGI%'");
} catch (e) {}
try {
  db.exec("DELETE FROM collection_history WHERE credit_id IN (SELECT id FROM credit WHERE sale_id IN (SELECT id FROM sales WHERE status = 'Cancelado' OR payment_status = 'Cancelado' OR cancelled_at IS NOT NULL))");
  db.exec("DELETE FROM credit WHERE sale_id IN (SELECT id FROM sales WHERE status = 'Cancelado' OR payment_status = 'Cancelado' OR cancelled_at IS NOT NULL)");
  db.exec("DELETE FROM sale_items WHERE sale_id IN (SELECT id FROM sales WHERE status = 'Cancelado' OR payment_status = 'Cancelado' OR cancelled_at IS NOT NULL)");
  db.exec("DELETE FROM sales WHERE status = 'Cancelado' OR payment_status = 'Cancelado' OR cancelled_at IS NOT NULL");
  db.exec("UPDATE agendamentos SET sale_id = NULL WHERE sale_id IS NOT NULL AND sale_id NOT IN (SELECT id FROM sales)");
} catch (e) {}
try { db.exec("UPDATE credit SET status = 'Pago' WHERE sale_id IN (SELECT id FROM sales WHERE payment_status = 'Pago') AND status != 'Pago'"); } catch (e) {}
try { db.exec("DELETE FROM collection_history WHERE credit_id IN (SELECT id FROM credit WHERE sale_id IS NOT NULL AND sale_id NOT IN (SELECT id FROM sales))"); } catch (e) {}
try { db.exec("DELETE FROM credit WHERE sale_id IS NOT NULL AND sale_id NOT IN (SELECT id FROM sales)"); } catch (e) {}
try { db.exec("DELETE FROM collection_history WHERE credit_id IN (SELECT id FROM credit WHERE sale_id IN (SELECT id FROM sales WHERE payment_method != 'Fiado' AND charge_type != 'credito_30_dias' AND payment_status != 'Pendente'))"); } catch (e) {}
try { db.exec("DELETE FROM credit WHERE sale_id IN (SELECT id FROM sales WHERE payment_method != 'Fiado' AND charge_type != 'credito_30_dias' AND payment_status != 'Pendente')"); } catch (e) {}

// Unified Financial Migration runs safely below after base columns exist (non-destructive, preserves original_value & paid_total)
try { db.exec("ALTER TABLE customers ADD COLUMN credit_block_reason TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE customers ADD COLUMN credit_blocked_at TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE customers ADD COLUMN credit_blocked_by INTEGER"); } catch (e) {}
try { db.exec("ALTER TABLE customers ADD COLUMN billing_day INTEGER"); } catch (e) {}
try { db.exec("ALTER TABLE customers ADD COLUMN person_type TEXT DEFAULT 'Fisica'"); } catch (e) {}
try { db.exec("ALTER TABLE customers ADD COLUMN secondary_phone TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE customers ADD COLUMN email TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE customers ADD COLUMN number TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE customers ADD COLUMN complement TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE customers ADD COLUMN state TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE customers ADD COLUMN financial_notes TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE customers ADD COLUMN general_notes TEXT"); } catch (e) {}

try { db.exec("ALTER TABLE credit ADD COLUMN promise_date TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE credit ADD COLUMN promise_amount REAL"); } catch (e) {}
try { db.exec("ALTER TABLE credit ADD COLUMN collection_status TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE credit ADD COLUMN last_collection_at TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE credit ADD COLUMN next_collection_at TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE credit ADD COLUMN interest_applied REAL DEFAULT 0"); } catch (e) {}
try { db.exec("ALTER TABLE credit ADD COLUMN fine_applied REAL DEFAULT 0"); } catch (e) {}
try { db.exec("ALTER TABLE credit ADD COLUMN discount_applied REAL DEFAULT 0"); } catch (e) {}
try { db.exec("ALTER TABLE credit ADD COLUMN paid_value REAL DEFAULT 0"); } catch (e) {}

// Migrations for cash_sessions
try { db.exec("ALTER TABLE cash_sessions ADD COLUMN notes TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE cash_sessions ADD COLUMN expected_balance REAL DEFAULT 0"); } catch (e) {}

// Migrations for purchase_orders and purchase_order_items
try { db.exec("ALTER TABLE purchase_orders ADD COLUMN order_number TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE purchase_orders ADD COLUMN distributor_name TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE purchase_orders ADD COLUMN representative_name TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE purchase_orders ADD COLUMN whatsapp TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE purchase_orders ADD COLUMN delivery_forecast TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE purchase_orders ADD COLUMN payment_terms TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE purchase_orders ADD COLUMN notes TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE purchase_orders ADD COLUMN subtotal REAL DEFAULT 0"); } catch (e) {}
try { db.exec("ALTER TABLE purchase_orders ADD COLUMN discount REAL DEFAULT 0"); } catch (e) {}
try { db.exec("ALTER TABLE purchase_orders ADD COLUMN shipping REAL DEFAULT 0"); } catch (e) {}
try { db.exec("ALTER TABLE purchase_orders ADD COLUMN total_items INTEGER DEFAULT 0"); } catch (e) {}
try { db.exec("ALTER TABLE purchase_orders ADD COLUMN total_units REAL DEFAULT 0"); } catch (e) {}
try { db.exec("ALTER TABLE purchase_orders ADD COLUMN has_unquoted_items INTEGER DEFAULT 0"); } catch (e) {}
try { db.exec("ALTER TABLE purchase_orders ADD COLUMN cancelled_at TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE purchase_orders ADD COLUMN cancelled_reason TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE purchase_orders ADD COLUMN updated_at TEXT"); } catch (e) {}

try { db.exec("ALTER TABLE purchase_order_items ADD COLUMN product_id INTEGER"); } catch (e) {}
try { db.exec("ALTER TABLE purchase_order_items ADD COLUMN code TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE purchase_order_items ADD COLUMN brand TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE purchase_order_items ADD COLUMN application TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE purchase_order_items ADD COLUMN unit TEXT DEFAULT 'UN'"); } catch (e) {}
try { db.exec("ALTER TABLE purchase_order_items ADD COLUMN item_notes TEXT"); } catch (e) {}
try { db.exec("ALTER TABLE purchase_order_items ADD COLUMN is_manual INTEGER DEFAULT 0"); } catch (e) {}
try { db.exec("ALTER TABLE purchase_order_items ADD COLUMN subtotal REAL"); } catch (e) {}
try { db.exec("ALTER TABLE purchase_order_items ADD COLUMN item_order INTEGER DEFAULT 0"); } catch (e) {}

try {
  db.exec("UPDATE purchase_orders SET order_number = printf('%06d', id) WHERE order_number IS NULL OR order_number = ''");
} catch (e) {}

  db.exec(`
    CREATE TABLE IF NOT EXISTS collection_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      customer_id INTEGER NOT NULL,
      credit_id INTEGER,
      action_type TEXT NOT NULL,
      message TEXT,
      channel TEXT,
      status TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      metadata TEXT
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS collection_settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER DEFAULT 1,
      reminder_days INTEGER DEFAULT 3,
      first_collection_days INTEGER DEFAULT 1,
      strong_collection_days INTEGER DEFAULT 15,
      block_days INTEGER DEFAULT 30,
      grave_days INTEGER DEFAULT 45,
      admin_days INTEGER DEFAULT 60,
      default_fine REAL DEFAULT 2,
      default_interest REAL DEFAULT 1,
      auto_unblock INTEGER DEFAULT 1
    )
  `);
  // Regra de crédito estrita da Kombat Moto Peças: bloqueio aos 30 dias (a partir do 31º dia)
  try { db.exec("UPDATE collection_settings SET block_days = 30 WHERE block_days != 30"); } catch(e) {}
  try { db.exec("ALTER TABLE collection_settings ADD COLUMN second_collection_days INTEGER DEFAULT 7"); } catch(e) {}
  try { db.exec("ALTER TABLE collection_settings ADD COLUMN stages_config TEXT"); } catch(e) {}
  try { db.exec("ALTER TABLE collection_settings ADD COLUMN pix_key TEXT DEFAULT '12.802.931/0001-92'"); } catch(e) {}
  try { db.exec("ALTER TABLE collection_settings ADD COLUMN pix_type TEXT DEFAULT 'CNPJ'"); } catch(e) {}
  try { db.exec("ALTER TABLE collection_settings ADD COLUMN whatsapp_templates TEXT"); } catch(e) {}
  try { db.exec("ALTER TABLE credit ADD COLUMN agreement_id INTEGER"); } catch(e) {}
  try { db.exec("ALTER TABLE credit ADD COLUMN notes TEXT"); } catch(e) {}

  db.exec(`
    CREATE TABLE IF NOT EXISTS credit_agreements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      customer_id INTEGER NOT NULL,
      original_total REAL NOT NULL,
      discount_authorized REAL DEFAULT 0,
      down_payment REAL DEFAULT 0,
      negotiated_total REAL NOT NULL,
      installments_count INTEGER NOT NULL,
      first_due_date TEXT NOT NULL,
      status TEXT DEFAULT 'Ativo',
      observation TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS credit_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      customer_id INTEGER NOT NULL,
      amount_paid REAL NOT NULL,
      discount_applied REAL DEFAULT 0,
      fine_applied REAL DEFAULT 0,
      interest_applied REAL DEFAULT 0,
      payment_method TEXT NOT NULL,
      payment_date TEXT DEFAULT CURRENT_TIMESTAMP,
      received_by TEXT,
      receipt_number TEXT,
      observation TEXT,
      notes_settled TEXT
    );
  `);

  // --- CRM Table Initializations ---
  db.exec(`
    CREATE TABLE IF NOT EXISTS clientes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      nome TEXT NOT NULL,
      telefone TEXT NOT NULL,
      cpf_cnpj TEXT,
      cidade TEXT,
      endereco TEXT,
      modelo_moto TEXT,
      ano_moto TEXT,
      placa_moto TEXT,
      observacoes TEXT,
      status TEXT DEFAULT 'Novo',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users (id)
    );

    CREATE TABLE IF NOT EXISTS atendimentos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      cliente_id INTEGER NOT NULL,
      status TEXT DEFAULT 'Novo',
      atendente_name TEXT,
      observacoes TEXT,
      last_contact TEXT DEFAULT CURRENT_TIMESTAMP,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users (id),
      FOREIGN KEY (cliente_id) REFERENCES clientes (id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS conversas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      atendimento_id INTEGER NOT NULL,
      sender TEXT NOT NULL,
      message TEXT NOT NULL,
      observacoes TEXT,
      status TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users (id),
      FOREIGN KEY (atendimento_id) REFERENCES atendimentos (id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS orcamentos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      cliente_id INTEGER,
      customer_name TEXT NOT NULL,
      whatsapp TEXT NOT NULL,
      motorcycle_details TEXT,
      motorcycle_year TEXT,
      service_description TEXT,
      labor_value REAL DEFAULT 0,
      discount REAL DEFAULT 0,
      total_value REAL NOT NULL,
      payment_method TEXT,
      observacoes TEXT,
      status TEXT DEFAULT 'Pendente',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users (id),
      FOREIGN KEY (cliente_id) REFERENCES clientes (id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS orcamento_itens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      orcamento_id INTEGER NOT NULL,
      description TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      unit_value REAL NOT NULL,
      total_value REAL NOT NULL,
      observacoes TEXT,
      status TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (orcamento_id) REFERENCES orcamentos (id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS servicos_oficina (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      cliente_id INTEGER,
      customer_name TEXT NOT NULL,
      whatsapp TEXT NOT NULL,
      motorcycle_details TEXT,
      motorcycle_year TEXT,
      motorcycle_plate TEXT,
      service_requested TEXT NOT NULL,
      mechanic_id INTEGER,
      mechanic_name TEXT,
      status TEXT DEFAULT 'Aguardando avaliação',
      entry_date TEXT DEFAULT CURRENT_TIMESTAMP,
      delivery_forecast TEXT,
      labor_value REAL DEFAULT 0,
      parts_value REAL DEFAULT 0,
      total_value REAL DEFAULT 0,
      observacoes TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users (id),
      FOREIGN KEY (cliente_id) REFERENCES clientes (id) ON DELETE SET NULL,
      FOREIGN KEY (mechanic_id) REFERENCES mechanics (id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS servico_pecas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      servico_id INTEGER NOT NULL,
      product_id INTEGER,
      description TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      price REAL NOT NULL,
      observacoes TEXT,
      status TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (servico_id) REFERENCES servicos_oficina (id) ON DELETE CASCADE,
      FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS mensagens_prontas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      observacoes TEXT,
      status TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users (id)
    );

    CREATE TABLE IF NOT EXISTS tags (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL UNIQUE,
      color TEXT,
      observacoes TEXT,
      status TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users (id)
    );

    CREATE TABLE IF NOT EXISTS cliente_tags (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cliente_id INTEGER NOT NULL,
      tag_id INTEGER NOT NULL,
      observacoes TEXT,
      status TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (cliente_id) REFERENCES clientes (id) ON DELETE CASCADE,
      FOREIGN KEY (tag_id) REFERENCES tags (id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS relatorios (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      type TEXT,
      content TEXT,
      observacoes TEXT,
      status TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users (id)
    );

    CREATE TABLE IF NOT EXISTS followups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      cliente_id INTEGER NOT NULL,
      type TEXT NOT NULL,
      observacoes TEXT,
      status TEXT DEFAULT 'Pendente',
      due_date TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users (id),
      FOREIGN KEY (cliente_id) REFERENCES clientes (id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS ai_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      user_id INTEGER NOT NULL,
      cliente_id INTEGER,
      acao TEXT NOT NULL,
      origem TEXT NOT NULL,
      resumo TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users (id)
    );
  `);

  // CRM Migrations
  try { db.exec("ALTER TABLE users ADD COLUMN role TEXT DEFAULT 'Administrador'"); } catch (e) {}

  // Seed default tags
  try {
    const count = db.prepare("SELECT COUNT(*) as cnt FROM tags").get() as any;
    if (count.cnt === 0) {
      const insertTag = db.prepare("INSERT INTO tags (user_id, name, color) VALUES (1, ?, ?)");
      const defaultTags = [
        ['Cliente novo', 'bg-blue-100 text-blue-800 border-blue-200'],
        ['Cliente fiel', 'bg-emerald-100 text-emerald-800 border-emerald-200'],
        ['Procura peça', 'bg-purple-100 text-purple-800 border-purple-200'],
        ['Procura serviço', 'bg-indigo-100 text-indigo-800 border-indigo-200'],
        ['Orçamento quente', 'bg-rose-100 text-rose-800 border-rose-200'],
        ['Orçamento frio', 'bg-slate-100 text-slate-800 border-slate-200'],
        ['Aguardando pagamento', 'bg-amber-100 text-amber-800 border-amber-200'],
        ['Moto na oficina', 'bg-cyan-100 text-cyan-800 border-cyan-200'],
        ['Comprar depois', 'bg-teal-100 text-teal-800 border-teal-200'],
        ['Cliente de pneus', 'bg-orange-100 text-orange-800 border-orange-200'],
        ['Cliente de óleo', 'bg-lime-100 text-lime-800 border-lime-200'],
        ['Cliente de bateria', 'bg-yellow-100 text-yellow-800 border-yellow-200'],
        ['Cliente de motor', 'bg-violet-100 text-violet-800 border-violet-200'],
        ['Cliente inadimplente', 'bg-red-100 text-red-800 border-red-200']
      ];
      defaultTags.forEach(([name, color]) => {
        try { insertTag.run(name, color); } catch (e) {}
      });
      console.log("[DB] Default tags seeded successfully");
    }
  } catch (e) {
    console.error("Error seeding default tags:", e);
  }

  // Seed default quick messages
  try {
    const count = db.prepare("SELECT COUNT(*) as cnt FROM mensagens_prontas").get() as any;
    if (count.cnt === 0) {
      const insertMsg = db.prepare("INSERT INTO mensagens_prontas (user_id, category, title, content) VALUES (1, ?, ?, ?)");
      const defaultMsgs = [
        ['Saudação inicial', 'Saudação Geral', 'Olá! Seja bem-vindo à Kombat Moto Peças 🏍️\nMe diga o modelo e ano da sua moto e qual peça ou serviço você precisa.'],
        ['Pedido de dados', 'Solicitação de Cadastro', 'Para agilizar seu atendimento, me envie por favor:\nNome:\nModelo da moto:\nAno:\nPeça ou serviço que precisa:'],
        ['Orçamento enviado', 'Orçamentos', 'Olá, [NOME]! Tudo certo?\nSegue seu orçamento da Kombat Moto Peças:\n\nMoto: [MOTO]\nPeça/Serviço: [DESCRIÇÃO]\nValor das peças: R$ [VALOR]\nMão de obra: R$ [VALOR]\nTotal: R$ [TOTAL]\n\nForma de pagamento: Pix, dinheiro ou cartão.\nCartão em até 3x sem juros. Até 12x com acréscimo.\n\nKombat Moto Peças\nRua Paraná, 342, Centro, Andirá – PR\nWhatsApp: 43 3538-4537'],
        ['Cobrança de retorno', 'Acompanhamento', 'Olá! Passando para saber se conseguiu analisar o orçamento que te enviei. Ficamos no aguardo!'],
        ['Serviço aprovado', 'Serviço Oficina', 'Olá, [NOME]! Seu serviço foi aprovado e já iniciamos a manutenção da sua moto. Te avisamos assim que estiver pronta!'],
        ['Moto pronta', 'Serviço Oficina', 'Olá, [NOME]! Sua moto já está pronta para retirada. 🏍️\n\nKombat Moto Peças\nRua Paraná, 342, Centro, Andirá – PR\nWhatsApp: 43 3538-4537'],
        ['Pós-venda', 'Acompanhamento', 'Olá, [NOME]! Passando para saber se ficou tudo certo com sua moto. Qualquer coisa, estamos à disposição. 🏍️'],
        ['Promoções', 'Marketing', 'Olá! Temos promoções especiais de peças e serviços esta semana na Kombat Moto Peças! Venha conferir!'],
        ['Cliente fiel', 'Marketing', 'Olá, [NOME]! Como você é um cliente especial, preparamos um desconto exclusivo para sua próxima revisão!'],
        ['Aviso de pagamento', 'Financeiro', 'Olá! Passando para lembrar sobre o pagamento pendente. Qualquer dúvida sobre a forma de pagamento, estamos à disposição.'],
        ['Aviso de não vendemos fiado', 'Financeiro', 'Prezado cliente, informamos que para manter nossos preços baixos e a qualidade no atendimento, não realizamos vendas no fiado. Agradecemos a compreensão!']
      ];
      defaultMsgs.forEach(([title, category, content]) => {
        insertMsg.run(category, title, content);
      });
      console.log("[DB] Default quick messages seeded successfully");
    }
  } catch (e) {
    console.error("Error seeding quick messages:", e);
  }

  // Migrate legacy customers and motorcycles to flat 'clientes' table
  try {
    const countClientes = db.prepare("SELECT COUNT(*) as cnt FROM clientes").get() as any;
    if (countClientes.cnt === 0) {
      db.exec(`
        INSERT INTO clientes (id, user_id, nome, telefone, cpf_cnpj, cidade, endereco, modelo_moto, placa_moto, status, created_at)
        SELECT 
          c.id, 
          c.user_id, 
          c.name, 
          c.whatsapp, 
          COALESCE(c.cpf, c.cnpj) as cpf_cnpj, 
          c.city, 
          c.address, 
          m.model as modelo_moto, 
          m.plate as placa_moto, 
          'Cliente ativo' as status,
          c.created_at
        FROM customers c
        LEFT JOIN (
          SELECT customer_id, model, plate, MIN(id) 
          FROM motorcycles 
          GROUP BY customer_id
        ) m ON c.id = m.customer_id;
      `);
      console.log("[DB] Legacy customers migrated to 'clientes' successfully");
    }
  } catch (e) {
    console.error("Error migrating legacy customers to clientes:", e);
  }

async function startServer() {
  const app = express();
  const PORT = process.env.PORT ? parseInt(process.env.PORT) : 3001;

  app.set('trust proxy', 1);

  // Security Headers Middleware
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (process.env.NODE_ENV === 'production') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  // Correlation ID Middleware
  app.use((req, res, next) => {
    const correlationId = (req.headers['x-correlation-id'] as string) || crypto.randomUUID();
    (req as any).correlationId = correlationId;
    res.setHeader('X-Correlation-ID', correlationId);
    next();
  });

  app.use(cors({
    origin: (origin, callback) => callback(null, true),
    credentials: true
  }));
  app.use(compression());
  app.use(express.json({ limit: "100mb" }));
  app.use(express.urlencoded({ limit: "100mb", extended: true }));
  app.use(cookieParser());

  // Logging Middleware com Correlation ID
  app.use((req, res, next) => {
    const corr = (req as any).correlationId || '-';
    console.log(`[${new Date().toISOString()}] [${corr}] ${req.method} ${req.url}`);
    next();
  });

  // Helper to robustly parse due_date in any format (ISO, YYYY-MM-DD, DD/MM/YYYY)
  const parseDueDateToDate = (dateStr: any): Date | null => {
    if (!dateStr) return null;
    try {
      const str = String(dateStr).trim();
      if (str.includes('/')) {
        const parts = str.split('/');
        if (parts.length === 3) {
          const d = parseInt(parts[0], 10);
          const m = parseInt(parts[1], 10);
          const y = parseInt(parts[2], 10);
          if (!isNaN(d) && !isNaN(m) && !isNaN(y)) return new Date(y, m - 1, d);
        }
      }
      const clean = str.includes('T') ? str.split('T')[0] : str;
      if (clean.includes('-')) {
        const parts = clean.split('-');
        if (parts.length === 3) {
          const y = parseInt(parts[0], 10);
          const m = parseInt(parts[1], 10);
          const d = parseInt(parts[2], 10);
          if (!isNaN(y) && !isNaN(m) && !isNaN(d)) return new Date(y, m - 1, d);
        }
      }
      const d = new Date(str);
      return isNaN(d.getTime()) ? null : d;
    } catch {
      return null;
    }
  };

  // Helper to check if a customer has debts overdue by MORE THAN 30 days (Bloqueio automático a partir do 31º dia)
  // FONTE ÚNICA DE VERDADE: consulta diretamente os saldos reais da tabela `credit`
  const checkIfCustomerHasOverdueOver30 = (customerId: number | string): boolean => {
    try {
      const cid = parseInt(String(customerId), 10);
      if (!cid) return false;

      // Se o cliente foi DESBLOQUEADO pelo administrador, a decisão manual prevalece e ele NÃO é bloqueado
      try {
        const cust = db.prepare("SELECT credit_status, blocked_for_sales, manual_unblocked FROM customers WHERE id = ?").get(cid) as any;
        if (cust) {
          if (cust.manual_unblocked === 1 || cust.credit_status === 'DESBLOQUEADO' || cust.credit_status === 'LIBERADO_MANUAL') {
            return false;
          }
          if (cust.blocked_for_sales === 1 || cust.credit_status === 'BLOQUEADO' || cust.credit_status === 'BLOQUEADO_MANUAL') {
            return true;
          }
        }
      } catch (custCheckErr) {}

      const todayYMD = getTodayYMD();

      // Checa tabela unificada `credit` (fonte única de verdade para dívidas)
      const openCredits = db.prepare(`
        SELECT due_date, original_value, original_cents, additions_cents, discounts_cents,
               fine_applied, interest_applied, discount_applied, paid_value, paid_cents, balance_cents, status, payment_status
        FROM credit
        WHERE customer_id = ?
          AND (payment_status IS NULL OR payment_status IN ('EM_ABERTO', 'PARCIALMENTE_PAGO'))
          AND status NOT IN ('Pago', 'Cancelado', 'Negociado')
          AND cancelled_at IS NULL
      `).all(cid) as any[];

      for (const c of openCredits) {
        const origCents = c.original_cents !== null && c.original_cents !== undefined ? Number(c.original_cents) : toCents(c.original_value);
        const addCents = c.additions_cents !== null && c.additions_cents !== undefined ? Number(c.additions_cents) : (toCents(c.fine_applied) + toCents(c.interest_applied));
        const discCents = c.discounts_cents !== null && c.discounts_cents !== undefined ? Number(c.discounts_cents) : toCents(c.discount_applied);
        const paidCents = c.paid_cents !== null && c.paid_cents !== undefined ? Number(c.paid_cents) : toCents(c.paid_value);
        const balCents = Math.max(0, origCents + addCents - discCents - paidCents);
        if (balCents <= 0) continue;
        const due = computeDueStatus(c.due_date, balCents, 'EM_ABERTO', todayYMD);
        if (due.days_overdue > 30) return true; // Bloqueia a partir do 31º dia
      }

      return false;
    } catch (err) {
      console.error("[Credit Check Error]", err);
      return false;
    }
  };

  // Helper to calculate interest over remaining balance (NEVER over original_value when partially paid!)
  const calculateCreditUpdate = (item: any) => {
    const origCents = item.original_cents !== null && item.original_cents !== undefined ? Number(item.original_cents) : toCents(item.original_value);
    const addCents = item.additions_cents !== null && item.additions_cents !== undefined ? Number(item.additions_cents) : (toCents(item.fine_applied) + toCents(item.interest_applied));
    const discCents = item.discounts_cents !== null && item.discounts_cents !== undefined ? Number(item.discounts_cents) : toCents(item.discount_applied);
    const paidCents = item.paid_cents !== null && item.paid_cents !== undefined ? Number(item.paid_cents) : toCents(item.paid_value);
    const isCancelled = item.payment_status === 'CANCELADO' || item.status === 'Cancelado' || item.status === 'Negociado' || !!item.cancelled_at;
    const balCents = isCancelled ? 0 : Math.max(0, origCents + addCents - discCents - paidCents);
    const pStatus = computePaymentStatus(balCents, paidCents, isCancelled);
    const due = computeDueStatus(item.due_date, balCents, pStatus);
    const balance = fromCents(balCents);

    if (pStatus === 'QUITADO' || pStatus === 'CANCELADO' || balCents <= 0) {
      return { ...item, balance, paid_value: fromCents(paidCents), payment_status: pStatus, due_status: due.due_status, total_updated: 0, fine: 0, interest: 0, days_late: 0 };
    }

    if (due.is_overdue) {
      const fine = Number((balance * 0.02).toFixed(2));
      const interest = Number((balance * (0.00033 * due.days_overdue)).toFixed(2));
      const totalUpdated = Number((balance + fine + interest).toFixed(2));
      return {
        ...item,
        balance,
        paid_value: fromCents(paidCents),
        payment_status: pStatus,
        due_status: due.due_status,
        fine,
        interest,
        days_late: due.days_overdue,
        total_updated: totalUpdated
      };
    }

    return { ...item, balance, paid_value: fromCents(paidCents), payment_status: pStatus, due_status: due.due_status, total_updated: balance, fine: 0, interest: 0, days_late: 0 };
  };

  // Rate Limiting Persistente via SQLite
  const checkLoginRateLimit = (ip: string): { allowed: boolean; retryAfter?: number } => {
    try {
      const now = new Date();
      const record = db.prepare("SELECT * FROM login_attempts WHERE ip_address = ?").get(ip) as any;
      if (record && record.locked_until) {
        const lockedUntil = new Date(record.locked_until);
        if (lockedUntil > now) {
          const remainingSeconds = Math.ceil((lockedUntil.getTime() - now.getTime()) / 1000);
          return { allowed: false, retryAfter: remainingSeconds };
        }
      }
      return { allowed: true };
    } catch (e) {
      return { allowed: true };
    }
  };

  const recordFailedLogin = (ip: string) => {
    try {
      const now = new Date();
      const record = db.prepare("SELECT * FROM login_attempts WHERE ip_address = ?").get(ip) as any;
      if (!record) {
        db.prepare("INSERT INTO login_attempts (ip_address, attempts_count, last_attempt_at) VALUES (?, 1, ?)").run(ip, now.toISOString());
      } else {
        const newCount = (record.attempts_count || 0) + 1;
        let lockedUntil: string | null = null;
        if (newCount >= 5) {
          // Bloqueia por 15 minutos (900s)
          lockedUntil = new Date(now.getTime() + 15 * 60 * 1000).toISOString();
        }
        db.prepare("UPDATE login_attempts SET attempts_count = ?, locked_until = ?, last_attempt_at = ? WHERE ip_address = ?").run(newCount, lockedUntil, now.toISOString(), ip);
      }
    } catch (e) {}
  };

  const resetLoginAttempts = (ip: string) => {
    try {
      db.prepare("DELETE FROM login_attempts WHERE ip_address = ?").run(ip);
    } catch (e) {}
  };

  // Sanitizador de Auditoria: remove dados confidenciais (senhas, tokens, hashes)
  const sanitizeAuditData = (obj: any): any => {
    if (!obj || typeof obj !== 'object') return obj;
    if (Array.isArray(obj)) return obj.map(sanitizeAuditData);
    const sensitiveKeys = ['password', 'token', 'secret', 'jwt', 'api_key', 'authorization', 'card_number', 'cvv'];
    const cleaned: Record<string, any> = {};
    for (const [key, value] of Object.entries(obj)) {
      if (sensitiveKeys.some(s => key.toLowerCase().includes(s))) {
        cleaned[key] = '[REDACTED]';
      } else if (typeof value === 'object' && value !== null) {
        cleaned[key] = sanitizeAuditData(value);
      } else {
        cleaned[key] = value;
      }
    }
    return cleaned;
  };

  const logAudit = (params: {
    correlation_id?: string;
    user_id: number;
    username: string;
    role: string;
    action: string;
    module: string;
    record_id?: string | number;
    before_state?: any;
    after_state?: any;
    reason?: string;
    ip_address?: string;
    user_agent?: string;
  }) => {
    try {
      db.prepare(`
        INSERT INTO audit_logs (
          correlation_id, user_id, username, role, action, module, record_id, 
          before_state, after_state, reason, ip_address, user_agent
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        params.correlation_id || null,
        params.user_id,
        params.username,
        params.role,
        params.action,
        params.module,
        params.record_id ? String(params.record_id) : null,
        params.before_state ? JSON.stringify(sanitizeAuditData(params.before_state)) : null,
        params.after_state ? JSON.stringify(sanitizeAuditData(params.after_state)) : null,
        params.reason || null,
        params.ip_address || null,
        params.user_agent || null
      );
    } catch (auditErr) {
      console.error("[AUDIT LOG ERROR]", auditErr);
    }
  };

  // Garantir Usuário Administrador no Banco com Integridade e Segurança
  // Em bancos já existentes (totalUsers > 0), nenhuma senha é alterada.
  // Em bancos novos/vazios, exige ADMIN_INITIAL_PASSWORD com no mínimo 12 caracteres (sem senha padrão).
  try {
    const totalUsers = (db.prepare("SELECT COUNT(*) as count FROM users").get() as any)?.count || 0;
    const activeAdmins = (db.prepare("SELECT COUNT(*) as count FROM users WHERE role = 'ADMIN' AND active = 1").get() as any)?.count || 0;

    if (totalUsers === 0) {
      const initialPassword = String(process.env.ADMIN_INITIAL_PASSWORD || "").trim();
      if (initialPassword.length < 12) {
        throw new Error(
          "Inicialização bloqueada por segurança: defina a variável de ambiente ADMIN_INITIAL_PASSWORD com no mínimo 12 caracteres para criar o administrador inicial."
        );
      }
      const hashedPassword = bcrypt.hashSync(initialPassword, 12);
      db.prepare(`
        INSERT INTO users (id, name, username, password, role, active, session_version)
        VALUES (1, 'Administrador Geral', 'admin', ?, 'ADMIN', 1, 1)
      `).run(hashedPassword);
      console.log("[AUTH] Administrador inicial (admin) criado com segurança via ADMIN_INITIAL_PASSWORD. Remova a variável após o primeiro acesso.");
    } else if (activeAdmins === 0) {
      // Preserva integridade: se não há administradores ativos, assegura o primeiro usuário como ADMIN sem tocar em sua senha
      const firstUser = db.prepare("SELECT id, username FROM users ORDER BY id ASC LIMIT 1").get() as any;
      if (firstUser) {
        db.prepare("UPDATE users SET role = 'ADMIN', active = 1 WHERE id = ?").run(firstUser.id);
        console.log(`[AUTH] Conta ${firstUser.username} (ID: ${firstUser.id}) assegurada como Administrador.`);
      }
    }
  } catch (e) {
    console.error("[AUTH] Erro ao assegurar integridade do administrador:", e);
    throw e;
  }

  // =========================================================================
  // SEGURANÇA DEFINITIVA MOBILE v0.4.26 — SESSÕES AUTORIZADAS, PAREAMENTO E TRAVA DUPLA
  // =========================================================================
  db.exec(`
    CREATE TABLE IF NOT EXISTS mobile_authorized_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      jti TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL,
      username TEXT NOT NULL,
      device_label TEXT NOT NULL,
      scopes TEXT NOT NULL DEFAULT 'products:read,products:write',
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      expires_at TEXT NOT NULL,
      created_by INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      last_used_at TEXT,
      revoked_at TEXT,
      revoked_by INTEGER,
      revoke_reason TEXT
    );
    CREATE TABLE IF NOT EXISTS mobile_pairing_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code_hash TEXT NOT NULL UNIQUE,
      device_label TEXT NOT NULL,
      scopes TEXT NOT NULL DEFAULT 'products:read,products:write',
      created_by INTEGER NOT NULL,
      target_user_id INTEGER NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      used_jti TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mobile_security_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_by INTEGER,
      updated_at TEXT NOT NULL
    );
  `);

  const envNameBoot = String(process.env.RAILWAY_ENVIRONMENT_NAME || 'staging').toLowerCase();
  const defaultMobileWrite = envNameBoot === 'production' ? 'false' : 'true';
  db.prepare(`
    INSERT OR IGNORE INTO mobile_security_settings (key, value, updated_by, updated_at)
    VALUES ('mobile_product_write_enabled', ?, 0, ?)
  `).run(defaultMobileWrite, new Date().toISOString());

  const getMobileProductWriteSetting = (): boolean => {
    const row = db.prepare("SELECT value FROM mobile_security_settings WHERE key = 'mobile_product_write_enabled'").get() as any;
    return String(row?.value || 'false').toLowerCase() === 'true';
  };

  const pairingAttemptsMap = new Map<string, { count: number; resetAt: number }>();
  const checkPairingRateLimit = (ip: string): { allowed: boolean; retryAfter?: number } => {
    const now = Date.now();
    const entry = pairingAttemptsMap.get(ip);
    if (!entry || now > entry.resetAt) {
      return { allowed: true };
    }
    if (entry.count >= 5) {
      return { allowed: false, retryAfter: Math.ceil((entry.resetAt - now) / 1000) };
    }
    return { allowed: true };
  };
  const recordFailedPairingAttempt = (ip: string) => {
    const now = Date.now();
    const entry = pairingAttemptsMap.get(ip);
    if (!entry || now > entry.resetAt) {
      pairingAttemptsMap.set(ip, { count: 1, resetAt: now + 15 * 60 * 1000 });
    } else {
      entry.count += 1;
      pairingAttemptsMap.set(ip, entry);
    }
  };
  const resetPairingAttempts = (ip: string) => pairingAttemptsMap.delete(ip);

  // Política default-deny para sessões Mobile: apenas rotas explicitamente permitidas
  const isMobileRouteAllowed = (method: string, path: string, scopes: string[]): boolean => {
    const m = method.toUpperCase();
    const p = path.split('?')[0];

    // Status e logout da própria sessão Mobile
    if (m === 'GET' && (p === '/api/auth/me' || p === '/api/mobile/status')) return true;
    if (m === 'POST' && p === '/api/mobile/logout') return true;

    // Leitura de catálogo, detalhes, categorias, variações, fotos, lookup EAN e consumo Ozzy AI
    if (scopes.includes('products:read')) {
      if (m === 'GET' && (
        p === '/api/products' ||
        p === '/api/products/search' ||
        p === '/api/products/categories' ||
        p === '/api/categories' ||
        p === '/api/smart-cadastro/lookup-barcode' ||
        p === '/api/ozzy/engine/usage' ||
        /^\/api\/products\/\d+$/.test(p) ||
        /^\/api\/products\/\d+\/details$/.test(p) ||
        /^\/api\/products\/barcode\/[^/]+$/.test(p)
      )) return true;

      // Verificação de duplicidades e análise inteligente Ozzy AI (sem gravação)
      if (m === 'POST' && (
        p === '/api/products/check-duplicates' ||
        p === '/api/smart-cadastro/check-duplicates' ||
        p === '/api/smart-cadastro/interpret-ia' ||
        p.startsWith('/api/ai/')
      )) return true;
    }

    // Cadastro e edição de produtos (sujeito também à dupla trava em /api/products/erp-save)
    if (scopes.includes('products:write') && m === 'POST' && p === '/api/products/erp-save') {
      return true;
    }

    return false;
  };

  // Middleware Global Default-Deny para qualquer requisição /api com token Mobile
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const authHeader = req.headers['authorization'];
    const headerToken = authHeader ? authHeader.split(' ')[1] : undefined;
    const validHeaderToken = (headerToken && headerToken !== 'null' && headerToken !== 'undefined') ? headerToken : undefined;
    const token = validHeaderToken || req.cookies?.auth_token;
    if (!token) return next();

    try {
      const decoded = jwt.verify(token, JWT_SECRET) as any;
      if (decoded?.token_type !== 'mobile') return next();

      const jti = String(decoded.jti || '').trim();
      const mSession = jti
        ? (db.prepare("SELECT * FROM mobile_authorized_sessions WHERE jti = ?").get(jti) as any)
        : null;

      if (!mSession || mSession.status !== 'ACTIVE' || new Date(mSession.expires_at).getTime() <= Date.now()) {
        return res.status(401).json({
          error: "Sessão Mobile revogada ou expirada. Solicite um novo pareamento no ERP."
        });
      }

      const serverScopes = String(mSession.scopes || '')
        .split(',')
        .map((s: string) => s.trim())
        .filter(Boolean);

      if (!isMobileRouteAllowed(req.method, req.originalUrl || req.path, serverScopes)) {
        return res.status(403).json({
          error: "Acesso negado: esta operação não é permitida para sessões Mobile."
        });
      }
      return next();
    } catch {
      return next();
    }
  });

  // Middleware de Autenticação Estrita JWT (SEM BYPASS ANÔNIMO)
  const authenticateToken = (req: Request, res: Response, next: NextFunction) => {
    const authHeader = req.headers['authorization'];
    const headerToken = authHeader ? authHeader.split(' ')[1] : undefined;
    const validHeaderToken = (headerToken && headerToken !== 'null' && headerToken !== 'undefined') ? headerToken : undefined;
    const token = validHeaderToken || req.cookies?.auth_token;

    if (!token) {
      return res.status(401).json({ 
        error: "Acesso não autorizado: Faça login para acessar o sistema.",
        correlation_id: (req as any).correlationId
      });
    }

    try {
      const decoded = jwt.verify(token, JWT_SECRET) as any;
      const user = db.prepare(`
        SELECT id, name, username, email, phone, role, active, custom_permissions, session_version 
        FROM users 
        WHERE id = ?
      `).get(decoded.id) as any;

      if (!user || user.active === 0) {
        return res.status(401).json({ 
          error: "Usuário inativo ou inexistente.",
          correlation_id: (req as any).correlationId
        });
      }

      // Invalidação de sessão quando credenciais ou permissões foram alteradas
      if (decoded.sv && user.session_version && decoded.sv < user.session_version) {
        return res.status(401).json({
          error: "Sessão expirada devido à atualização de permissões ou credenciais. Por favor, realize login novamente.",
          correlation_id: (req as any).correlationId
        });
      }

      // Validação estrita de Sessão Mobile (server-side jti + status + expiração + default-deny)
      if (decoded.token_type === 'mobile') {
        const jti = String(decoded.jti || '').trim();
        if (!jti) {
          return res.status(401).json({
            error: "Sessão Mobile inválida (identificador ausente).",
            correlation_id: (req as any).correlationId
          });
        }
        const mSession = db.prepare(
          "SELECT * FROM mobile_authorized_sessions WHERE jti = ?"
        ).get(jti) as any;

        if (!mSession || mSession.status !== 'ACTIVE') {
          return res.status(401).json({
            error: "Sessão Mobile revogada pelo administrador. Solicite um novo pareamento.",
            correlation_id: (req as any).correlationId
          });
        }
        if (new Date(mSession.expires_at).getTime() <= Date.now()) {
          return res.status(401).json({
            error: "Sessão Mobile expirada. Solicite um novo pareamento no ERP.",
            correlation_id: (req as any).correlationId
          });
        }

        const serverScopes = String(mSession.scopes || '')
          .split(',')
          .map((s: string) => s.trim())
          .filter(Boolean);

        // Atualiza último acesso (best-effort)
        try {
          db.prepare("UPDATE mobile_authorized_sessions SET last_used_at = ? WHERE jti = ?")
            .run(new Date().toISOString(), jti);
        } catch {}

        // Política default-deny para Mobile: bloqueia Financeiro, PDV, O.S., Caixa, Exclusões, Admin, etc.
        if (!isMobileRouteAllowed(req.method, req.originalUrl || req.path, serverScopes)) {
          logAudit({
            correlation_id: (req as any).correlationId,
            user_id: user.id,
            username: user.username,
            role: normalizeRole(user.role),
            action: 'MOBILE_SCOPE_DENIED',
            entity: 'mobile_security',
            entity_id: jti,
            details: {
              method: req.method,
              path: (req.originalUrl || req.path).split('?')[0],
              device_label: mSession.device_label,
              scopes: serverScopes
            }
          });
          return res.status(403).json({
            error: "Acesso negado: esta operação não é permitida para sessões Mobile.",
            correlation_id: (req as any).correlationId
          });
        }

        req.user = {
          id: user.id,
          username: user.username,
          name: user.name || user.username,
          role: normalizeRole(user.role),
          custom_permissions: user.custom_permissions,
          client_type: 'mobile',
          token_type: 'mobile',
          jti,
          device_label: mSession.device_label,
          mobile_scopes: serverScopes
        } as any;
        return next();
      }

      // Rejeição de tokens legados sem token_type válido ('web' ou 'mobile') — v0.4.27
      if (decoded.token_type !== 'web') {
        return res.status(401).json({
          error: "Sessão legada expirada por atualização de segurança. Por favor, realize login novamente.",
          correlation_id: (req as any).correlationId
        });
      }

      req.user = { 
        id: user.id, 
        username: user.username,
        name: user.name || user.username,
        role: normalizeRole(user.role),
        custom_permissions: user.custom_permissions,
        client_type: 'web',
        token_type: 'web'
      } as any;
      next();
    } catch (err) {
      return res.status(401).json({ 
        error: "Sessão expirada ou token inválido. Por favor, faça login novamente.",
        correlation_id: (req as any).correlationId
      });
    }
  };

  // Middleware Restrito Exclusivo para Administradores
  const requireAdmin = (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ error: "Não autenticado", correlation_id: (req as any).correlationId });
    }
    const norm = normalizeRole(req.user.role);
    if (norm !== 'ADMIN') {
      return res.status(403).json({ 
        error: "ACESSO RESTRITO: Apenas usuários com perfil de Administrador têm permissão para acessar esta área.",
        correlation_id: (req as any).correlationId
      });
    }
    next();
  };

  // Middleware RBAC por Permissão Granular
  const requirePermission = (permission: string) => {
    return (req: Request, res: Response, next: NextFunction) => {
      if (!req.user) {
        return res.status(401).json({ error: "Não autenticado", correlation_id: (req as any).correlationId });
      }
      if (!hasPermission(req.user, permission)) {
        return res.status(403).json({ 
          error: `Acesso negado: Perfil '${req.user.role}' não possui permissão '${permission}'.`,
          correlation_id: (req as any).correlationId 
        });
      }
      next();
    };
  };

  // AI Router (Protegido por autenticação)
  app.use("/api/ai_assistant", authenticateToken, createAIRouter(db));
  app.use("/api/ai_instructions", authenticateToken, createAIInstructionsRouter(db));

  // Unified Financial Engine & Migration (Fonte Única de Verdade)
  const financialMigrationReport = runFinancialMigration(db);
  console.log('[FINANCIAL MIGRATION]', JSON.stringify({
    version: financialMigrationReport.version,
    alreadyApplied: financialMigrationReport.alreadyApplied,
    backfilledCreditsFromSales: financialMigrationReport.backfilledCreditsFromSales,
    normalizedCredits: financialMigrationReport.normalizedCredits,
    migratedLegacyPayments: financialMigrationReport.migratedLegacyPayments,
    divergencesRecorded: financialMigrationReport.divergencesRecorded
  }));

  const financialService = new FinancialService(db, {
    onAuditLog: (entry) => logAudit(entry),
    onCreditEngineRefresh: () => {
      try { runCreditAutomationEngine(); } catch (e) {}
    }
  });

  // Central Unificada de Taxas, Cartões e Parcelamentos (InfinitePay)
  runFeesMigration(db);
  const feesService = new FeesService(db);
  app.use("/api/public/fees", createPublicFeesRouter(feesService));
  app.use("/api/fees", createAdminFeesRouter({
    service: feesService,
    authenticateToken,
    requirePermission,
    hasPermission
  }));

  app.use("/api/financial", createFinancialRouter({
    service: financialService,
    feesService,
    authenticateToken,
    requirePermission,
    hasPermission
  }));

  // Kombat Shop 3.0 — Public & Admin Catalog Engine
  const catalogMig = runCatalogMigration(db);
  console.log('[CATALOG 3.0 MIGRATION]', JSON.stringify(catalogMig));
  const catalogService = new CatalogService(db);
  app.use("/api/public/catalog", createPublicCatalogRouter(catalogService));
  app.use("/api/catalog/admin", createAdminCatalogRouter({
    service: catalogService,
    authenticateToken,
    requirePermission,
    hasPermission
  }));

  // Central de Serviços e Mão de Obra — Kombat Moto Peças
  const servicesMig = runServicesMigration(db);
  console.log('[SERVICES CENTER MIGRATION]', JSON.stringify(servicesMig));
  const servicesCenterService = new ServicesService(db);
  app.use("/api/services-center", createServicesCenterRouter({
    service: servicesCenterService,
    authenticateToken,
    requirePermission,
    hasPermission
  }));

  // OZZY IA 2.0 — Central de Inteligência Empresarial Kombat Moto Peças
  const ozzyMig = runOzzyMigration(db);
  console.log('[OZZY IA 2.0 MIGRATION]', JSON.stringify(ozzyMig));
  const ozzyService = new OzzyService(db);
  app.use("/api/ozzy", createOzzyRouter({
    service: ozzyService,
    authenticateToken,
    hasPermission
  }));

  // KOMBAT SMART CADASTRO — Cadastro Inteligente por Foto, Scanner, OCR e XML NF-e
  app.use("/api/smart-cadastro", createSmartCadastroRouter(db, authenticateToken));

  // KOMBAT INVENTÁRIO PRO — Coletor PWA iPhone 15 Pro + Sessões Transacionais + Offline
  app.use("/api/inventory-pro", createInventoryProRouter(db, authenticateToken));

  // Tarefa agendada em background para varredura proativa de alertas da Ozzy (não depende do chat aberto)
  const runOzzyBackgroundAlerts = () => {
    try {
      const users = db.prepare("SELECT DISTINCT id FROM users").all() as { id: number }[];
      for (const u of users) {
        ozzyService.analytics.runAlertSweep(u.id);
      }
    } catch (err) {
      console.warn('[OZZY ALERTS SWEEP]', err);
    }
  };
  setTimeout(runOzzyBackgroundAlerts, 5000);
  setInterval(runOzzyBackgroundAlerts, 30 * 60 * 1000);

  // Dynamic SEO Sitemap for public catalog & products
  app.get("/sitemap.xml", (req, res) => {
    try {
      const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'https';
      const baseUrl = `${proto}://${req.get('host')}`;
      const rows = db.prepare("SELECT id, catalog_slug FROM products WHERE COALESCE(catalog_visible, 1) = 1 AND catalog_slug IS NOT NULL ORDER BY id DESC LIMIT 5000").all() as any[];
      const urls = [
        `<url><loc>${baseUrl}/catalogo</loc><changefreq>daily</changefreq><priority>1.0</priority></url>`,
        ...rows.map(r => `<url><loc>${baseUrl}/catalogo/produto/${r.catalog_slug}</loc><changefreq>weekly</changefreq><priority>0.8</priority></url>`)
      ];
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>`);
    } catch (err: any) {
      res.status(500).send('Error generating sitemap');
    }
  });

  // ==========================================
  // AUTH ROUTES BLINDADAS
  // ==========================================

  // Cadastro de Usuários (Restrito a ADMIN autenticado; público apenas se banco vazio para primeiro setup)
  app.post("/api/auth/register", async (req, res) => {
    const totalUsers = (db.prepare("SELECT COUNT(*) as count FROM users").get() as any).count;
    if (totalUsers > 0) {
      const authHeader = req.headers['authorization'];
      const token = (authHeader && authHeader.split(' ')[1]) || req.cookies?.auth_token;
      if (!token) {
        return res.status(403).json({ error: "O cadastro público de usuários está desativado. Solicite a criação ao Administrador." });
      }
      try {
        const decoded = jwt.verify(token, JWT_SECRET) as any;
        const caller = db.prepare("SELECT role FROM users WHERE id = ?").get(decoded.id) as any;
        if (!caller || normalizeRole(caller.role) !== 'ADMIN') {
          return res.status(403).json({ error: "Apenas Administradores podem cadastrar novos usuários." });
        }
      } catch {
        return res.status(403).json({ error: "Acesso negado: Sessão de administrador inválida." });
      }
    }

    const { username, password, role } = req.body;
    if (!username || !password) return res.status(400).json({ error: "Usuário e senha obrigatórios" });

    try {
      const hashedPassword = await bcrypt.hash(password, 10);
      const userRole = normalizeRole(role || 'BALCAO');
      const info = db.prepare("INSERT INTO users (username, password, role) VALUES (?, ?, ?)").run(username, hashedPassword, userRole);
      
      logAudit({
        correlation_id: (req as any).correlationId,
        user_id: req.user ? req.user.id : 1,
        username: req.user ? req.user.username : 'bootstrap',
        role: req.user ? req.user.role : 'ADMIN',
        action: 'USER_CREATE',
        module: 'Segurança/Usuários',
        record_id: info.lastInsertRowid,
        after_state: { username, role: userRole },
        reason: 'Cadastro de novo usuário no sistema',
        ip_address: req.ip
      });

      res.json({ id: info.lastInsertRowid, success: true });
    } catch (err: any) {
      if (err.code === 'SQLITE_CONSTRAINT') {
        return res.status(400).json({ error: "Nome de usuário já existe" });
      }
      res.status(500).json({ error: "Erro ao registrar usuário" });
    }
  });

  // Login Seguro com Rate Limit e Cookie HttpOnly
  app.post("/api/auth/login", async (req, res) => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';

    // Checagem de Rate Limit persistente
    const rateCheck = checkLoginRateLimit(clientIp);
    if (!rateCheck.allowed) {
      res.setHeader('Retry-After', String(rateCheck.retryAfter || 900));
      return res.status(429).json({
        error: `Muitas tentativas incorretas. Acesso bloqueado por 15 minutos. Tente novamente em ${rateCheck.retryAfter} segundos.`
      });
    }

    const { username, password } = req.body;
    if (!username || !password) return res.status(400).json({ error: "Usuário e senha obrigatórios" });

    // Separação estrita Web vs Mobile: o aplicativo Mobile não pode obter um JWT Web irrestrito
    const uaLogin = String(req.get('user-agent') || '').toLowerCase();
    const isMobileLoginAttempt =
      String(req.headers['x-kombat-client'] || '').toLowerCase() === 'mobile' ||
      String(req.body?.client_type || '').toLowerCase() === 'mobile' ||
      uaLogin.includes('expo') ||
      uaLogin.includes('reactnative') ||
      uaLogin.includes('okhttp') ||
      uaLogin.includes('cfnetwork');

    if (isMobileLoginAttempt) {
      logAudit({
        correlation_id: (req as any).correlationId,
        user_id: null,
        username: String(username),
        role: 'MOBILE',
        action: 'MOBILE_WEB_LOGIN_BLOCKED',
        entity: 'mobile_security',
        details: { ip: clientIp }
      });
      return res.status(403).json({
        error: "Acesso Mobile requer pareamento seguro autorizado pelo administrador em Configurações → Dispositivos Mobile."
      });
    }

    const user = db.prepare("SELECT * FROM users WHERE username = ?").get(username) as any;

    if (!user || !(await bcrypt.compare(password, user.password))) {
      recordFailedLogin(clientIp);
      return res.status(401).json({ error: "Credenciais inválidas" });
    }

    if (user.active === 0) {
      return res.status(403).json({ error: "Usuário inativo. Contate o Administrador." });
    }

    // Sucesso: reset de tentativas
    resetLoginAttempts(clientIp);

    const normRole = normalizeRole(user.role);
    const sessionVersion = user.session_version || 1;
    const token = jwt.sign(
      { id: user.id, username: user.username, role: normRole, sv: sessionVersion, token_type: 'web' }, 
      JWT_SECRET, 
      { expiresIn: "90d" }
    );

    try {
      db.prepare("UPDATE users SET last_login_at = CURRENT_TIMESTAMP WHERE id = ?").run(user.id);
    } catch (e) {}

    res.cookie("auth_token", token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 90 * 24 * 60 * 60 * 1000
    });

    logAudit({
      correlation_id: (req as any).correlationId,
      user_id: user.id,
      username: user.username,
      role: normRole,
      action: 'LOGIN_SUCCESS',
      module: 'Segurança/Autenticação',
      ip_address: req.ip,
      user_agent: req.get('user-agent')
    });

    let customPerms = null;
    try {
      if (user.custom_permissions) {
        customPerms = typeof user.custom_permissions === 'string' 
          ? JSON.parse(user.custom_permissions) 
          : user.custom_permissions;
      }
    } catch (e) {}

    res.json({
      id: user.id,
      name: user.name || user.username,
      username: user.username,
      email: user.email || '',
      phone: user.phone || '',
      role: normRole,
      active: !!user.active,
      custom_permissions: customPerms,
      permissions: ROLE_PERMISSIONS[normRole] || [],
      token
    });
  });

  app.post("/api/auth/logout", (req, res) => {
    res.clearCookie("auth_token");
    res.json({ success: true });
  });

  // =========================================================================
  // ROTAS DE PAREAMENTO E GERENCIAMENTO DE DISPOSITIVOS MOBILE (v0.4.26)
  // =========================================================================

  // 1. Admin gera código de pareamento temporário (5 min, uso único)
  app.post("/api/admin/mobile/pairing-codes", authenticateToken, requireAdmin, (req, res) => {
    try {
      const deviceLabel = String(req.body?.device_label || 'Dispositivo Mobile').trim().slice(0, 80);
      const allowWrite = req.body?.allow_write !== false;
      const scopes = allowWrite ? 'products:read,products:write' : 'products:read';

      // Código legível de uso único (nunca salvo em texto puro, nem nos logs)
      const rawPart1 = crypto.randomBytes(2).toString('hex').toUpperCase();
      const rawPart2 = crypto.randomBytes(2).toString('hex').toUpperCase();
      const plainCode = `KMB-${rawPart1}-${rawPart2}`;
      const codeHash = crypto.createHash('sha256').update(plainCode).digest('hex');

      const now = new Date();
      const expiresAt = new Date(now.getTime() + 5 * 60 * 1000).toISOString();

      db.prepare(`
        INSERT INTO mobile_pairing_codes (
          code_hash, device_label, scopes, created_by, target_user_id, expires_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(codeHash, deviceLabel, scopes, req.user!.id, req.user!.id, expiresAt, now.toISOString());

      logAudit({
        correlation_id: (req as any).correlationId,
        user_id: req.user!.id,
        username: req.user!.username,
        role: req.user!.role,
        action: 'MOBILE_PAIRING_CODE_CREATED',
        module: 'Dispositivos Mobile',
        details: { device_label: deviceLabel, scopes, expires_at: expiresAt }
      });

      return res.status(201).json({
        code: plainCode,
        device_label: deviceLabel,
        scopes: scopes.split(','),
        expires_at: expiresAt
      });
    } catch (err: any) {
      return res.status(500).json({ error: "Erro ao gerar código de pareamento." });
    }
  });

  // 2. Aplicativo Mobile troca código temporário de uso único por sessão JWT Mobile com jti
  app.post("/api/mobile/pair", (req, res) => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const rate = checkPairingRateLimit(clientIp);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfter || 900));
      return res.status(429).json({
        error: `Muitas tentativas de pareamento. Aguarde ${rate.retryAfter} segundos.`
      });
    }

    const rawCode = String(req.body?.code || '').trim().toUpperCase();
    if (!rawCode || rawCode.length < 6) {
      recordFailedPairingAttempt(clientIp);
      return res.status(400).json({ error: "Código de pareamento inválido." });
    }

    const codeHash = crypto.createHash('sha256').update(rawCode).digest('hex');
    const nowIso = new Date().toISOString();

    try {
      const pairTx = db.transaction(() => {
        const record = db.prepare(
          "SELECT * FROM mobile_pairing_codes WHERE code_hash = ?"
        ).get(codeHash) as any;

        if (!record) {
          return { error: "Código de pareamento inválido.", status: 401 };
        }
        if (record.used_at) {
          return { error: "Código de pareamento já utilizado. Gere um novo código no ERP.", status: 409 };
        }
        if (new Date(record.expires_at).getTime() <= Date.now()) {
          return { error: "Código de pareamento expirado. Gere um novo código no ERP.", status: 410 };
        }

        const targetUser = db.prepare(
          "SELECT id, name, username, role, active, session_version FROM users WHERE id = ?"
        ).get(record.target_user_id) as any;

        if (!targetUser || targetUser.active === 0) {
          return { error: "Usuário autorizador inativo.", status: 403 };
        }

        const jti = crypto.randomUUID();
        const sessionExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
        const finalDeviceLabel = String(req.body?.device_label || record.device_label || 'Dispositivo Mobile').trim().slice(0, 80);

        // Consome o código atomicamente (uso único)
        const upd = db.prepare(
          "UPDATE mobile_pairing_codes SET used_at = ?, used_jti = ? WHERE id = ? AND used_at IS NULL"
        ).run(nowIso, jti, record.id);
        if (upd.changes !== 1) {
          return { error: "Código de pareamento já utilizado.", status: 409 };
        }

        // Cria sessão Mobile controlada pelo servidor (ignora qualquer scope/role enviado pelo cliente)
        db.prepare(`
          INSERT INTO mobile_authorized_sessions (
            jti, user_id, username, device_label, scopes, status, expires_at, created_by, created_at, last_used_at
          ) VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?)
        `).run(
          jti,
          targetUser.id,
          targetUser.username,
          finalDeviceLabel,
          record.scopes,
          sessionExpiresAt,
          record.created_by,
          nowIso,
          nowIso
        );

        const normRole = normalizeRole(targetUser.role);
        const token = jwt.sign(
          {
            id: targetUser.id,
            username: targetUser.username,
            role: normRole,
            sv: targetUser.session_version || 1,
            token_type: 'mobile',
            jti
          },
          JWT_SECRET,
          { expiresIn: "30d" }
        );

        return {
          status: 200,
          token,
          session: {
            jti,
            device_label: finalDeviceLabel,
            scopes: String(record.scopes).split(','),
            expires_at: sessionExpiresAt,
            user: {
              id: targetUser.id,
              username: targetUser.username,
              name: targetUser.name || targetUser.username,
              role: normRole
            }
          }
        };
      });

      const result = pairTx() as any;
      if (result.error) {
        recordFailedPairingAttempt(clientIp);
        return res.status(result.status || 400).json({ error: result.error });
      }

      resetPairingAttempts(clientIp);
      logAudit({
        correlation_id: (req as any).correlationId,
        user_id: result.session.user.id,
        username: result.session.user.username,
        role: result.session.user.role,
        action: 'MOBILE_DEVICE_PAIRED',
        module: 'Dispositivos Mobile',
        entity_id: result.session.jti,
        details: {
          device_label: result.session.device_label,
          scopes: result.session.scopes,
          expires_at: result.session.expires_at
        }
      });

      return res.json({
        token: result.token,
        session: result.session
      });
    } catch (err: any) {
      return res.status(500).json({ error: "Erro interno ao parear dispositivo." });
    }
  });

  // 3. Status da sessão Mobile atual
  app.get("/api/mobile/status", authenticateToken, (req, res) => {
    const envName = String(process.env.RAILWAY_ENVIRONMENT_NAME || 'staging').toLowerCase();
    const settingEnabled = getMobileProductWriteSetting();
    const envEnabled = envName !== 'production' || process.env.MOBILE_PROD_PRODUCT_WRITE_ENABLED === 'true';
    const userAny = req.user as any;
    const scopes: string[] = Array.isArray(userAny?.mobile_scopes) ? userAny.mobile_scopes : [];

    return res.json({
      authenticated: true,
      token_type: userAny?.token_type || 'web',
      device_label: userAny?.device_label || null,
      scopes,
      environment: envName,
      mobile_product_write_enabled: settingEnabled,
      env_prod_write_enabled: process.env.MOBILE_PROD_PRODUCT_WRITE_ENABLED === 'true',
      can_write_products:
        userAny?.token_type === 'mobile'
          ? scopes.includes('products:write') && settingEnabled && envEnabled
          : normalizeRole(req.user?.role) === 'ADMIN'
    });
  });

  // 4. Logout do próprio dispositivo Mobile (revoga a própria sessão)
  app.post("/api/mobile/logout", authenticateToken, (req, res) => {
    const userAny = req.user as any;
    if (userAny?.token_type === 'mobile' && userAny?.jti) {
      db.prepare(`
        UPDATE mobile_authorized_sessions
        SET status = 'REVOKED', revoked_at = ?, revoked_by = ?, revoke_reason = 'Logout realizado pelo dispositivo'
        WHERE jti = ?
      `).run(new Date().toISOString(), req.user!.id, userAny.jti);
    }
    return res.json({ success: true });
  });

  // 5. Admin lista dispositivos Mobile e estado das travas administrativas
  app.get("/api/admin/mobile/devices", authenticateToken, requireAdmin, (req, res) => {
    const rows = db.prepare(`
      SELECT id, jti, user_id, username, device_label, scopes, status, expires_at, created_by, created_at, last_used_at, revoked_at, revoked_by, revoke_reason
      FROM mobile_authorized_sessions
      ORDER BY created_at DESC
    `).all() as any[];

    const nowMs = Date.now();
    const devices = rows.map((r) => {
      let computedStatus = 'ATIVO';
      if (r.status === 'REVOKED') computedStatus = 'REVOGADO';
      else if (new Date(r.expires_at).getTime() <= nowMs) computedStatus = 'EXPIRADO';
      return {
        ...r,
        scopes: String(r.scopes || '').split(',').filter(Boolean),
        computed_status: computedStatus
      };
    });

    const envName = String(process.env.RAILWAY_ENVIRONMENT_NAME || 'staging').toLowerCase();
    return res.json({
      devices,
      environment: envName,
      mobile_product_write_enabled: getMobileProductWriteSetting(),
      env_prod_write_enabled: process.env.MOBILE_PROD_PRODUCT_WRITE_ENABLED === 'true'
    });
  });

  // 6. Admin revoga dispositivo Mobile imediatamente
  app.post("/api/admin/mobile/devices/:jti/revoke", authenticateToken, requireAdmin, (req, res) => {
    const jti = String(req.params.jti || '').trim();
    const reason = String(req.body?.reason || 'Revogado pelo administrador').trim().slice(0, 200);
    const existing = db.prepare("SELECT * FROM mobile_authorized_sessions WHERE jti = ?").get(jti) as any;
    if (!existing) {
      return res.status(404).json({ error: "Dispositivo não encontrado." });
    }

    const nowIso = new Date().toISOString();
    db.prepare(`
      UPDATE mobile_authorized_sessions
      SET status = 'REVOKED', revoked_at = ?, revoked_by = ?, revoke_reason = ?
      WHERE jti = ?
    `).run(nowIso, req.user!.id, reason, jti);

    logAudit({
      correlation_id: (req as any).correlationId,
      user_id: req.user!.id,
      username: req.user!.username,
      role: req.user!.role,
      action: 'MOBILE_DEVICE_REVOKED',
      module: 'Dispositivos Mobile',
      entity_id: jti,
      details: { device_label: existing.device_label, reason }
    });

    return res.json({ success: true, jti, status: 'REVOKED' });
  });

  // 7. Admin alterna a trava administrativa de cadastro/edição Mobile sem reiniciar o servidor
  app.put("/api/admin/mobile/settings", authenticateToken, requireAdmin, (req, res) => {
    const enabled = Boolean(req.body?.mobile_product_write_enabled);
    const reason = String(req.body?.reason || '').trim().slice(0, 200);
    const nowIso = new Date().toISOString();

    db.prepare(`
      INSERT INTO mobile_security_settings (key, value, updated_by, updated_at)
      VALUES ('mobile_product_write_enabled', ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at
    `).run(enabled ? 'true' : 'false', req.user!.id, nowIso);

    logAudit({
      correlation_id: (req as any).correlationId,
      user_id: req.user!.id,
      username: req.user!.username,
      role: req.user!.role,
      action: 'MOBILE_SETTINGS_UPDATED',
      module: 'Dispositivos Mobile',
      details: { mobile_product_write_enabled: enabled, reason }
    });

    return res.json({
      success: true,
      mobile_product_write_enabled: enabled,
      env_prod_write_enabled: process.env.MOBILE_PROD_PRODUCT_WRITE_ENABLED === 'true'
    });
  });

  app.get("/api/auth/me", authenticateToken, (req, res) => {
    try {
      const user = db.prepare(`
        SELECT id, name, username, email, phone, role, active, custom_permissions, last_login_at, created_at 
        FROM users 
        WHERE id = ?
      `).get(req.user!.id) as any;

      if (!user) {
        return res.status(404).json({ error: "Usuário não localizado." });
      }

      const normRole = normalizeRole(user.role);
      let customPerms = null;
      try {
        if (user.custom_permissions) {
          customPerms = typeof user.custom_permissions === 'string' 
            ? JSON.parse(user.custom_permissions) 
            : user.custom_permissions;
        }
      } catch (e) {}

      res.json({
        id: user.id,
        name: user.name || user.username,
        username: user.username,
        email: user.email || '',
        phone: user.phone || '',
        role: normRole,
        active: !!user.active,
        custom_permissions: customPerms,
        permissions: ROLE_PERMISSIONS[normRole] || [],
        last_login_at: user.last_login_at,
        created_at: user.created_at
      });
    } catch (err: any) {
      res.status(500).json({ error: "Erro ao consultar sessão: " + err.message });
    }
  });

  // API Routes (Protected)

  // Generic Get All
  const defineGenericRoutes = (table: string, route: string) => {
    app.get(`/api/${route}`, authenticateToken, (req, res) => {
      const data = db.prepare(`SELECT * FROM ${table} WHERE user_id = ?`).all(req.user!.id);
      res.json(data);
    });
    app.delete(`/api/${route}/:id`, authenticateToken, (req, res) => {
      db.prepare(`DELETE FROM ${table} WHERE id = ? AND user_id = ?`).run(req.params.id, req.user!.id);
      res.json({ success: true });
    });
  };

  // Health check
  app.get("/api/health-check", (req, res) => res.json({ status: "ok", version: "1.0.3", timestamp: new Date().toISOString() }));

  // Internal Image Shortener/Redirector
  app.get("/api/public/img/:id/:index", (req, res) => {
    try {
      const { id, index } = req.params;
      const product = db.prepare("SELECT image_url, image_url2, image_url3, image_url4 FROM products WHERE id = ?").get(id) as any;
      
      if (!product) return res.status(404).send("Produto não encontrado");
      
      const fields = ['image_url', 'image_url2', 'image_url3', 'image_url4'];
      const field = fields[parseInt(index) - 1] || 'image_url';
      const url = product[field];
      
      if (!url) return res.status(404).send("Foto não disponível");
      
      res.redirect(url);
    } catch (err: any) {
      res.status(500).send("Erro ao redirecionar: " + err.message);
    }
  });

  // Public Catalog for AI
  app.get("/api/public/catalog-ai", (req, res) => {
    try {
      const products = db.prepare("SELECT * FROM products WHERE user_id = 1 ORDER BY description ASC").all() as any[];
      let content = "# CATÁLOGO DE ESTOQUE - KOMBAT MOTO\n";
      content += `Gerado em: ${new Date().toLocaleString('pt-BR')}\n\n`;
      
      const baseUrl = `${req.protocol}://${req.get('host')}`;

      products.forEach(p => {
        content += `PRODUTO: ${p.description}\n`;
        if (p.sku) content += `SKU: ${p.sku}\n`;
        if (p.brand) content += `MARCA: ${p.brand}\n`;
        content += `PREÇO: R$ ${p.sale_price.toFixed(2)}\n`;
        content += `ESTOQUE: ${p.stock} ${p.unit || 'un'}\n`;
        if (p.category) content += `CATEGORIA: ${p.category}\n`;
        if (p.application) content += `APLICAÇÃO: ${p.application}\n`;
        
        // Use shortened internal URL for photos
        if (p.image_url) content += `FOTO 1: ${baseUrl}/api/public/img/${p.id}/1\n`;
        if (p.image_url2) content += `FOTO 2: ${baseUrl}/api/public/img/${p.id}/2\n`;
        if (p.image_url3) content += `FOTO 3: ${baseUrl}/api/public/img/${p.id}/3\n`;
        if (p.image_url4) content += `FOTO 4: ${baseUrl}/api/public/img/${p.id}/4\n`;
        
        content += `------------------------------------------\n\n`;
      });
      
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.send(content);
    } catch (err: any) {
      res.status(500).send("Erro ao gerar catálogo: " + err.message);
    }
  });

  app.get("/api/public/inventory.json", (req, res) => {
    try {
      const products = db.prepare("SELECT description, sku, brand, sale_price, stock, category, application, image_url FROM products WHERE user_id = 1 ORDER BY description ASC").all();
      res.json(products);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Rota leve de produtos para o catálogo interno (sem base64, apenas URLs externas)
  // Reduz drasticamente o payload quando as imagens são base64 embutidas
  app.get("/api/public/products-light", authenticateToken, (req, res) => {
    try {
      const page = parseInt(req.query.page as string) || 1;
      const limit = parseInt(req.query.limit as string) || 20;
      const offset = (page - 1) * limit;
      const search = (req.query.q as string || '').trim();

      let query = "SELECT id, description, sku, barcode, sale_price, stock, unit, category, brand, application FROM products WHERE user_id = ?";
      const params: any[] = [1]; // catálogo público sempre user_id 1

      if (search) {
        query += " AND (description LIKE ? OR sku LIKE ? OR brand LIKE ?)";
        const term = `%${search}%`;
        params.push(term, term, term);
      }

      query += " ORDER BY description ASC LIMIT ? OFFSET ?";
      params.push(limit, offset);

      const countQuery = search
        ? "SELECT COUNT(*) as total FROM products WHERE user_id = ? AND (description LIKE ? OR sku LIKE ? OR brand LIKE ?)"
        : "SELECT COUNT(*) as total FROM products WHERE user_id = ?";
      const countParams = search
        ? [1, `%${search}%`, `%${search}%`, `%${search}%`]
        : [1];

      const products = db.prepare(query).all(...params);
      const { total } = db.prepare(countQuery).get(...countParams) as any;

      // Adiciona a URL da imagem apenas se não for base64 (muito grande para mobile)
      const baseUrl = `${req.protocol}://${req.get('host')}`;
      const productsWithImages = (products as any[]).map(p => ({
        ...p,
        image_url: `${baseUrl}/api/public/img/${p.id}/1`
      }));

      res.setHeader('Cache-Control', 'private, max-age=60');
      res.json({
        products: productsWithImages,
        pagination: { page, limit, total, pages: Math.ceil(total / limit) }
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Catálogo público HTML — otimizado para mobile com paginação JS nativa e lazy loading
  app.get("/api/public/catalog-page", (req, res) => {
    try {
      // Seleciona apenas campos necessários para o catálogo (sem base64 pesado no HTML)
      const products = db.prepare(
        "SELECT id, description, sku, brand, sale_price, stock, unit, category FROM products WHERE user_id = 1 ORDER BY description ASC"
      ).all() as any[];

      const baseUrl = `${req.protocol}://${req.get('host')}`;

      // Serializa os dados como JSON compacto para o script de paginação
      const productsJson = JSON.stringify(products.map(p => ({
        id: p.id,
        d: p.description,
        s: p.sku || '',
        b: p.brand || '',
        p: p.sale_price,
        q: p.stock,
        u: p.unit || 'un',
        c: p.category || 'Peças',
        img: `${baseUrl}/api/public/img/${p.id}/1`
      })));

      // Cache de 5 minutos no CDN/proxy — evita rebuscar o catálogo inteiro a cada acesso
      res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=60');
      res.setHeader('Content-Type', 'text/html; charset=utf-8');

      const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Catálogo Kombat Moto Peças</title>
  <meta name="description" content="Catálogo completo de peças para motos - Kombat Moto Peças, Andirá-PR">
  <!-- Google Fonts via link (não bloqueia render, ao contrário do @import) -->
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;700;900&display=swap" media="print" onload="this.media='all'">
  <noscript><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;700;900&display=swap"></noscript>
  <style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{font-family:'Inter',system-ui,sans-serif;background:#f8fafc;color:#1e293b;padding:20px}
    .container{max-width:1200px;margin:0 auto}
    .header{text-align:center;margin-bottom:40px;padding-top:20px}
    .header h1{font-weight:900;text-transform:uppercase;letter-spacing:-2px;font-size:clamp(28px,6vw,42px);color:#b91c1c}
    .header p{color:#64748b;font-weight:500;margin-top:8px}
    /* Barra de busca */
    .search-bar{max-width:500px;margin:20px auto;position:relative}
    .search-bar input{width:100%;padding:14px 20px;border:1px solid #e2e8f0;border-radius:50px;font-size:16px;outline:none;font-family:inherit}
    .search-bar input:focus{border-color:#b91c1c;box-shadow:0 0 0 3px rgba(185,28,28,.1)}
    /* Grid responsivo */
    .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:20px}
    @media(max-width:480px){.grid{grid-template-columns:repeat(2,1fr);gap:12px}}
    .card{background:#fff;border-radius:20px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,.06);border:1px solid #e2e8f0;display:flex;flex-direction:column}
    .card:hover{box-shadow:0 8px 24px rgba(0,0,0,.12);transform:translateY(-3px);transition:all .25s ease}
    .img-wrap{position:relative;width:100%;padding-bottom:100%;background:#fff;overflow:hidden}
    .img-wrap img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;padding:8px;transition:transform .3s ease}
    .img-wrap img:hover{transform:scale(1.05)}
    .img-wrap .placeholder{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#cbd5e1;font-size:11px;font-weight:700;text-transform:uppercase;background:linear-gradient(135deg,#f8fafc,#f1f5f9)}
    .badge{position:absolute;top:10px;right:10px;padding:3px 8px;border-radius:8px;font-size:9px;font-weight:800;text-transform:uppercase}
    .in{background:#dcfce7;color:#166534}
    .out{background:#fee2e2;color:#991b1b}
    .info{padding:16px;flex:1;display:flex;flex-direction:column}
    .cat{font-size:9px;font-weight:900;text-transform:uppercase;color:#ef4444;background:#fef2f2;padding:3px 10px;border-radius:100px;display:inline-block;margin-bottom:8px;align-self:flex-start}
    .name{font-size:14px;font-weight:700;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;flex:1;margin-bottom:8px}
    .price{font-size:20px;font-weight:900;color:#0f172a;margin-bottom:4px}
    .meta{display:flex;flex-wrap:wrap;gap:6px;font-size:10px;font-weight:600;color:#64748b;margin-top:auto}
    .meta span{background:#f1f5f9;padding:3px 8px;border-radius:6px}
    /* Paginação */
    .pagination{display:flex;align-items:center;justify-content:center;gap:16px;padding:40px 0 80px}
    .load-more{padding:14px 40px;background:#0f172a;color:#fff;border:none;border-radius:50px;font-family:inherit;font-size:13px;font-weight:800;text-transform:uppercase;letter-spacing:1px;cursor:pointer;transition:all .2s}
    .load-more:hover{background:#b91c1c}
    .counter{font-size:12px;color:#94a3b8;font-weight:600}
    /* Botão de impressão */
    .print-btn{position:fixed;bottom:24px;right:24px;background:#b91c1c;color:#fff;border:none;padding:14px 24px;border-radius:50px;font-family:inherit;font-weight:800;cursor:pointer;box-shadow:0 8px 24px rgba(185,28,28,.35);font-size:12px;text-transform:uppercase;letter-spacing:1px;z-index:100}
    @media print{.print-btn,.pagination,.search-bar{display:none}body{padding:0;background:#fff}.card{box-shadow:none;border:1px solid #eee;break-inside:avoid}}
  </style>
</head>
<body>
  <button class="print-btn" onclick="window.print()">Salvar PDF</button>
  <div class="container">
    <div class="header">
      <h1>Kombat Moto Peças</h1>
      <p id="subtitle">Carregando catálogo...</p>
    </div>
    <div class="search-bar">
      <input type="search" id="q" placeholder="Buscar por nome, SKU ou marca..." autocomplete="off">
    </div>
    <div class="grid" id="grid"></div>
    <div class="pagination" id="paginacao" style="display:none">
      <button class="load-more" id="load-more-btn" onclick="loadMore()">Carregar Mais</button>
      <span class="counter" id="counter"></span>
    </div>
  </div>

  <script>
    const ALL = ${productsJson};
    const PAGE = 20;
    let filtered = ALL;
    let shown = 0;

    function fmt(v){return new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(v);}

    function renderCard(p){
      return '<div class="card">'+
        '<div class="img-wrap">'+
          '<img src="'+p.img+'" alt="'+p.d.replace(/"/g,'&quot;')+'" loading="lazy" decoding="async" width="220" height="220" onerror="this.style.display=\'none\';">'+
          '<span class="badge '+(p.q>0?'in':'out')+'">'+(p.q>0?'Estoque':'Esgotado')+'</span>'+
        '</div>'+
        '<div class="info">'+
          '<span class="cat">'+p.c+'</span>'+
          '<p class="name">'+p.d+'</p>'+
          '<p class="price">'+fmt(p.p)+'</p>'+
          '<div class="meta">'+
            '<span>SKU: '+(p.s||'N/A')+'</span>'+
            (p.b?'<span>'+p.b+'</span>':'')+
            '<span>'+p.q+' '+p.u+'</span>'+
          '</div>'+
        '</div>'+
      '</div>';
    }

    function renderPage(){
      const grid = document.getElementById('grid');
      const next = filtered.slice(shown, shown + PAGE);
      grid.insertAdjacentHTML('beforeend', next.map(renderCard).join(''));
      shown += next.length;
      const total = filtered.length;
      document.getElementById('subtitle').textContent = total + ' produtos no catálogo';
      document.getElementById('counter').textContent = 'Exibindo '+shown+' de '+total;
      const pag = document.getElementById('paginacao');
      pag.style.display = shown < total ? 'flex' : 'none';
      const btn = document.getElementById('load-more-btn');
      if(btn) btn.textContent = 'Carregar Mais ('+(total-shown)+' restantes)';
    }

    function loadMore(){ renderPage(); }

    function applyFilter(){
      const q = document.getElementById('q').value.toLowerCase().trim();
      filtered = q ? ALL.filter(p => p.d.toLowerCase().includes(q) || p.s.toLowerCase().includes(q) || p.b.toLowerCase().includes(q)) : ALL;
      shown = 0;
      document.getElementById('grid').innerHTML = '';
      renderPage();
    }

    let timer;
    document.getElementById('q').addEventListener('input', function(){
      clearTimeout(timer);
      timer = setTimeout(applyFilter, 250);
    });

    // Carga inicial
    renderPage();
  </script>
</body>
</html>`;

      res.send(html);
    } catch (err: any) {
      res.status(500).send("Erro ao gerar página: " + err.message);
    }
  });

  // Quotes
  const normalizeQuoteItems = (rawItems: any): any[] => {
    let parsed: any[] = [];
    if (Array.isArray(rawItems)) {
      parsed = rawItems;
    } else if (typeof rawItems === 'string' && rawItems.trim()) {
      try {
        const json = JSON.parse(rawItems);
        if (Array.isArray(json)) parsed = json;
      } catch {
        parsed = [];
      }
    }
    return parsed.map((it: any) => {
      const quantity = Number(it?.quantity ?? 1) || 1;
      const price = Number(it?.price ?? it?.unit_value ?? 0) || 0;
      const total = Number(it?.total ?? it?.total_value ?? price * quantity) || 0;
      return {
        ...it,
        description: String(it?.description || ''),
        quantity,
        price,
        unit_value: price,
        total,
        total_value: total,
        type: it?.type || 'Peça',
      };
    });
  };

  app.get("/api/quotes", authenticateToken, (req, res) => {
    const quotes = db.prepare("SELECT * FROM quotes WHERE user_id = ? ORDER BY created_at DESC LIMIT 100").all(req.user!.id) as any[];
    res.json(quotes.map(q => {
      const normalizedItems = normalizeQuoteItems(q.items);
      const calcTotal = normalizedItems.reduce((acc, cur) => acc + cur.total, 0);
      return {
        ...q,
        customer_name: q.customer_name || '',
        motorcycle_details: q.motorcycle_details || '',
        observations: q.observations || '',
        total_value: Number(q.total_value ?? calcTotal) || 0,
        validity_days: Number(q.validity_days) || 7,
        status: q.status || 'Pendente',
        items: normalizedItems,
      };
    }));
  });

  app.get("/api/quotes-update/:id", authenticateToken, (req, res) => {
    console.error(`[API] Teste GET para /api/quotes-update/${req.params.id}`);
    const quote = db.prepare("SELECT * FROM quotes WHERE id = ?").get(req.params.id);
    res.json(quote || { error: "Não encontrado" });
  });

  app.put("/api/quotes-update/:id", authenticateToken, (req, res) => {
    console.error(`[API] Recebendo PUT /api/quotes-update/${req.params.id}`);
    const { customer_id, customer_name, motorcycle_details, total_value, observations, warranty_terms, validity_days, status, items } = req.body;
    const quoteId = Number(req.params.id);
    const userId = req.user!.id;
    
    try {
      const result = db.prepare(`
        UPDATE quotes 
        SET customer_id = ?, customer_name = ?, motorcycle_details = ?, total_value = ?, observations = ?, warranty_terms = ?, validity_days = ?, status = ?, items = ?
        WHERE id = ? AND user_id = ?
      `).run(
        customer_id, 
        customer_name, 
        motorcycle_details, 
        total_value, 
        observations, 
        warranty_terms, 
        validity_days, 
        status, 
        JSON.stringify(items), 
        quoteId,
        userId
      );

      console.error(`[API] Resultado do UPDATE quote ${quoteId}:`, result.changes);

      if (result.changes === 0) {
        return res.status(404).json({ error: "Orçamento não encontrado ou sem permissão" });
      }

      res.json({ success: true });
    } catch (err: any) {
      console.error('ERRO AO ATUALIZAR ORÇAMENTO:', err);
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/quotes", authenticateToken, (req, res) => {
    console.error(`[API] Recebendo POST /api/quotes`);
    const { customer_id, customer_name, motorcycle_details, total_value, observations, warranty_terms, validity_days, status, items, charge_type } = req.body;
    const userId = req.user!.id;

    try {
      const normalizedItems = normalizeQuoteItems(items);
      const info = db.prepare(`
        INSERT INTO quotes (user_id, customer_id, customer_name, motorcycle_details, total_value, observations, warranty_terms, validity_days, status, items, charge_type) 
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        userId, 
        customer_id, 
        customer_name, 
        motorcycle_details, 
        Number(total_value) || 0, 
        observations, 
        warranty_terms, 
        Number(validity_days) || 7, 
        status || 'Pendente', 
        JSON.stringify(normalizedItems),
        charge_type || 'vista'
      );
      
      const newQuote = db.prepare("SELECT * FROM quotes WHERE id = ?").get(info.lastInsertRowid) as any;
      if (newQuote) {
        newQuote.items = normalizeQuoteItems(newQuote.items);
      }
      res.json(newQuote);
    } catch (err: any) {
      console.error('ERRO AO CRIAR ORÇAMENTO:', err);
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/quotes/:id", authenticateToken, (req, res) => {
    console.log(`[API] Recebendo PUT /api/quotes/${req.params.id}`);
    const { customer_id, customer_name, motorcycle_details, total_value, observations, warranty_terms, validity_days, status, items, charge_type } = req.body;
    const quoteId = Number(req.params.id);
    const userId = req.user!.id;
    
    try {
      const normalizedItems = normalizeQuoteItems(items);
      const result = db.prepare(`
        UPDATE quotes 
        SET customer_id = ?, customer_name = ?, motorcycle_details = ?, total_value = ?, observations = ?, warranty_terms = ?, validity_days = ?, status = ?, items = ?, charge_type = ?
        WHERE id = ? AND user_id = ?
      `).run(
        customer_id, 
        customer_name, 
        motorcycle_details, 
        Number(total_value) || 0, 
        observations, 
        warranty_terms, 
        Number(validity_days) || 7, 
        status || 'Pendente', 
        JSON.stringify(normalizedItems), 
        charge_type || 'vista',
        quoteId, 
        userId
      );
      
      if (result.changes === 0) {
        console.warn(`[API] Orçamento não encontrado ou sem permissão de edição. ID: ${quoteId}, Usuário: ${userId}`);
        return res.status(404).json({ error: "Orçamento não encontrado ou sem permissão de edição." });
      }
      
      const updatedQuote = db.prepare("SELECT * FROM quotes WHERE id = ?").get(quoteId) as any;
      if (updatedQuote) {
        updatedQuote.items = normalizeQuoteItems(updatedQuote.items);
      }
      res.json(updatedQuote);
    } catch (err: any) {
      console.error('ERRO AO ATUALIZAR ORÇAMENTO:', err);
      res.status(500).json({ error: err.message || 'Erro interno no servidor sqlite' });
    }
  });

  app.delete("/api/quotes/:id", authenticateToken, (req, res) => {
    try {
      const result = db.prepare("DELETE FROM quotes WHERE id = ? AND user_id = ?").run(req.params.id, req.user!.id);
      if (result.changes === 0) {
        return res.status(404).json({ error: "Orçamento não encontrado" });
      }
      res.json({ success: true });
    } catch (err: any) {
      console.error('ERRO AO EXCLUIR ORÇAMENTO:', err);
      res.status(500).json({ error: err.message });
    }
  });


  // Customers (enriquecido com saldos reais da fonte única de verdade `credit`)
  app.get("/api/customers", authenticateToken, (req, res) => {
    const userRole = (req.user?.role || '').toUpperCase();
    const isAdminOrStaff = ['ADMIN', 'GERENTE', 'VENDEDOR', 'MECANICO'].includes(userRole);
    const customers = db.prepare("SELECT * FROM customers WHERE (user_id = ? OR ? = 1) ORDER BY name ASC").all(req.user!.id, isAdminOrStaff ? 1 : 0) as any[];
    const debtMap = financialService.getCustomerDebtMap();
    
    // Auto-correção dinâmica: garante que inadimplentes > 30 dias fiquem bloqueados,
    // mas PRESERVA O BLOQUEIO MANUAL de clientes bloqueados pelo usuário!
    for (const cust of customers) {
      const debt = debtMap.get(Number(cust.id));
      cust.total_original_debt = debt ? debt.total_original : 0;
      cust.total_paid_debt = debt ? debt.total_paid : 0;
      cust.debt_balance = debt ? debt.debt_balance : 0;
      cust.overdue_balance = debt ? debt.overdue_balance : 0;
      cust.upcoming_balance = debt ? debt.upcoming_balance : 0;
      cust.open_notes_count = debt ? debt.open_notes_count : 0;
      cust.max_overdue_days = debt ? debt.max_overdue_days : 0;
      cust.remaining_credit_limit = Math.max(0, Number(((Number(cust.credit_limit) || 0) - cust.debt_balance).toFixed(2)));

      if (cust.manual_unblocked === 1 || cust.credit_status === 'DESBLOQUEADO' || cust.credit_status === 'LIBERADO_MANUAL') {
        cust.credit_status = 'DESBLOQUEADO';
        cust.blocked_for_sales = 0;
        continue;
      }
      if (cust.blocked_for_sales === 1 || cust.credit_status === 'BLOQUEADO' || cust.credit_status === 'BLOQUEADO_MANUAL') {
        continue;
      }
      if (cust.credit_status && (cust.credit_status === 'BLOQUEADO_AUTOMATICO' || cust.credit_status === 'BLOQUEADO_AUTOMATICAMENTE')) {
        const isBlocked = checkIfCustomerHasOverdueOver30(cust.id);
        if (!isBlocked) {
          cust.credit_status = 'LIBERADO';
          cust.blocked_for_sales = 0;
          cust.credit_block_reason = null;
          try {
            db.prepare("UPDATE customers SET credit_status = 'LIBERADO', blocked_for_sales = 0, credit_block_reason = NULL, credit_blocked_at = NULL, credit_blocked_by = NULL WHERE id = ?").run(cust.id);
          } catch (e) {}
        }
      }
    }

    // Minimização de dados caso o perfil não tenha permissão de visualização sensível
    const canViewSensitive = hasPermission(req.user!.role, 'customers:view_sensitive');
    if (!canViewSensitive) {
      return res.json(customers.map(c => ({
        ...c,
        cpf: c.cpf ? '***.***.***-**' : null,
        credit_limit: 0,
        address: c.neighborhood || c.city || ''
      })));
    }

    res.json(customers);
  });
  app.post("/api/customers", authenticateToken, (req, res) => {
    const { 
      name, nickname, cpf, cnpj, whatsapp, address, neighborhood, city, zip_code, 
      credit_limit, fine_rate, interest_rate, image_url,
      billing_day, person_type, secondary_phone, email, number, complement, state, 
      financial_notes, general_notes 
    } = req.body;
    const userId = req.user!.id;
    const safeBillingDay = billing_day && parseInt(billing_day) >= 1 && parseInt(billing_day) <= 31 ? parseInt(billing_day) : null;
    const safePersonType = person_type === 'Juridica' ? 'Juridica' : 'Fisica';
    const safeSecPhone = secondary_phone || null;
    const safeEmail = email || null;
    const safeNumber = number || null;
    const safeComplement = complement || null;
    const safeState = state || null;
    const safeFinNotes = financial_notes || null;
    const safeGenNotes = general_notes || null;

    try {
      const run = db.transaction(() => {
        const info = db.prepare(`INSERT INTO customers (
          user_id, name, nickname, cpf, cnpj, whatsapp, address, neighborhood, city, zip_code, 
          credit_limit, fine_rate, interest_rate, image_url,
          billing_day, person_type, secondary_phone, email, number, complement, state, 
          financial_notes, general_notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(
            userId, name, nickname, cpf, cnpj, whatsapp, address, neighborhood, city, zip_code, 
            credit_limit || 0, fine_rate !== undefined ? fine_rate : 2, interest_rate !== undefined ? interest_rate : 1, image_url,
            safeBillingDay, safePersonType, safeSecPhone, safeEmail, safeNumber, safeComplement, safeState, 
            safeFinNotes, safeGenNotes
          );
        const newId = info.lastInsertRowid;
        
        // Sync with CRM clientes table
        db.prepare(`
          INSERT INTO clientes (id, user_id, nome, telefone, cpf_cnpj, cidade, endereco, status)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'Novo')
        `).run(newId, userId, name, whatsapp || '', cpf || cnpj || '', city || '', address || '');
        
        return newId;
      });
      const id = run();
      res.json({ id: parseInt(id.toString()) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/customers/:id", authenticateToken, (req, res) => {
    const { 
      name, nickname, cpf, cnpj, whatsapp, address, neighborhood, city, zip_code, 
      credit_limit, fine_rate, interest_rate, image_url,
      billing_day, person_type, secondary_phone, email, number, complement, state, 
      financial_notes, general_notes 
    } = req.body;
    const userId = req.user!.id;
    const customerId = req.params.id;
    const safeBillingDay = billing_day && parseInt(billing_day) >= 1 && parseInt(billing_day) <= 31 ? parseInt(billing_day) : null;
    const safePersonType = person_type === 'Juridica' ? 'Juridica' : 'Fisica';
    const safeSecPhone = secondary_phone || null;
    const safeEmail = email || null;
    const safeNumber = number || null;
    const safeComplement = complement || null;
    const safeState = state || null;
    const safeFinNotes = financial_notes || null;
    const safeGenNotes = general_notes || null;

    try {
      db.transaction(() => {
        db.prepare(`
          UPDATE customers 
          SET name = ?, nickname = ?, cpf = ?, cnpj = ?, whatsapp = ?, address = ?, neighborhood = ?, city = ?, zip_code = ?, 
              credit_limit = ?, fine_rate = ?, interest_rate = ?, image_url = ?,
              billing_day = ?, person_type = ?, secondary_phone = ?, email = ?, number = ?, complement = ?, state = ?, 
              financial_notes = ?, general_notes = ?
          WHERE id = ? AND user_id = ?
        `).run(
          name, nickname, cpf, cnpj, whatsapp, address, neighborhood, city, zip_code, 
          credit_limit || 0, fine_rate !== undefined ? fine_rate : 2, interest_rate !== undefined ? interest_rate : 1, image_url,
          safeBillingDay, safePersonType, safeSecPhone, safeEmail, safeNumber, safeComplement, safeState, 
          safeFinNotes, safeGenNotes,
          customerId, userId
        );

        if (req.body.credit_status !== undefined || req.body.blocked_for_sales !== undefined) {
          const isBlocked = (req.body.credit_status && String(req.body.credit_status).includes('BLOQUEADO')) || req.body.blocked_for_sales === 1 || req.body.blocked_for_sales === true;
          try {
            db.prepare("UPDATE customers SET credit_status = ?, blocked_for_sales = ? WHERE id = ?").run(isBlocked ? (req.body.credit_status || 'BLOQUEADO') : 'LIBERADO', isBlocked ? 1 : 0, customerId);
          } catch (e) {}
        }
        
        // Sync CRM clientes
        const exists = db.prepare("SELECT id FROM clientes WHERE id = ? AND user_id = ?").get(customerId, userId);
        if (exists) {
          db.prepare(`
            UPDATE clientes
            SET nome = ?, telefone = ?, cpf_cnpj = ?, cidade = ?, endereco = ?
            WHERE id = ? AND user_id = ?
          `).run(name, whatsapp || '', cpf || cnpj || '', city || '', address || '', customerId, userId);
        } else {
          db.prepare(`
            INSERT INTO clientes (id, user_id, nome, telefone, cpf_cnpj, cidade, endereco, status)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'Atualizado')
          `).run(customerId, userId, name, whatsapp || '', cpf || cnpj || '', city || '', address || '');
        }
      })();
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Motorcycles
  app.get("/api/motorcycles", authenticateToken, (req, res) => {
    const motorcycles = db.prepare(`SELECT m.*, c.name as customer_name FROM motorcycles m LEFT JOIN customers c ON m.customer_id = c.id WHERE m.user_id = ?`).all(req.user!.id);
    res.json(motorcycles);
  });
  app.post("/api/motorcycles", authenticateToken, (req, res) => {
    const { customer_id, plate, model, current_km, brand, year, color, chassis } = req.body;
    const cleanPlate = (plate || '').toString().replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 7);
    const cleanChassis = (chassis || '').toString().replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(-5);
    const info = db.prepare("INSERT INTO motorcycles (user_id, customer_id, plate, model, current_km, brand, year, color, chassis) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      req.user!.id,
      customer_id,
      cleanPlate,
      (model || '').toString().trim(),
      Number(current_km) || 0,
      brand ? String(brand).trim() : null,
      year ? String(year).trim() : null,
      color ? String(color).trim() : null,
      cleanChassis || null
    );
    res.json({ id: parseInt(info.lastInsertRowid.toString()) });
  });
  app.put("/api/motorcycles/:id", authenticateToken, (req, res) => {
    const { customer_id, plate, model, current_km, brand, year, color, chassis } = req.body;
    const cleanPlate = (plate || '').toString().replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 7);
    const cleanChassis = (chassis || '').toString().replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(-5);
    db.prepare("UPDATE motorcycles SET customer_id = ?, plate = ?, model = ?, current_km = ?, brand = ?, year = ?, color = ?, chassis = ? WHERE id = ? AND user_id = ?").run(
      customer_id,
      cleanPlate,
      (model || '').toString().trim(),
      Number(current_km) || 0,
      brand ? String(brand).trim() : null,
      year ? String(year).trim() : null,
      color ? String(color).trim() : null,
      cleanChassis || null,
      req.params.id,
      req.user!.id
    );
    res.json({ success: true });
  });
  app.delete("/api/motorcycles/:id", authenticateToken, (req, res) => {
    db.prepare("DELETE FROM motorcycles WHERE id = ? AND user_id = ?").run(req.params.id, req.user!.id);
    res.json({ success: true });
  });

  app.get("/api/products", authenticateToken, (req, res) => {
    const products = db.prepare(`
      SELECT p.*,
        (SELECT COUNT(*) FROM product_variants pv WHERE pv.product_id = p.id) as variants_count,
        (SELECT json_group_array(json_object(
          'id', pv.id,
          'product_id', pv.product_id,
          'sku', pv.sku,
          'barcode', pv.barcode,
          'original_code', pv.original_code,
          'alt_code', pv.alt_code,
          'purchase_price', pv.purchase_price,
          'sale_price', pv.sale_price,
          'sale_price_credit', pv.sale_price_credit,
          'sale_price_wholesale', pv.sale_price_wholesale,
          'stock', pv.stock,
          'min_stock', pv.min_stock,
          'location', pv.location,
          'sector', pv.sector,
          'shelf', pv.shelf,
          'image_url', pv.image_url,
          'status', pv.status,
          'attribute_combination', pv.attribute_combination
        )) FROM product_variants pv WHERE pv.product_id = p.id) as variants_json
      FROM products p 
      WHERE p.user_id = ? 
      ORDER BY p.description ASC
    `).all(req.user!.id) as any[];

    const parsed = products.map(prod => {
      let variants = [];
      try {
        variants = prod.variants_json ? JSON.parse(prod.variants_json) : [];
      } catch (e) {
        variants = [];
      }
      delete prod.variants_json;
      return {
        ...prod,
        variants
      };
    });

    res.json(parsed);
  });

  app.get("/api/products/barcode/:barcode", authenticateToken, (req, res) => {
    try {
      const barcode = req.params.barcode.trim();
      // Primeiro busca na tabela de variações para precisão máxima
      const variant = db.prepare(`
        SELECT pv.*, p.description as parent_description, p.brand as parent_brand, p.unit as parent_unit, p.category as parent_category
        FROM product_variants pv
        JOIN products p ON p.id = pv.product_id
        WHERE pv.user_id = ? AND (pv.barcode = ? OR pv.sku = ? OR pv.original_code = ? OR pv.alt_code = ?)
      `).get(req.user!.id, barcode, barcode, barcode, barcode) as any;

      if (variant) {
        return res.json({
          ...variant,
          is_variant: true,
          description: `${variant.parent_description} (${variant.sku || 'Var'})`
        });
      }

      const product = db.prepare("SELECT * FROM products WHERE user_id = ? AND (barcode = ? OR sku = ? OR alt_code = ?)").get(req.user!.id, barcode, barcode, barcode);
      if (!product) {
        return res.status(404).json({ error: "Produto não encontrado" });
      }
      res.json(product);
    } catch (err: any) {
      console.error('ERRO AO BUSCAR PRODUTO POR CÓDIGO:', err);
      res.status(500).json({ error: err.message });
    }
  });

  // Endpoints de Busca Inteligente de Alta Performance (Tokens, Relevância e Índices)
  app.get("/api/smart-search/products", authenticateToken, (req, res) => {
    try {
      const q = String(req.query.q || '').trim();
      const limit = Math.min(parseInt(String(req.query.limit || '35'), 10) || 35, 100);
      if (q.length < 2) return res.json([]);

      // Normaliza texto para SQLite (sem acentos)
      const cleanNorm = q.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      const rawTokens = cleanNorm.split(/\s+/).filter(Boolean);

      // 1. Busca exata por código/SKU/código de barras
      const exactCode = db.prepare(`
        SELECT * FROM products 
        WHERE user_id = ? AND (sku = ? OR barcode = ? OR alt_code = ?)
        LIMIT 5
      `).all(req.user!.id, q, q, q);

      // 2. Busca por tokens múltiplos na descrição, aplicação e marca
      const conditions: string[] = ["user_id = ?"];
      const params: any[] = [req.user!.id];

      for (const token of rawTokens) {
        conditions.push(`(description LIKE ? OR application LIKE ? OR brand LIKE ? OR category LIKE ? OR sku LIKE ? OR alt_code LIKE ?)`);
        const likeParam = `%${token}%`;
        params.push(likeParam, likeParam, likeParam, likeParam, likeParam, likeParam);
      }

      const sql = `
        SELECT *,
          CASE 
            WHEN description LIKE ? THEN 3000
            WHEN description LIKE ? THEN 1500
            ELSE 500
          END + CASE WHEN stock > 0 THEN 100 ELSE 0 END AS rank_score
        FROM products
        WHERE ${conditions.join(' AND ')}
        ORDER BY rank_score DESC, description ASC
        LIMIT ?
      `;

      params.push(`%${cleanNorm}%`, `${rawTokens[0]}%`, limit);
      const tokenResults = db.prepare(sql).all(...params) as any[];

      // Combina os exatos primeiro e remove duplicatas
      const existingIds = new Set<number>();
      const combined: any[] = [];

      for (const p of [...exactCode, ...tokenResults]) {
        if (!existingIds.has(p.id)) {
          existingIds.add(p.id);
          combined.push(p);
        }
      }

      res.json(combined.slice(0, limit));
    } catch (err: any) {
      console.error("[SMART SEARCH PRODUCTS ERROR]", err);
      res.status(500).json({ error: err.message || "Erro na busca inteligente de produtos" });
    }
  });

  app.get("/api/smart-search/customers", authenticateToken, (req, res) => {
    try {
      const q = String(req.query.q || '').trim();
      const limit = Math.min(parseInt(String(req.query.limit || '20'), 10) || 20, 50);
      if (q.length < 2) return res.json([]);

      const cleanDigitsOnly = q.replace(/\D/g, '');
      const cleanPlateOnly = q.toUpperCase().replace(/[^A-Z0-9]/g, '');

      let customers: any[] = [];

      // Se contém placa de moto
      if (cleanPlateOnly.length >= 3) {
        const plateCusts = db.prepare(`
          SELECT c.*, m.id as moto_id, m.plate, m.model as moto_model, m.current_km
          FROM customers c
          JOIN motorcycles m ON m.customer_id = c.id
          WHERE c.user_id = ? AND (REPLACE(REPLACE(m.plate, '-', ''), ' ', '') LIKE ?)
          LIMIT ?
        `).all(req.user!.id, `%${cleanPlateOnly}%`, limit);
        customers.push(...plateCusts);
      }

      // Se contém números de telefone / CPF
      if (cleanDigitsOnly.length >= 3) {
        const phoneCusts = db.prepare(`
          SELECT * FROM customers 
          WHERE user_id = ? AND (
            REPLACE(REPLACE(REPLACE(REPLACE(whatsapp, '(', ''), ')', ''), '-', ''), ' ', '') LIKE ? 
            OR REPLACE(REPLACE(REPLACE(REPLACE(cpf, '.', ''), '-', ''), ' ', ''), '/', '') LIKE ?
          )
          LIMIT ?
        `).all(req.user!.id, `%${cleanDigitsOnly}%`, `%${cleanDigitsOnly}%`, limit);
        customers.push(...phoneCusts);
      }

      // Busca por nome ou apelido
      const nameCusts = db.prepare(`
        SELECT * FROM customers 
        WHERE user_id = ? AND (name LIKE ? OR nickname LIKE ?)
        ORDER BY CASE WHEN name LIKE ? THEN 100 ELSE 10 END DESC, name ASC
        LIMIT ?
      `).all(req.user!.id, `%${q}%`, `%${q}%`, `${q}%`, limit);
      customers.push(...nameCusts);

      // Remove duplicados
      const seen = new Set<number>();
      const uniqueCusts: any[] = [];
      for (const c of customers) {
        if (!seen.has(c.id)) {
          seen.add(c.id);
          uniqueCusts.push(c);
        }
      }

      res.json(uniqueCusts.slice(0, limit));
    } catch (err: any) {
      console.error("[SMART SEARCH CUSTOMERS ERROR]", err);
      res.status(500).json({ error: err.message || "Erro na busca inteligente de clientes" });
    }
  });

  const sanitizeProductImage = (url: any) => {
    if (typeof url === 'string' && url.startsWith('data:') && url.length > 500) {
      try {
        const code = crypto.randomBytes(4).toString('hex');
        db.prepare("INSERT OR REPLACE INTO short_links (code, url) VALUES (?, ?)").run(code, url);
        return `/s/${code}`;
      } catch (err) {
        console.error("Erro ao salvar link curto de imagem:", err);
      }
    }
    return url || null;
  };

  app.post("/api/products", authenticateToken, (req, res) => {
    try {
      const { description, sku, barcode, purchase_price, sale_price, sale_price_credit, sale_price_wholesale, stock, unit, image_url, image_url2, image_url3, image_url4, brand, application, category, location, distributor, alt_code } = req.body;
      const finalImg1 = sanitizeProductImage(image_url);
      const finalImg2 = sanitizeProductImage(image_url2);
      const finalImg3 = sanitizeProductImage(image_url3);
      const finalImg4 = sanitizeProductImage(image_url4);

      const info = db.prepare("INSERT INTO products (user_id, description, sku, barcode, purchase_price, sale_price, sale_price_credit, sale_price_wholesale, stock, unit, image_url, image_url2, image_url3, image_url4, brand, application, category, location, distributor, alt_code) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(req.user!.id, description, sku, barcode, purchase_price, sale_price, sale_price_credit || 0, sale_price_wholesale || 0, stock, unit, finalImg1, finalImg2, finalImg3, finalImg4, brand, application, category, location, distributor, alt_code);
      res.json({ id: parseInt(info.lastInsertRowid.toString()) });
    } catch (err: any) {
      console.error('ERRO AO SALVAR PRODUTO:', err);
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/export-products", authenticateToken, (req, res) => {
    try {
      const products = db.prepare("SELECT * FROM products WHERE user_id = ? ORDER BY description ASC").all(req.user!.id) as any[];
      
      const data = products.map(p => ({
        'ID': p.id,
        'Descrição': p.description,
        'SKU': p.sku || '',
        'EAN': p.barcode || '',
        'Marca': p.brand || '',
        'Aplicação': p.application || '',
        'Categoria': p.category || '',
        'Localização': p.location || '',
        'Preço de Compra': p.purchase_price,
        'Preço de Venda': p.sale_price,
        'Estoque': p.stock,
        'Unidade': p.unit || 'Unitário',
        'Imagem': p.image_url || ''
      }));

      const ws = XLSX.utils.json_to_sheet(data);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Produtos");
      
      const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
      
      res.setHeader('Content-Disposition', `attachment; filename="estoque_kombat_${new Date().toISOString().split('T')[0]}.xlsx"`);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.send(buf);
    } catch (err: any) {
      console.error('Erro na exportação:', err);
      res.status(500).json({ error: "Erro ao exportar excel" });
    }
  });

  app.get("/api/export-template", (req, res) => {
    try {
      const data = [{
        'Descrição': 'Ex: Pneu 90/90-18',
        'SKU': 'PNE-001',
        'EAN': '7891234567890',
        'Marca': 'Pirelli',
        'Aplicação': 'CG 150/160',
        'Categoria': 'Pneus',
        'Localização': 'A1-B2',
        'Preço de Compra': 150.00,
        'Preço de Venda': 220.00,
        'Estoque': 10,
        'Unidade': 'Unitário',
        'Imagem': 'https://link-da-imagem.com/foto.jpg'
      }];

      const ws = XLSX.utils.json_to_sheet(data);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Template");
      
      const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
      
      res.setHeader('Content-Disposition', 'attachment; filename="modelo_importacao_kombat.xlsx"');
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.send(buf);
    } catch (err: any) {
      console.error('Erro no template:', err);
      res.status(500).json({ error: "Erro ao gerar template" });
    }
  });

  app.put("/api/products/bulk-stock-update", authenticateToken, (req, res) => {
    try {
      const { items } = req.body;
      if (!Array.isArray(items)) {
        return res.status(400).json({ error: "Parâmetro 'items' deve ser um array." });
      }

      const updateStmt = db.prepare("UPDATE products SET stock = ? WHERE id = ? AND user_id = ?");
      
      const transaction = db.transaction((itemsList) => {
        for (const item of itemsList) {
          updateStmt.run(item.stock, item.id, req.user!.id);
        }
      });

      transaction(items);
      res.json({ success: true });
    } catch (err: any) {
      console.error('ERRO AO ATUALIZAR ESTOQUE EM LOTE:', err);
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/products/:id", authenticateToken, (req, res) => {
    try {
      const { description, sku, barcode, purchase_price, sale_price, sale_price_credit, sale_price_wholesale, stock, unit, image_url, image_url2, image_url3, image_url4, brand, application, category, location, distributor, alt_code } = req.body;
      const finalImg1 = sanitizeProductImage(image_url);
      const finalImg2 = sanitizeProductImage(image_url2);
      const finalImg3 = sanitizeProductImage(image_url3);
      const finalImg4 = sanitizeProductImage(image_url4);

      db.prepare("UPDATE products SET description = ?, sku = ?, barcode = ?, purchase_price = ?, sale_price = ?, sale_price_credit = ?, sale_price_wholesale = ?, stock = ?, unit = ?, image_url = ?, image_url2 = ?, image_url3 = ?, image_url4 = ?, brand = ?, application = ?, category = ?, location = ?, distributor = ?, alt_code = ?, record_version = COALESCE(record_version, 1) + 1 WHERE id = ? AND user_id = ?")
        .run(description, sku, barcode, purchase_price, sale_price, sale_price_credit || 0, sale_price_wholesale || 0, stock, unit, finalImg1, finalImg2, finalImg3, finalImg4, brand, application, category, location, distributor, alt_code, req.params.id, req.user!.id);
      res.json({ success: true });
    } catch (err: any) {
      console.error('ERRO AO EDITAR PRODUTO:', err);
      res.status(500).json({ error: err.message });
    }
  });
  
  app.post("/api/products/mass-update", authenticateToken, (req, res) => {
    try {
      const { type, action, value, productIds, targetField, baseField } = req.body;
      const userId = req.user!.id;
      
      const val = parseFloat(value);
      if (isNaN(val) || val <= 0) {
        return res.status(400).json({ error: "Valor inválido" });
      }

      let field = 'sale_price';
      if (targetField === 'sale_price_credit') field = 'sale_price_credit';
      if (targetField === 'sale_price_wholesale') field = 'sale_price_wholesale';

      const base = (baseField === 'purchase_price') ? 'purchase_price' : 'sale_price';

      let query = "";
      if (type === 'percent') {
        const multiplier = action === 'increase' ? (1 + (val / 100)) : (1 - (val / 100));
        query = `UPDATE products SET ${field} = MAX(0, ROUND(${base} * ${multiplier}, 2)), record_version = COALESCE(record_version, 1) + 1 WHERE user_id = ?`;
      } else if (type === 'set') {
        query = `UPDATE products SET ${field} = MAX(0, ROUND(${val}, 2)), record_version = COALESCE(record_version, 1) + 1 WHERE user_id = ?`;
      } else {
        const sign = action === 'increase' ? '+' : '-';
        query = `UPDATE products SET ${field} = MAX(0, ROUND(${base} ${sign} ${val}, 2)), record_version = COALESCE(record_version, 1) + 1 WHERE user_id = ?`;
      }

      const ids = Array.isArray(productIds) ? productIds : [];

      if (ids.length > 0) {
        const placeholders = ids.map(() => '?').join(',');
        query += ` AND id IN (${placeholders})`;
        db.prepare(query).run(userId, ...ids);
      } else {
        db.prepare(query).run(userId);
      }

      res.json({ success: true });
    } catch (err: any) {
      console.error('ERRO AO ATUALIZAR EM MASSA:', err);
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/products/mass-category-update", authenticateToken, (req, res) => {
    try {
      const { category, productIds } = req.body;
      const userId = req.user!.id;

      if (!Array.isArray(productIds) || productIds.length === 0) {
        return res.status(400).json({ error: "Selecione pelo menos um produto para alterar a categoria." });
      }

      const cleanCategory = typeof category === 'string' ? category.trim() : '';
      const validIds = productIds.map((id: any) => Number(id)).filter((id: number) => !isNaN(id) && id > 0);

      if (validIds.length === 0) {
        return res.status(400).json({ error: "Nenhum ID de produto válido informado." });
      }

      const updateStmt = db.prepare("UPDATE products SET category = ?, record_version = COALESCE(record_version, 1) + 1 WHERE id = ? AND user_id = ?");
      const runBatch = db.transaction((ids: number[], cat: string) => {
        let updatedCount = 0;
        for (const id of ids) {
          const info = updateStmt.run(cat, id, userId);
          updatedCount += info.changes;
        }
        return updatedCount;
      });

      const updatedCount = runBatch(validIds, cleanCategory);
      try {
        catalogService.invalidateCache();
      } catch {}

      res.json({ success: true, updatedCount, category: cleanCategory });
    } catch (err: any) {
      console.error('ERRO AO ATUALIZAR CATEGORIA EM MASSA:', err);
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/products/mass-location-update", authenticateToken, (req, res) => {
    try {
      const { location, productIds } = req.body;
      const userId = req.user!.id;

      if (!Array.isArray(productIds) || productIds.length === 0) {
        return res.status(400).json({ error: "Selecione pelo menos um produto para alterar a localização." });
      }

      const cleanLocation = typeof location === 'string' ? location.trim() : '';
      const validIds = productIds.map((id: any) => Number(id)).filter((id: number) => !isNaN(id) && id > 0);

      if (validIds.length === 0) {
        return res.status(400).json({ error: "Nenhum ID de produto válido informado." });
      }

      const updateStmt = db.prepare("UPDATE products SET location = ?, record_version = COALESCE(record_version, 1) + 1 WHERE id = ? AND user_id = ?");
      const runBatch = db.transaction((ids: number[], loc: string) => {
        let updatedCount = 0;
        for (const id of ids) {
          const info = updateStmt.run(loc, id, userId);
          updatedCount += info.changes;
        }
        return updatedCount;
      });

      const updatedCount = runBatch(validIds, cleanLocation);
      try {
        catalogService.invalidateCache();
      } catch {}

      res.json({ success: true, updatedCount, location: cleanLocation });
    } catch (err: any) {
      console.error('ERRO AO ATUALIZAR LOCALIZAÇÃO EM MASSA:', err);
      res.status(500).json({ error: err.message });
    }
  });
  app.delete("/api/products/:id", authenticateToken, (req, res) => {
    db.prepare("DELETE FROM products WHERE id = ? AND user_id = ?").run(req.params.id, req.user!.id);
    res.json({ success: true });
  });

  // ==========================================
  // ERP 2.0 - ROTAS DE VARIAÇÕES, APLICAÇÕES E HISTÓRICO
  // ==========================================
  app.get("/api/products/:id/details", authenticateToken, (req, res) => {
    try {
      const productId = req.params.id;
      const userId = req.user!.id;
      const product = db.prepare("SELECT * FROM products WHERE id = ? AND user_id = ?").get(productId, userId);
      if (!product) return res.status(404).json({ error: "Produto não encontrado" });

      const variants = db.prepare("SELECT * FROM product_variants WHERE product_id = ? AND user_id = ? ORDER BY id ASC").all(productId, userId);
      const applications = db.prepare("SELECT * FROM product_applications WHERE product_id = ? ORDER BY id ASC").all(productId);
      const suppliers = db.prepare("SELECT * FROM product_suppliers WHERE product_id = ? ORDER BY id ASC").all(productId);
      const movements = db.prepare("SELECT * FROM product_stock_movements WHERE product_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 50").all(productId, userId);

      res.json({
        product,
        variants,
        applications,
        suppliers,
        movements
      });
    } catch (err: any) {
      console.error('ERRO AO BUSCAR DETALHES COMPLETOS DO PRODUTO:', err);
      res.status(500).json({ error: err.message });
    }
  });

  // Salvar Produto Completo ERP (com variações, aplicações, fornecedores e movimentação inicial)
  // Tabela aditiva de idempotência persistente em SQLite (v0.4.25 — sobrevive a reinicializações)
  try {
    db.exec("ALTER TABLE products ADD COLUMN record_version INTEGER DEFAULT 1");
  } catch {}
  db.exec(`
    CREATE TABLE IF NOT EXISTS product_save_idempotency (
      idempotency_key TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      environment TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      saved_product_id INTEGER NOT NULL,
      created_at TEXT NOT NULL
    )
  `);

  app.post("/api/products/erp-save", authenticateToken, (req, res) => {
    const userId = req.user!.id;
    const userRole = String(req.user?.role || '').toLowerCase();
    const envName = String(process.env.RAILWAY_ENVIRONMENT_NAME || 'staging').toLowerCase();
    const userAny = req.user as any;
    const isMobileSession = userAny?.token_type === 'mobile';
    const mobileScopes: string[] = Array.isArray(userAny?.mobile_scopes) ? userAny.mobile_scopes : [];

    // 1. Restrição de segurança v0.4.17+: apenas perfil ADMIN (ou sessão Mobile autorizada por ADMIN)
    if (userRole !== 'admin') {
      return res.status(403).json({
        error: "Acesso negado: apenas usuários com perfil ADMIN podem cadastrar ou editar produtos por esta rota."
      });
    }

    // 2. Dupla trava administrativa + permissão server-side para sessões Mobile (v0.4.26)
    if (isMobileSession) {
      if (!mobileScopes.includes('products:write')) {
        return res.status(403).json({
          error: "Sessão Mobile sem permissão products:write. Solicite autorização ao administrador."
        });
      }
      const adminSettingEnabled = getMobileProductWriteSetting();
      if (!adminSettingEnabled) {
        return res.status(403).json({
          error: "Gravação de produtos pelo Mobile está desativada nas configurações administrativas do ERP."
        });
      }
      if (envName === 'production' && process.env.MOBILE_PROD_PRODUCT_WRITE_ENABLED !== 'true') {
        return res.status(403).json({
          error: "Gravação de produtos pelo KOMBAT MOBILE AI em produção está desativada por segurança no servidor (MOBILE_PROD_PRODUCT_WRITE_ENABLED)."
        });
      }
    }

    // Para compatibilidade de concorrência de estoque (expected_stock obrigatório em edições Mobile)
    const isMobileClient = isMobileSession;

    const { product, variants, applications, suppliers } = req.body;

    if (!product || !product.description) {
      return res.status(400).json({ error: "Descrição do produto é obrigatória" });
    }

    // 3. Idempotência persistente em SQLite (v0.4.25): vinculada a user_id + ambiente + SHA-256 do payload
    const idemHeader = String(req.headers['x-idempotency-key'] || '').trim();
    const idemKey = idemHeader ? `${envName}:${userId}:${idemHeader}` : '';
    const requestHash = idemKey
      ? crypto.createHash('sha256').update(JSON.stringify({ product, variants: variants || [], applications: applications || [], suppliers: suppliers || [] })).digest('hex')
      : '';

    try {
      const saveTx = db.transaction(() => {
        if (idemKey) {
          const existingIdem = db.prepare(
            "SELECT user_id, request_hash, saved_product_id FROM product_save_idempotency WHERE idempotency_key = ?"
          ).get(idemKey) as any;
          if (existingIdem) {
            if (Number(existingIdem.user_id) === Number(userId) && existingIdem.request_hash === requestHash) {
              return { id: Number(existingIdem.saved_product_id), idempotent_replay: true };
            }
            const e: any = new Error("Chave de idempotência já utilizada anteriormente com conteúdo diferente.");
            e.statusCode = 409;
            throw e;
          }
        }
        let productId = product.id ? parseInt(product.id) : null;
        const existingProd = productId
          ? (db.prepare("SELECT * FROM products WHERE id = ? AND user_id = ?").get(productId, userId) as any)
          : null;

        // 3b. Proteção de concorrência comercial (record_version / expected_version — v0.4.27+)
        if (existingProd) {
          const hasExpectedVer = product.expected_version !== undefined && product.expected_version !== null && product.expected_version !== '';
          if (isMobileClient && !hasExpectedVer) {
            const e: any = new Error(
              `Rascunho legado sem versão comercial (expected_version) para o produto #${existingProd.id}. Reabra os dados atualizados pelo Catálogo ERP antes de salvar.`
            );
            e.statusCode = 409;
            throw e;
          }
          if (hasExpectedVer) {
            const currentVer = Number(existingProd.record_version || 1);
            const expectedVer = Number(product.expected_version);
            if (Number.isFinite(expectedVer) && expectedVer !== currentVer) {
              const e: any = new Error(
                `Conflito de versão comercial: o produto #${existingProd.id} foi atualizado no ERP (versão atual ${currentVer}, rascunho na versão ${expectedVer}). Atualize os dados do ERP antes de salvar.`
              );
              e.statusCode = 409;
              throw e;
            }
          }
        }

        // 4. Proteção contra duplicidade de EAN e SKU entre produtos e variações (ignorando o próprio registro na edição)
        const prodEan = String(product.barcode || '').trim();
        const prodSku = String(product.sku || '').trim();
        if (prodEan) {
          const dupProdEan = db.prepare(
            "SELECT id, description FROM products WHERE user_id = ? AND barcode = ? AND (? IS NULL OR id != ?)"
          ).get(userId, prodEan, productId, productId) as any;
          if (dupProdEan) {
            const e: any = new Error(`EAN ${prodEan} já cadastrado no produto #${dupProdEan.id} (${dupProdEan.description}).`);
            e.statusCode = 409;
            throw e;
          }
          const dupVarEan = db.prepare(
            "SELECT id, product_id, sku FROM product_variants WHERE user_id = ? AND barcode = ? AND (? IS NULL OR product_id != ?)"
          ).get(userId, prodEan, productId, productId) as any;
          if (dupVarEan) {
            const e: any = new Error(`EAN ${prodEan} já cadastrado na variação #${dupVarEan.id} (SKU ${dupVarEan.sku}).`);
            e.statusCode = 409;
            throw e;
          }
        }
        if (prodSku) {
          const dupProdSku = db.prepare(
            "SELECT id, description FROM products WHERE user_id = ? AND sku = ? AND (? IS NULL OR id != ?)"
          ).get(userId, prodSku, productId, productId) as any;
          if (dupProdSku) {
            const e: any = new Error(`SKU ${prodSku} já cadastrado no produto #${dupProdSku.id} (${dupProdSku.description}).`);
            e.statusCode = 409;
            throw e;
          }
        }
        if (Array.isArray(variants)) {
          const seenVarEans = new Set<string>();
          const seenVarSkus = new Set<string>();
          for (const v of variants) {
            const vId = v.id ? parseInt(v.id) : null;
            const vEan = String(v.barcode || '').trim();
            const vSku = String(v.sku || '').trim();
            if (vEan) {
              if (seenVarEans.has(vEan)) {
                const e: any = new Error(`EAN ${vEan} duplicado entre variações deste produto.`);
                e.statusCode = 409;
                throw e;
              }
              seenVarEans.add(vEan);
              const dupV = db.prepare(
                "SELECT id, sku FROM product_variants WHERE user_id = ? AND barcode = ? AND (? IS NULL OR id != ?)"
              ).get(userId, vEan, vId, vId) as any;
              if (dupV) {
                const e: any = new Error(`EAN ${vEan} já cadastrado na variação #${dupV.id} (SKU ${dupV.sku}).`);
                e.statusCode = 409;
                throw e;
              }
            }
            if (vSku) {
              if (seenVarSkus.has(vSku)) {
                const e: any = new Error(`SKU ${vSku} duplicado entre variações deste produto.`);
                e.statusCode = 409;
                throw e;
              }
              seenVarSkus.add(vSku);
              const dupVSku = db.prepare(
                "SELECT id, sku FROM product_variants WHERE user_id = ? AND sku = ? AND (? IS NULL OR id != ?)"
              ).get(userId, vSku, vId, vId) as any;
              if (dupVSku) {
                const e: any = new Error(`SKU ${vSku} já cadastrado na variação #${dupVSku.id}.`);
                e.statusCode = 409;
                throw e;
              }
            }
          }
        }

        // Regra v0.4.8: na edição, preserva fotografias existentes quando o campo vier omitido/null sem remoção explícita
        const resolveImg = (incoming: any, existing: any, explicitRemove?: boolean) => {
          if (explicitRemove) return null;
          if (incoming === undefined || incoming === null || incoming === '') {
            return existing ?? null;
          }
          return sanitizeProductImage(incoming);
        };

        const finalImg1 = resolveImg(product.image_url, existingProd?.image_url, Boolean(product.remove_image_1));
        const finalImg2 = resolveImg(product.image_url2, existingProd?.image_url2, Boolean(product.remove_image_2));
        const finalImg3 = resolveImg(product.image_url3, existingProd?.image_url3, Boolean(product.remove_image_3));
        const finalImg4 = resolveImg(product.image_url4, existingProd?.image_url4, Boolean(product.remove_image_4));

        const hasVariants = (Array.isArray(variants) && variants.length > 0) ? 1 : (product.has_variants ? 1 : 0);
        
        // Proteção contra alterações simultâneas de estoque (v0.4.23 — simples, variações e parâmetro ausente)
        let computedStock = Number(product.stock) || 0;
        if (hasVariants === 0 && existingProd) {
          const dbStk = Number(existingProd.stock || 0);
          if (product.expected_stock !== undefined && product.expected_stock !== null) {
            const expectedStk = Number(product.expected_stock);
            if (computedStock === expectedStk) {
              // Operador editou apenas preço/nome/foto: preserva estoque vivo do banco
              computedStock = dbStk;
            } else if (dbStk !== expectedStk) {
              const e: any = new Error(
                `Conflito de concorrência no estoque: o produto #${existingProd.id} mudou de ${expectedStk} para ${dbStk} un. durante a edição. Atualize os dados antes de salvar.`
              );
              e.statusCode = 409;
              throw e;
            }
          } else if (isMobileClient) {
            // Edição Mobile sem expected_stock nunca pode sobrescrever silenciosamente o estoque vivo do banco
            computedStock = dbStk;
          }
        }
        if (hasVariants === 1 && Array.isArray(variants)) {
          for (const v of variants) {
            const vId = v.id ? parseInt(v.id) : null;
            if (vId && productId) {
              const existingVar = db.prepare(
                "SELECT id, stock FROM product_variants WHERE id = ? AND product_id = ?"
              ).get(vId, productId) as any;
              if (existingVar) {
                const dbVarStk = Number(existingVar.stock || 0);
                const incomingVarStk = Number(v.stock) || 0;
                if (v.expected_stock !== undefined && v.expected_stock !== null) {
                  const expVarStk = Number(v.expected_stock);
                  if (incomingVarStk === expVarStk) {
                    v.stock = dbVarStk;
                  } else if (dbVarStk !== expVarStk) {
                    const e: any = new Error(
                      `Conflito de concorrência na variação #${existingVar.id}: o estoque mudou de ${expVarStk} para ${dbVarStk} un. durante a edição. Atualize os dados antes de salvar.`
                    );
                    e.statusCode = 409;
                    throw e;
                  }
                } else if (isMobileClient) {
                  v.stock = dbVarStk;
                }
              }
            }
          }
          computedStock = variants.reduce((acc: number, v: any) => acc + (Number(v.stock) || 0), 0);
        }

        if (productId) {
          // Atualiza produto existente
          db.prepare(`
            UPDATE products 
            SET description = ?, sku = ?, barcode = ?, purchase_price = ?, sale_price = ?, sale_price_credit = ?, 
                sale_price_wholesale = ?, stock = ?, min_stock = ?, unit = ?, image_url = ?, image_url2 = ?, 
                image_url3 = ?, image_url4 = ?, brand = ?, application = ?, category = ?, location = ?, 
                sector = ?, shelf = ?, distributor = ?, alt_code = ?, has_variants = ?, ncm = ?, cest = ?, 
                cfop = ?, origin = ?, icms_cst = ?, status = ?
            WHERE id = ? AND user_id = ?
          `).run(
            product.description, product.sku, product.barcode, Number(product.purchase_price) || 0, 
            Number(product.sale_price) || 0, Number(product.sale_price_credit) || 0, Number(product.sale_price_wholesale) || 0, 
            computedStock, Number(product.min_stock) || 0, product.unit || 'Unitário', finalImg1, finalImg2, 
            finalImg3, finalImg4, product.brand, product.application, product.category, product.location, 
            product.sector, product.shelf, product.distributor, product.alt_code, hasVariants, product.ncm, product.cest, 
            product.cfop, product.origin, product.icms_cst, product.status || 'Ativo',
            productId, userId
          );
        } else {
          // Insere novo produto
          const info = db.prepare(`
            INSERT INTO products (
              user_id, description, sku, barcode, purchase_price, sale_price, sale_price_credit, 
              sale_price_wholesale, stock, min_stock, unit, image_url, image_url2, image_url3, image_url4, 
              brand, application, category, location, sector, shelf, distributor, alt_code, has_variants, 
              ncm, cest, cfop, origin, icms_cst, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            userId, product.description, product.sku, product.barcode, Number(product.purchase_price) || 0, 
            Number(product.sale_price) || 0, Number(product.sale_price_credit) || 0, Number(product.sale_price_wholesale) || 0, 
            computedStock, Number(product.min_stock) || 0, product.unit || 'Unitário', finalImg1, finalImg2, 
            finalImg3, finalImg4, product.brand, product.application, product.category, product.location, 
            product.sector, product.shelf, product.distributor, product.alt_code, hasVariants, product.ncm, product.cest, 
            product.cfop, product.origin, product.icms_cst, product.status || 'Ativo'
          );
          productId = parseInt(info.lastInsertRowid.toString());

          // Registra movimentação inicial se estoque > 0
          if (computedStock > 0 && (!Array.isArray(variants) || variants.length === 0)) {
            db.prepare(`
              INSERT INTO product_stock_movements (user_id, product_id, type, quantity, previous_stock, new_stock, reason, username)
              VALUES (?, ?, 'ENTRADA', ?, 0, ?, 'Saldo inicial no cadastro', ?)
            `).run(userId, productId, computedStock, computedStock, req.user?.username || 'admin');
          }
        }

        // Processa variações se houver
        if (Array.isArray(variants)) {
          const existingVariantIds = new Set(
            (db.prepare("SELECT id FROM product_variants WHERE product_id = ?").all(productId) as any[]).map(v => v.id)
          );
          const submittedVariantIds = new Set<number>();

          const insertVar = db.prepare(`
            INSERT INTO product_variants (
              product_id, user_id, sku, barcode, original_code, alt_code, purchase_price, sale_price,
              sale_price_credit, sale_price_wholesale, stock, min_stock, location, sector, shelf,
              image_url, status, attribute_combination
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);

          const updateVar = db.prepare(`
            UPDATE product_variants 
            SET sku = ?, barcode = ?, original_code = ?, alt_code = ?, purchase_price = ?, sale_price = ?,
                sale_price_credit = ?, sale_price_wholesale = ?, stock = ?, min_stock = ?, location = ?,
                sector = ?, shelf = ?, image_url = ?, status = ?, attribute_combination = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND product_id = ?
          `);

          for (const v of variants) {
            const vCost = (v.purchase_price !== undefined && v.purchase_price !== '') ? Number(v.purchase_price) : (Number(product.purchase_price) || 0);
            const vSale = (v.sale_price !== undefined && v.sale_price !== '') ? Number(v.sale_price) : (Number(product.sale_price) || 0);
            const vCredit = (v.sale_price_credit !== undefined && v.sale_price_credit !== '') ? Number(v.sale_price_credit) : (Number(product.sale_price_credit) || 0);
            const vWholesale = (v.sale_price_wholesale !== undefined && v.sale_price_wholesale !== '') ? Number(v.sale_price_wholesale) : (Number(product.sale_price_wholesale) || 0);
            const vStock = Number(v.stock) || 0;
            const vMinStock = Number(v.min_stock) || 0;
            const vComb = typeof v.attribute_combination === 'object' ? JSON.stringify(v.attribute_combination) : (v.attribute_combination || '{}');
            const vImageUrl = sanitizeProductImage(v.image_url);

            if (v.id && existingVariantIds.has(v.id)) {
              submittedVariantIds.add(v.id);
              updateVar.run(
                v.sku || null, v.barcode || null, v.original_code || null, v.alt_code || null,
                vCost, vSale, vCredit, vWholesale, vStock, vMinStock,
                v.location || null, v.sector || null, v.shelf || null,
                vImageUrl, v.status || 'Ativo', vComb,
                v.id, productId
              );
            } else {
              const resVar = insertVar.run(
                productId, userId, v.sku || null, v.barcode || null, v.original_code || null, v.alt_code || null,
                vCost, vSale, vCredit, vWholesale, vStock, vMinStock,
                v.location || null, v.sector || null, v.shelf || null,
                vImageUrl, v.status || 'Ativo', vComb
              );
              const newVarId = parseInt(resVar.lastInsertRowid.toString());
              if (vStock > 0) {
                db.prepare(`
                  INSERT INTO product_stock_movements (user_id, product_id, variant_id, type, quantity, previous_stock, new_stock, reason, username)
                  VALUES (?, ?, ?, 'ENTRADA', ?, 0, ?, 'Saldo inicial da variação no cadastro', ?)
                `).run(userId, productId, newVarId, vStock, vStock, req.user?.username || 'admin');
              }
            }
          }

          // Remove variações que foram excluídas pelo operador
          for (const oldId of existingVariantIds) {
            if (!submittedVariantIds.has(oldId)) {
              db.prepare("DELETE FROM product_variants WHERE id = ? AND product_id = ?").run(oldId, productId);
            }
          }
        }

        // Processa aplicações
        if (Array.isArray(applications)) {
          db.prepare("DELETE FROM product_applications WHERE product_id = ?").run(productId);
          const insertApp = db.prepare(`
            INSERT INTO product_applications (product_id, brand, model, engine_cc, year_start, year_end, version, notes)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `);
          for (const app of applications) {
            if (app.model) {
              insertApp.run(productId, app.brand || '', app.model, app.engine_cc || '', app.year_start || '', app.year_end || '', app.version || '', app.notes || '');
            }
          }
        }

        // Processa fornecedores
        if (Array.isArray(suppliers)) {
          db.prepare("DELETE FROM product_suppliers WHERE product_id = ?").run(productId);
          const insertSup = db.prepare(`
            INSERT INTO product_suppliers (product_id, supplier_name, supplier_code, lead_time_days, last_cost)
            VALUES (?, ?, ?, ?, ?)
          `);
          for (const sup of suppliers) {
            if (sup.supplier_name) {
              insertSup.run(productId, sup.supplier_name, sup.supplier_code || '', Number(sup.lead_time_days) || 0, Number(sup.last_cost) || 0);
            }
          }
        }

        if (existingProd && productId) {
          db.prepare("UPDATE products SET record_version = COALESCE(record_version, 1) + 1 WHERE id = ?").run(productId);
        }

        if (idemKey) {
          db.prepare(`
            INSERT INTO product_save_idempotency (idempotency_key, user_id, environment, request_hash, saved_product_id, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
          `).run(idemKey, userId, envName, requestHash, productId, new Date().toISOString());
        }

        return { id: productId, idempotent_replay: false };
      });

      const txRes = saveTx();
      const savedId = txRes.id;
      if (txRes.idempotent_replay) {
        return res.json({ success: true, id: savedId, idempotent_replay: true });
      }

      // 5. Registro de auditoria completo (Mobile / Web)
      try {
        logAudit({
          correlation_id: `prod-${savedId}-${Date.now()}`,
          user_id: userId,
          username: req.user?.username || 'admin',
          role: req.user?.role || 'admin',
          action: product.id ? (isMobileClient ? 'MOBILE_PRODUCT_UPDATE' : 'PRODUCT_UPDATE') : (isMobileClient ? 'MOBILE_PRODUCT_CREATE' : 'PRODUCT_CREATE'),
          module: isMobileClient ? 'Produtos (Mobile)' : 'Produtos',
          record_id: String(savedId),
          after_state: {
            id: savedId,
            description: product.description,
            sku: product.sku || null,
            barcode: product.barcode || null,
            variants_count: Array.isArray(variants) ? variants.length : 0,
            origin: isMobileClient ? 'KOMBAT_MOBILE_AI' : 'WEB_ERP',
          },
          reason: product.id ? 'Edição de produto via ERP Save' : 'Cadastro de produto via ERP Save',
          ip_address: req.ip,
          user_agent: req.get('user-agent'),
        });
      } catch (auditErr) {
        console.warn('[PRODUCT AUDIT WARN]', auditErr);
      }

      res.json({ success: true, id: savedId });
    } catch (err: any) {
      console.error('ERRO AO SALVAR PRODUTO ERP:', err);
      const status = Number(err?.statusCode) || 500;
      res.status(status).json({ error: err.message });
    }
  });

  // Atualização em lote de variações de um produto
  app.put("/api/products/:id/variants/batch", authenticateToken, (req, res) => {
    const productId = req.params.id;
    const userId = req.user!.id;
    const { updates } = req.body; // { field: 'sale_price' | 'min_stock' | 'location', value: any, variantIds?: number[] }

    if (!updates || !updates.field) {
      return res.status(400).json({ error: "Campo de atualização inválido" });
    }

    try {
      const allowedFields = ['sale_price', 'sale_price_credit', 'sale_price_wholesale', 'purchase_price', 'min_stock', 'location', 'sector', 'shelf', 'status'];
      if (!allowedFields.includes(updates.field)) {
        return res.status(400).json({ error: "Campo não permitido para edição em lote" });
      }

      let sql = `UPDATE product_variants SET ${updates.field} = ? WHERE product_id = ? AND user_id = ?`;
      const params: any[] = [updates.value, productId, userId];

      if (Array.isArray(updates.variantIds) && updates.variantIds.length > 0) {
        const placeholders = updates.variantIds.map(() => '?').join(',');
        sql += ` AND id IN (${placeholders})`;
        params.push(...updates.variantIds);
      }

      const runVariantBatchTx = db.transaction(() => {
        db.prepare(sql).run(...params);
        db.prepare("UPDATE products SET record_version = COALESCE(record_version, 1) + 1 WHERE id = ? AND user_id = ?").run(productId, userId);
      });
      runVariantBatchTx();
      res.json({ success: true });
    } catch (err: any) {
      console.error('ERRO NA ATUALIZAÇÃO EM LOTE DE VARIAÇÕES:', err);
      res.status(500).json({ error: err.message });
    }
  });

  // Mechanics
  app.get("/api/mechanics", authenticateToken, (req, res) => {
    const data = db.prepare(`SELECT * FROM mechanics WHERE user_id = ?`).all(req.user!.id);
    res.json(data);
  });
  app.post("/api/mechanics", authenticateToken, (req, res) => {
    const { name, commission_rate, active } = req.body;
    const info = db.prepare("INSERT INTO mechanics (user_id, name, commission_rate, active) VALUES (?, ?, ?, ?)").run(req.user!.id, name, commission_rate || 0, active ? 1 : 0);
    res.json({ id: parseInt(info.lastInsertRowid.toString()) });
  });
  app.put("/api/mechanics/:id", authenticateToken, (req, res) => {
    const { name, commission_rate, active } = req.body;
    db.prepare("UPDATE mechanics SET name = ?, commission_rate = ?, active = ? WHERE id = ? AND user_id = ?").run(name, commission_rate || 0, active ? 1 : 0, req.params.id, req.user!.id);
    res.json({ success: true });
  });
  app.delete("/api/mechanics/:id", authenticateToken, (req, res) => {
    db.prepare("DELETE FROM mechanics WHERE id = ? AND user_id = ?").run(req.params.id, req.user!.id);
    res.json({ success: true });
  });

  // Sales & Items
  app.get("/api/sales", authenticateToken, (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');

    const startDate = req.query.startDate as string | undefined;
    const endDate = req.query.endDate as string | undefined;
    let query = "SELECT * FROM sales WHERE user_id = ? AND (status IS NULL OR status != 'Cancelado') AND (payment_status IS NULL OR payment_status != 'Cancelado') AND cancelled_at IS NULL";
    const params: any[] = [req.user!.id];

    if (startDate) {
      query += " AND date >= ?";
      params.push(`${startDate} 00:00:00`);
    }
    if (endDate) {
      query += " AND date <= ?";
      params.push(`${endDate} 23:59:59`);
    }

    query += " ORDER BY date DESC";

    // Removed LIMIT 200 so that all pending sales (debtors) are always loaded into the frontend.

    try {
      const sales = db.prepare(query).all(...params) as any[];
      const salesWithItems = sales.map(s => {
        const items = db.prepare("SELECT * FROM sale_items WHERE sale_id = ?").all(s.id);
        return { ...s, sale_items: items };
      });
      res.json(salesWithItems);
    } catch (err: any) {
      console.error("Erro ao buscar vendas:", err);
      res.status(500).json({ error: err.message });
    }
  });
  app.post("/api/sales", authenticateToken, requirePermission('sales:create'), (req, res) => {
    const { id, customer_id, customer_name, labor_value, commission, mechanic_id, mechanic_name, total, payment_method, payment_status, due_date, paid_date, type, date, moto_details, service_description, status, sale_items, motorcycle_km, motorcycle_id, paid_total, charge_type } = req.body;
    
    // Server validation for credit
    if (charge_type === 'credito_30_dias' || payment_method === 'Fiado') {
      if (!customer_id) {
        throw new Error("Venda a crédito exige um cliente cadastrado.");
      }

      // NOVO BLOQUEIO DE CRÉDITO NO BACKEND (> 30 dias de atraso / a partir do 31º dia)
      if (checkIfCustomerHasOverdueOver30(customer_id)) {
        return res.status(403).json({ error: "CRÉDITO BLOQUEADO: Cliente possui débito vencido há mais de 30 dias." });
      }
    }

    const runTransaction = db.transaction(() => {
      // 1. Insert Sale
      const safeTotal = parseFloat(total);
      const safeLabor = parseFloat(labor_value) || 0;
      const safeCommission = parseFloat(commission) || 0;
      const safePaidTotal = parseFloat(paid_total) || 0;
      const safeKm = parseInt(motorcycle_km) || 0;
      const safeCustId = parseInt(customer_id) || null;
      const safeMechId = parseInt(mechanic_id) || null;
      const safeMotoId = parseInt(motorcycle_id) || null;
      const safeChargeType = charge_type || 'vista';

      db.prepare("INSERT INTO sales (id, user_id, customer_id, customer_name, labor_value, commission, mechanic_id, mechanic_name, total, payment_method, payment_status, due_date, paid_date, type, date, moto_details, service_description, status, paid_total, motorcycle_id, motorcycle_km, charge_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, req.user!.id, safeCustId, customer_name, safeLabor, safeCommission, safeMechId, mechanic_name, safeTotal, payment_method, payment_status, due_date, paid_date, type, date, moto_details, service_description, status, safePaidTotal, safeMotoId, safeKm, safeChargeType);
      
      // 1.5 Create Credit if needed (via Unified Financial Service — prevents OS+Sale duplicates & preserves upfront paid_total)
      financialService.syncCreditOnSaleWrite({
        saleId: id,
        userId: req.user!.id,
        customerId: safeCustId,
        total: safeTotal,
        paidTotal: safePaidTotal,
        paymentMethod: payment_method,
        paymentStatus: payment_status,
        chargeType: safeChargeType,
        dueDate: due_date,
        issueDate: date,
        saleType: type,
        installments: parseInt(req.body.installments) || 1,
        osId: req.body.os_id ? parseInt(req.body.os_id) : null
      });

      // 1.6 Register Cash Flow entry for immediate paid non-Fiado sales (differentiated by payment method)
      if (payment_status === 'Pago' && payment_method !== 'Fiado' && safeChargeType !== 'credito_30_dias' && safeTotal > 0) {
        try {
          const existingCash = db.prepare("SELECT id FROM cash_transactions WHERE sale_id = ? AND category = 'VENDA_A_VISTA'").get(id);
          if (!existingCash) {
            const openSession = db.prepare("SELECT id FROM cash_sessions WHERE status = 'Aberto' ORDER BY opened_at DESC LIMIT 1").get() as any;
            const normMethod = normalizePaymentMethod(payment_method);
            db.prepare(`
              INSERT INTO cash_transactions (user_id, session_id, type, amount, description, created_at, payment_method, category, sale_id, operator_name)
              VALUES (?, ?, 'Entrada', ?, ?, ?, ?, 'VENDA_A_VISTA', ?, ?)
            `).run(
              req.user!.id,
              openSession ? openSession.id : null,
              safeTotal,
              `Venda #${String(id).substring(0, 8).toUpperCase()} - ${customer_name || 'Consumidor'} (${normMethod})`,
              paid_date || date || new Date().toISOString(),
              normMethod,
              id,
              req.user?.name || req.user?.username || 'Operador'
            );
          }
        } catch (cashSaleErr) {
          console.warn('[CASH SALE ENTRY WARN]', cashSaleErr);
        }
      }
      
      // 1.7 Register InfinitePay Card Transaction in reconciliation ledger (atomic, backend-calculated, idempotent)
      feesService.recordSaleCardTransactionIfNeeded({
        saleId: id,
        osId: req.body.os_id ? parseInt(req.body.os_id) : null,
        saleType: type,
        paymentMethod: payment_method,
        paymentStatus: payment_status,
        customerId: safeCustId,
        customerName: customer_name || 'Consumidor',
        totalReais: safeTotal,
        originalAmountReais: req.body.original_amount !== undefined && req.body.original_amount !== null ? parseFloat(req.body.original_amount) : null,
        channel: req.body.card_channel || null,
        brand: req.body.card_brand || null,
        modality: req.body.card_modality || req.body.modality || null,
        installments: req.body.installments ? parseInt(req.body.installments) : 1,
        passThrough: req.body.pass_through !== undefined ? Boolean(req.body.pass_through) : true,
        absorbReason: req.body.absorb_reason || null,
        nsuCode: req.body.nsu_code || null,
        createdBy: req.user?.name || req.user?.username || 'Operador'
      });

      // 2. Insert Items & Update Stock (suporta Variações e Produtos Simples)
      const insertItem = db.prepare("INSERT INTO sale_items (sale_id, product_id, description, quantity, price, type, variant_id, variant_description) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
      const updateStock = db.prepare("UPDATE products SET stock = stock - ? WHERE id = ?");
      const updateVariantStock = db.prepare("UPDATE product_variants SET stock = stock - ? WHERE id = ?");
      const insertStockMovement = db.prepare(`
        INSERT INTO product_stock_movements (user_id, product_id, variant_id, type, quantity, reason, reference_id, username)
        VALUES (?, ?, ?, 'VENDA', ?, 'Venda PDV/Balcão', ?, ?)
      `);

      if (sale_items) {
        for (const item of sale_items) {
          const safePrice = parseFloat(item.price) || 0;
          const safeQty = parseInt(item.quantity) || 0;
          const safeProdId = item.product_id ? parseInt(item.product_id) : null;
          const safeVariantId = item.variant_id ? parseInt(item.variant_id) : null;
          const variantDesc = item.variant_description || null;

          insertItem.run(id, safeProdId, item.description, safeQty, safePrice, item.type || 'Peça', safeVariantId, variantDesc);

          if (safeProdId && (item.type === 'Peça' || !item.type)) {
            if (safeVariantId) {
              // Baixa EXCLUSIVAMENTE na variação vendida e sincroniza o estoque total agregado pela soma exata
              updateVariantStock.run(safeQty, safeVariantId);
              const sumRow = db.prepare("SELECT COALESCE(SUM(stock), 0) as total FROM product_variants WHERE product_id = ?").get(safeProdId) as any;
              db.prepare("UPDATE products SET stock = ? WHERE id = ?").run(Number(sumRow?.total || 0), safeProdId);
            } else {
              // Produto simples: baixa direta no produto
              updateStock.run(safeQty, safeProdId);
            }

            // Registra movimento de auditoria de estoque
            try {
              insertStockMovement.run(req.user!.id, safeProdId, safeVariantId, safeQty, id, req.user?.username || 'admin');
            } catch (movErr) {
              console.warn('[STOCK MOVEMENT AUDIT WARN]', movErr);
            }
          }
        }
      }

      // 3. Update Motorcycle KM if provided
      if (motorcycle_id && motorcycle_km) {
        db.prepare("UPDATE motorcycles SET current_km = ? WHERE id = ? AND user_id = ?").run(motorcycle_km, motorcycle_id, req.user!.id);
      }
    });

    try {
      runTransaction();
      res.json({ success: true });
    } catch (err: any) {
      console.error('ERRO AO SALVAR VENDA:', err);
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/sales/:id", authenticateToken, (req, res) => {
    const { customer_id, customer_name, labor_value, commission, mechanic_id, mechanic_name, total, payment_method, payment_status, due_date, paid_date, status, moto_details, service_description, sale_items, motorcycle_km, motorcycle_id, paid_total, charge_type } = req.body;
    
    // Server validation for credit:
    // Only check credit rules if this is a pending credit/fiado sale (never when paying / settling debts!)
    if ((charge_type === 'credito_30_dias' || payment_method === 'Fiado') && payment_status !== 'Pago') {
      if (!customer_id) {
        return res.status(400).json({ error: "Venda a crédito exige um cliente cadastrado." });
      }

      // Check if this sale was already a credit/fiado sale (if so, we are not issuing new credit)
      const currentSale = db.prepare("SELECT payment_method, payment_status, charge_type FROM sales WHERE id = ? AND user_id = ?").get(req.params.id, req.user!.id) as any;
      const wasAlreadyCredit = currentSale && (currentSale.payment_method === 'Fiado' || currentSale.charge_type === 'credito_30_dias');

      // Only block if granting NEW credit to a customer with overdue > 30 days
      if (!wasAlreadyCredit && checkIfCustomerHasOverdueOver30(customer_id)) {
        return res.status(403).json({ error: "CRÉDITO BLOQUEADO: Cliente possui débito vencido há mais de 30 dias." });
      }
    }

    const runTransaction = db.transaction(() => {
      // 1. Update Sale — PRESERVE existing paid_total from DB if client omitted or sent lower stale value on Fiado/OS edit!
      const existingSaleRow = db.prepare("SELECT paid_total, payment_status, type, date FROM sales WHERE id = ?").get(req.params.id) as any;
      const safeTotal = parseFloat(total);
      const safeLabor = parseFloat(labor_value) || 0;
      const safeCommission = parseFloat(commission) || 0;
      const incomingPaid = paid_total !== undefined && paid_total !== null ? parseFloat(paid_total) : (existingSaleRow?.paid_total || 0);
      const safePaidTotal = payment_status === 'Pago' ? (incomingPaid || safeTotal) : Math.max(incomingPaid || 0, Number(existingSaleRow?.paid_total || 0));
      const safeKm = parseInt(motorcycle_km) || 0;
      const safeCustId = parseInt(customer_id) || null;
      const safeMechId = parseInt(mechanic_id) || null;
      const safeMotoId = parseInt(motorcycle_id) || null;
      const safeChargeType = charge_type || 'vista';

      db.prepare("UPDATE sales SET customer_id = ?, customer_name = ?, labor_value = ?, commission = ?, mechanic_id = ?, mechanic_name = ?, total = ?, payment_method = ?, payment_status = ?, due_date = ?, paid_date = ?, status = ?, moto_details = ?, service_description = ?, paid_total = ?, motorcycle_id = ?, motorcycle_km = ?, charge_type = ? WHERE id = ?")
        .run(safeCustId, customer_name ?? null, safeLabor, safeCommission, safeMechId, mechanic_name ?? null, safeTotal, payment_method ?? 'Dinheiro', payment_status ?? 'Pendente', due_date ?? null, paid_date ?? null, status ?? null, moto_details ?? null, service_description ?? null, safePaidTotal, safeMotoId, safeKm, safeChargeType, req.params.id);
      
      // 1.5 Sync Credit via Unified Financial Service (NEVER wipes out paid_cents on OS edits!)
      financialService.syncCreditOnSaleWrite({
        saleId: req.params.id,
        userId: req.user!.id,
        customerId: safeCustId,
        total: safeTotal,
        paidTotal: safePaidTotal,
        paymentMethod: payment_method,
        paymentStatus: payment_status,
        chargeType: safeChargeType,
        dueDate: due_date,
        issueDate: existingSaleRow?.date,
        saleType: existingSaleRow?.type || 'Balcão',
        installments: parseInt(req.body.installments) || 1
      });

      // 1.6 Sync Cash Flow entry on Sale/OS edit or payment (garante valor integral: peças + mão de obra + descontos)
      if (payment_status === 'Pago' && payment_method !== 'Fiado' && safeChargeType !== 'credito_30_dias' && safeTotal > 0) {
        try {
          const effectiveCashAmount = safePaidTotal > 0 ? safePaidTotal : safeTotal;
          const normMethod = normalizePaymentMethod(payment_method);
          const existingCash = db.prepare("SELECT id FROM cash_transactions WHERE sale_id = ? AND type = 'Entrada' AND category = 'VENDA_A_VISTA'").get(req.params.id) as any;
          const descCash = `Venda #${String(req.params.id).substring(0, 8).toUpperCase()} - ${customer_name || 'Consumidor'} (${normMethod})`;
          if (existingCash) {
            db.prepare(`
              UPDATE cash_transactions
              SET amount = ?, payment_method = ?, description = ?
              WHERE id = ?
            `).run(effectiveCashAmount, normMethod, descCash, existingCash.id);
          } else {
            const openSession = db.prepare("SELECT id FROM cash_sessions WHERE status = 'Aberto' ORDER BY opened_at DESC LIMIT 1").get() as any;
            db.prepare(`
              INSERT INTO cash_transactions (user_id, session_id, type, amount, description, created_at, payment_method, category, sale_id, operator_name)
              VALUES (?, ?, 'Entrada', ?, ?, ?, ?, 'VENDA_A_VISTA', ?, ?)
            `).run(
              req.user!.id,
              openSession ? openSession.id : null,
              effectiveCashAmount,
              descCash,
              paid_date || existingSaleRow?.date || new Date().toISOString(),
              normMethod,
              req.params.id,
              req.user?.name || req.user?.username || 'Operador'
            );
          }
        } catch (cashSyncErr) {
          console.warn('[CASH SALE SYNC WARN]', cashSyncErr);
        }
      }

      // 1.7 Register InfinitePay Card Transaction on Sale/OS edit/payment (atomic, idempotent)
      feesService.recordSaleCardTransactionIfNeeded({
        saleId: req.params.id,
        osId: req.body.os_id ? parseInt(req.body.os_id) : null,
        saleType: existingSaleRow?.type || 'Balcão',
        paymentMethod: payment_method,
        paymentStatus: payment_status,
        customerId: safeCustId,
        customerName: customer_name || 'Consumidor',
        totalReais: safePaidTotal > 0 ? safePaidTotal : safeTotal,
        originalAmountReais: req.body.original_amount !== undefined && req.body.original_amount !== null ? parseFloat(req.body.original_amount) : null,
        channel: req.body.card_channel || null,
        brand: req.body.card_brand || null,
        modality: req.body.card_modality || req.body.modality || null,
        installments: req.body.installments ? parseInt(req.body.installments) : 1,
        passThrough: req.body.pass_through !== undefined ? Boolean(req.body.pass_through) : true,
        absorbReason: req.body.absorb_reason || null,
        nsuCode: req.body.nsu_code || null,
        createdBy: req.user?.name || req.user?.username || 'Operador'
      });
      
      // 2. Reversal logic for stock ONLY if items/sale_items provided
      const itemsToUpdate = Array.isArray(sale_items) ? sale_items : (Array.isArray(req.body.items) ? req.body.items : null);
      if (itemsToUpdate !== null) {
        const oldItems = db.prepare("SELECT * FROM sale_items WHERE sale_id = ?").all(req.params.id) as any[];
        const updateStockAdd = db.prepare("UPDATE products SET stock = stock + ? WHERE id = ?");
        const updateVariantStockAdd = db.prepare("UPDATE product_variants SET stock = stock + ? WHERE id = ?");

        for (const item of oldItems) {
          if (item.product_id && (item.type === 'Peça' || !item.type)) {
            const qty = Number(item.quantity) || 0;
            if (item.variant_id) {
              updateVariantStockAdd.run(qty, item.variant_id);
            } else {
              updateStockAdd.run(qty, item.product_id);
            }
          }
        }

        db.prepare("DELETE FROM sale_items WHERE sale_id = ?").run(req.params.id);

        const insertItem = db.prepare("INSERT INTO sale_items (sale_id, product_id, description, quantity, price, type, variant_id, variant_description) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
        const updateStockSub = db.prepare("UPDATE products SET stock = stock - ? WHERE id = ?");
        const updateVariantStockSub = db.prepare("UPDATE product_variants SET stock = stock - ? WHERE id = ?");

        for (const item of itemsToUpdate) {
          const safePrice = parseFloat(item.price) || 0;
          const safeQty = parseInt(item.quantity) || 0;
          const safeProdId = item.product_id ? parseInt(item.product_id) : null;
          const safeVariantId = item.variant_id ? parseInt(item.variant_id) : null;
          const variantDesc = item.variant_description || null;

          insertItem.run(req.params.id, safeProdId, item.description, safeQty, safePrice, item.type || 'Peça', safeVariantId, variantDesc);
          if (safeProdId && (item.type === 'Peça' || !item.type)) {
            if (safeVariantId) {
              updateVariantStockSub.run(safeQty, safeVariantId);
            } else {
              updateStockSub.run(safeQty, safeProdId);
            }
          }
        }
      }

      if (motorcycle_id && motorcycle_km) {
        db.prepare("UPDATE motorcycles SET current_km = ? WHERE id = ? AND user_id = ?").run(motorcycle_km, motorcycle_id, req.user!.id);
      }
    });

    try {
      runTransaction();
      if (payment_status === 'Pago') {
        setTimeout(() => {
          try { runCreditAutomationEngine(); } catch (e) { console.error(e); }
        }, 100);
      }
      res.json({ success: true });
    } catch (err: any) {
      console.error(err);
      res.status(500).json({ error: "Erro ao atualizar venda: " + (err.message || err) });
    }
  });

  // Cancelamento e Exclusão Idempotente, Atômica e Auditada de Vendas (Com estorno de estoque, caixa e crédito)
  const handleCancelSale = (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    const rawId = req.params.id;
    const saleId = String(rawId || '').trim();
    const reason = (req.body && req.body.reason) || req.query.reason || 'Exclusão solicitada pelo Administrador';
    const correlationId = (req as any).correlationId;

    let sale = db.prepare("SELECT * FROM sales WHERE id = ?").get(saleId) as any;
    if (!sale && rawId !== saleId) {
      sale = db.prepare("SELECT * FROM sales WHERE id = ?").get(rawId) as any;
    }
    if (!sale) {
      sale = db.prepare("SELECT * FROM sales WHERE UPPER(id) = UPPER(?)").get(saleId) as any;
    }

    if (!sale) {
      // Limpeza preventiva de resíduos mesmo que a venda principal já tenha sido excluída
      try { db.prepare("DELETE FROM sale_items WHERE sale_id = ? OR sale_id = ?").run(saleId, rawId); } catch (e) {}
      try { db.prepare("DELETE FROM collection_history WHERE credit_id IN (SELECT id FROM credit WHERE sale_id = ? OR sale_id = ?)").run(saleId, rawId); } catch (e) {}
      try { db.prepare("DELETE FROM credit WHERE sale_id = ? OR sale_id = ?").run(saleId, rawId); } catch (e) {}
      try { db.prepare("UPDATE agendamentos SET sale_id = NULL WHERE sale_id = ? OR sale_id = ?").run(saleId, rawId); } catch (e) {}

      return res.json({ 
        success: true, 
        message: "Venda já excluída anteriormente.", 
        alreadyCancelled: true,
        correlation_id: correlationId 
      });
    }

    const currentUserId = req.user?.id || sale.user_id || 1;
    const currentUsername = req.user?.username || 'admin';
    const currentUserRole = req.user?.role || 'ADMIN';
    const resolvedSaleId = sale.id;

    try {
      const cancelTx = db.transaction(() => {
        const items = db.prepare("SELECT * FROM sale_items WHERE sale_id = ? OR sale_id = ?").all(resolvedSaleId, saleId) as any[];

        // 1. Reverter estoque dos itens (apenas se ainda não havia sido cancelada)
        if (sale.status !== 'Cancelado' && !sale.cancelled_at) {
          const updateStock = db.prepare("UPDATE products SET stock = stock + ? WHERE id = ?");
          const updateVariantStock = db.prepare("UPDATE product_variants SET stock = stock + ? WHERE id = ?");
          const insertRevertMov = db.prepare(`
            INSERT INTO product_stock_movements (user_id, product_id, variant_id, type, quantity, reason, reference_id, username)
            VALUES (?, ?, ?, 'CANCELAMENTO', ?, 'Cancelamento de venda', ?, ?)
          `);

          for (const item of items) {
            if (item.product_id && (item.type === 'Peça' || !item.type)) {
              try {
                const qty = Number(item.quantity) || 0;
                if (item.variant_id) {
                  updateVariantStock.run(qty, item.variant_id);
                  const sumRow = db.prepare("SELECT COALESCE(SUM(stock), 0) as total FROM product_variants WHERE product_id = ?").get(item.product_id) as any;
                  db.prepare("UPDATE products SET stock = ? WHERE id = ?").run(Number(sumRow?.total || 0), item.product_id);
                } else {
                  updateStock.run(qty, item.product_id);
                }
                try {
                  insertRevertMov.run(currentUserId, item.product_id, item.variant_id || null, qty, resolvedSaleId, currentUsername);
                } catch (e) {}
              } catch (stkErr) {
                console.warn("[STOCK REVERT WARN]", stkErr);
              }
            }
          }

          // 2. Estorno financeiro de caixa na MESMA modalidade de pagamento original (idempotente, sem fallback para Dinheiro)
          const paidAmount = Number(sale.paid_total || 0) || (sale.payment_status === 'Pago' ? Number(sale.total || 0) : 0);
          try {
            const alreadyReversed = db.prepare(
              "SELECT id FROM cash_transactions WHERE sale_id = ? AND type = 'Saída' AND category = 'ESTORNO_VENDA'"
            ).get(resolvedSaleId);
            if (!alreadyReversed) {
              const openSession = db.prepare("SELECT id FROM cash_sessions WHERE status = 'Aberto' AND user_id = ? ORDER BY opened_at DESC LIMIT 1").get(currentUserId) as any;
              const origEntries = db.prepare(
                "SELECT id, amount, payment_method FROM cash_transactions WHERE sale_id = ? AND type = 'Entrada'"
              ).all(resolvedSaleId) as any[];
              const nowCashIso = new Date().toISOString();

              if (origEntries.length > 0) {
                for (const orig of origEntries) {
                  const origAmt = Number(orig.amount || 0);
                  if (origAmt <= 0) continue;
                  // Evita estorno duplicado caso este lançamento específico já tenha sido estornado individualmente
                  const origAlreadyReversed = db.prepare(
                    "SELECT id FROM cash_transactions WHERE reversed_from_id = ? AND type = 'Saída'"
                  ).get(orig.id);
                  if (origAlreadyReversed) continue;
                  const origMethod = orig.payment_method
                    ? normalizePaymentMethod(orig.payment_method)
                    : (sale.payment_method ? normalizePaymentMethod(sale.payment_method) : null);
                  if (!origMethod) continue;
                  db.prepare(`
                    INSERT INTO cash_transactions (user_id, session_id, type, amount, description, created_at, payment_method, category, sale_id, reversed_from_id, operator_name)
                    VALUES (?, ?, 'Saída', ?, ?, ?, ?, 'ESTORNO_VENDA', ?, ?, ?)
                  `).run(
                    currentUserId,
                    openSession ? openSession.id : null,
                    origAmt,
                    `[ESTORNO AUTOMÁTICO] Exclusão da Venda #${resolvedSaleId} (${origMethod})`,
                    nowCashIso,
                    origMethod,
                    resolvedSaleId,
                    orig.id,
                    req.user?.name || req.user?.username || 'Operador'
                  );
                }
              } else if (paidAmount > 0 && sale.payment_method && sale.payment_method !== 'Fiado') {
                const origMethod = normalizePaymentMethod(sale.payment_method);
                db.prepare(`
                  INSERT INTO cash_transactions (user_id, session_id, type, amount, description, created_at, payment_method, category, sale_id, operator_name)
                  VALUES (?, ?, 'Saída', ?, ?, ?, ?, 'ESTORNO_VENDA', ?, ?)
                `).run(
                  currentUserId,
                  openSession ? openSession.id : null,
                  paidAmount,
                  `[ESTORNO AUTOMÁTICO] Exclusão da Venda #${resolvedSaleId} (${origMethod})`,
                  nowCashIso,
                  origMethod,
                  resolvedSaleId,
                  req.user?.name || req.user?.username || 'Operador'
                );
              }
            }
          } catch (cashErr) {
            console.warn("[CASH REVERT WARN]", cashErr);
          }
        }

        // 3. Cancelar contas a receber / parcelas vinculadas a esta venda (soft-cancel atômico com schema real, sem catch silencioso)
        const cancelCreditIso = new Date().toISOString();
        db.prepare(`
          UPDATE credit
          SET status = 'Cancelado',
              payment_status = 'CANCELADO',
              due_status = 'CANCELADO',
              balance_cents = 0,
              cancelled_at = ?,
              cancelled_by = ?,
              cancel_reason = ?,
              updated_at = ?
          WHERE (sale_id = ? OR sale_id = ?)
            AND (status IS NULL OR status != 'Cancelado')
        `).run(
          cancelCreditIso,
          currentUserId,
          String(reason || 'Cancelamento de venda'),
          cancelCreditIso,
          resolvedSaleId,
          saleId
        );
        // 3.1 Cancelar transação InfinitePay vinculada a esta venda (preservando auditoria)
        feesService.cancelCardTransactionsBySaleId(
          resolvedSaleId,
          req.user?.name || req.user?.username || 'Operador',
          String(reason || 'Cancelamento de venda')
        );
        // 3.2 Cancelar Ordem de Serviço vinculada em servicos_oficina (evita O.S. órfã ativa após exclusão da venda)
        db.prepare(`
          UPDATE servicos_oficina
          SET status = 'Cancelado',
              cancelled_at = ?,
              cancelled_by = ?,
              cancel_reason = ?
          WHERE (sale_id = ? OR sale_id = ?)
            AND (status IS NULL OR status != 'Cancelado')
        `).run(cancelCreditIso, currentUserId, String(reason || 'Cancelamento de venda'), resolvedSaleId, saleId);
        try {
          db.prepare("UPDATE agendamentos SET sale_id = NULL WHERE sale_id = ? OR sale_id = ?").run(resolvedSaleId, saleId);
        } catch (e) {}

        // 4. Auditoria atômica antes da remoção definitiva
        const nowIso = new Date().toISOString();
        try {
          logAudit({
            correlation_id: correlationId,
            user_id: currentUserId,
            username: currentUsername,
            role: currentUserRole,
            action: 'SALE_CANCEL',
            module: 'Vendas/PDV',
            record_id: resolvedSaleId,
            before_state: {
              customer_name: sale.customer_name,
              total: sale.total,
              status: sale.status,
              payment_status: sale.payment_status,
              paid_total: sale.paid_total,
              items
            },
            after_state: {
              status: 'Excluído',
              cancelled_at: nowIso,
              cancelled_by: currentUserId,
              cancel_reason: reason,
              items_returned: items.length
            },
            reason: String(reason),
            ip_address: req.ip,
            user_agent: req.get('user-agent')
          });
        } catch (auditErr) {
          console.warn("[AUDIT LOG ERROR]", auditErr);
        }

        // 5. Excluir itens e a venda definitivamente da listagem
        try { db.prepare("DELETE FROM sale_items WHERE sale_id = ? OR sale_id = ?").run(resolvedSaleId, saleId); } catch (e) {}
        db.prepare("DELETE FROM sales WHERE id = ? OR id = ?").run(resolvedSaleId, saleId);
        // Soft-delete preventivo caso haja qualquer lock residual
        try {
          db.prepare("UPDATE sales SET status = 'Cancelado', payment_status = 'Cancelado', cancelled_at = ? WHERE id = ? OR id = ?").run(nowIso, resolvedSaleId, saleId);
        } catch (e) {}
      });

      cancelTx();

      setTimeout(() => {
        try { runCreditAutomationEngine(); } catch (e) {}
      }, 100);

      return res.json({ 
        success: true, 
        message: "Venda excluída com sucesso. Estoque e financeiro devidamente estornados.",
        correlation_id: correlationId 
      });
    } catch (err: any) {
      console.error("[CANCEL SALE ERROR]", err);
      return res.status(500).json({ error: "Erro ao excluir venda: " + (err.message || err), correlation_id: correlationId });
    }
  };

  app.post("/api/sales/:id/cancel", authenticateToken, handleCancelSale);
  app.delete("/api/sales/:id", authenticateToken, handleCancelSale);

  // Legacy partial-payment route — now routed through the Unified Financial Service (atomic, synced, audited!)
  app.patch("/api/sales/:id/partial-payment", authenticateToken, requirePermission('receivables:collect'), (req, res) => {
    const { paid_total, payment_status, paid_date, payment_method, observation, idempotency_key } = req.body;
    try {
      const sale = db.prepare("SELECT * FROM sales WHERE id = ?").get(req.params.id) as any;
      if (!sale) return res.status(404).json({ error: "Venda não encontrada." });

      // Ensure a credit row exists for this sale
      let openCredits = db.prepare(`
        SELECT * FROM credit
        WHERE sale_id = ? AND (payment_status IS NULL OR payment_status IN ('EM_ABERTO', 'PARCIALMENTE_PAGO'))
          AND status NOT IN ('Pago', 'Cancelado', 'Negociado') AND cancelled_at IS NULL
        ORDER BY due_date ASC, id ASC
      `).all(sale.id) as any[];

      if (openCredits.length === 0 && sale.customer_id) {
        financialService.syncCreditOnSaleWrite({
          saleId: sale.id,
          userId: sale.user_id || req.user!.id,
          customerId: sale.customer_id,
          total: sale.total,
          paidTotal: sale.paid_total || 0,
          paymentMethod: 'Fiado',
          paymentStatus: 'Pendente',
          chargeType: sale.charge_type || 'credito_30_dias',
          dueDate: sale.due_date,
          issueDate: sale.date,
          saleType: sale.type
        });
        openCredits = db.prepare(`
          SELECT * FROM credit
          WHERE sale_id = ? AND (payment_status IS NULL OR payment_status IN ('EM_ABERTO', 'PARCIALMENTE_PAGO'))
            AND status NOT IN ('Pago', 'Cancelado', 'Negociado') AND cancelled_at IS NULL
          ORDER BY due_date ASC, id ASC
        `).all(sale.id) as any[];
      }

      if (openCredits.length === 0 || !sale.customer_id) {
        return res.status(400).json({ error: "Esta venda não possui saldo em aberto." });
      }

      const currentPaidCents = openCredits.reduce((acc, c) => acc + (c.paid_cents ?? toCents(c.paid_value)), 0);
      const currentBalCents = openCredits.reduce((acc, c) => acc + (c.balance_cents ?? Math.max(0, toCents(c.original_value) - toCents(c.paid_value))), 0);

      let deltaCents = 0;
      if (req.body.amount !== undefined) {
        deltaCents = toCents(req.body.amount);
      } else if (paid_total !== undefined) {
        deltaCents = toCents(paid_total) - currentPaidCents;
      } else if (payment_status === 'Pago') {
        deltaCents = currentBalCents;
      }

      if (deltaCents <= 0) {
        return res.status(400).json({ error: "Valor de pagamento inválido ou nota já quitada." });
      }
      if (deltaCents > currentBalCents) {
        return res.status(400).json({ error: "Valor informado excede o saldo devedor da nota." });
      }

      const result = financialService.receivePayment({
        customer_id: Number(sale.customer_id),
        amount: fromCents(deltaCents),
        payment_date: paid_date,
        payment_method: payment_method || 'Dinheiro',
        mode: openCredits.length === 1 ? 'NOTA_ESPECIFICA' : 'LOTE',
        credit_id: openCredits.length === 1 ? openCredits[0].id : undefined,
        selected_credit_ids: openCredits.map(c => c.id),
        observation: observation || `Recebimento da venda #${String(sale.id).slice(-6).toUpperCase()}`,
        received_by: req.user?.name || req.user?.username,
        idempotency_key,
        operator_user_id: req.user!.id,
        operator_username: req.user!.username,
        operator_role: req.user!.role
      });

      res.json(result);
    } catch (err: any) {
      if (err instanceof FinancialValidationError) {
        return res.status(err.statusCode).json({ error: err.message, code: err.code });
      }
      console.error(err);
      res.status(500).json({ error: err.message || "Erro ao atualizar pagamento" });
    }
  });

  app.patch("/api/sales/:id/due-date", authenticateToken, (req, res) => {
    const { due_date } = req.body;
    try {
      const normDue = normalizeDateYMD(due_date);
      db.prepare("UPDATE sales SET due_date = ? WHERE id = ?").run(normDue, req.params.id);
      db.prepare("UPDATE credit SET due_date = ?, updated_at = CURRENT_TIMESTAMP WHERE sale_id = ?").run(normDue, req.params.id);
      res.json({ success: true });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Erro ao atualizar vencimento" });
    }
  });

  // Credit / Fiado (unified read + routed payment)
  app.get("/api/credit", authenticateToken, (req, res) => {
    const userRole = (req.user?.role || '').toUpperCase();
    const isAdminOrStaff = ['ADMIN', 'GERENTE', 'VENDEDOR'].includes(userRole);
    const creditItems = db.prepare(`
      SELECT cr.*, c.name as customer_name, c.whatsapp, c.neighborhood
      FROM credit cr
      JOIN customers c ON cr.customer_id = c.id
      WHERE (cr.user_id = ? OR ? = 1)
    `).all(req.user!.id, isAdminOrStaff ? 1 : 0);
    res.json(creditItems.map(calculateCreditUpdate));
  });

  app.patch("/api/credit/:id/pay", authenticateToken, requirePermission('receivables:collect'), (req, res) => {
    try {
      const cr = db.prepare("SELECT * FROM credit WHERE id = ?").get(req.params.id) as any;
      if (!cr) return res.status(404).json({ error: "Título não encontrado." });
      const balCents = cr.balance_cents ?? Math.max(0, toCents(cr.original_value) - toCents(cr.paid_value));
      if (balCents <= 0) return res.status(400).json({ error: "Título já quitado." });

      const result = financialService.receivePayment({
        customer_id: Number(cr.customer_id),
        amount: fromCents(balCents),
        payment_method: req.body?.payment_method || 'Dinheiro',
        mode: 'NOTA_ESPECIFICA',
        credit_id: Number(cr.id),
        observation: req.body?.observation || 'Quitação integral de título',
        received_by: req.user?.name || req.user?.username,
        idempotency_key: req.body?.idempotency_key,
        operator_user_id: req.user!.id,
        operator_username: req.user!.username,
        operator_role: req.user!.role
      });
      res.json(result);
    } catch (err: any) {
      if (err instanceof FinancialValidationError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      res.status(500).json({ error: err.message });
    }
  });

  // Central de Cobrança Legacy Dashboard -> unified source of truth
  app.get("/api/collections/dashboard", authenticateToken, (req, res) => {
    const overview = financialService.getOverviewStats();
    res.json({
      total_receivable: overview.total_receivable,
      total_overdue: overview.total_overdue,
      blocked_customers: overview.blocked_customers_count
    });
  });

  app.get("/api/collections/settings", authenticateToken, (req, res) => {
    let settings = db.prepare("SELECT * FROM collection_settings WHERE tenant_id = 1").get();
    if (!settings) {
      db.prepare("INSERT INTO collection_settings (tenant_id) VALUES (1)").run();
      settings = db.prepare("SELECT * FROM collection_settings WHERE tenant_id = 1").get();
    }
    res.json(settings);
  });

  app.put("/api/collections/settings", authenticateToken, (req, res) => {
    const { reminder_days, first_collection_days, strong_collection_days, block_days, grave_days, admin_days, default_fine, default_interest, auto_unblock } = req.body;
    db.prepare(`
      UPDATE collection_settings 
      SET reminder_days=?, first_collection_days=?, strong_collection_days=?, block_days=?, grave_days=?, admin_days=?, default_fine=?, default_interest=?, auto_unblock=? 
      WHERE tenant_id = 1
    `).run(reminder_days, first_collection_days, strong_collection_days, block_days, grave_days, admin_days, default_fine, default_interest, auto_unblock);
    res.json({ success: true });
  });

  app.get("/api/collections/history/:customer_id", authenticateToken, (req, res) => {
    const history = db.prepare("SELECT * FROM collection_history WHERE user_id = ? AND customer_id = ? ORDER BY created_at DESC").all(req.user!.id, req.params.customer_id);
    res.json(history);
  });

  app.post("/api/collections/history", authenticateToken, (req, res) => {
    const { customer_id, credit_id, action_type, message, channel, status, metadata } = req.body;
    const info = db.prepare(`
      INSERT INTO collection_history (user_id, customer_id, credit_id, action_type, message, channel, status, metadata)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(req.user!.id, customer_id, credit_id, action_type, message, channel, status, JSON.stringify(metadata || {}));
    res.json({ id: parseInt(info.lastInsertRowid.toString()), success: true });
  });

  app.get("/api/label-configs", authenticateToken, (req, res) => {
    try {
      const rows = db.prepare("SELECT * FROM label_configurations ORDER BY id ASC").all();
      res.json(rows);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/label-configs", authenticateToken, (req, res) => {
    try {
      const { id, name, config_json } = req.body;
      if (!id) return res.status(400).json({ error: "ID de configuração de etiqueta obrigatório" });
      const stmt = db.prepare(`
        INSERT INTO label_configurations (id, name, config_json, updated_at)
        VALUES (?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          config_json = excluded.config_json,
          updated_at = CURRENT_TIMESTAMP
      `);
      stmt.run(id, name || id, typeof config_json === 'string' ? config_json : JSON.stringify(config_json));
      res.json({ success: true, id });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/customers/:id/credit-status", authenticateToken, (req, res) => {
    const { credit_status, credit_block_reason, credit_blocked_at, blocked_for_sales, manual_unblocked } = req.body;
    const isBlocked = (credit_status && credit_status.includes('BLOQUEADO')) || blocked_for_sales === 1 || blocked_for_sales === true;
    const finalCreditStatus = isBlocked ? (credit_status || 'BLOQUEADO') : 'DESBLOQUEADO';
    const finalBlockedForSales = isBlocked ? 1 : 0;
    const finalManualUnblocked = isBlocked ? 0 : 1;
    const finalReason = isBlocked ? (credit_block_reason || 'Bloqueio de novas vendas solicitado pelo administrador') : null;
    const finalBlockedAt = isBlocked ? (credit_blocked_at || new Date().toISOString()) : null;
    const currentUserId = req.user?.id || 1;

    try {
      db.prepare(`
        UPDATE customers 
        SET credit_status = ?, credit_block_reason = ?, credit_blocked_at = ?, credit_blocked_by = ?, blocked_for_sales = ?, manual_unblocked = ?
        WHERE id = ?
      `).run(finalCreditStatus, finalReason, finalBlockedAt, currentUserId, finalBlockedForSales, finalManualUnblocked, req.params.id);
    } catch (e: any) {
      db.prepare(`
        UPDATE customers 
        SET credit_status = ?, credit_block_reason = ?, credit_blocked_at = ?, credit_blocked_by = ?
        WHERE id = ?
      `).run(finalCreditStatus, finalReason, finalBlockedAt, currentUserId, req.params.id);
    }
    
    // Log history
    try {
      db.prepare(`
        INSERT INTO collection_history (user_id, customer_id, action_type, message, status)
        VALUES (?, ?, ?, ?, ?)
      `).run(currentUserId, req.params.id, isBlocked ? 'BLOQUEIO_MANUAL' : 'DESBLOQUEIO_MANUAL', finalReason, 'Concluído');
    } catch (e) {}
    
    const updated = db.prepare("SELECT * FROM customers WHERE id = ?").get(req.params.id);
    res.json({ success: true, customer: updated });
  });

  app.put("/api/customers/:id/toggle-block", authenticateToken, (req, res) => {
    const customerId = req.params.id;
    const currentUserId = req.user?.id || 1;
    const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(customerId) as any;
    if (!customer) {
      return res.status(404).json({ error: "Cliente não encontrado" });
    }

    const currentlyBlocked = customer.blocked_for_sales === 1 || customer.credit_status === 'BLOQUEADO' || customer.credit_status === 'BLOQUEADO_MANUAL' || customer.credit_status === 'BLOQUEADO_AUTOMATICAMENTE';
    const nextBlocked = !currentlyBlocked;
    const nextStatus = nextBlocked ? 'BLOQUEADO' : 'DESBLOQUEADO';
    const nextReason = nextBlocked ? (req.body?.reason || 'Bloqueio de novas vendas manual solicitado pelo administrador') : null;
    const nextBlockedAt = nextBlocked ? new Date().toISOString() : null;
    const nextManualUnblocked = nextBlocked ? 0 : 1;

    try {
      db.prepare(`
        UPDATE customers 
        SET credit_status = ?, credit_block_reason = ?, credit_blocked_at = ?, credit_blocked_by = ?, blocked_for_sales = ?, manual_unblocked = ?
        WHERE id = ?
      `).run(nextStatus, nextReason, nextBlockedAt, currentUserId, nextBlocked ? 1 : 0, nextManualUnblocked, customerId);
    } catch (e: any) {
      db.prepare(`
        UPDATE customers 
        SET credit_status = ?, credit_block_reason = ?, credit_blocked_at = ?, credit_blocked_by = ?
        WHERE id = ?
      `).run(nextStatus, nextReason, nextBlockedAt, currentUserId, customerId);
    }

    try {
      db.prepare(`
        INSERT INTO collection_history (user_id, customer_id, action_type, message, status)
        VALUES (?, ?, ?, ?, ?)
      `).run(currentUserId, customerId, nextBlocked ? 'BLOQUEIO_MANUAL' : 'DESBLOQUEIO_MANUAL', nextReason || 'Alteração de status de vendas', 'Concluído');
    } catch (e) {}

    const updated = db.prepare("SELECT * FROM customers WHERE id = ?").get(customerId);
    res.json({ success: true, isBlocked: nextBlocked, customer: updated });
  });

  app.put("/api/credit/:id/promise", authenticateToken, (req, res) => {
    const { promise_date, promise_amount, observation, customer_id } = req.body;
    db.prepare(`
      UPDATE credit SET promise_date = ?, promise_amount = ? WHERE id = ? AND user_id = ?
    `).run(promise_date, promise_amount, req.params.id, req.user!.id);

    db.prepare(`
      INSERT INTO collection_history (user_id, customer_id, credit_id, action_type, message, status)
      VALUES (?, ?, ?, 'PROMESSA_PAGAMENTO', ?, 'Registrado')
    `).run(req.user!.id, customer_id, req.params.id, observation || `Promessa para ${promise_date} de R$ ${promise_amount}`);

    res.json({ success: true });
  });

  app.post("/api/credit/:id/pay-partial", authenticateToken, requirePermission('receivables:collect'), (req, res) => {
    try {
      const { received_value, fine_applied, interest_applied, discount_applied, observation, customer_id, payment_method, idempotency_key } = req.body;
      const cr = db.prepare("SELECT * FROM credit WHERE id = ?").get(req.params.id) as any;
      if (!cr) return res.status(404).json({ error: 'Título não encontrado.' });

      const result = financialService.receivePayment({
        customer_id: Number(customer_id || cr.customer_id),
        amount: Number(received_value),
        payment_method: payment_method || 'Pix',
        mode: 'NOTA_ESPECIFICA',
        credit_id: Number(cr.id),
        additions: (Number(fine_applied) || 0) + (Number(interest_applied) || 0),
        discounts: Number(discount_applied) || 0,
        observation: observation || '',
        received_by: req.user?.name || req.user?.username,
        idempotency_key,
        operator_user_id: req.user!.id,
        operator_username: req.user!.username,
        operator_role: req.user!.role
      });
      res.json(result);
    } catch (err: any) {
      if (err instanceof FinancialValidationError) {
        return res.status(err.statusCode).json({ error: err.message, code: err.code });
      }
      res.status(500).json({ error: err.message });
    }
  });

  // ==========================================
  // CENTRAL INTELIGENTE DE COBRANÇAS V4.0 APIs (FONTE ÚNICA DE VERDADE)
  // ==========================================

  app.get("/api/collections/dashboard-v4", authenticateToken, (req, res) => {
    try {
      const overview = financialService.getOverviewStats();
      const collectionsSent = db.prepare(`
        SELECT COUNT(*) as cnt FROM collection_history WHERE status IN ('ENVIADA', 'Concluído')
      `).get() as any;
      const collectionsSentCount = collectionsSent?.cnt || 0;

      const recoveredResult = db.prepare(`
        SELECT COALESCE(SUM(amount_cents - COALESCE(reversed_amount_cents, 0)), 0) as net_cents
        FROM financial_payments
        WHERE status != 'ESTORNADO'
          AND customer_id IN (
            SELECT DISTINCT customer_id FROM collection_history WHERE status IN ('ENVIADA', 'Concluído')
          )
      `).get() as any;
      const recoveredAmount = fromCents(Number(recoveredResult?.net_cents || 0));
      const totalOverdueAndRecovered = overview.total_overdue + recoveredAmount;
      const recoveryRate = totalOverdueAndRecovered > 0
        ? Math.round((recoveredAmount / totalOverdueAndRecovered) * 100 * 10) / 10
        : 0;

      res.json({
        totalReceivable: overview.total_receivable,
        totalOverdue: overview.total_overdue,
        totalUpcoming: overview.total_upcoming,
        totalMonthReceived: overview.received_month_debts,
        overdueCustomersCount: overview.overdue_customers_count,
        collectionsSentCount,
        recoveredAmount,
        blockedCustomersCount: overview.blocked_customers_count,
        recoveryRate,
        aging: overview.aging
      });
    } catch (err: any) {
      console.error("[Collections Dashboard Error]", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/collections/grouped", authenticateToken, (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const grouped = financialService.getReceivablesGrouped({ sort: 'az', includePaidOnlyCustomers: true });
      res.json(grouped);
    } catch (err: any) {
      console.error("[Collections Grouped Error]", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/credit/batch-payment", authenticateToken, requirePermission('receivables:collect'), (req, res) => {
    const {
      customer_id,
      selected_credit_ids,
      amount_paid,
      discount_applied,
      fine_applied,
      interest_applied,
      payment_method,
      received_by,
      observation,
      payment_date,
      idempotency_key
    } = req.body;

    try {
      const validIds = Array.isArray(selected_credit_ids)
        ? selected_credit_ids.map(Number).filter(id => id > 0)
        : [];

      const result = financialService.receivePayment({
        customer_id: Number(customer_id),
        amount: Number(amount_paid),
        payment_date,
        payment_method: payment_method || 'Pix',
        mode: validIds.length === 1 ? 'NOTA_ESPECIFICA' : validIds.length > 1 ? 'LOTE' : 'SALDO_GERAL',
        credit_id: validIds.length === 1 ? validIds[0] : undefined,
        selected_credit_ids: validIds.length > 1 ? validIds : undefined,
        additions: (Number(fine_applied) || 0) + (Number(interest_applied) || 0),
        discounts: Number(discount_applied) || 0,
        observation: observation || '',
        received_by: received_by || req.user?.name || req.user?.username,
        idempotency_key,
        operator_user_id: req.user!.id,
        operator_username: req.user!.username,
        operator_role: req.user!.role
      });

      res.json({
        ...result,
        settled_notes: result.receipt?.allocations || [],
        amount_paid: result.receipt?.amount_received || Number(amount_paid)
      });
    } catch (err: any) {
      if (err instanceof FinancialValidationError) {
        return res.status(err.statusCode).json({ error: err.message, code: err.code });
      }
      console.error("[Batch Payment Error]", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/credit/negotiate", authenticateToken, (req, res) => {
    const {
      customer_id,
      selected_credit_ids,
      original_total,
      discount_authorized,
      down_payment,
      installments_count,
      first_due_date,
      observation
    } = req.body;

    if (!customer_id || !selected_credit_ids || !Array.isArray(selected_credit_ids) || selected_credit_ids.length === 0) {
      return res.status(400).json({ error: "Selecione ao menos uma nota para negociar." });
    }

    const numInstallments = parseInt(installments_count) || 1;
    const discountVal = parseFloat(discount_authorized) || 0;
    const downPaymentVal = parseFloat(down_payment) || 0;
    const origTotal = parseFloat(original_total) || 0;
    const netTotal = Math.max(0, origTotal - discountVal - downPaymentVal);

    try {
      let agreementId = 0;
      const createdInstallments: any[] = [];

      db.transaction(() => {
        const agreementInfo = db.prepare(`
          INSERT INTO credit_agreements (
            user_id, customer_id, original_total, discount_authorized, down_payment, 
            negotiated_total, installments_count, first_due_date, status, observation
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Ativo', ?)
        `).run(
          req.user!.id, customer_id, origTotal, discountVal, downPaymentVal, 
          netTotal, numInstallments, first_due_date || new Date().toISOString().split('T')[0], observation || ''
        );
        agreementId = parseInt(agreementInfo.lastInsertRowid.toString());

        const updateOrig = db.prepare(`
          UPDATE credit 
          SET status = 'Negociado', payment_status = 'CANCELADO', due_status = 'SEM_SALDO',
              balance_cents = 0, agreement_id = ?, collection_status = 'RENEGOCIADO',
              cancelled_at = CURRENT_TIMESTAMP, cancel_reason = 'Renegociado em acordo'
          WHERE id = ?
        `);
        const origSaleIds = new Set<string>();
        for (const cid of selected_credit_ids) {
          const oldCr = db.prepare("SELECT sale_id FROM credit WHERE id = ?").get(cid) as any;
          if (oldCr?.sale_id) origSaleIds.add(String(oldCr.sale_id));
          updateOrig.run(agreementId, cid);
        }
        // Mark original sales as renegotiated (Pago/Renegociado) so debt is NOT double-counted!
        for (const sId of origSaleIds) {
          db.prepare("UPDATE sales SET payment_status = 'Pago', paid_date = ? WHERE id = ?").run(new Date().toISOString(), sId);
        }

        if (downPaymentVal > 0) {
          const recNum = `ENTRADA-${agreementId}-${Math.floor(1000 + Math.random() * 9000)}`;
          const method = normalizePaymentMethod(req.body.payment_method || 'Pix');
          const cust = db.prepare("SELECT name FROM customers WHERE id = ?").get(customer_id) as any;
          const nowIso = new Date().toISOString();
          const openSession = db.prepare("SELECT id FROM cash_sessions WHERE status = 'Aberto' ORDER BY opened_at DESC LIMIT 1").get() as any;
          const cashInfo = db.prepare(`
            INSERT INTO cash_transactions (user_id, session_id, type, amount, description, created_at, payment_method, category, operator_name)
            VALUES (?, ?, 'Entrada', ?, ?, ?, ?, 'RECEBIMENTO_DIVIDA', ?)
          `).run(req.user!.id, openSession ? openSession.id : null, downPaymentVal, `Entrada de acordo #${agreementId} - ${cust?.name || 'Cliente'} (${method})`, nowIso, method, req.user?.name || req.user?.username);

          db.prepare(`
            INSERT INTO financial_payments (
              receipt_number, user_id, received_by, customer_id, customer_name, payment_date, created_at,
              payment_method, mode, amount_cents, balance_before_cents, balance_after_cents, observation, status, cash_transaction_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'LOTE', ?, ?, ?, ?, 'ATIVO', ?)
          `).run(
            recNum, req.user!.id, req.user?.name || req.user?.username, customer_id, cust?.name || 'Cliente',
            getTodayYMD(), nowIso, method, toCents(downPaymentVal), toCents(origTotal), toCents(netTotal),
            `Entrada do acordo #${agreementId}`, Number(cashInfo.lastInsertRowid)
          );

          db.prepare(`
            INSERT INTO credit_payments (
              user_id, customer_id, amount_paid, payment_method, received_by, receipt_number, observation
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
          `).run(req.user!.id, customer_id, downPaymentVal, method, req.user!.username, recNum, `Entrada do acordo #${agreementId}`);
        }

        if (netTotal > 0) {
          const netCents = toCents(netTotal);
          const baseCents = Math.floor(netCents / numInstallments);
          const remCents = netCents - baseCents * numInstallments;

          let dueDate = new Date();
          if (first_due_date) {
            const parsed = parseDueDateToDate(first_due_date);
            if (parsed) dueDate = parsed;
          }
          const origDay = dueDate.getDate();

          const insertInstallment = db.prepare(`
            INSERT INTO credit (
              user_id, customer_id, original_value, due_date, status, parcel_number, total_parcels, identifier, agreement_id,
              origin_type, issue_date, original_cents, additions_cents, discounts_cents, paid_cents, balance_cents, payment_status, due_status
            ) VALUES (?, ?, ?, ?, 'Pendente', ?, ?, ?, ?, 'ACORDO', ?, ?, 0, 0, 0, ?, 'EM_ABERTO', ?)
          `);

          const todayYMD = getTodayYMD();
          for (let i = 1; i <= numInstallments; i++) {
            const isLast = i === numInstallments;
            const instCents = isLast ? baseCents + remCents : baseCents;
            const installmentVal = fromCents(instCents);
            const ident = `ACORDO-${agreementId}-${String(i).padStart(2, '0')}`;
            const dateStr = `${dueDate.getFullYear()}-${String(dueDate.getMonth() + 1).padStart(2, '0')}-${String(dueDate.getDate()).padStart(2, '0')}`;
            const dueInfo = computeDueStatus(dateStr, instCents, 'EM_ABERTO', todayYMD);

            const instInfo = insertInstallment.run(
              req.user!.id, customer_id, installmentVal, dateStr, i, numInstallments, ident, agreementId,
              todayYMD, instCents, instCents, dueInfo.due_status
            );

            createdInstallments.push({
              id: parseInt(instInfo.lastInsertRowid.toString()),
              identifier: ident,
              value: installmentVal,
              due_date: dateStr,
              parcel_number: i,
              total_parcels: numInstallments
            });

            let nextMonth = dueDate.getMonth() + 1;
            let nextYear = dueDate.getFullYear();
            if (nextMonth > 11) {
              nextMonth = 0;
              nextYear++;
            }
            let nextDate = new Date(nextYear, nextMonth, origDay);
            if (nextDate.getMonth() !== nextMonth) {
              nextDate = new Date(nextYear, nextMonth + 1, 0);
            }
            dueDate = nextDate;
          }
        }

        db.prepare(`
          INSERT INTO collection_history (user_id, customer_id, action_type, message, status, metadata)
          VALUES (?, ?, 'ACORDO_RENEGOCIACAO', ?, 'Concluído', ?)
        `).run(
          req.user!.id, customer_id,
          `Acordo #${agreementId} firmado: R$ ${netTotal.toFixed(2)} em ${numInstallments}x (Entrada R$ ${downPaymentVal.toFixed(2)}, Desconto R$ ${discountVal.toFixed(2)}).`,
          JSON.stringify({ agreementId, origTotal, discountVal, downPaymentVal, netTotal, numInstallments, createdInstallments })
        );
      })();

      res.json({
        success: true,
        agreement_id: agreementId,
        installments: createdInstallments,
        negotiated_total: netTotal
      });
    } catch (err: any) {
      console.error("[Negotiation Error]", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/credit/collection-log", authenticateToken, (req, res) => {
    const { customer_id, credit_ids, action_type, message, channel, status, metadata } = req.body;
    if (!customer_id) return res.status(400).json({ error: "customer_id é obrigatório" });

    try {
      const validStatus = status || 'PREPARADA';
      const cids = Array.isArray(credit_ids) ? credit_ids : (credit_ids ? [credit_ids] : []);

      const info = db.prepare(`
        INSERT INTO collection_history (user_id, customer_id, credit_id, action_type, message, channel, status, metadata)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        req.user!.id, 
        customer_id, 
        cids[0] || null, 
        action_type || 'COBRANCA_WHATSAPP', 
        message || '', 
        channel || 'WhatsApp', 
        validStatus, 
        JSON.stringify(metadata || {})
      );

      if (validStatus === 'ENVIADA' && cids.length > 0) {
        const placeholders = cids.map(() => '?').join(',');
        db.prepare(`
          UPDATE credit 
          SET last_collection_at = CURRENT_TIMESTAMP, collection_status = 'ENVIADA'
          WHERE id IN (${placeholders}) AND user_id = ?
        `).run(...cids, req.user!.id);
      } else if (validStatus === 'ABERTA_WHATSAPP' && cids.length > 0) {
        const placeholders = cids.map(() => '?').join(',');
        db.prepare(`
          UPDATE credit 
          SET collection_status = 'ABERTA_WHATSAPP'
          WHERE id IN (${placeholders}) AND user_id = ?
        `).run(...cids, req.user!.id);
      }

      res.json({ success: true, id: parseInt(info.lastInsertRowid.toString()) });
    } catch (err: any) {
      console.error("[Collection Log Error]", err);
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/collections/settings-v4", authenticateToken, (req, res) => {
    let settings = db.prepare("SELECT * FROM collection_settings WHERE tenant_id = 1").get() as any;
    if (!settings) {
      db.prepare("INSERT INTO collection_settings (tenant_id) VALUES (1)").run();
      settings = db.prepare("SELECT * FROM collection_settings WHERE tenant_id = 1").get() as any;
    }
    res.json(settings);
  });

  app.put("/api/collections/settings-v4", authenticateToken, (req, res) => {
    const { 
      reminder_days, 
      first_collection_days, 
      second_collection_days, 
      strong_collection_days, 
      block_days, 
      admin_days, 
      default_fine, 
      default_interest, 
      pix_key, 
      pix_type, 
      stages_config, 
      whatsapp_templates 
    } = req.body;

    db.prepare(`
      UPDATE collection_settings 
      SET reminder_days=?, first_collection_days=?, second_collection_days=?, strong_collection_days=?, 
          block_days=?, admin_days=?, default_fine=?, default_interest=?, pix_key=?, pix_type=?, 
          stages_config=?, whatsapp_templates=? 
      WHERE tenant_id = 1
    `).run(
      reminder_days ?? 3,
      first_collection_days ?? 3,
      second_collection_days ?? 7,
      strong_collection_days ?? 15,
      block_days ?? 30,
      admin_days ?? 45,
      default_fine ?? 2,
      default_interest ?? 1,
      pix_key || '12.802.931/0001-92',
      pix_type || 'CNPJ',
      typeof stages_config === 'string' ? stages_config : JSON.stringify(stages_config || {}),
      typeof whatsapp_templates === 'string' ? whatsapp_templates : JSON.stringify(whatsapp_templates || {})
    );

    res.json({ success: true });
  });


  // Leads
  app.get("/api/leads", authenticateToken, (req, res) => {
    const data = db.prepare(`SELECT * FROM leads WHERE user_id = ?`).all(req.user!.id);
    res.json(data);
  });
  app.post("/api/leads", authenticateToken, (req, res) => {
    const { name, company, value, priority, phone, status } = req.body;
    const info = db.prepare("INSERT INTO leads (user_id, name, customer_name, company, value, priority, phone, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(req.user!.id, name, name, company, value || 0, priority || 'Média', phone, status || 'Prospecção');
    res.json({ id: parseInt(info.lastInsertRowid.toString()) });
  });
  app.put("/api/leads/:id", authenticateToken, (req, res) => {
    const { name, company, value, priority, phone, status } = req.body;
    db.prepare("UPDATE leads SET name = ?, customer_name = ?, company = ?, value = ?, priority = ?, phone = ?, status = ? WHERE id = ? AND user_id = ?")
      .run(name, name, company, value || 0, priority || 'Média', phone, status || 'Prospecção', req.params.id, req.user!.id);
    res.json({ success: true });
  });
  app.delete("/api/leads/:id", authenticateToken, (req, res) => {
    db.prepare("DELETE FROM leads WHERE id = ? AND user_id = ?").run(req.params.id, req.user!.id);
    res.json({ success: true });
  });

  // ==========================================
  // CRM API ROUTES
  // ==========================================

  // Clientes CRM (Syncs with customers and motorcycles)
  app.get("/api/clientes", authenticateToken, (req, res) => {
    try {
      const data = db.prepare(`SELECT * FROM clientes WHERE user_id = ? ORDER BY nome ASC`).all(req.user!.id);
      res.json(data);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/clientes", authenticateToken, (req, res) => {
    const { nome, telefone, cpf_cnpj, cidade, endereco, modelo_moto, ano_moto, placa_moto, observacoes, status } = req.body;
    const userId = req.user!.id;
    try {
      const run = db.transaction(() => {
        // 1. Write to customers
        const custInfo = db.prepare("INSERT INTO customers (user_id, name, whatsapp, address, city, cpf) VALUES (?, ?, ?, ?, ?, ?)")
          .run(userId, nome, telefone, endereco, cidade, cpf_cnpj);
        const customerId = custInfo.lastInsertRowid;

        // 2. Write to motorcycles
        if (modelo_moto || placa_moto) {
          db.prepare("INSERT INTO motorcycles (user_id, customer_id, model, plate) VALUES (?, ?, ?, ?)")
            .run(userId, customerId, modelo_moto || 'N/A', placa_moto || 'N/A');
        }

        // 3. Write to clientes
        db.prepare(`
          INSERT INTO clientes (id, user_id, nome, telefone, cpf_cnpj, cidade, endereco, modelo_moto, ano_moto, placa_moto, observacoes, status)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(customerId, userId, nome, telefone, cpf_cnpj, cidade, endereco, modelo_moto, ano_moto, placa_moto, observacoes, status || 'Novo');

        return customerId;
      });

      const id = run();
      res.json({ id, nome, telefone, status: status || 'Novo' });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.put("/api/clientes/:id", authenticateToken, (req, res) => {
    const { nome, telefone, cpf_cnpj, cidade, endereco, modelo_moto, ano_moto, placa_moto, observacoes, status } = req.body;
    const userId = req.user!.id;
    const clienteId = req.params.id;
    try {
      const run = db.transaction(() => {
        db.prepare("UPDATE customers SET name = ?, whatsapp = ?, address = ?, city = ?, cpf = ? WHERE id = ? AND user_id = ?")
          .run(nome, telefone, endereco, cidade, cpf_cnpj, clienteId, userId);

        const existingMoto = db.prepare("SELECT id FROM motorcycles WHERE customer_id = ?").get(clienteId);
        if (existingMoto) {
          db.prepare("UPDATE motorcycles SET model = ?, plate = ? WHERE customer_id = ?")
            .run(modelo_moto || 'N/A', placa_moto || 'N/A', clienteId);
        } else if (modelo_moto || placa_moto) {
          db.prepare("INSERT INTO motorcycles (user_id, customer_id, model, plate) VALUES (?, ?, ?, ?)")
            .run(userId, clienteId, modelo_moto || 'N/A', placa_moto || 'N/A');
        }

        db.prepare(`
          UPDATE clientes 
          SET nome = ?, telefone = ?, cpf_cnpj = ?, cidade = ?, endereco = ?, modelo_moto = ?, ano_moto = ?, placa_moto = ?, observacoes = ?, status = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND user_id = ?
        `).run(nome, telefone, cpf_cnpj, cidade, endereco, modelo_moto, ano_moto, placa_moto, observacoes, status, clienteId, userId);
      });

      run();
      res.json({ success: true });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.delete("/api/clientes/:id", authenticateToken, (req, res) => {
    const userId = req.user!.id;
    const clienteId = req.params.id;
    try {
      const run = db.transaction(() => {
        db.prepare("DELETE FROM customers WHERE id = ? AND user_id = ?").run(clienteId, userId);
        db.prepare("DELETE FROM motorcycles WHERE customer_id = ?").run(clienteId);
        db.prepare("DELETE FROM clientes WHERE id = ? AND user_id = ?").run(clienteId, userId);
        db.prepare("DELETE FROM atendimentos WHERE cliente_id = ?").run(clienteId);
      });
      run();
      res.json({ success: true });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Atendimentos e Conversas
  app.get("/api/atendimentos", authenticateToken, (req, res) => {
    try {
      const data = db.prepare(`
        SELECT a.*, c.nome as cliente_nome, c.telefone as cliente_telefone, c.modelo_moto as cliente_moto, c.status as cliente_status
        FROM atendimentos a
        JOIN clientes c ON a.cliente_id = c.id
        WHERE a.user_id = ?
        ORDER BY a.last_contact DESC
      `).all(req.user!.id);
      res.json(data);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/atendimentos", authenticateToken, (req, res) => {
    const { cliente_id, status, atendente_name, observacoes } = req.body;
    const userId = req.user!.id;
    try {
      // Check if open chat already exists
      const existing = db.prepare("SELECT id FROM atendimentos WHERE cliente_id = ? AND user_id = ? AND status != 'Finalizado'").get(cliente_id) as any;
      if (existing) {
        return res.json({ id: existing.id, is_existing: true });
      }

      const info = db.prepare("INSERT INTO atendimentos (user_id, cliente_id, status, atendente_name, observacoes) VALUES (?, ?, ?, ?, ?)")
        .run(userId, cliente_id, status || 'Novo', atendente_name, observacoes);
      res.json({ id: info.lastInsertRowid });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Update last contact timestamp / status
  app.put("/api/atendimentos/:id", authenticateToken, (req, res) => {
    const { status, atendente_name, observacoes } = req.body;
    const userId = req.user!.id;
    try {
      db.prepare("UPDATE atendimentos SET status = ?, atendente_name = ?, observacoes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?")
        .run(status, atendente_name, observacoes, req.params.id, userId);
      res.json({ success: true });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.get("/api/conversas/:atendimentoId", authenticateToken, (req, res) => {
    try {
      const data = db.prepare("SELECT * FROM conversas WHERE atendimento_id = ? AND user_id = ? ORDER BY created_at ASC").all(req.params.atendimentoId, req.user!.id);
      res.json(data);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/conversas", authenticateToken, (req, res) => {
    const { atendimento_id, sender, message } = req.body;
    const userId = req.user!.id;
    try {
      const run = db.transaction(() => {
        const info = db.prepare("INSERT INTO conversas (user_id, atendimento_id, sender, message) VALUES (?, ?, ?, ?)")
          .run(userId, atendimento_id, sender, message);
        
        // Update last contact timestamp in atendimento
        db.prepare("UPDATE atendimentos SET last_contact = CURRENT_TIMESTAMP, status = ? WHERE id = ?")
          .run(sender === 'atendente' ? 'Aguardando cliente' : 'Em atendimento', atendimento_id);
        
        return info.lastInsertRowid;
      });

      const id = run();
      res.json({ id });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Orçamentos
  app.get("/api/orcamentos", authenticateToken, (req, res) => {
    try {
      const quotes = db.prepare("SELECT * FROM orcamentos WHERE user_id = ? ORDER BY created_at DESC").all(req.user!.id) as any[];
      const fullQuotes = quotes.map(q => {
        const rawItems = db.prepare("SELECT * FROM orcamento_itens WHERE orcamento_id = ?").all(q.id);
        const items = normalizeQuoteItems(rawItems);
        return {
          ...q,
          customer_name: q.customer_name || '',
          whatsapp: q.whatsapp || '',
          motorcycle_details: q.motorcycle_details || '',
          labor_value: Number(q.labor_value) || 0,
          discount: Number(q.discount) || 0,
          total_value: Number(q.total_value) || 0,
          items
        };
      });
      res.json(fullQuotes);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/orcamentos", authenticateToken, (req, res) => {
    const { cliente_id, customer_name, whatsapp, motorcycle_details, motorcycle_year, service_description, labor_value, discount, total_value, payment_method, observacoes, status, items } = req.body;
    const userId = req.user!.id;
    try {
      const normalizedItems = normalizeQuoteItems(items);
      const quoteItemsWithLabor = [
        ...normalizedItems,
        ...(Number(labor_value) > 0
          ? [{
              description: service_description || 'MÃO DE OBRA',
              quantity: 1,
              price: Number(labor_value),
              unit_value: Number(labor_value),
              total: Number(labor_value),
              total_value: Number(labor_value),
              type: 'Serviço'
            }]
          : [])
      ];
      const run = db.transaction(() => {
        // 1. Insert into quotes (old compatibility)
        const quoteInfo = db.prepare(`
          INSERT INTO quotes (user_id, customer_id, customer_name, motorcycle_details, total_value, observations, status, items)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(userId, cliente_id, customer_name, motorcycle_details, Number(total_value) || 0, observacoes || service_description || '', status || 'Pendente', JSON.stringify(quoteItemsWithLabor));
        const quoteId = quoteInfo.lastInsertRowid;

        // 2. Insert into orcamentos (new CRM table)
        db.prepare(`
          INSERT INTO orcamentos (id, user_id, cliente_id, customer_name, whatsapp, motorcycle_details, motorcycle_year, service_description, labor_value, discount, total_value, payment_method, observacoes, status)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(quoteId, userId, cliente_id, customer_name || '', whatsapp || '', motorcycle_details || '', motorcycle_year || '', service_description || '', Number(labor_value) || 0, Number(discount) || 0, Number(total_value) || 0, payment_method || 'Pix', observacoes || '', status || 'Pendente');

        // 3. Insert items
        const insertItem = db.prepare(`
          INSERT INTO orcamento_itens (orcamento_id, description, quantity, unit_value, total_value)
          VALUES (?, ?, ?, ?, ?)
        `);
        for (const item of normalizedItems) {
          insertItem.run(quoteId, item.description, item.quantity, item.price, item.total);
        }
        return quoteId;
      });

      const id = run();
      res.json({ id });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.put("/api/orcamentos/:id", authenticateToken, (req, res) => {
    const { cliente_id, customer_name, whatsapp, motorcycle_details, motorcycle_year, service_description, labor_value, discount, total_value, payment_method, observacoes, status, items } = req.body;
    const userId = req.user!.id;
    const quoteId = req.params.id;
    try {
      const normalizedItems = normalizeQuoteItems(items);
      const quoteItemsWithLabor = [
        ...normalizedItems,
        ...(Number(labor_value) > 0
          ? [{
              description: service_description || 'MÃO DE OBRA',
              quantity: 1,
              price: Number(labor_value),
              unit_value: Number(labor_value),
              total: Number(labor_value),
              total_value: Number(labor_value),
              type: 'Serviço'
            }]
          : [])
      ];
      const run = db.transaction(() => {
        // 1. Update quotes
        db.prepare(`
          UPDATE quotes 
          SET customer_id = ?, customer_name = ?, motorcycle_details = ?, total_value = ?, observations = ?, status = ?, items = ?
          WHERE id = ? AND user_id = ?
        `).run(cliente_id, customer_name, motorcycle_details, Number(total_value) || 0, observacoes || service_description || '', status || 'Pendente', JSON.stringify(quoteItemsWithLabor), quoteId, userId);

        // 2. Update orcamentos
        db.prepare(`
          UPDATE orcamentos 
          SET cliente_id = ?, customer_name = ?, whatsapp = ?, motorcycle_details = ?, motorcycle_year = ?, service_description = ?, labor_value = ?, discount = ?, total_value = ?, payment_method = ?, observacoes = ?, status = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND user_id = ?
        `).run(cliente_id, customer_name || '', whatsapp || '', motorcycle_details || '', motorcycle_year || '', service_description || '', Number(labor_value) || 0, Number(discount) || 0, Number(total_value) || 0, payment_method || 'Pix', observacoes || '', status || 'Pendente', quoteId, userId);

        // 3. Re-create items
        db.prepare("DELETE FROM orcamento_itens WHERE orcamento_id = ?").run(quoteId);
        const insertItem = db.prepare(`
          INSERT INTO orcamento_itens (orcamento_id, description, quantity, unit_value, total_value)
          VALUES (?, ?, ?, ?, ?)
        `);
        for (const item of normalizedItems) {
          insertItem.run(quoteId, item.description, item.quantity, item.price, item.total);
        }
      });

      run();
      res.json({ success: true });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.delete("/api/orcamentos/:id", authenticateToken, (req, res) => {
    const userId = req.user!.id;
    const quoteId = req.params.id;
    try {
      const run = db.transaction(() => {
        db.prepare("DELETE FROM quotes WHERE id = ? AND user_id = ?").run(quoteId, userId);
        db.prepare("DELETE FROM orcamentos WHERE id = ? AND user_id = ?").run(quoteId, userId);
        db.prepare("DELETE FROM orcamento_itens WHERE orcamento_id = ?").run(quoteId);
      });
      run();
      res.json({ success: true });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Serviços da Oficina (Syncs with sales and sale_items)
  app.get("/api/servicos_oficina", authenticateToken, (req, res) => {
    try {
      const data = db.prepare("SELECT * FROM servicos_oficina WHERE user_id = ? ORDER BY entry_date DESC").all(req.user!.id) as any[];
      const fullServices = data.map(sv => {
        const items = db.prepare("SELECT * FROM servico_pecas WHERE servico_id = ?").all(sv.id);
        return { ...sv, items };
      });
      res.json(fullServices);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/servicos_oficina", authenticateToken, (req, res) => {
    const { cliente_id, customer_name, whatsapp, motorcycle_details, motorcycle_year, motorcycle_plate, service_requested, mechanic_id, mechanic_name, status, entry_date, delivery_forecast, labor_value, parts_value, total_value, observacoes, items } = req.body;
    const userId = req.user!.id;
    try {
      const run = db.transaction(() => {
        // 1. Generate unique OS ID for sales table
        const osId = `OS-${Date.now()}`;

        // 2. Insert into sales table (sanitizing optional fields for better-sqlite3)
        const safeEntryDate = entry_date || new Date().toISOString();
        const safeClienteId = cliente_id ? Number(cliente_id) : null;
        const safeMechId = mechanic_id ? Number(mechanic_id) : null;
        const safeTotalVal = Number(total_value) || 0;
        const safeLaborVal = Number(labor_value) || 0;
        const safePartsVal = Number(parts_value) || 0;
        db.prepare(`
          INSERT INTO sales (id, user_id, customer_id, customer_name, labor_value, mechanic_id, mechanic_name, total, payment_method, payment_status, type, date, moto_details, service_description, status, whatsapp, motorcycle_km, charge_type)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(osId, userId, safeClienteId, customer_name || 'Cliente O.S.', safeLaborVal, safeMechId, mechanic_name || null, safeTotalVal, 'Fiado', 'Pendente', 'Oficina', safeEntryDate, `${motorcycle_details || ''} (${motorcycle_year || ''}) - Placa: ${motorcycle_plate || ''}`, service_requested || '', 'Aberto', whatsapp || '', 0, 'credito_30_dias');

        // 3. Insert sale_items and update stock
        const insertSaleItem = db.prepare("INSERT INTO sale_items (sale_id, product_id, description, quantity, price, type) VALUES (?, ?, ?, ?, ?, ?)");
        const updateStock = db.prepare("UPDATE products SET stock = stock - ? WHERE id = ?");
        if (Array.isArray(items)) {
          for (const item of items) {
            insertSaleItem.run(osId, item.product_id || null, item.description || '', Number(item.quantity) || 1, Number(item.price || item.unit_value) || 0, 'Peça');
            if (item.product_id) {
              updateStock.run(Number(item.quantity) || 1, item.product_id);
            }
          }
        }

        // 4. Ensure customer exists in CRM `clientes` table (avoids FK constraint failure when customer only exists in `customers`)
        if (safeClienteId) {
          const existsInClientes = db.prepare("SELECT id FROM clientes WHERE id = ?").get(safeClienteId);
          if (!existsInClientes) {
            const custRow = db.prepare("SELECT id, user_id, name, whatsapp, cpf, city, address FROM customers WHERE id = ?").get(safeClienteId) as any;
            if (custRow) {
              db.prepare(`
                INSERT OR IGNORE INTO clientes (id, user_id, nome, telefone, cpf_cnpj, cidade, endereco, status)
                VALUES (?, ?, ?, ?, ?, ?, ?, 'Ativo')
              `).run(custRow.id, custRow.user_id || userId, custRow.name || customer_name || 'Cliente', custRow.whatsapp || whatsapp || '', custRow.cpf || null, custRow.city || null, custRow.address || null);
            }
          }
        }

        // Insert into servicos_oficina (CRM table) WITH linked sale_id (prevents Sale+OS double debt!)
        const svInfo = db.prepare(`
          INSERT INTO servicos_oficina (user_id, cliente_id, customer_name, whatsapp, motorcycle_details, motorcycle_year, motorcycle_plate, service_requested, mechanic_id, mechanic_name, status, entry_date, delivery_forecast, labor_value, parts_value, total_value, observacoes, sale_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(userId, safeClienteId, customer_name || 'Cliente O.S.', whatsapp || '', motorcycle_details || null, motorcycle_year || null, motorcycle_plate || null, service_requested || '', safeMechId, mechanic_name || null, status || 'Aguardando avaliação', safeEntryDate, delivery_forecast || null, safeLaborVal, safePartsVal, safeTotalVal, observacoes || null, osId);
        const servicoId = Number(svInfo.lastInsertRowid);

        // 4.5 Sync unified receivable (single credit linked to both sale_id and os_id)
        if (safeClienteId && safeTotalVal > 0) {
          financialService.syncCreditOnSaleWrite({
            saleId: osId,
            userId,
            customerId: safeClienteId,
            total: safeTotalVal,
            paidTotal: 0,
            paymentMethod: 'Fiado',
            paymentStatus: 'Pendente',
            chargeType: 'credito_30_dias',
            dueDate: delivery_forecast || null,
            issueDate: safeEntryDate,
            saleType: 'Oficina',
            osId: servicoId
          });
        }

        // 5. Insert into servico_pecas + baixa de estoque (mesma regra do PDV: variação ou produto simples)
        const insertPeca = db.prepare(`
          INSERT INTO servico_pecas (servico_id, product_id, variant_id, description, quantity, price)
          VALUES (?, ?, ?, ?, ?, ?)
        `);
        const updateProdStockSub = db.prepare("UPDATE products SET stock = stock - ? WHERE id = ?");
        const updateVarStockSub = db.prepare("UPDATE product_variants SET stock = stock - ? WHERE id = ?");
        if (Array.isArray(items)) {
          for (const item of items) {
            const safeQty = Number(item.quantity) || 0;
            const safeProdId = item.product_id ? Number(item.product_id) : null;
            const safeVarId = item.variant_id ? Number(item.variant_id) : null;
            insertPeca.run(servicoId, safeProdId, safeVarId, item.description, safeQty, item.price || item.unit_value);
            if (safeProdId && safeQty > 0) {
              if (safeVarId) {
                updateVarStockSub.run(safeQty, safeVarId);
              } else {
                updateProdStockSub.run(safeQty, safeProdId);
              }
            }
          }
        }
        return servicoId;
      });

      const id = run();
      res.json({ id });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.put("/api/servicos_oficina/:id", authenticateToken, (req, res) => {
    const { cliente_id, customer_name, whatsapp, motorcycle_details, motorcycle_year, motorcycle_plate, service_requested, mechanic_id, mechanic_name, status, entry_date, delivery_forecast, labor_value, parts_value, total_value, observacoes, items } = req.body;
    const userId = req.user!.id;
    const servicoId = req.params.id;
    try {
      const run = db.transaction(() => {
        // Update servicos_oficina
        db.prepare(`
          UPDATE servicos_oficina 
          SET cliente_id = ?, customer_name = ?, whatsapp = ?, motorcycle_details = ?, motorcycle_year = ?, motorcycle_plate = ?, service_requested = ?, mechanic_id = ?, mechanic_name = ?, status = ?, entry_date = ?, delivery_forecast = ?, labor_value = ?, parts_value = ?, total_value = ?, observacoes = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND user_id = ?
        `).run(cliente_id, customer_name, whatsapp, motorcycle_details, motorcycle_year, motorcycle_plate, service_requested, mechanic_id, mechanic_name, status, entry_date, delivery_forecast, labor_value || 0, parts_value || 0, total_value, observacoes, servicoId, userId);

        // Reverter estoque dos itens antigos antes de regravar
        const oldPecas = db.prepare("SELECT * FROM servico_pecas WHERE servico_id = ?").all(servicoId) as any[];
        const updateProdStockAdd = db.prepare("UPDATE products SET stock = stock + ? WHERE id = ?");
        const updateVarStockAdd = db.prepare("UPDATE product_variants SET stock = stock + ? WHERE id = ?");
        for (const op of oldPecas) {
          const oldQty = Number(op.quantity) || 0;
          if (op.product_id && oldQty > 0) {
            if (op.variant_id) updateVarStockAdd.run(oldQty, op.variant_id);
            else updateProdStockAdd.run(oldQty, op.product_id);
          }
        }

        // Re-create parts + baixa dos novos itens
        db.prepare("DELETE FROM servico_pecas WHERE servico_id = ?").run(servicoId);
        const insertPeca = db.prepare(`
          INSERT INTO servico_pecas (servico_id, product_id, variant_id, description, quantity, price)
          VALUES (?, ?, ?, ?, ?, ?)
        `);
        const updateProdStockSub = db.prepare("UPDATE products SET stock = stock - ? WHERE id = ?");
        const updateVarStockSub = db.prepare("UPDATE product_variants SET stock = stock - ? WHERE id = ?");
        if (Array.isArray(items)) {
          for (const item of items) {
            const safeQty = Number(item.quantity) || 0;
            const safeProdId = item.product_id ? Number(item.product_id) : null;
            const safeVarId = item.variant_id ? Number(item.variant_id) : null;
            insertPeca.run(servicoId, safeProdId, safeVarId, item.description, safeQty, item.price || item.unit_value);
            if (safeProdId && safeQty > 0) {
              if (safeVarId) updateVarStockSub.run(safeQty, safeVarId);
              else updateProdStockSub.run(safeQty, safeProdId);
            }
          }
        }
      });

      run();
      res.json({ success: true });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Cancelamento Idempotente, Atômico e Auditado de Ordens de Serviço (Soft-delete com estorno de estoque)
  const handleCancelServicoOficina = (req: Request, res: Response) => {
    const servicoId = req.params.id;
    const reason = (req.body && req.body.reason) || req.query.reason || 'Cancelamento de Ordem de Serviço';
    const correlationId = (req as any).correlationId;

    const servico = db.prepare("SELECT * FROM servicos_oficina WHERE id = ?").get(servicoId) as any;
    if (!servico) {
      return res.status(404).json({ error: "Ordem de serviço não encontrada", correlation_id: correlationId });
    }

    if (servico.status === 'Cancelado' || servico.cancelled_at) {
      return res.json({ 
        success: true, 
        message: "OS já cancelada anteriormente.", 
        alreadyCancelled: true,
        cancelled_at: servico.cancelled_at,
        correlation_id: correlationId 
      });
    }

    try {
      const cancelTx = db.transaction(() => {
        // 1. Reverter peças de volta ao estoque (variação se variant_id, senão produto principal)
        const pecas = db.prepare("SELECT * FROM servico_pecas WHERE servico_id = ?").all(servicoId) as any[];
        const updateStock = db.prepare("UPDATE products SET stock = stock + ? WHERE id = ?");
        const updateVarStock = db.prepare("UPDATE product_variants SET stock = stock + ? WHERE id = ?");
        for (const p of pecas) {
          if (p.product_id) {
            const qty = Number(p.quantity) || 0;
            if (p.variant_id) {
              updateVarStock.run(qty, p.variant_id);
            } else {
              updateStock.run(qty, p.product_id);
            }
          }
        }

        // 2. Cancelar créditos vinculados a esta OS
        db.prepare("UPDATE credit SET status = 'Cancelado' WHERE os_id = ?").run(servicoId);
        // 2.1 Cancelar transações InfinitePay vinculadas a esta OS (por os_id e sale_id, preservando auditoria)
        const osCancelActor = req.user?.name || req.user?.username || 'Operador';
        feesService.cancelCardTransactionsByOsId(servicoId, osCancelActor, String(reason));
        if (servico.sale_id) {
          feesService.cancelCardTransactionsBySaleId(servico.sale_id, osCancelActor, String(reason));
        }

        // 3. Soft-delete da OS
        const nowIso = new Date().toISOString();
        db.prepare(`
          UPDATE servicos_oficina 
          SET status = 'Cancelado', 
              cancelled_at = ?, 
              cancelled_by = ?, 
              cancel_reason = ? 
          WHERE id = ?
        `).run(nowIso, req.user!.id, String(reason), servicoId);

        // 4. Auditoria atômica
        logAudit({
          correlation_id: correlationId,
          user_id: req.user!.id,
          username: req.user!.username,
          role: req.user!.role,
          action: 'OS_CANCEL',
          module: 'Oficina/OS',
          record_id: servicoId,
          before_state: {
            customer_name: servico.customer_name,
            status: servico.status,
            total_value: servico.total_value
          },
          after_state: {
            status: 'Cancelado',
            cancelled_at: nowIso,
            cancelled_by: req.user!.id,
            cancel_reason: reason,
            parts_returned: pecas.length
          },
          reason: String(reason),
          ip_address: req.ip,
          user_agent: req.get('user-agent')
        });
      });

      cancelTx();

      return res.json({
        success: true,
        message: "Ordem de serviço cancelada com sucesso e peças estornadas ao estoque.",
        correlation_id: correlationId
      });
    } catch (err: any) {
      console.error("[CANCEL OS ERROR]", err);
      return res.status(500).json({ error: "Erro ao cancelar OS: " + (err.message || err), correlation_id: correlationId });
    }
  };

  app.post("/api/servicos_oficina/:id/cancel", authenticateToken, requirePermission('os:cancel'), handleCancelServicoOficina);
  app.delete("/api/servicos_oficina/:id", authenticateToken, requirePermission('os:cancel'), handleCancelServicoOficina);

  // Mensagens Prontas
  app.get("/api/mensagens_prontas", authenticateToken, (req, res) => {
    try {
      const data = db.prepare("SELECT * FROM mensagens_prontas WHERE user_id = ? ORDER BY category ASC, title ASC").all(req.user!.id);
      res.json(data);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/mensagens_prontas", authenticateToken, (req, res) => {
    const { category, title, content } = req.body;
    const userId = req.user!.id;
    try {
      const info = db.prepare("INSERT INTO mensagens_prontas (user_id, category, title, content) VALUES (?, ?, ?, ?)")
        .run(userId, category, title, content);
      res.json({ id: info.lastInsertRowid, category, title, content });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.put("/api/mensagens_prontas/:id", authenticateToken, (req, res) => {
    const { category, title, content } = req.body;
    const userId = req.user!.id;
    try {
      db.prepare("UPDATE mensagens_prontas SET category = ?, title = ?, content = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?")
        .run(category, title, content, req.params.id, userId);
      res.json({ success: true });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.delete("/api/mensagens_prontas/:id", authenticateToken, (req, res) => {
    const userId = req.user!.id;
    try {
      db.prepare("DELETE FROM mensagens_prontas WHERE id = ? AND user_id = ?").run(req.params.id, userId);
      res.json({ success: true });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Tags e Cliente_Tags
  app.get("/api/tags", authenticateToken, (req, res) => {
    try {
      const data = db.prepare("SELECT * FROM tags WHERE user_id = ? ORDER BY name ASC").all(req.user!.id);
      res.json(data);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/tags", authenticateToken, (req, res) => {
    const { name, color } = req.body;
    const userId = req.user!.id;
    try {
      const info = db.prepare("INSERT INTO tags (user_id, name, color) VALUES (?, ?, ?)")
        .run(userId, name, color || 'bg-slate-100 text-slate-800');
      res.json({ id: info.lastInsertRowid, name, color });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.delete("/api/tags/:id", authenticateToken, (req, res) => {
    const userId = req.user!.id;
    try {
      db.prepare("DELETE FROM tags WHERE id = ? AND user_id = ?").run(req.params.id, userId);
      res.json({ success: true });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.get("/api/cliente_tags", authenticateToken, (req, res) => {
    try {
      const data = db.prepare(`
        SELECT ct.*, t.name as tag_name, t.color as tag_color 
        FROM cliente_tags ct
        JOIN tags t ON ct.tag_id = t.id
        WHERE t.user_id = ?
      `).all(req.user!.id);
      res.json(data);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/cliente_tags", authenticateToken, (req, res) => {
    const { cliente_id, tag_id } = req.body;
    try {
      const existing = db.prepare("SELECT id FROM cliente_tags WHERE cliente_id = ? AND tag_id = ?").get(cliente_id, tag_id);
      if (existing) return res.json({ success: true });

      const info = db.prepare("INSERT INTO cliente_tags (cliente_id, tag_id) VALUES (?, ?)").run(cliente_id, tag_id);
      res.json({ id: info.lastInsertRowid });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.delete("/api/cliente_tags/:cliente_id/:tag_id", authenticateToken, (req, res) => {
    try {
      db.prepare("DELETE FROM cliente_tags WHERE cliente_id = ? AND tag_id = ?").run(req.params.cliente_id, req.params.tag_id);
      res.json({ success: true });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Followups automáticos
  app.get("/api/followups/reminders", authenticateToken, (req, res) => {
    const userId = req.user!.id;
    try {
      const reminders: any[] = [];

      // 1. Cliente sem resposta há 1 dia (Atendimento aberto, última mensagem do cliente > 24h atrás)
      const semResposta = db.prepare(`
        SELECT a.*, c.nome, c.telefone, c.modelo_moto
        FROM atendimentos a
        JOIN clientes c ON a.cliente_id = c.id
        WHERE a.user_id = ? AND a.status != 'Finalizado' AND datetime(a.last_contact) < datetime('now', '-1 day')
      `).all(userId) as any[];
      semResposta.forEach(item => {
        reminders.push({
          type: 'sem_resposta_1d',
          title: 'Cliente sem resposta há mais de 1 dia',
          description: `${item.nome} (${item.cliente_moto || item.modelo_moto || 'Moto'}) aguarda retorno.`,
          whatsapp: item.telefone,
          name: item.nome,
          detail: item
        });
      });

      // 2. Orçamento enviado há 2 dias sem retorno
      const orcamentosPendentes = db.prepare(`
        SELECT o.*
        FROM orcamentos o
        WHERE o.user_id = ? AND o.status = 'Enviado' AND datetime(o.created_at) < datetime('now', '-2 days')
      `).all(userId) as any[];
      orcamentosPendentes.forEach(item => {
        reminders.push({
          type: 'orcamento_no_return_2d',
          title: 'Orçamento pendente de retorno (2 dias)',
          description: `Orçamento de R$ ${item.total_value.toFixed(2)} para ${item.customer_name}.`,
          whatsapp: item.whatsapp,
          name: item.customer_name,
          detail: item
        });
      });

      // 3. Cliente que comprou óleo há mais de 30 dias (baseado nas vendas da Kombat)
      const oleoClientes = db.prepare(`
        SELECT s.customer_name, s.whatsapp, MAX(s.date) as last_oil_date
        FROM sales s
        JOIN sale_items si ON s.id = si.sale_id
        WHERE s.user_id = ? AND (si.description LIKE '%óleo%' OR si.description LIKE '%oleo%') AND s.whatsapp IS NOT NULL
        GROUP BY s.customer_name, s.whatsapp
        HAVING datetime(last_oil_date) < datetime('now', '-30 days')
      `).all(userId) as any[];
      oleoClientes.forEach(item => {
        reminders.push({
          type: 'oleo_30d',
          title: 'Troca de Óleo - Mais de 30 dias',
          description: `${item.customer_name} comprou óleo pela última vez em ${new Date(item.last_oil_date).toLocaleDateString('pt-BR')}.`,
          whatsapp: item.whatsapp,
          name: item.customer_name,
          detail: item
        });
      });

      // 4. Cliente que fez serviço há mais de 7 dias (agradecimento / pós-venda)
      const servicoRecente = db.prepare(`
        SELECT sv.*
        FROM servicos_oficina sv
        WHERE sv.user_id = ? AND sv.status IN ('Finalizado', 'Entregue') AND datetime(sv.updated_at) < datetime('now', '-7 days')
      `).all(userId) as any[];
      servicoRecente.forEach(item => {
        reminders.push({
          type: 'servico_7d',
          title: 'Acompanhamento Pós-Serviço (7 dias)',
          description: `Revisão de ${item.service_requested} realizada para ${item.customer_name}. Enviar pós-venda.`,
          whatsapp: item.whatsapp,
          name: item.customer_name,
          detail: item
        });
      });

      // 5. Cliente que pediu peça e não comprou (leads de interesse em peças parados)
      const pecaNaoComprada = db.prepare(`
        SELECT l.*
        FROM leads l
        WHERE l.user_id = ? AND (l.interest LIKE '%peça%' OR l.interest LIKE '%peca%') AND l.status IN ('Novo', 'Em atendimento', 'Aguardando cliente', 'Negociação') AND datetime(l.created_at) < datetime('now', '-5 days')
      `).all(userId) as any[];
      pecaNaoComprada.forEach(item => {
        reminders.push({
          type: 'peca_nao_comprada',
          title: 'Peça pedida sem compra finalizada',
          description: `${item.name} procurou peças há mais de 5 dias. Checar se ainda precisa da peça.`,
          whatsapp: item.phone,
          name: item.name,
          detail: item
        });
      });

      res.json(reminders);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ==========================================
  // GESTÃO DE USUÁRIOS, COLABORADORES E PERMISSÕES (RBAC)
  // ==========================================

  // Listagem de colaboradores (Exclusivo para ADMIN)
  app.get("/api/usuarios", authenticateToken, (req, res) => {
    try {
      const currentRole = normalizeRole(req.user!.role);
      if (currentRole !== 'ADMIN') {
        return res.status(403).json({ 
          error: "ACESSO RESTRITO: Apenas usuários com perfil de Administrador têm permissão para acessar a gestão de colaboradores." 
        });
      }

      const rawUsers = db.prepare(`
        SELECT id, name, username, email, phone, role, active, custom_permissions, 
               session_version, last_login_at, created_at, created_by
        FROM users
        ORDER BY 
          CASE WHEN UPPER(role) = 'ADMIN' THEN 0 ELSE 1 END,
          active DESC,
          username ASC
      `).all() as any[];

      const allUsers = rawUsers.map(u => {
        let perms = null;
        try {
          if (u.custom_permissions) {
            perms = typeof u.custom_permissions === 'string' ? JSON.parse(u.custom_permissions) : u.custom_permissions;
          }
        } catch (e) {}

        return {
          id: u.id,
          name: u.name || u.username,
          username: u.username,
          email: u.email || '',
          phone: u.phone || '',
          role: normalizeRole(u.role),
          active: u.active === 1 || u.active === true || u.active === '1',
          custom_permissions: perms,
          last_login_at: u.last_login_at,
          created_at: u.created_at
        };
      });

      res.json(allUsers);
    } catch (e: any) {
      console.error("[USUARIOS GET ERROR]", e);
      res.status(500).json({ error: "Erro ao consultar colaboradores: " + e.message });
    }
  });

  // Cadastro de novo colaborador
  app.post("/api/usuarios", authenticateToken, requireAdmin, async (req, res) => {
    try {
      const { name, username, password, email, phone, role, custom_permissions } = req.body;

      if (!username || username.trim().length < 3) {
        return res.status(400).json({ error: "O nome de login (usuário) deve conter pelo menos 3 caracteres." });
      }

      if (!password || password.length < 4) {
        return res.status(400).json({ error: "A senha inicial deve conter pelo menos 4 caracteres." });
      }

      const cleanUsername = username.trim().toLowerCase();

      // Verificar unicidade de login
      const existing = db.prepare("SELECT id FROM users WHERE LOWER(username) = ?").get(cleanUsername);
      if (existing) {
        return res.status(400).json({ error: `O nome de usuário '${cleanUsername}' já está em uso por outro colaborador.` });
      }

      const hashedPassword = await bcrypt.hash(password, 10);
      const normRole = normalizeRole(role || 'VENDEDOR');
      const permsJson = custom_permissions ? JSON.stringify(custom_permissions) : null;

      const info = db.prepare(`
        INSERT INTO users (name, username, password, email, phone, role, active, custom_permissions, session_version, created_by)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?, 1, ?)
      `).run(
        (name || cleanUsername).trim(),
        cleanUsername,
        hashedPassword,
        email ? email.trim() : null,
        phone ? phone.trim() : null,
        normRole,
        permsJson,
        req.user!.id
      );

      logAudit({
        correlation_id: (req as any).correlationId,
        user_id: req.user!.id,
        username: req.user!.username,
        role: req.user!.role,
        action: 'USER_CREATE',
        module: 'Segurança/Usuários',
        record_id: info.lastInsertRowid,
        after_state: { name: name || cleanUsername, username: cleanUsername, role: normRole, email, phone },
        reason: `Cadastro de colaborador '${cleanUsername}' por ${req.user!.username}`,
        ip_address: req.ip
      });

      res.json({
        success: true,
        id: info.lastInsertRowid,
        message: "Colaborador cadastrado com sucesso!"
      });
    } catch (e: any) {
      console.error("[USUARIOS POST ERROR]", e);
      res.status(500).json({ error: "Erro ao cadastrar colaborador: " + e.message });
    }
  });

  // Atualização cadastral e permissões do colaborador
  app.put("/api/usuarios/:id", authenticateToken, requireAdmin, async (req, res) => {
    try {
      const targetId = parseInt(req.params.id);
      if (isNaN(targetId)) return res.status(400).json({ error: "ID de usuário inválido." });

      const targetUser = db.prepare("SELECT * FROM users WHERE id = ?").get(targetId) as any;
      if (!targetUser) return res.status(404).json({ error: "Colaborador não localizado." });

      const { name, username, email, phone, role, active, custom_permissions } = req.body;
      const normRole = normalizeRole(role || targetUser.role);
      const newActive = active !== undefined ? (active ? 1 : 0) : targetUser.active;

      // PROTEÇÃO DO ÚLTIMO ADMINISTRADOR (Last Admin Protection)
      const targetIsAdmin = normalizeRole(targetUser.role) === 'ADMIN';
      if (targetIsAdmin && (normRole !== 'ADMIN' || newActive === 0)) {
        const otherAdmins = db.prepare(`
          SELECT COUNT(*) as count 
          FROM users 
          WHERE role = 'ADMIN' AND active = 1 AND id != ?
        `).get(targetId) as any;

        if (!otherAdmins || otherAdmins.count === 0) {
          return res.status(400).json({ 
            error: "Operação bloqueada: Não é permitido desativar ou rebaixar o único Administrador ativo do sistema Kombat." 
          });
        }
      }

      // Validar username se modificado
      let cleanUsername = targetUser.username;
      if (username && username.trim().toLowerCase() !== targetUser.username.toLowerCase()) {
        cleanUsername = username.trim().toLowerCase();
        const conflict = db.prepare("SELECT id FROM users WHERE LOWER(username) = ? AND id != ?").get(cleanUsername, targetId);
        if (conflict) {
          return res.status(400).json({ error: `O login '${cleanUsername}' já pertence a outro colaborador.` });
        }
      }

      const permsJson = custom_permissions !== undefined 
        ? (custom_permissions ? JSON.stringify(custom_permissions) : null) 
        : targetUser.custom_permissions;

      // Invalida sessões existentes aumentando session_version se status ou role mudar
      const shouldInvalidateSession = normRole !== targetUser.role || newActive !== targetUser.active;
      const nextSessionVersion = shouldInvalidateSession ? (targetUser.session_version || 1) + 1 : (targetUser.session_version || 1);

      db.prepare(`
        UPDATE users 
        SET name = ?, username = ?, email = ?, phone = ?, role = ?, active = ?, 
            custom_permissions = ?, session_version = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(
        (name || cleanUsername).trim(),
        cleanUsername,
        email ? email.trim() : null,
        phone ? phone.trim() : null,
        normRole,
        newActive,
        permsJson,
        nextSessionVersion,
        targetId
      );

      logAudit({
        correlation_id: (req as any).correlationId,
        user_id: req.user!.id,
        username: req.user!.username,
        role: req.user!.role,
        action: 'USER_UPDATE',
        module: 'Segurança/Usuários',
        record_id: targetId,
        before_state: { name: targetUser.name, role: targetUser.role, active: targetUser.active },
        after_state: { name, role: normRole, active: newActive },
        reason: `Atualização do colaborador '${cleanUsername}'`,
        ip_address: req.ip
      });

      res.json({ success: true, message: "Colaborador atualizado com sucesso!" });
    } catch (e: any) {
      console.error("[USUARIOS PUT ERROR]", e);
      res.status(500).json({ error: "Erro ao atualizar colaborador: " + e.message });
    }
  });

  // Atualização rápida de função (compatibilidade)
  app.put("/api/usuarios/:id/role", authenticateToken, requireAdmin, (req, res) => {
    try {
      const targetId = parseInt(req.params.id);
      const { role } = req.body;
      const normRole = normalizeRole(role);

      const targetUser = db.prepare("SELECT * FROM users WHERE id = ?").get(targetId) as any;
      if (!targetUser) return res.status(404).json({ error: "Usuário não localizado." });

      // Proteção do último administrador
      if (normalizeRole(targetUser.role) === 'ADMIN' && normRole !== 'ADMIN') {
        const otherAdmins = (db.prepare("SELECT COUNT(*) as count FROM users WHERE role = 'ADMIN' AND active = 1 AND id != ?").get(targetId) as any)?.count || 0;
        if (otherAdmins === 0) {
          return res.status(400).json({ error: "Não é permitido alterar a função do único Administrador ativo." });
        }
      }

      db.prepare("UPDATE users SET role = ?, session_version = session_version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(normRole, targetId);
      res.json({ success: true, role: normRole });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Redefinição de senha segura com bcrypt
  app.put("/api/usuarios/:id/password", authenticateToken, requireAdmin, async (req, res) => {
    try {
      const targetId = parseInt(req.params.id);
      const { newPassword } = req.body;

      if (!newPassword || newPassword.length < 4) {
        return res.status(400).json({ error: "A nova senha deve possuir pelo menos 4 caracteres." });
      }

      const targetUser = db.prepare("SELECT id, username FROM users WHERE id = ?").get(targetId) as any;
      if (!targetUser) return res.status(404).json({ error: "Colaborador não localizado." });

      const hashedPassword = await bcrypt.hash(newPassword, 10);

      // Incrementa session_version para derrubar sessões ativas com a senha antiga
      db.prepare(`
        UPDATE users 
        SET password = ?, session_version = session_version + 1, updated_at = CURRENT_TIMESTAMP 
        WHERE id = ?
      `).run(hashedPassword, targetId);

      logAudit({
        correlation_id: (req as any).correlationId,
        user_id: req.user!.id,
        username: req.user!.username,
        role: req.user!.role,
        action: 'PASSWORD_RESET',
        module: 'Segurança/Usuários',
        record_id: targetId,
        reason: `Redefinição de senha do usuário '${targetUser.username}' pelo administrador '${req.user!.username}'`,
        ip_address: req.ip
      });

      res.json({ success: true, message: "Senha redefinida com sucesso!" });
    } catch (e: any) {
      console.error("[USUARIOS PASSWORD RESET ERROR]", e);
      res.status(500).json({ error: "Erro ao redefinir senha: " + e.message });
    }
  });

  // Bloquear ou Reativar colaborador
  app.patch("/api/usuarios/:id/status", authenticateToken, requireAdmin, (req, res) => {
    try {
      const targetId = parseInt(req.params.id);
      const { active } = req.body;
      const targetUser = db.prepare("SELECT * FROM users WHERE id = ?").get(targetId) as any;
      if (!targetUser) return res.status(404).json({ error: "Colaborador não localizado." });

      const newStatus = active ? 1 : 0;

      // Proteção de bloqueio do próprio usuário logado e do último administrador
      if (newStatus === 0) {
        if (targetId === req.user!.id) {
          return res.status(400).json({ error: "Você não pode bloquear a sua própria conta logada." });
        }
        if (normalizeRole(targetUser.role) === 'ADMIN') {
          const otherAdmins = (db.prepare("SELECT COUNT(*) as count FROM users WHERE role = 'ADMIN' AND active = 1 AND id != ?").get(targetId) as any)?.count || 0;
          if (otherAdmins === 0) {
            return res.status(400).json({ error: "Não é permitido bloquear o único Administrador ativo do sistema." });
          }
        }
      }

      db.prepare("UPDATE users SET active = ?, session_version = session_version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(newStatus, targetId);

      logAudit({
        correlation_id: (req as any).correlationId,
        user_id: req.user!.id,
        username: req.user!.username,
        role: req.user!.role,
        action: newStatus === 1 ? 'USER_REACTIVATE' : 'USER_BLOCK',
        module: 'Segurança/Usuários',
        record_id: targetId,
        reason: `${newStatus === 1 ? 'Reativação' : 'Bloqueio'} do colaborador '${targetUser.username}'`,
        ip_address: req.ip
      });

      res.json({ 
        success: true, 
        active: !!newStatus, 
        message: newStatus === 1 ? "Colaborador reativado com sucesso!" : "Acesso do colaborador bloqueado!" 
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Exclusão segura de colaborador
  app.delete("/api/usuarios/:id", authenticateToken, requireAdmin, (req, res) => {
    try {
      const targetId = parseInt(req.params.id);
      if (targetId === req.user!.id) {
        return res.status(400).json({ error: "Você não pode excluir a sua própria conta administradora ativa!" });
      }

      const targetUser = db.prepare("SELECT * FROM users WHERE id = ?").get(targetId) as any;
      if (!targetUser) return res.status(404).json({ error: "Colaborador não encontrado." });

      // Proteção do último administrador
      if (normalizeRole(targetUser.role) === 'ADMIN') {
        const otherAdmins = (db.prepare("SELECT COUNT(*) as count FROM users WHERE role = 'ADMIN' AND active = 1 AND id != ?").get(targetId) as any)?.count || 0;
        if (otherAdmins === 0) {
          return res.status(400).json({ error: "Operação bloqueada: Não é permitido excluir o único Administrador do sistema." });
        }
      }

      // Verificação de registros vinculados para deleção segura (Soft-delete automático se houver histórico)
      const hasSales = (db.prepare("SELECT COUNT(*) as count FROM sales WHERE user_id = ?").get(targetId) as any)?.count || 0;
      const hasOS = (db.prepare("SELECT COUNT(*) as count FROM servicos_oficina WHERE user_id = ?").get(targetId) as any)?.count || 0;

      if (hasSales > 0 || hasOS > 0) {
        // Desativação segura para preservar integridade de vendas e ordens de serviço
        db.prepare("UPDATE users SET active = 0, session_version = session_version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(targetId);
        logAudit({
          correlation_id: (req as any).correlationId,
          user_id: req.user!.id,
          username: req.user!.username,
          role: req.user!.role,
          action: 'USER_DEACTIVATE_PRESERVE',
          module: 'Segurança/Usuários',
          record_id: targetId,
          reason: `Usuário '${targetUser.username}' inativado para preservação de histórico financeiro/oficina`,
          ip_address: req.ip
        });
        return res.json({ 
          success: true, 
          message: "Como o colaborador possui vendas ou serviços vinculados, seu acesso foi permanentemente bloqueado para preservar o histórico contábil." 
        });
      }

      db.prepare("DELETE FROM users WHERE id = ?").run(targetId);

      logAudit({
        correlation_id: (req as any).correlationId,
        user_id: req.user!.id,
        username: req.user!.username,
        role: req.user!.role,
        action: 'USER_DELETE',
        module: 'Segurança/Usuários',
        record_id: targetId,
        reason: `Exclusão permanente do usuário '${targetUser.username}'`,
        ip_address: req.ip
      });

      res.json({ success: true, message: "Colaborador removido com sucesso!" });
    } catch (e: any) {
      console.error("[USUARIOS DELETE ERROR]", e);
      res.status(500).json({ error: e.message });
    }
  });

  // Histórico de atividades / auditoria do colaborador
  app.get("/api/usuarios/:id/history", authenticateToken, requireAdmin, (req, res) => {
    try {
      const targetId = parseInt(req.params.id);
      const logs = db.prepare(`
        SELECT id, action, module, record_id, before_state, after_state, reason, ip_address, created_at
        FROM audit_logs
        WHERE user_id = ? OR (module = 'Segurança/Usuários' AND record_id = ?)
        ORDER BY created_at DESC
        LIMIT 50
      `).all(targetId, String(targetId));

      res.json(logs);
    } catch (e: any) {
      res.status(500).json({ error: "Erro ao consultar histórico: " + e.message });
    }
  });

  // Procedimento seguro para recuperar titularidade de Administrador
  app.post("/api/usuarios/claim-owner", authenticateToken, (req, res) => {
    try {
      const activeAdmins = (db.prepare("SELECT COUNT(*) as count FROM users WHERE role = 'ADMIN' AND active = 1").get() as any)?.count || 0;
      const { recoveryKey } = req.body;

      // Se não há nenhum administrador ativo no sistema, o usuário atual tem permissão para assumir a titularidade
      const canClaim = activeAdmins === 0 || (recoveryKey && recoveryKey === JWT_SECRET);

      if (!canClaim) {
        return res.status(403).json({ 
          error: "A verificação de titularidade requer a chave de segurança mestra ou estado de emergência sem administradores." 
        });
      }

      db.prepare("UPDATE users SET role = 'ADMIN', active = 1, session_version = session_version + 1 WHERE id = ?").run(req.user!.id);

      logAudit({
        correlation_id: (req as any).correlationId,
        user_id: req.user!.id,
        username: req.user!.username,
        role: 'ADMIN',
        action: 'OWNER_CLAIMED',
        module: 'Segurança/Titularidade',
        record_id: req.user!.id,
        reason: `Titularidade de Administrador confirmada para '${req.user!.username}'`,
        ip_address: req.ip
      });

      res.json({ 
        success: true, 
        message: "Perfil de Administrador confirmado e atribuído com sucesso à sua conta!",
        role: 'ADMIN'
      });
    } catch (e: any) {
      res.status(500).json({ error: "Erro ao validar titularidade: " + e.message });
    }
  });

  // ==========================================
  // IA KOMBAT & CLIENTE 360° ROUTES
  // ==========================================

  // Helper to log AI requests
  const logAiRequest = (userId: number, clienteId: number | null, acao: string, origem: string, resumo: string) => {
    try {
      db.prepare(`
        INSERT INTO ai_logs (user_id, cliente_id, acao, origem, resumo)
        VALUES (?, ?, ?, ?, ?)
      `).run(userId, clienteId, acao, origem, resumo.substring(0, 1000));
    } catch (e) {
      console.error("[IA] Error logging AI request:", e);
    }
  };

  // Helper to mask sensitive customer data for privacy before sending to AI
  const maskSensitiveData = (c360: any) => {
    const cloned = JSON.parse(JSON.stringify(c360));
    if (cloned.cliente) {
      if (cloned.cliente.cpf_cnpj) {
        cloned.cliente.cpf_cnpj = cloned.cliente.cpf_cnpj.replace(/^(\d{3}).*(\d{2})$/, "$1.***.***-$2");
      }
      if (cloned.cliente.telefone) {
        cloned.cliente.telefone = cloned.cliente.telefone.replace(/^(\d{2})(\d{1})?(\d{4})(\d{4})$/, "($1) $2****-$4");
      }
      if (cloned.cliente.whatsapp) {
        cloned.cliente.whatsapp = cloned.cliente.whatsapp.replace(/^(\d{2})(\d{1})?(\d{4})(\d{4})$/, "($1) $2****-$4");
      }
      cloned.cliente.endereco = "Mascarado para Privacidade";
      cloned.cliente.cidade = "Mascarada para Privacidade";
    }
    return cloned;
  };

  // General helper to call OpenAI Responses API (primary) or Gemini (fallback) for Cliente 360°
  const callGemini = async (promptText: string, contextJson: string, userId = 1): Promise<{ text: string; success: boolean; provider?: string }> => {
    const systemInstructions = `Você é o Ozzy Virtual, assistente comercial da Kombat Moto Peças.
Seu objetivo é ajudar no atendimento, vendas, oficina, pós-venda e organização do histórico do cliente.
Responda sempre em português do Brasil, com linguagem simples, objetiva e comercial.
Nunca invente valores, peças, estoques ou histórico.
Use apenas os dados fornecidos pelo sistema.
Quando faltar informação, diga que precisa confirmar no estoque ou com o cliente.
Não execute ações sozinho. Apenas sugira próximos passos.`;

    const openAiKey = process.env.OPENAI_API_KEY;
    if (openAiKey) {
      try {
        const usage = ozzyService.getUsageSummary(userId);
        if (!usage.limit_blocked) {
          const cfg = ozzyService.getEngineConfig(userId);
          const modelId = cfg.model || (cfg.available_models?.[0]?.id) || 'gpt-4o-mini';
          const client = new OpenAI({ apiKey: openAiKey, timeout: 30_000, maxRetries: 1 });
          const resp = await client.responses.create({
            model: modelId,
            instructions: systemInstructions,
            input: `Contexto real do cliente em JSON:\n${contextJson}\n\nSolicitação:\n${promptText}`
          });
          if (resp.output_text) {
            return { text: resp.output_text.trim(), success: true, provider: 'OpenAI' };
          }
        }
      } catch (e: any) {
        console.error("[IA] OpenAI Responses call failed:", sanitizeOpenAIError(e));
      }
    }

    const geminiKey = process.env.GEMINI_API_KEY;
    if (!geminiKey) {
      return { text: "", success: false };
    }

    try {
      const aiInstance = new GoogleGenAI({ apiKey: geminiKey });
      const response = await aiInstance.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: [
          `${systemInstructions}\n\nAbaixo está o contexto do cliente em formato JSON:\n${contextJson}\n\nInstrução específica da solicitação:\n${promptText}`,
        ],
      });

      if (response.text) {
        return { text: response.text.trim(), success: true, provider: 'Gemini' };
      }
      return { text: "", success: false };
    } catch (e: any) {
      console.error("[IA] Gemini call failed:", e);
      return { text: "", success: false };
    }
  };

  // Local heuristics for AI fallback
  const getLocalFallbackAnalysis = (acao: string, c360: any, extraParam?: string) => {
    const cliente = c360.cliente;
    const name = cliente?.nome || "Cliente";
    const motos = c360.motos || [];
    const motoModel = motos.length > 0 ? motos[0].model : "Moto";
    const sales = c360.sales || [];
    const quotes = c360.quotes || [];
    const summary = c360.financialSummary || {};

    if (acao === 'resumo') {
      const motoList = motos.map((m: any) => `${m.brand || ''} ${m.model || ''} (${m.plate || ''})`).join(', ') || 'Nenhuma moto registrada';
      return `### 📄 Resumo do Cliente (Modo Local)
**Cliente:** ${name}
**Motos:** ${motoList}
**Faturamento Total:** ${new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(summary.totalSpent || 0)} (Balcão: ${new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format((summary.totalSpent || 0) - (summary.totalOficina || 0))} | Oficina: ${new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(summary.totalOficina || 0)})
**Frequência:** ${summary.buyCount || 0} compras realizadas com Ticket Médio de ${new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(summary.ticketMedio || 0)}.
**Última Visita:** ${summary.ultimaVisitaDate ? new Date(summary.ultimaVisitaDate).toLocaleDateString('pt-BR') : 'Sem registro'}.
**Status de Crédito:** Limite de ${new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cliente.credit_limit || 0)} com débito de em aberto de ${new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(summary.valorEmAberto || 0)}.`;
    }

    if (acao === 'oportunidades') {
      const suggestions: string[] = [];
      
      // Heuristic 1: Oil change check
      const oilChanges = sales.filter((s: any) => 
        (s.sale_items || s.items || []).some((i: any) => (i.description || '').toLowerCase().includes('óleo') || (i.description || '').toLowerCase().includes('oleo'))
      );
      if (oilChanges.length > 0) {
        const lastOil = new Date(oilChanges[0].date);
        const days = (Date.now() - lastOil.getTime()) / (1000 * 60 * 60 * 24);
        if (days > 30) {
          suggestions.push(`🚨 **Troca de Óleo Preventiva:** Faz mais de ${Math.round(days)} dias desde a última troca de óleo registrada (${lastOil.toLocaleDateString('pt-BR')}). Sugira o agendamento da troca para evitar desgaste do motor.`);
        }
      } else {
        suggestions.push(`跑 **Troca de Óleo:** Não encontramos registro de troca de óleo para este cliente. Ofereça óleo de motor recomendado para a ${motoModel}.`);
      }

      // Heuristic 2: Pneu check
      const boughtFrontPneu = sales.some((s: any) => 
        (s.sale_items || s.items || []).some((i: any) => (i.description || '').toLowerCase().includes('pneu dianteiro') || (i.description || '').toLowerCase().includes('diant'))
      );
      const boughtBackPneu = sales.some((s: any) => 
        (s.sale_items || s.items || []).some((i: any) => (i.description || '').toLowerCase().includes('pneu traseiro') || (i.description || '').toLowerCase().includes('tras'))
      );
      if (boughtFrontPneu && !boughtBackPneu) {
        suggestions.push(`🛒 **Venda Casada (Pneu Traseiro):** Cliente comprou pneu dianteiro recentemente. Ofereça o pneu traseiro equivalente da mesma marca (Pirelli/Rinaldi) com desconto especial.`);
      }

      // Heuristic 3: Relation Kit
      const boughtRelation = sales.some((s: any) => 
        (s.sale_items || s.items || []).some((i: any) => (i.description || '').toLowerCase().includes('relação') || (i.description || '').toLowerCase().includes('relacao') || (i.description || '').toLowerCase().includes('kit corr'))
      );
      if (boughtRelation) {
        suggestions.push(`✨ **Manutenção da Relação:** Cliente adquiriu kit de relação recentemente. Recomende lubrificante de corrente profissional (Motul C3 / Mobil Chain Lube) para prolongar a vida útil.`);
      }

      if (suggestions.length === 0) {
        suggestions.push(`💡 **Revisão Preventiva Geral:** Sugira uma revisão geral preventiva para a moto ${motoModel} cobrindo freios, suspensão e parte elétrica.`);
      }

      return `### 📈 Oportunidades de Venda (Modo Local)\n\n` + suggestions.join('\n\n');
    }

    if (acao === 'diagnostico') {
      const items: string[] = [];
      const now = Date.now();
      
      // Inactivity check
      if (summary.ultimaVisitaDate) {
        const lastVisit = new Date(summary.ultimaVisitaDate).getTime();
        const days = (now - lastVisit) / (1000 * 60 * 60 * 24);
        if (days > 90) {
          items.push(`⚠️ **Cliente Inativo (Chamar WhatsApp):** Cliente sem visitas ou compras na Kombat há mais de 90 dias (última visita em ${new Date(summary.ultimaVisitaDate).toLocaleDateString('pt-BR')}).`);
        }
      }

      // Pending Quotes
      const pendingQuotes = quotes.filter((q: any) => q.status === 'Pendente' || q.status === 'Enviado');
      if (pendingQuotes.length > 0) {
        items.push(`📋 **Orçamentos Pendentes:** Constam ${pendingQuotes.length} orçamentos enviados e pendentes de retorno comercial.`);
      }

      // Workshop delay
      const lastService = sales.filter((s: any) => s.type === 'Oficina');
      if (lastService.length > 0) {
        const lastOS = new Date(lastService[0].date).getTime();
        const months = (now - lastOS) / (1000 * 60 * 60 * 24 * 30);
        if (months > 8) {
          items.push(`🔧 **Ausência de Oficina:** Moto ${motoModel} não realiza revisões ou serviços há mais de 8 meses (último serviço em ${new Date(lastService[0].date).toLocaleDateString('pt-BR')}).`);
        }
      }

      if (items.length === 0) {
        items.push(`✅ **Cliente Engajado:** O cliente tem comparecido com frequência ideal e não possui pendências registradas.`);
      }

      return `### 🔧 Diagnóstico Comercial (Modo Local)\n\n` + items.join('\n\n');
    }

    if (acao === 'whatsapp') {
      const type = extraParam || 'pos_venda';
      const storeAddress = "Rua Paraná, 342, Centro, Andirá – PR";
      const storePhone = "43 3538-4537";

      if (type === 'orcamento') {
        const pending = quotes.length > 0 ? quotes[0] : null;
        const totalStr = pending ? new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(pending.total_value) : "R$ 0,00";
        return `Olá, ${name}! Tudo certo?\n\nPassando para te enviar o orçamento da Kombat Moto Peças para a sua moto ${motoModel}:\n• Total do Orçamento: ${totalStr}\n\nPodemos fechar e agendar o serviço ou separar as peças para você? Ficamos no seu aguardo! 🏍️`;
      }
      if (type === 'pos_venda') {
        return `Olá, ${name}!\n\nPassando para saber se ficou tudo certo com a sua moto ${motoModel} após o último serviço que realizamos aqui na Kombat Moto Peças. Qualquer coisa, estamos à inteira disposição!`;
      }
      if (type === 'cobranca') {
        const openVal = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(summary.valorEmAberto || 0);
        return `Olá, ${name}!\n\nPassando para lembrar que consta um saldo pendente na Kombat Moto Peças no valor de ${openVal}. Caso precise de dados para Pix ou queira vir acertar no balcão, fique à vontade. Agradecemos a parceria!`;
      }
      if (type === 'moto_pronta') {
        return `Olá, ${name}! Ótimas notícias! 🏍️\n\nA sua moto ${motoModel} já está pronta e com a manutenção concluída. Pode vir retirar aqui na Kombat Moto Peças quando desejar.\n\nEndereço: ${storeAddress}\nTelefone: ${storePhone}`;
      }
      if (type === 'promocao') {
        return `Olá, ${name}! Tudo bem?\n\nPreparamos ofertas especiais de pastilhas, filtros e pneus esta semana na Kombat Moto Peças perfeitos para a sua ${motoModel}! Dê uma passada aqui no balcão ou peça pelo WhatsApp!`;
      }
      if (type === 'retorno') {
        return `Olá, ${name}! Sentimos sua falta aqui na Kombat Moto Peças 🏍️\n\nFaz um tempinho que a sua ${motoModel} não passa por uma revisão. Que tal agendarmos uma checagem preventiva rápida para rodar com segurança?`;
      }
      return `Olá, ${name}! Passando para agradecer pela preferência e desejar um ótimo dia! Kombat Moto Peças.`;
    }

    if (acao === 'recomendacoes') {
      const isHondaCG = motoModel.toLowerCase().includes('cg') || motoModel.toLowerCase().includes('titan') || motoModel.toLowerCase().includes('fan') || motoModel.toLowerCase().includes('cargo');
      const isHondaBiz = motoModel.toLowerCase().includes('biz') || motoModel.toLowerCase().includes('pop');
      
      let recs = "";
      if (isHondaCG) {
        recs = `### 📦 Produtos Recomendados para ${motoModel} (CG/Titan)\n\n1. **Óleo Mobil 20W50 Mineral (ou 10W30 Semi-sintético):** Recomendado a troca regular de 1.000km.\n2. **Pneu Traseiro 90/90-18 Pirelli Mandrake (ou Rinaldi/Vipal):** Excelente tração e durabilidade.\n3. **Kit Relação CG 150/160 DID (Corrente/Coroa/Pinhão):** Alta resistência para o uso diário.\n4. **Pastilha de Freio Dianteiro Cobreq:** Segurança garantida no balcão da Kombat.`;
      } else if (isHondaBiz) {
        recs = `### 📦 Produtos Recomendados para ${motoModel} (Biz/Pop)\n\n1. **Pneu Traseiro 80/100-14 Pirelli Mandrake:** O pneu traseiro clássico da Biz.\n2. **Kit Relação Biz 125 Vini (com retentor):** Longa durabilidade sem ruídos.\n3. **Óleo de Motor Honda 10W30 Semi-sintético:** O lubrificante original da fabricante.\n4. **Lâmpada do Farol Biz 12V 35/35W Osram:** Alta luminosidade para rodar com segurança à noite.`;
      } else {
        recs = `### 📦 Recomendações Gerais Kombat Moto Peças\n\n1. **Óleo de Motor Mobil Super Moto (20W50 ou 10W30):** O lubrificante essencial do balcão.\n2. **Cabo de Embreagem/Freio Vini:** Cabos reforçados para reposição rápida.\n3. **Pastilhas de Freio Cobreq Racing:** Alta performance de frenagem para qualquer modelo de moto.\n4. **Spray Lubrificante de Corrente Mobil:** Protege a relação contra poeira e oxidação.`;
      }
      return recs;
    }

    return `Análise não suportada no modo local.`;
  };

  // Clientes 360° Consolidation API
  app.get("/api/clientes/:id/360", authenticateToken, (req, res) => {
    const clienteId = req.params.id;
    const userId = req.user!.id;
    try {
      // 1. Cliente
      let cliente = db.prepare("SELECT * FROM clientes WHERE id = ? AND user_id = ?").get(clienteId, userId) as any;
      if (!cliente) {
        // Fallback sync if exists in legacy customers table but not in CRM clientes table
        const legacyCustomer = db.prepare("SELECT * FROM customers WHERE id = ? AND user_id = ?").get(clienteId, userId) as any;
        if (legacyCustomer) {
          db.prepare(`
            INSERT INTO clientes (id, user_id, nome, telefone, cpf_cnpj, cidade, endereco, status)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'Novo')
          `).run(clienteId, userId, legacyCustomer.name, legacyCustomer.whatsapp || '', legacyCustomer.cpf || legacyCustomer.cnpj || '', legacyCustomer.city || '', legacyCustomer.address || '');
          cliente = db.prepare("SELECT * FROM clientes WHERE id = ? AND user_id = ?").get(clienteId, userId) as any;
        } else {
          return res.status(404).json({ error: "Cliente não encontrado" });
        }
      }

      // 2. Motos
      const motos = db.prepare("SELECT * FROM motorcycles WHERE customer_id = ? AND user_id = ?").all(clienteId, userId);

      // 3. Quotes
      const quotes = db.prepare("SELECT * FROM orcamentos WHERE cliente_id = ? AND user_id = ? ORDER BY created_at DESC").all(clienteId, userId) as any[];
      const quotesWithItems = quotes.map(q => {
        const items = db.prepare("SELECT * FROM orcamento_itens WHERE orcamento_id = ?").all(q.id);
        return { ...q, items };
      });

      // 4. Sales
      const sales = db.prepare("SELECT * FROM sales WHERE customer_id = ? AND user_id = ? ORDER BY date DESC").all(clienteId, userId) as any[];
      const salesWithItems = sales.map(s => {
        const items = db.prepare("SELECT * FROM sale_items WHERE sale_id = ?").all(s.id);
        return { ...s, sale_items: items, items }; // support both items and sale_items
      });

      // 5. Credits
      const credits = db.prepare("SELECT * FROM credit WHERE customer_id = ? AND user_id = ? ORDER BY due_date DESC").all(clienteId, userId);

      // 6. Atendimentos
      const atendimentos = db.prepare("SELECT * FROM atendimentos WHERE cliente_id = ? AND user_id = ? ORDER BY last_contact DESC").all(clienteId, userId) as any[];
      const atendimentosWithConversas = atendimentos.map(a => {
        const conversas = db.prepare("SELECT * FROM conversas WHERE atendimento_id = ? AND user_id = ? ORDER BY created_at ASC").all(a.id, userId);
        return { ...a, conversas };
      });

      // 7. Finance summary
      const totalSpent = sales.reduce((sum, s) => sum + (s.total || 0), 0);
      const totalOficina = sales.filter(s => s.type === 'Oficina').reduce((sum, s) => sum + (s.total || 0), 0);
      const totalPecas = sales.reduce((sum, s) => {
        const itemsSum = (s.sale_items || s.items || []).filter((i: any) => i.type === 'Peça' || !i.type).reduce((acc: number, curr: any) => acc + (curr.price * curr.quantity), 0);
        return sum + itemsSum;
      }, 0);
      const buyCount = sales.length;
      const ticketMedio = buyCount > 0 ? totalSpent / buyCount : 0;
      const debtMap = financialService.getCustomerDebtMap();
      const debtInfo = debtMap.get(Number(clienteId));
      const valorEmAberto = debtInfo ? debtInfo.debt_balance : 0;
      const limiteUtilizado = valorEmAberto;
      const ultimaCompraDate = sales.length > 0 ? sales[0].date : null;
      const ultimaVisitaDate = sales.length > 0 ? sales[0].date : (atendimentos.length > 0 ? atendimentos[0].last_contact : null);

      const financialSummary = {
        totalSpent,
        totalOficina,
        totalPecas,
        buyCount,
        ticketMedio,
        limiteUtilizado,
        valorEmAberto,
        ultimaCompraDate,
        ultimaVisitaDate
      };

      // 8. Collection History
      const collection_history = db.prepare("SELECT * FROM collection_history WHERE customer_id = ? AND user_id = ? ORDER BY created_at DESC").all(clienteId, userId);

      res.json({
        cliente,
        motos,
        quotes: quotesWithItems,
        sales: salesWithItems,
        credits,
        atendimentos: atendimentosWithConversas,
        financialSummary,
        collection_history
      });
    } catch (e: any) {
      console.error("[360] Error fetching 360 data:", e);
      res.status(500).json({ error: e.message });
    }
  });

  // AI Ask/Query endpoint
  app.post("/api/ai/perguntar", authenticateToken, async (req, res) => {
    const { cliente_id, pergunta } = req.body;
    const userId = req.user!.id;
    if (!cliente_id || !pergunta) {
      return res.status(400).json({ error: "Parâmetros cliente_id e pergunta são obrigatórios." });
    }

    try {
      const dbUser = userId;
      // Get c360 context manually
      const cliente = db.prepare("SELECT * FROM clientes WHERE id = ? AND user_id = ?").get(cliente_id, dbUser) as any;
      if (!cliente) return res.status(404).json({ error: "Cliente não encontrado" });

      const motos = db.prepare("SELECT * FROM motorcycles WHERE customer_id = ? AND user_id = ?").all(cliente_id, dbUser);
      const quotes = db.prepare("SELECT * FROM orcamentos WHERE cliente_id = ? AND user_id = ? ORDER BY created_at DESC").all(cliente_id, dbUser) as any[];
      const quotesWithItems = quotes.map(q => ({
        ...q,
        items: db.prepare("SELECT * FROM orcamento_itens WHERE orcamento_id = ?").all(q.id)
      }));
      const sales = db.prepare("SELECT * FROM sales WHERE customer_id = ? AND user_id = ? ORDER BY date DESC").all(cliente_id, dbUser) as any[];
      const salesWithItems = sales.map(s => ({
        ...s,
        items: db.prepare("SELECT * FROM sale_items WHERE sale_id = ?").all(s.id)
      }));
      const credits = db.prepare("SELECT * FROM credit WHERE customer_id = ? AND user_id = ?").all(cliente_id, dbUser);
      const atendimentos = db.prepare("SELECT * FROM atendimentos WHERE cliente_id = ? AND user_id = ?").all(cliente_id, dbUser);

      // summary
      const totalSpent = sales.reduce((sum, s) => sum + (s.total || 0), 0);
      const totalOficina = sales.filter(s => s.type === 'Oficina').reduce((sum, s) => sum + (s.total || 0), 0);
      const buyCount = sales.length;
      const ticketMedio = buyCount > 0 ? totalSpent / buyCount : 0;
      const debtMap = financialService.getCustomerDebtMap();
      const debtInfo = debtMap.get(Number(cliente_id));
      const valorEmAberto = debtInfo ? debtInfo.debt_balance : 0;
      const ultimaVisitaDate = sales.length > 0 ? sales[0].date : (atendimentos.length > 0 ? (atendimentos[0] as any).last_contact : null);

      const c360 = {
        cliente,
        motos,
        quotes: quotesWithItems,
        sales: salesWithItems,
        credits,
        financialSummary: {
          totalSpent,
          totalOficina,
          buyCount,
          ticketMedio,
          valorEmAberto,
          ultimaVisitaDate
        }
      };

      const masked = maskSensitiveData(c360);

      const hasKey = Boolean(process.env.OPENAI_API_KEY || process.env.GEMINI_API_KEY);
      if (hasKey) {
        const aiRes = await callGemini(pergunta, JSON.stringify(masked), userId);
        if (aiRes.success) {
          logAiRequest(userId, cliente_id, 'perguntar', aiRes.provider || 'OpenAI', pergunta);
          return res.json({ text: aiRes.text, origem: aiRes.provider || 'OpenAI', status: 'IA Online' });
        }
      }

      // If Gemini offline/failed, return fallback response
      const fallbackText = `**Resposta da IA Kombat (Modo Local):**\n\nDesculpe, o assistente inteligente avançado (Gemini) está temporariamente offline ou a chave de API não foi configurada. No modo local, posso apenas responder às perguntas de ações rápidas através dos botões no painel. Por favor, utilize os botões rápidos para resumir o cliente, gerar oportunidades ou mensagens.`;
      logAiRequest(userId, cliente_id, 'perguntar', 'Fallback Local', pergunta);
      res.json({ text: fallbackText, origem: 'Fallback Local', status: 'IA Offline usando modo local' });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // AI Analisar endpoint
  app.post("/api/ai/analisar", authenticateToken, async (req, res) => {
    const { cliente_id, acao, param } = req.body;
    const userId = req.user!.id;
    if (!cliente_id || !acao) {
      return res.status(400).json({ error: "Parâmetros cliente_id e acao são obrigatórios." });
    }

    try {
      const dbUser = userId;
      // Get c360 context manually
      const cliente = db.prepare("SELECT * FROM clientes WHERE id = ? AND user_id = ?").get(cliente_id, dbUser) as any;
      if (!cliente) return res.status(404).json({ error: "Cliente não encontrado" });

      const motos = db.prepare("SELECT * FROM motorcycles WHERE customer_id = ? AND user_id = ?").all(cliente_id, dbUser);
      const quotes = db.prepare("SELECT * FROM orcamentos WHERE cliente_id = ? AND user_id = ? ORDER BY created_at DESC").all(cliente_id, dbUser) as any[];
      const quotesWithItems = quotes.map(q => ({
        ...q,
        items: db.prepare("SELECT * FROM orcamento_itens WHERE orcamento_id = ?").all(q.id)
      }));
      const sales = db.prepare("SELECT * FROM sales WHERE customer_id = ? AND user_id = ? ORDER BY date DESC").all(cliente_id, dbUser) as any[];
      const salesWithItems = sales.map(s => ({
        ...s,
        items: db.prepare("SELECT * FROM sale_items WHERE sale_id = ?").all(s.id)
      }));
      const credits = db.prepare("SELECT * FROM credit WHERE customer_id = ? AND user_id = ?").all(cliente_id, dbUser);
      const atendimentos = db.prepare("SELECT * FROM atendimentos WHERE cliente_id = ? AND user_id = ?").all(cliente_id, dbUser);

      // summary
      const totalSpent = sales.reduce((sum, s) => sum + (s.total || 0), 0);
      const totalOficina = sales.filter(s => s.type === 'Oficina').reduce((sum, s) => sum + (s.total || 0), 0);
      const buyCount = sales.length;
      const ticketMedio = buyCount > 0 ? totalSpent / buyCount : 0;
      const debtMap = financialService.getCustomerDebtMap();
      const debtInfo = debtMap.get(Number(cliente_id));
      const valorEmAberto = debtInfo ? debtInfo.debt_balance : 0;
      const ultimaVisitaDate = sales.length > 0 ? sales[0].date : (atendimentos.length > 0 ? (atendimentos[0] as any).last_contact : null);

      const c360 = {
        cliente,
        motos,
        quotes: quotesWithItems,
        sales: salesWithItems,
        credits,
        financialSummary: {
          totalSpent,
          totalOficina,
          buyCount,
          ticketMedio,
          valorEmAberto,
          ultimaVisitaDate
        }
      };

      const masked = maskSensitiveData(c360);

      const hasKey = Boolean(process.env.OPENAI_API_KEY || process.env.GEMINI_API_KEY);
      if (hasKey) {
        let promptText = "";
        if (acao === 'resumo') {
          promptText = "Gere um resumo comercial conciso do cliente. Mostre o histórico de compras, motos cadastradas, total gasto, ticket médio e data da última visita em um layout elegante com bullets.";
        } else if (acao === 'oportunidades') {
          promptText = "Analise o histórico de compras e motos do cliente. Sugira oportunidades de vendas de peças e serviços relacionados (por exemplo, se comprou pneu dianteiro mas não traseiro, ou óleo há mais de 30 dias). Retorne em formato de lista.";
        } else if (acao === 'diagnostico') {
          promptText = "Faça um diagnóstico comercial do engajamento do cliente. Verifique se ele está inativo há mais de 90 dias, se há orçamentos pendentes, ou motos sem manutenção na oficina há mais de 8 meses.";
        } else if (acao === 'recomendacoes') {
          promptText = "Sugira 3 a 5 produtos ou peças específicas do nosso estoque que combinem com o modelo da moto do cliente e o seu padrão de compras.";
        } else if (acao === 'whatsapp') {
          promptText = `Gere uma mensagem personalizada e persuasiva de WhatsApp para o cliente. Tipo de mensagem solicitada: ${param || 'pos_venda'}. Insira o nome do cliente, dados da moto e dados da loja: Kombat Moto Peças (Rua Paraná, 342, Centro, Andirá – PR, Tel: 43 3538-4537).`;
        }

        const aiRes = await callGemini(promptText, JSON.stringify(masked), userId);
        if (aiRes.success) {
          logAiRequest(userId, cliente_id, acao, aiRes.provider || 'OpenAI', `Ação: ${acao} ${param || ''}`);
          return res.json({ text: aiRes.text, origem: aiRes.provider || 'OpenAI', status: 'IA Online' });
        }
      }

      // Fallback
      const fallbackText = getLocalFallbackAnalysis(acao, c360, param);
      logAiRequest(userId, cliente_id, acao, 'Fallback Local', `Ação: ${acao} ${param || ''}`);
      res.json({ text: fallbackText, origem: 'Fallback Local', status: 'IA Offline usando modo local' });
    } catch (e: any) {
      console.error("[IA ANALISAR] Error:", e);
      res.status(500).json({ error: e.message });
    }
  });

  // Get AI Logs
  app.get("/api/ai/logs", authenticateToken, (req, res) => {
    try {
      const logs = db.prepare(`
        SELECT l.*, c.nome as cliente_nome, u.username as usuario_nome
        FROM ai_logs l
        LEFT JOIN clientes c ON l.cliente_id = c.id
        LEFT JOIN users u ON l.user_id = u.id
        ORDER BY l.created_at DESC
        LIMIT 20
      `).all();
      res.json(logs);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // AI Global insights dashboard
  app.get("/api/ai/centro-inteligencia", authenticateToken, (req, res) => {
    const userId = req.user!.id;
    try {
      // 1. VIP Clients
      const vips = db.prepare(`
        SELECT c.id, c.nome, c.telefone, c.modelo_moto, SUM(s.total) as total_gasto, COUNT(s.id) as compras_count
        FROM sales s
        JOIN clientes c ON s.customer_id = c.id
        WHERE s.user_id = ?
        GROUP BY c.id
        ORDER BY total_gasto DESC
        LIMIT 5
      `).all(userId);

      // 2. Inactive clients
      const inactives = db.prepare(`
        SELECT c.id, c.nome, c.telefone, c.modelo_moto, MAX(s.date) as ultima_compra
        FROM clientes c
        LEFT JOIN sales s ON s.customer_id = c.id AND s.user_id = ?
        WHERE c.user_id = ?
        GROUP BY c.id
        HAVING ultima_compra IS NULL OR date(ultima_compra) < date('now', '-60 days')
        ORDER BY ultima_compra ASC
        LIMIT 5
      `).all(userId, userId);

      // 3. At-risk clients
      const atRisk = db.prepare(`
        SELECT c.id, c.nome, c.telefone, c.modelo_moto, SUM(s.total) as total_gasto, MAX(s.date) as ultima_compra
        FROM sales s
        JOIN clientes c ON s.customer_id = c.id
        WHERE s.user_id = ?
        GROUP BY c.id
        HAVING total_gasto > 1000 AND (ultima_compra IS NULL OR date(ultima_compra) < date('now', '-30 days'))
        ORDER BY ultima_compra ASC
        LIMIT 5
      `).all(userId);

      // 4. Hot Quotes
      const hotQuotes = db.prepare(`
        SELECT id, customer_name, whatsapp, motorcycle_details, total_value, created_at
        FROM orcamentos
        WHERE user_id = ? AND status = 'Pendente' AND total_value > 200
        ORDER BY total_value DESC
        LIMIT 5
      `).all(userId);

      // 5. Top products
      const topProducts = db.prepare(`
        SELECT description, SUM(quantity) as total_sold, SUM(price * quantity) as revenue
        FROM sale_items
        WHERE sale_id IN (SELECT id FROM sales WHERE user_id = ?) AND (type = 'Peça' OR type IS NULL)
        GROUP BY description
        ORDER BY total_sold DESC
        LIMIT 5
      `).all(userId);

      // 6. Top Services
      const topServices = db.prepare(`
        SELECT description, COUNT(*) as count, SUM(price * quantity) as revenue
        FROM sale_items
        WHERE sale_id IN (SELECT id FROM sales WHERE user_id = ?) AND type = 'Serviço'
        GROUP BY description
        ORDER BY count DESC
        LIMIT 5
      `).all(userId);

      res.json({
        vips,
        inactives,
        atRisk,
        hotQuotes,
        topProducts,
        topServices
      });
    } catch (e: any) {
      console.error("[IA CENTRO] Error:", e);
      res.status(500).json({ error: e.message });
    }
  });

  // Distributors
  app.get("/api/distributors", authenticateToken, (req, res) => {
    const data = db.prepare(`SELECT id, name, whatsapp as phone, contact as contact_person, created_at FROM distributors WHERE user_id = ?`).all(req.user!.id);
    res.json(data);
  });
  app.post("/api/distributors", authenticateToken, (req, res) => {
    const { name, phone, contact_person } = req.body;
    const info = db.prepare("INSERT INTO distributors (user_id, name, whatsapp, contact) VALUES (?, ?, ?, ?)").run(req.user!.id, name, phone, contact_person);
    res.json({ id: parseInt(info.lastInsertRowid.toString()), name, phone, contact_person });
  });
  app.put("/api/distributors/:id", authenticateToken, (req, res) => {
    const { name, phone, contact_person } = req.body;
    db.prepare("UPDATE distributors SET name = ?, whatsapp = ?, contact = ? WHERE id = ? AND user_id = ?").run(name, phone, contact_person, req.params.id, req.user!.id);
    res.json({ success: true });
  });
  app.delete("/api/distributors/:id", authenticateToken, (req, res) => {
    db.prepare("DELETE FROM distributors WHERE id = ? AND user_id = ?").run(req.params.id, req.user!.id);
    res.json({ success: true });
  });

  // Fixed Services
  app.get("/api/fixed_services", authenticateToken, (req, res) => {
    const data = db.prepare(`SELECT * FROM fixed_services WHERE user_id = ?`).all(req.user!.id);
    res.json(data);
  });
  app.post("/api/fixed_services", authenticateToken, (req, res) => {
    const { name, price, payout } = req.body;
    const info = db.prepare("INSERT INTO fixed_services (user_id, name, price, payout) VALUES (?, ?, ?, ?)").run(req.user!.id, name, price || 0, payout || 0);
    res.json({ id: parseInt(info.lastInsertRowid.toString()) });
  });
  app.put("/api/fixed_services/:id", authenticateToken, (req, res) => {
    const { name, price, payout } = req.body;
    db.prepare("UPDATE fixed_services SET name = ?, price = ?, payout = ? WHERE id = ? AND user_id = ?").run(name, price || 0, payout || 0, req.params.id, req.user!.id);
    res.json({ success: true });
  });
  app.delete("/api/fixed_services/:id", authenticateToken, (req, res) => {
    db.prepare("DELETE FROM fixed_services WHERE id = ? AND user_id = ?").run(req.params.id, req.user!.id);
    res.json({ success: true });
  });

  app.get("/api/registered_services", authenticateToken, (req, res) => {
    try {
      const services = servicesCenterService.listServices(req.user!.id, { includeFinancials: true });
      res.json(services);
    } catch {
      const services = db.prepare("SELECT *, base_price as price FROM registered_services WHERE user_id = ?").all(req.user!.id);
      res.json(services);
    }
  });
  app.post("/api/registered_services", authenticateToken, (req, res) => {
    try {
      const { description, price, category } = req.body;
      const info = db.prepare("INSERT INTO registered_services (user_id, name, description, base_price, category) VALUES (?, ?, ?, ?, ?)")
        .run(req.user!.id, description, description, price, category || '');
      res.json({ id: parseInt(info.lastInsertRowid.toString()) });
    } catch (err: any) {
      console.error('ERRO AO SALVAR SERVIÇO:', err);
      res.status(500).json({ error: err.message });
    }
  });
  app.put("/api/registered_services/:id", authenticateToken, (req, res) => {
    try {
      const { description, price, category } = req.body;
      db.prepare("UPDATE registered_services SET name = ?, description = ?, base_price = ?, category = ? WHERE id = ? AND user_id = ?")
        .run(description, description, price, category || '', req.params.id, req.user!.id);
      res.json({ success: true });
    } catch (err: any) {
      console.error('ERRO AO EDITAR SERVIÇO:', err);
      res.status(500).json({ error: err.message });
    }
  });
  app.delete("/api/registered_services/:id", authenticateToken, (req, res) => {
    db.prepare("DELETE FROM registered_services WHERE id = ? AND user_id = ?").run(req.params.id, req.user!.id);
    res.json({ success: true });
  });

  // Purchase Orders - Professional Module
  app.get("/api/purchase_orders", authenticateToken, (req, res) => {
    try {
      const orders = db.prepare(`
        SELECT o.*, 
          COALESCE(NULLIF(o.distributor_name, ''), d.name, 'Distribuidor não especificado') as distributor_name,
          COALESCE(NULLIF(o.whatsapp, ''), d.whatsapp, '') as whatsapp,
          COALESCE(NULLIF(o.representative_name, ''), d.contact, '') as representative_name,
          o.created_at as date 
        FROM purchase_orders o 
        LEFT JOIN distributors d ON o.distributor_id = d.id 
        WHERE o.user_id = ? 
        ORDER BY o.created_at DESC
      `).all(req.user!.id) as any[];

      const itemsStmt = db.prepare(`
        SELECT * FROM purchase_order_items 
        WHERE purchase_order_id = ? 
        ORDER BY COALESCE(item_order, id) ASC
      `);

      res.json(orders.map(o => {
        const items = itemsStmt.all(o.id) as any[];
        const formattedOrderNumber = o.order_number || String(o.id).padStart(6, '0');
        return { 
          ...o, 
          order_number: formattedOrderNumber,
          items: items.map(it => ({
            id: it.id,
            product_id: it.product_id || null,
            description: it.description || '',
            code: it.code || '',
            brand: it.brand || '',
            application: it.application || '',
            quantity: Number(it.quantity) || 1,
            unit: it.unit || 'UN',
            price: it.price !== null && it.price !== undefined ? Number(it.price) : null,
            subtotal: it.subtotal !== null && it.subtotal !== undefined ? Number(it.subtotal) : (it.price !== null && it.price !== undefined ? Number(it.quantity) * Number(it.price) : null),
            item_notes: it.item_notes || '',
            is_manual: Boolean(it.is_manual)
          }))
        };
      }));
    } catch (err: any) {
      console.error("Error in GET /api/purchase_orders:", err);
      res.status(500).json({ error: "Erro ao buscar pedidos de compra: " + err.message });
    }
  });

  app.post("/api/purchase_orders", authenticateToken, (req, res) => {
    const { 
      distributor_id, 
      distributor_name, 
      representative_name, 
      whatsapp, 
      delivery_forecast, 
      payment_terms, 
      notes, 
      discount, 
      shipping, 
      status, 
      items 
    } = req.body;

    const orderStatus = status === 'Rascunho' ? 'Rascunho' : (status || 'Pendente');

    // Validation: if not Rascunho, require distributor and at least 1 valid item
    if (orderStatus !== 'Rascunho') {
      if (!distributor_id && (!distributor_name || !distributor_name.trim())) {
        return res.status(400).json({ error: 'Distribuidor é obrigatório para salvar o pedido.' });
      }
      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: 'Adicione pelo menos um item ao pedido.' });
      }
    }

    const orderItems = Array.isArray(items) ? items : [];

    // Numerical calculations and validations
    let subtotal = 0;
    let totalUnits = 0;
    let hasUnquoted = false;

    for (const item of orderItems) {
      const qty = Number(item.quantity) || 0;
      if (qty <= 0 && orderStatus !== 'Rascunho') {
        return res.status(400).json({ error: `Quantidade inválida (deve ser maior que zero) para: ${item.description || 'Item'}` });
      }
      totalUnits += qty;

      if (item.price !== null && item.price !== undefined && item.price !== '') {
        const p = Number(item.price);
        if (p < 0) {
          return res.status(400).json({ error: `Valor unitário negativo não permitido para: ${item.description || 'Item'}` });
        }
        subtotal += Math.round(qty * p * 100) / 100;
      } else {
        hasUnquoted = true;
      }
    }

    subtotal = Math.round(subtotal * 100) / 100;
    const numDiscount = Math.max(0, Math.round((Number(discount) || 0) * 100) / 100);
    const numShipping = Math.max(0, Math.round((Number(shipping) || 0) * 100) / 100);

    if (numDiscount > subtotal && subtotal > 0) {
      return res.status(400).json({ error: 'O desconto não pode ser maior que o subtotal dos itens precificados.' });
    }

    const totalValue = Math.max(0, Math.round((subtotal - numDiscount + numShipping) * 100) / 100);

    try {
      const insertOrder = db.transaction(() => {
        let resolvedDistName = (distributor_name || '').trim();
        let resolvedWhatsapp = (whatsapp || '').trim();
        let resolvedRep = (representative_name || '').trim();

        if (distributor_id && (!resolvedDistName || !resolvedWhatsapp)) {
          const distRow = db.prepare("SELECT name, contact, whatsapp FROM distributors WHERE id = ?").get(distributor_id) as any;
          if (distRow) {
            resolvedDistName = resolvedDistName || distRow.name || '';
            resolvedWhatsapp = resolvedWhatsapp || distRow.whatsapp || '';
            resolvedRep = resolvedRep || distRow.contact || '';
          }
        }

        const info = db.prepare(`
          INSERT INTO purchase_orders (
            user_id, distributor_id, distributor_name, representative_name, whatsapp,
            delivery_forecast, payment_terms, notes, subtotal, discount, shipping,
            total_value, total_items, total_units, has_unquoted_items, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          req.user!.id,
          distributor_id || null,
          resolvedDistName,
          resolvedRep,
          resolvedWhatsapp,
          delivery_forecast || null,
          payment_terms || null,
          notes || null,
          subtotal,
          numDiscount,
          numShipping,
          totalValue,
          orderItems.length,
          totalUnits,
          hasUnquoted ? 1 : 0,
          orderStatus
        );

        const orderId = Number(info.lastInsertRowid);
        const formattedNumber = String(orderId).padStart(6, '0');
        db.prepare("UPDATE purchase_orders SET order_number = ? WHERE id = ?").run(formattedNumber, orderId);

        const insertItem = db.prepare(`
          INSERT INTO purchase_order_items (
            purchase_order_id, product_id, description, code, brand, application,
            quantity, unit, price, subtotal, item_notes, is_manual, item_order
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);

        orderItems.forEach((it: any, idx: number) => {
          const qty = Number(it.quantity) || 1;
          const hasPrice = it.price !== null && it.price !== undefined && it.price !== '';
          const price = hasPrice ? Number(it.price) : null;
          const itemSubtotal = hasPrice ? Math.round(qty * (price as number) * 100) / 100 : null;

          insertItem.run(
            orderId,
            it.product_id || null,
            (it.description || '').trim(),
            it.code || it.sku || it.alt_code || null,
            it.brand || null,
            it.application || null,
            qty,
            it.unit || 'UN',
            price,
            itemSubtotal,
            it.item_notes || it.notes || null,
            it.is_manual ? 1 : 0,
            idx
          );
        });

        return { id: orderId, order_number: formattedNumber };
      });

      const result = insertOrder();
      res.json(result);
    } catch (err: any) {
      console.error("Error creating purchase order:", err);
      res.status(500).json({ error: "Erro ao criar pedido de compra: " + err.message });
    }
  });

  app.put("/api/purchase_orders/:id", authenticateToken, (req, res) => {
    const { 
      distributor_id, 
      distributor_name, 
      representative_name, 
      whatsapp, 
      delivery_forecast, 
      payment_terms, 
      notes, 
      discount, 
      shipping, 
      status, 
      items 
    } = req.body;

    const orderId = req.params.id;
    const userRole = (req.user?.role || '').toUpperCase();
    const isAdminOrGerente = userRole === 'ADMIN' || userRole === 'GERENTE';
    const existing = db.prepare("SELECT * FROM purchase_orders WHERE id = ? AND (user_id = ? OR ? = 1)").get(orderId, req.user!.id, isAdminOrGerente ? 1 : 0) as any;
    if (!existing) {
      return res.status(404).json({ error: "Pedido não encontrado" });
    }

    const orderStatus = status || existing.status || 'Pendente';

    // Validation: if not Rascunho, require distributor and at least 1 valid item
    if (orderStatus !== 'Rascunho') {
      if (!distributor_id && (!distributor_name || !distributor_name.trim())) {
        return res.status(400).json({ error: 'Distribuidor é obrigatório para salvar o pedido.' });
      }
      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: 'Adicione pelo menos um item ao pedido.' });
      }
    }

    const orderItems = Array.isArray(items) ? items : [];

    let subtotal = 0;
    let totalUnits = 0;
    let hasUnquoted = false;

    for (const item of orderItems) {
      const qty = Number(item.quantity) || 0;
      if (qty <= 0 && orderStatus !== 'Rascunho') {
        return res.status(400).json({ error: `Quantidade inválida (deve ser maior que zero) para: ${item.description || 'Item'}` });
      }
      totalUnits += qty;

      if (item.price !== null && item.price !== undefined && item.price !== '') {
        const p = Number(item.price);
        if (p < 0) {
          return res.status(400).json({ error: `Valor unitário negativo não permitido para: ${item.description || 'Item'}` });
        }
        subtotal += Math.round(qty * p * 100) / 100;
      } else {
        hasUnquoted = true;
      }
    }

    subtotal = Math.round(subtotal * 100) / 100;
    const numDiscount = Math.max(0, Math.round((Number(discount) || 0) * 100) / 100);
    const numShipping = Math.max(0, Math.round((Number(shipping) || 0) * 100) / 100);

    if (numDiscount > subtotal && subtotal > 0) {
      return res.status(400).json({ error: 'O desconto não pode ser maior que o subtotal dos itens precificados.' });
    }

    const totalValue = Math.max(0, Math.round((subtotal - numDiscount + numShipping) * 100) / 100);

    try {
      const updateOrder = db.transaction(() => {
        let resolvedDistName = (distributor_name || '').trim();
        let resolvedWhatsapp = (whatsapp || '').trim();
        let resolvedRep = (representative_name || '').trim();

        if (distributor_id && (!resolvedDistName || !resolvedWhatsapp)) {
          const distRow = db.prepare("SELECT name, contact, whatsapp FROM distributors WHERE id = ?").get(distributor_id) as any;
          if (distRow) {
            resolvedDistName = resolvedDistName || distRow.name || '';
            resolvedWhatsapp = resolvedWhatsapp || distRow.whatsapp || '';
            resolvedRep = resolvedRep || distRow.contact || '';
          }
        }

        db.prepare(`
          UPDATE purchase_orders SET 
            distributor_id = ?,
            distributor_name = ?,
            representative_name = ?,
            whatsapp = ?,
            delivery_forecast = ?,
            payment_terms = ?,
            notes = ?,
            subtotal = ?,
            discount = ?,
            shipping = ?,
            total_value = ?,
            total_items = ?,
            total_units = ?,
            has_unquoted_items = ?,
            status = ?,
            updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(
          distributor_id || null,
          resolvedDistName,
          resolvedRep,
          resolvedWhatsapp,
          delivery_forecast || null,
          payment_terms || null,
          notes || null,
          subtotal,
          numDiscount,
          numShipping,
          totalValue,
          orderItems.length,
          totalUnits,
          hasUnquoted ? 1 : 0,
          orderStatus,
          orderId
        );

        // Replace items
        db.prepare("DELETE FROM purchase_order_items WHERE purchase_order_id = ?").run(orderId);

        const insertItem = db.prepare(`
          INSERT INTO purchase_order_items (
            purchase_order_id, product_id, description, code, brand, application,
            quantity, unit, price, subtotal, item_notes, is_manual, item_order
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);

        orderItems.forEach((it: any, idx: number) => {
          const qty = Number(it.quantity) || 1;
          const hasPrice = it.price !== null && it.price !== undefined && it.price !== '';
          const price = hasPrice ? Number(it.price) : null;
          const itemSubtotal = hasPrice ? Math.round(qty * (price as number) * 100) / 100 : null;

          insertItem.run(
            orderId,
            it.product_id || null,
            (it.description || '').trim(),
            it.code || it.sku || it.alt_code || null,
            it.brand || null,
            it.application || null,
            qty,
            it.unit || 'UN',
            price,
            itemSubtotal,
            it.item_notes || it.notes || null,
            it.is_manual ? 1 : 0,
            idx
          );
        });
      });

      updateOrder();
      res.json({ success: true });
    } catch (err: any) {
      console.error("Error updating purchase order:", err);
      res.status(500).json({ error: "Erro ao atualizar pedido: " + err.message });
    }
  });

  app.patch("/api/purchase_orders/:id/status", authenticateToken, (req, res) => {
    const { status, cancelled_reason } = req.body;
    const userRole = (req.user?.role || '').toUpperCase();
    const isAdminOrGerente = userRole === 'ADMIN' || userRole === 'GERENTE';
    try {
      if (status === 'Cancelado') {
        db.prepare(`
          UPDATE purchase_orders 
          SET status = ?, cancelled_at = CURRENT_TIMESTAMP, cancelled_reason = ?, updated_at = CURRENT_TIMESTAMP 
          WHERE id = ? AND (user_id = ? OR ? = 1)
        `).run(status, cancelled_reason || 'Cancelado pelo usuário', req.params.id, req.user!.id, isAdminOrGerente ? 1 : 0);
      } else {
        db.prepare(`
          UPDATE purchase_orders 
          SET status = ?, updated_at = CURRENT_TIMESTAMP 
          WHERE id = ? AND (user_id = ? OR ? = 1)
        `).run(status, req.params.id, req.user!.id, isAdminOrGerente ? 1 : 0);
      }
      res.json({ success: true });
    } catch (err: any) {
      console.error("Error updating status:", err);
      res.status(500).json({ error: "Erro ao atualizar status do pedido" });
    }
  });

  app.post("/api/purchase_orders/:id/duplicate", authenticateToken, (req, res) => {
    try {
      const order = db.prepare("SELECT * FROM purchase_orders WHERE id = ? AND user_id = ?").get(req.params.id, req.user!.id) as any;
      if (!order) return res.status(404).json({ error: "Pedido original não encontrado" });

      const items = db.prepare("SELECT * FROM purchase_order_items WHERE purchase_order_id = ? ORDER BY COALESCE(item_order, id) ASC").all(order.id) as any[];

      const cloneOrder = db.transaction(() => {
        const info = db.prepare(`
          INSERT INTO purchase_orders (
            user_id, distributor_id, distributor_name, representative_name, whatsapp,
            delivery_forecast, payment_terms, notes, subtotal, discount, shipping,
            total_value, total_items, total_units, has_unquoted_items, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Rascunho')
        `).run(
          req.user!.id,
          order.distributor_id,
          order.distributor_name,
          order.representative_name,
          order.whatsapp,
          null, // reset delivery forecast for new order
          order.payment_terms,
          order.notes,
          order.subtotal,
          order.discount,
          order.shipping,
          order.total_value,
          order.total_items,
          order.total_units,
          order.has_unquoted_items,
          'Rascunho'
        );

        const newId = Number(info.lastInsertRowid);
        const formattedNumber = String(newId).padStart(6, '0');
        db.prepare("UPDATE purchase_orders SET order_number = ? WHERE id = ?").run(formattedNumber, newId);

        const insertItem = db.prepare(`
          INSERT INTO purchase_order_items (
            purchase_order_id, product_id, description, code, brand, application,
            quantity, unit, price, subtotal, item_notes, is_manual, item_order
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);

        items.forEach((it: any, idx: number) => {
          insertItem.run(
            newId,
            it.product_id,
            it.description,
            it.code,
            it.brand,
            it.application,
            it.quantity,
            it.unit,
            it.price,
            it.subtotal,
            it.item_notes,
            it.is_manual,
            idx
          );
        });

        return { id: newId, order_number: formattedNumber };
      });

      const result = cloneOrder();
      res.json(result);
    } catch (err: any) {
      console.error("Error duplicating order:", err);
      res.status(500).json({ error: "Erro ao duplicar pedido: " + err.message });
    }
  });

  // Workshop Purchases (Entrada de Dados) - UPDATED 2026-04-08
  db.exec(`
    CREATE TABLE IF NOT EXISTS workshop_purchases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      description TEXT NOT NULL,
      purchase_date TEXT NOT NULL,
      total_value REAL NOT NULL,
      details TEXT,
      installments TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users (id)
    );
  `);

  try {
    db.exec(`ALTER TABLE workshop_purchases ADD COLUMN installments TEXT;`);
    } catch (e) {
      // Column might already exist
    }

    // ---------------------------------------------------------
    // NOVO MODULO: AGENDAMENTOS E PATIO
    // ---------------------------------------------------------
    
    // Migration: Drop old table if it was created with wrong schema (TEXT id)
    try {
      const infoAg: any = db.prepare("PRAGMA table_info(agendamentos)").all();
      const idCol = infoAg.find((c: any) => c.name === 'id');
      if (idCol && idCol.type === 'TEXT') {
        db.prepare("DROP TABLE IF EXISTS agendamento_history").run();
        db.prepare("DROP TABLE IF EXISTS agendamentos").run();
        console.log("[DB] Dropped old agendamentos table due to schema mismatch");
      }
    } catch(e) {}

    db.prepare(`
      CREATE TABLE IF NOT EXISTS agendamentos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        cliente_id INTEGER NOT NULL,
        motorcycle_id INTEGER,
        data_agendamento TEXT NOT NULL,
        horario_agendamento TEXT,
        previsao_conclusao TEXT,
        prioridade TEXT,
        modo_chegada TEXT,
        endereco_busca TEXT,
        bairro_busca TEXT,
        cidade_busca TEXT,
        referencia_busca TEXT,
        responsavel_busca TEXT,
        solicitacao_cliente TEXT,
        observacoes_internas TEXT,
        status TEXT NOT NULL,
        motivo_paralisacao TEXT,
        sale_id TEXT,
        data_entrada TEXT,
        data_saida TEXT,
        tipo_saida TEXT,
        responsavel_saida TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users (id),
        FOREIGN KEY (cliente_id) REFERENCES customers (id),
        FOREIGN KEY (motorcycle_id) REFERENCES motorcycles (id)
      )
    `).run();

    db.prepare(`
      CREATE TABLE IF NOT EXISTS agendamento_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        agendamento_id INTEGER NOT NULL,
        user_id INTEGER,
        status_anterior TEXT,
        status_novo TEXT NOT NULL,
        observacao TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        data_alteracao TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (agendamento_id) REFERENCES agendamentos(id),
        FOREIGN KEY (user_id) REFERENCES users(id)
      )
    `).run();

    // Migrações automáticas para agendamentos e agendamento_history
    try { db.prepare("ALTER TABLE agendamentos ADD COLUMN motivo_paralisacao TEXT").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE agendamentos ADD COLUMN tipo_saida TEXT").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE agendamentos ADD COLUMN responsavel_saida TEXT").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE agendamentos ADD COLUMN updated_at TEXT DEFAULT CURRENT_TIMESTAMP").run(); } catch(e) {}

    try { db.prepare("ALTER TABLE agendamento_history ADD COLUMN status_anterior TEXT").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE agendamento_history ADD COLUMN created_at TEXT DEFAULT CURRENT_TIMESTAMP").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE agendamento_history ADD COLUMN data_alteracao TEXT DEFAULT CURRENT_TIMESTAMP").run(); } catch(e) {}

    try { db.prepare("ALTER TABLE motorcycles ADD COLUMN brand TEXT").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE motorcycles ADD COLUMN year TEXT").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE motorcycles ADD COLUMN color TEXT").run(); } catch(e) {}
    try { db.prepare("ALTER TABLE motorcycles ADD COLUMN chassis TEXT").run(); } catch(e) {}

  app.get("/api/workshop_purchases", authenticateToken, (req, res) => {
    const data = db.prepare("SELECT * FROM workshop_purchases WHERE user_id = ? ORDER BY purchase_date DESC").all(req.user!.id);
    res.json(data);
  });

  app.post("/api/workshop_purchases", authenticateToken, (req, res) => {
    const { description, purchase_date, total_value, details, installments } = req.body;
    const info = db.prepare("INSERT INTO workshop_purchases (user_id, description, purchase_date, total_value, details, installments) VALUES (?, ?, ?, ?, ?, ?)")
      .run(req.user!.id, description, purchase_date, total_value, details, JSON.stringify(installments));
    res.json({ id: parseInt(info.lastInsertRowid.toString()) });
  });

  app.delete("/api/workshop_purchases", authenticateToken, (req, res) => {
    try {
      db.prepare("DELETE FROM workshop_purchases WHERE user_id = ?").run(req.user!.id);
      res.json({ success: true });
    } catch (err) {
      console.error('SERVER ERROR (CLEAR):', err);
      res.status(500).json({ error: "Erro ao limpar histórico" });
    }
  });

  app.delete("/api/workshop_purchases/:id", authenticateToken, (req, res) => {
    try {
      const result = db.prepare("DELETE FROM workshop_purchases WHERE id = ? AND user_id = ?").run(req.params.id, req.user!.id);
      if (result.changes === 0) {
        return res.status(404).json({ error: "Registro não encontrado" });
      }
      res.json({ success: true });
    } catch (err) {
      console.error('SERVER ERROR (DELETE):', err);
      res.status(500).json({ error: "Erro ao excluir compra" });
    }
  });

  // Accounts Payable (Contas a Pagar) — exclui canceladas por padrão e integra saída ao Fluxo de Caixa ao quitar
  app.get("/api/accounts_payable", authenticateToken, (req, res) => {
    try {
      const includeCancelled = req.query.includeCancelled === 'true';
      const userRole = (req.user?.role || '').toUpperCase();
      const isAdminOrGerente = userRole === 'ADMIN' || userRole === 'GERENTE';
      const sql = includeCancelled
        ? "SELECT * FROM accounts_payable WHERE (user_id = ? OR ? = 1) ORDER BY due_date ASC"
        : "SELECT * FROM accounts_payable WHERE (user_id = ? OR ? = 1) AND cancelled_at IS NULL AND (status IS NULL OR status != 'Cancelado') ORDER BY due_date ASC";
      const data = db.prepare(sql).all(req.user!.id, isAdminOrGerente ? 1 : 0);
      res.json(data);
    } catch (err: any) {
      res.status(500).json({ error: "Erro ao carregar contas a pagar: " + err.message });
    }
  });

  app.post("/api/accounts_payable", authenticateToken, (req, res) => {
    try {
      const { fornecedor, valor, due_date, linha_digitavel, codigo_pix, status } = req.body;
      const info = db.prepare(`
        INSERT INTO accounts_payable (user_id, fornecedor, valor, due_date, linha_digitavel, codigo_pix, status)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(req.user!.id, fornecedor, valor, due_date, linha_digitavel, codigo_pix, status || 'Pendente');
      res.json({ id: parseInt(info.lastInsertRowid.toString()) });
    } catch (err: any) {
      res.status(500).json({ error: "Erro ao cadastrar conta a pagar: " + err.message });
    }
  });

  app.put("/api/accounts_payable/:id", authenticateToken, (req, res) => {
    try {
      const { fornecedor, valor, due_date, linha_digitavel, codigo_pix, status, paid_date, payment_method } = req.body;
      const existing = db.prepare("SELECT * FROM accounts_payable WHERE id = ?").get(req.params.id) as any;
      db.prepare(`
        UPDATE accounts_payable 
        SET fornecedor = ?, valor = ?, due_date = ?, linha_digitavel = ?, codigo_pix = ?, status = ?, paid_date = ?
        WHERE id = ?
      `).run(fornecedor, valor, due_date, linha_digitavel, codigo_pix, status, paid_date, req.params.id);

      // Integração automática com Fluxo de Caixa ao quitar conta a pagar (evita duplicação via payable_id)
      if (status === 'Pago' && existing && existing.status !== 'Pago' && Number(valor) > 0) {
        const alreadyLinked = db.prepare("SELECT id FROM cash_transactions WHERE payable_id = ? AND category = 'CONTA_A_PAGAR'").get(req.params.id);
        if (!alreadyLinked) {
          const openSession = db.prepare("SELECT id FROM cash_sessions WHERE status = 'Aberto' ORDER BY opened_at DESC LIMIT 1").get() as any;
          const normMethod = normalizePaymentMethod(payment_method || (codigo_pix ? 'Pix' : 'Dinheiro'));
          db.prepare(`
            INSERT INTO cash_transactions (user_id, session_id, type, amount, description, created_at, payment_method, category, payable_id, operator_name)
            VALUES (?, ?, 'Saída', ?, ?, ?, ?, 'CONTA_A_PAGAR', ?, ?)
          `).run(
            req.user!.id,
            openSession ? openSession.id : null,
            Number(valor),
            `Pagamento Fornecedor: ${fornecedor}`,
            paid_date || new Date().toISOString(),
            normMethod,
            Number(req.params.id),
            req.user?.name || req.user?.username || 'Operador'
          );
        }
      }
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: "Erro ao atualizar conta a pagar: " + err.message });
    }
  });

  // Cancelamento Idempotente, Atômico e Auditado de Contas a Pagar
  const handleCancelAccountsPayable = (req: Request, res: Response) => {
    const accountId = req.params.id;
    const reason = (req.body && req.body.reason) || req.query.reason || 'Cancelamento de conta a pagar';
    const correlationId = (req as any).correlationId;

    const account = db.prepare("SELECT * FROM accounts_payable WHERE id = ?").get(accountId) as any;
    if (!account) {
      return res.status(404).json({ error: "Conta a pagar não encontrada", correlation_id: correlationId });
    }

    if (account.status === 'Cancelado' || account.cancelled_at) {
      return res.json({ 
        success: true, 
        message: "Conta já cancelada anteriormente.", 
        alreadyCancelled: true,
        cancelled_at: account.cancelled_at,
        correlation_id: correlationId 
      });
    }

    try {
      const cancelTx = db.transaction(() => {
        const nowIso = new Date().toISOString();
        db.prepare(`
          UPDATE accounts_payable 
          SET status = 'Cancelado', 
              cancelled_at = ?, 
              cancelled_by = ?, 
              cancel_reason = ? 
          WHERE id = ?
        `).run(nowIso, req.user!.id, String(reason), accountId);

        logAudit({
          correlation_id: correlationId,
          user_id: req.user!.id,
          username: req.user!.username,
          role: req.user!.role,
          action: 'PAYABLE_CANCEL',
          module: 'Financeiro/ContasAPagar',
          record_id: accountId,
          before_state: {
            fornecedor: account.fornecedor,
            valor: account.valor,
            status: account.status
          },
          after_state: {
            status: 'Cancelado',
            cancelled_at: nowIso,
            cancelled_by: req.user!.id,
            cancel_reason: reason
          },
          reason: String(reason),
          ip_address: req.ip,
          user_agent: req.get('user-agent')
        });
      });

      cancelTx();

      return res.json({
        success: true,
        message: "Conta a pagar cancelada com sucesso.",
        correlation_id: correlationId
      });
    } catch (err: any) {
      console.error("[CANCEL PAYABLE ERROR]", err);
      return res.status(500).json({ error: "Erro ao cancelar conta a pagar: " + (err.message || err), correlation_id: correlationId });
    }
  };

  app.post("/api/accounts_payable/:id/cancel", authenticateToken, requirePermission('financial:manage'), handleCancelAccountsPayable);
  app.delete("/api/accounts_payable/:id", authenticateToken, requirePermission('financial:manage'), handleCancelAccountsPayable);

  // Helper to calculate module 10 checksum
  function modulo10(block: string) {
    let sum = 0;
    let weight = 2;
    for (let i = block.length - 1; i >= 0; i--) {
      let mul = parseInt(block[i], 10) * weight;
      if (mul >= 10) {
        mul = Math.floor(mul / 10) + (mul % 10);
      }
      sum += mul;
      weight = weight === 2 ? 1 : 2;
    }
    const rem = sum % 10;
    const dv = rem === 0 ? 0 : 10 - rem;
    return dv.toString();
  }

  // Helper to convert 44-digit ITF barcode to standard formatted 47/48-digit line
  function barcodeToLinhaDigitavel(barcode: string) {
    const clean = barcode.replace(/\D/g, "");
    if (clean.length !== 44) return barcode;
    
    if (clean[0] === '8') {
      // Utility bill 44 to 48 digits conversion
      let l1 = clean.substring(0, 11);
      let l2 = clean.substring(11, 22);
      let l3 = clean.substring(22, 33);
      let l4 = clean.substring(33, 44);
      
      let dv1 = modulo10(l1);
      let dv2 = modulo10(l2);
      let dv3 = modulo10(l3);
      let dv4 = modulo10(l4);
      
      return `${l1}${dv1}${l2}${dv2}${l3}${dv3}${l4}${dv4}`;
    }
    
    // Bank boleto
    const bank = clean.substring(0, 3);
    const currency = clean.substring(3, 4);
    const dv = clean.substring(4, 5);
    const factor = clean.substring(5, 9);
    const val = clean.substring(9, 19);
    const campLivre = clean.substring(19, 44);
    
    const b1 = bank + currency + campLivre.substring(0, 5);
    const dv1 = modulo10(b1);
    
    const b2 = campLivre.substring(5, 15);
    const dv2 = modulo10(b2);
    
    const b3 = campLivre.substring(15, 25);
    const dv3 = modulo10(b3);
    
    const b4 = dv;
    const b5 = factor + val;
    
    return `${b1}${dv1}${b2}${dv2}${b3}${dv3}${b4}${b5}`;
  }

  app.post("/api/public/parse-boleto", authenticateToken, async (req, res) => {
    const { fileContent, apiKey } = req.body;
    if (!fileContent) {
      return res.status(400).json({ error: "Nenhum arquivo enviado" });
    }

    try {
      const buffer = Buffer.from(fileContent, 'base64');
      const extractedData: any = {
        fornecedor: null,
        valor: null,
        data_vencimento: null,
        linha_digitavel: null,
        codigo_pix: null
      };

      // 1. Try decoding QR Code and ITF (1D Barcode) locally using zxing-wasm
      try {
        const results = await readBarcodesFromImageFile(new Blob([buffer]), {
          tryHarder: true,
          formats: ['ITF', 'QRCode']
        });

        if (results && results.length > 0) {
          for (const result of results) {
            if (result.format === 'QRCode' && result.text) {
              extractedData.codigo_pix = result.text;
              
              // Parse Pix EMV tags
              try {
                let i = 0;
                const tags: Record<string, string> = {};
                const pix = result.text;
                while (i < pix.length - 4) {
                  const tag = pix.substring(i, i + 2);
                  const lenStr = pix.substring(i + 2, i + 4);
                  const len = parseInt(lenStr, 10);
                  if (isNaN(len)) break;
                  const val = pix.substring(i + 4, i + 4 + len);
                  tags[tag] = val;
                  i += 4 + len;
                }
                if (tags["59"]) {
                  extractedData.fornecedor = tags["59"];
                }
                if (tags["54"] && !extractedData.valor) {
                  extractedData.valor = parseFloat(tags["54"]);
                }
              } catch (e) {
                console.error("Error parsing Pix tags:", e);
              }
            } else if (result.format === 'ITF' && result.text) {
              const clean = result.text.replace(/\D/g, "");
              if (clean.length === 44) {
                extractedData.linha_digitavel = barcodeToLinhaDigitavel(clean);
                
                // Extract due date and value from 44-digit ITF
                try {
                  if (clean[0] === '8') {
                    const valCents = parseInt(clean.substring(4, 15), 10);
                    if (!isNaN(valCents)) {
                      extractedData.valor = valCents / 100;
                    }
                  } else {
                    const factor = parseInt(clean.substring(5, 9), 10);
                    const valCents = parseInt(clean.substring(9, 19), 10);
                    
                    if (!isNaN(valCents) && !extractedData.valor) {
                      extractedData.valor = valCents / 100;
                    }
                    
                    if (!isNaN(factor) && factor > 0 && !extractedData.data_vencimento) {
                      let baseDate = new Date(1997, 9, 7);
                      baseDate.setDate(baseDate.getDate() + factor);
                      extractedData.data_vencimento = baseDate.toISOString().split('T')[0];
                    }
                  }
                } catch (err) {
                  console.error("Error parsing ITF fields:", err);
                }
              }
            }
          }
        }
      } catch (err) {
        console.error("Local ZXing barcode scan failed:", err);
      }

      // 2. Try calling Gemini API as backup to extract full data
      const geminiKey = apiKey || process.env.GEMINI_API_KEY;
      if (geminiKey && (!extractedData.fornecedor || !extractedData.valor || !extractedData.data_vencimento)) {
        try {
          const ai = new GoogleGenAI({ apiKey: geminiKey });
          const response = await ai.models.generateContent({
            model: 'gemini-2.5-flash',
            contents: [
              'Extraia as seguintes informações do boleto bancário (fornecedor/beneficiário, valor, data de vencimento formatada como AAAA-MM-DD, linha digitável, e código pix copia e cola se houver). Forneça o resultado estritamente no formato JSON: {"fornecedor": string|null, "valor": number|null, "data_vencimento": string|null, "linha_digitavel": string|null, "codigo_pix": string|null}',
              {
                inlineData: {
                  mimeType: 'image/jpeg',
                  data: fileContent
                }
              }
            ],
            config: {
              responseMimeType: 'application/json',
            }
          });

          if (response.text) {
            const parsed = JSON.parse(response.text.trim());
            if (parsed.fornecedor && !extractedData.fornecedor) extractedData.fornecedor = parsed.fornecedor;
            if (parsed.valor && !extractedData.valor) extractedData.valor = parsed.valor;
            if (parsed.data_vencimento && !extractedData.data_vencimento) extractedData.data_vencimento = parsed.data_vencimento;
            if (parsed.linha_digitavel && !extractedData.linha_digitavel) extractedData.linha_digitavel = parsed.linha_digitavel;
            if (parsed.codigo_pix && !extractedData.codigo_pix) extractedData.codigo_pix = parsed.codigo_pix;
          }
        } catch (geminiErr) {
          console.error("Gemini API call failed:", geminiErr);
        }
      }

      // 3. Fallback: Parse Linha Digitável if present to extract value and due date
      if (extractedData.linha_digitavel && (!extractedData.valor || !extractedData.data_vencimento)) {
        try {
          const clean = extractedData.linha_digitavel.replace(/\D/g, "");
          if (clean.length === 47) {
            const factor = parseInt(clean.substring(33, 37), 10);
            const valCents = parseInt(clean.substring(37, 47), 10);
            
            if (!extractedData.valor && !isNaN(valCents)) {
              extractedData.valor = valCents / 100;
            }
            
            if (!extractedData.data_vencimento && !isNaN(factor) && factor > 0) {
              let baseDate = new Date(1997, 9, 7);
              let days = factor;
              if (factor >= 1000 && factor < 5000) {
                days += 9000;
              }
              baseDate.setDate(baseDate.getDate() + days);
              extractedData.data_vencimento = baseDate.toISOString().split('T')[0];
            }
          }
        } catch (err) {
          console.error("Error parsing clean linha digitável:", err);
        }
      }

      res.json(extractedData);
    } catch (err: any) {
      console.error("Boleto parsing error:", err);
      res.status(500).json({ error: "Erro ao processar boleto: " + err.message });
    }
  });

  app.delete("/api/purchase_orders/:id", authenticateToken, (req, res) => {
    try {
      db.prepare("DELETE FROM purchase_orders WHERE id = ? AND user_id = ?").run(req.params.id, req.user!.id);
      res.json({ success: true });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Erro ao excluir pedido" });
    }
  });

  // Cash Sessions & Transactions
  app.get("/api/cash_sessions", authenticateToken, (req, res) => {
    try {
      const userRole = (req.user?.role || '').toUpperCase();
      const isAdminOrGerente = userRole === 'ADMIN' || userRole === 'GERENTE';
      const rows = db.prepare(`
        SELECT * FROM cash_sessions 
        WHERE (user_id = ? OR ? = 1) 
        ORDER BY opened_at DESC
      `).all(req.user!.id, isAdminOrGerente ? 1 : 0);
      res.json(rows);
    } catch (err: any) {
      console.error("[GET /api/cash_sessions Error]", err);
      res.status(500).json({ error: err.message || "Erro ao buscar sessões de caixa" });
    }
  });

  app.post("/api/cash_sessions", authenticateToken, (req, res) => {
    try {
      try { db.exec("ALTER TABLE cash_sessions ADD COLUMN notes TEXT"); } catch (e) {}
      try { db.exec("ALTER TABLE cash_sessions ADD COLUMN expected_balance REAL DEFAULT 0"); } catch (e) {}

      const { id, opened_at, opening_balance, status, notes } = req.body;
      const openDate = opened_at || new Date().toISOString();
      const openBal = parseFloat(opening_balance) || 0;
      const sessionStatus = status || 'Aberto';
      const sessionNotes = notes || '';

      const numId = parseInt(id, 10);
      let result;
      if (!isNaN(numId) && numId > 0 && String(numId) === String(id)) {
        result = db.prepare(`
          INSERT INTO cash_sessions (id, user_id, opened_at, opening_balance, status, notes) 
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(numId, req.user!.id, openDate, openBal, sessionStatus, sessionNotes);
      } else {
        result = db.prepare(`
          INSERT INTO cash_sessions (user_id, opened_at, opening_balance, status, notes) 
          VALUES (?, ?, ?, ?, ?)
        `).run(req.user!.id, openDate, openBal, sessionStatus, sessionNotes);
      }

      res.json({ success: true, id: result.lastInsertRowid });
    } catch (err: any) {
      console.error("[POST /api/cash_sessions Error]", err);
      res.status(500).json({ error: err.message || "Erro ao abrir caixa no servidor" });
    }
  });

  app.put("/api/cash_sessions/:id", authenticateToken, (req, res) => {
    try {
      try { db.exec("ALTER TABLE cash_sessions ADD COLUMN expected_balance REAL DEFAULT 0"); } catch (e) {}

      const { closed_at, closing_balance, expected_balance, status } = req.body;
      const userRole = (req.user?.role || '').toUpperCase();
      const isAdminOrGerente = userRole === 'ADMIN' || userRole === 'GERENTE';

      db.prepare(`
        UPDATE cash_sessions 
        SET closed_at = ?, closing_balance = ?, expected_balance = ?, status = ? 
        WHERE id = ? AND (user_id = ? OR ? = 1)
      `).run(
        closed_at || new Date().toISOString(),
        parseFloat(closing_balance) || 0,
        parseFloat(expected_balance) || 0,
        status || 'Fechado',
        req.params.id,
        req.user!.id,
        isAdminOrGerente ? 1 : 0
      );
      res.json({ success: true });
    } catch (err: any) {
      console.error("[PUT /api/cash_sessions/:id Error]", err);
      res.status(500).json({ error: err.message || "Erro ao fechar caixa no servidor" });
    }
  });

  app.get("/api/cash_transactions", authenticateToken, (req, res) => {
    try {
      const userRole = (req.user?.role || '').toUpperCase();
      const isAdminOrGerente = userRole === 'ADMIN' || userRole === 'GERENTE';
      const txs = db.prepare(`
        SELECT * FROM cash_transactions 
        WHERE (user_id = ? OR ? = 1) 
        ORDER BY created_at DESC
      `).all(req.user!.id, isAdminOrGerente ? 1 : 0);
      res.json(txs);
    } catch (err: any) {
      console.error("[GET /api/cash_transactions Error]", err);
      res.status(500).json({ error: err.message || "Erro ao buscar movimentações de caixa" });
    }
  });

  app.post("/api/cash_transactions", authenticateToken, (req, res) => {
    try {
      const { id, session_id, type, amount, description, date, payment_method, category } = req.body;
      const normType = (type === 'Suprimento' || type === 'Entrada') ? 'Entrada' : 'Saída';
      const normCategory = category || (type === 'Suprimento' ? 'SUPRIMENTO' : type === 'Sangria' ? 'SANGRIA' : 'MOVIMENTACAO');
      const normMethod = normalizePaymentMethod(payment_method || 'Dinheiro');
      const operatorName = req.user?.name || req.user?.username || 'Operador';
      const numId = parseInt(id, 10);
      let result;
      if (!isNaN(numId) && numId > 0 && String(numId) === String(id)) {
        result = db.prepare(`
          INSERT INTO cash_transactions (id, user_id, session_id, type, amount, description, created_at, payment_method, category, operator_name) 
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(numId, req.user!.id, session_id || null, normType, parseFloat(amount) || 0, description || '', date || new Date().toISOString(), normMethod, normCategory, operatorName);
      } else {
        result = db.prepare(`
          INSERT INTO cash_transactions (user_id, session_id, type, amount, description, created_at, payment_method, category, operator_name) 
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(req.user!.id, session_id || null, normType, parseFloat(amount) || 0, description || '', date || new Date().toISOString(), normMethod, normCategory, operatorName);
      }
      res.json({ success: true, id: result.lastInsertRowid });
    } catch (err: any) {
      console.error("[POST /api/cash_transactions Error]", err);
      res.status(500).json({ error: err.message || "Erro ao registrar movimentação de caixa" });
    }
  });

  // Servir imagens / links curtos com altíssima performance e cache HTTP
  app.get("/s/:code", (req, res) => {
    try {
      const code = req.params.code;
      const data = db.prepare("SELECT url FROM short_links WHERE code = ?").get(code) as any;
      if (!data || !data.url) {
        return res.status(404).send("Imagem não encontrada");
      }
      
      const url = data.url;
      if (url.startsWith("data:")) {
        const matches = url.match(/^data:([A-Za-z0-9\/\-+.]+);base64,(.+)$/);
        if (matches && matches.length === 3) {
          const contentType = matches[1];
          const imgBuffer = Buffer.from(matches[2], 'base64');
          res.setHeader('Content-Type', contentType);
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          return res.send(imgBuffer);
        }
      }
      return res.redirect(url);
    } catch (err: any) {
      console.error("Erro ao servir /s/:code", err);
      res.status(500).send("Erro interno");
    }
  });

  // Short Links System
  app.get("/api/short_links/:code", (req, res) => {
    const data = db.prepare("SELECT url FROM short_links WHERE code = ?").get(req.params.code) as any;
    if (data) {
      // In standalone local mode, we return the JSON or can redirect
      if (req.headers.accept?.includes('application/json')) {
        res.json({ url: data.url });
      } else {
        res.redirect(data.url);
      }
    } else {
      res.status(404).send("Link não encontrado");
    }
  });

  app.post("/api/short_links", (req, res) => {
    const { code, url } = req.body;
    db.prepare("INSERT OR REPLACE INTO short_links (code, url) VALUES (?, ?)").run(code, url);
    res.json({ success: true });
  });
  app.get("/api/short_links", async (req, res) => {
    const { codes } = req.query as any;
    if (!codes) return res.json([]);
    const codesList = codes.split(',');
    const placeholders = codesList.map(() => '?').join(',');
    const data = db.prepare(`SELECT * FROM short_links WHERE code IN (${placeholders})`).all(...codesList);
    res.json(data);
  });

  // Image Upload
  app.post("/api/upload", authenticateToken, (req, res) => {
    const { fileName, fileContent } = req.body;
    const buffer = Buffer.from(fileContent, 'base64');
    const filename = `${Date.now()}_${fileName}`;
    const uploadDir = path.join(__dirname, 'public', 'uploads');
    if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
    fs.writeFileSync(path.join(uploadDir, filename), buffer);
    res.json({ url: `/uploads/${filename}` });
  });

  // Dashboard Stats
  app.get("/api/dashboard/stats", authenticateToken, (req, res) => {
    const productsCount = db.prepare("SELECT COUNT(*) as count FROM products WHERE user_id = ?").get(req.user!.id) as any;
    const customersCount = db.prepare("SELECT COUNT(*) as count FROM customers WHERE user_id = ?").get(req.user!.id) as any;
    const salesTotal = db.prepare("SELECT SUM(total) as total FROM sales WHERE user_id = ?").get(req.user!.id) as any;
    res.json({ 
      products: productsCount.count, 
      customers: customersCount.count, 
      revenue: salesTotal.total || 0,
      openServiceOrders: 0
    });
  });

  // Seed inicial seguro: exige ADMIN_INITIAL_PASSWORD caso nenhum usuário exista
  const userCount = db.prepare("SELECT COUNT(*) as count FROM users").get() as any;
  if (userCount.count === 0) {
    const initialPassword = String(process.env.ADMIN_INITIAL_PASSWORD || "").trim();
    if (initialPassword.length < 12) {
      throw new Error(
        "Inicialização bloqueada por segurança: defina ADMIN_INITIAL_PASSWORD com no mínimo 12 caracteres."
      );
    }
    const hashedPassword = bcrypt.hashSync(initialPassword, 12);
    db.prepare("INSERT INTO users (username, password, role, active, session_version) VALUES (?, ?, 'ADMIN', 1, 1)").run("admin", hashedPassword);
    console.log("[AUTH] Administrador inicial criado via ADMIN_INITIAL_PASSWORD.");
  }

  // Vite middleware for development

  // Global Error Handler for API
  app.use((err: any, req: Request, res: Response, next: NextFunction) => {
    console.error(`[FATAL ERROR] ${req.method} ${req.url}:`, err);
    res.status(500).json({ 
      error: err.message || "Erro interno no servidor",
      details: err.stack 
    });
  });

  // FASE 9: Motor de Automação de Cobrança e Revisão Geral de Clientes (FONTE ÚNICA DE VERDADE — Idempotente)
  const runCreditAutomationEngine = () => {
    try {
      console.log("[Credit Engine] Rodando revisão completa de crédito e bloqueio de clientes (Fonte Única)...");
      const todayYMD = getTodayYMD();

      // 1. Busca todos os clientes cadastrados COM colunas manual_unblocked e blocked_for_sales
      const allCustomers = db.prepare(`
        SELECT id, name, user_id, credit_status, credit_block_reason, manual_unblocked, blocked_for_sales
        FROM customers
      `).all() as any[];

      const debtMap = financialService.getCustomerDebtMap();

      const updateBlockStmt = db.prepare("UPDATE customers SET credit_status = 'BLOQUEADO_AUTOMATICAMENTE', blocked_for_sales = 1, credit_block_reason = ?, credit_blocked_at = CURRENT_TIMESTAMP WHERE id = ?");
      const updateUnblockStmt = db.prepare("UPDATE customers SET credit_status = 'LIBERADO', blocked_for_sales = 0, credit_block_reason = NULL, credit_blocked_at = NULL, credit_blocked_by = NULL WHERE id = ?");
      const historyStmt = db.prepare("INSERT INTO collection_history (user_id, customer_id, action_type, message) VALUES (?, ?, ?, ?)");

      let blockedCount = 0;
      let unblockedCount = 0;

      db.transaction(() => {
        for (const cust of allCustomers) {
          // Respeita rigorosamente decisões manuais de bloqueio ou desbloqueio
          if (
            cust.manual_unblocked === 1 ||
            cust.credit_status === 'DESBLOQUEADO' ||
            cust.credit_status === 'LIBERADO_MANUAL' ||
            cust.credit_status === 'BLOQUEADO' ||
            cust.credit_status === 'BLOQUEADO_MANUAL'
          ) {
            continue;
          }

          const debt = debtMap.get(Number(cust.id));
          const maxOverdueDays = debt ? debt.max_overdue_days : 0;

          if (maxOverdueDays > 30) {
            if (cust.credit_status !== 'BLOQUEADO_AUTOMATICAMENTE') {
              const reason = `Débito com ${maxOverdueDays} dias de atraso (referência: ${todayYMD}).`;
              updateBlockStmt.run(reason, cust.id);
              historyStmt.run(cust.user_id || 1, cust.id, 'Bloqueio Automático', `Sistema: Cliente bloqueado automaticamente por possuir dívida vencida há ${maxOverdueDays} dias.`);
              blockedCount++;
            }
          } else {
            if (cust.credit_status && (cust.credit_status === 'BLOQUEADO_AUTOMATICAMENTE' || cust.credit_status === 'BLOQUEADO_AUTOMATICO')) {
              updateUnblockStmt.run(cust.id);
              historyStmt.run(cust.user_id || 1, cust.id, 'Liberação Automática', `Sistema: Cliente liberado automaticamente (sem débitos com mais de 30 dias de atraso).`);
              unblockedCount++;
            }
          }
        }
      })();

      console.log(`[Credit Engine] Revisão concluída. Desbloqueados: ${unblockedCount} | Bloqueados (+30d): ${blockedCount}`);
    } catch (err) {
      console.error("[Credit Engine] Erro na automação de crédito:", err);
    }
  };

  // Run engine immediately on startup, and then every 1 hour (3600000 ms)
  runCreditAutomationEngine();
  setInterval(runCreditAutomationEngine, 60 * 60 * 1000);

  // Endpoint for testing/triggering manually
  app.post("/api/admin/trigger-credit-engine", authenticateToken, (req, res) => {
    runCreditAutomationEngine();
    res.json({ success: true, message: "Motor de crédito executado com sucesso." });
  });

  // ==========================================
  // AGENDAMENTOS E PÁTIO API
  // ==========================================

  app.get("/api/agendamentos", authenticateToken, (req, res) => {
    try {
      const { status, view } = req.query;
      let query = `
        SELECT a.*, c.name as customer_name, c.whatsapp, 
               m.model as moto_model, m.plate as moto_plate, m.brand as moto_brand, m.color as moto_color
        FROM agendamentos a
        JOIN customers c ON a.cliente_id = c.id
        LEFT JOIN motorcycles m ON a.motorcycle_id = m.id
        WHERE a.user_id = ?
      `;
      const params: any[] = [req.user!.id];

      if (status && status !== 'Todos') {
        if (status === 'Na Oficina') {
          query += " AND a.data_entrada IS NOT NULL AND a.data_saida IS NULL";
        } else if (status === 'Para Buscar') {
          query += " AND a.modo_chegada = 'KOMBAT_BUSCA' AND a.status IN ('AGENDADA', 'AGUARDANDO BUSCA', 'SAINDO PARA BUSCAR')";
        } else if (status === 'Atrasadas') {
          // Atrasadas handled in frontend for flexibility
        } else {
          query += " AND a.status = ?";
          params.push(status);
        }
      }

      query += " ORDER BY a.data_agendamento ASC, a.horario_agendamento ASC";
      
      const results = db.prepare(query).all(...params);
      res.json(results);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.post("/api/agendamentos", authenticateToken, (req, res) => {
    try {
      const b = req.body;
      const stmt = db.prepare(`
        INSERT INTO agendamentos (
          user_id, cliente_id, motorcycle_id, data_agendamento, horario_agendamento, 
          previsao_conclusao, prioridade, modo_chegada, endereco_busca, bairro_busca, 
          cidade_busca, referencia_busca, responsavel_busca, solicitacao_cliente, 
          observacoes_internas, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const info = stmt.run(
        req.user!.id, b.cliente_id, b.motorcycle_id || null, b.data_agendamento, b.horario_agendamento,
        b.previsao_conclusao, b.prioridade || 'NORMAL', b.modo_chegada || 'CLIENTE_LEVA', b.endereco_busca, b.bairro_busca,
        b.cidade_busca, b.referencia_busca, b.responsavel_busca, b.solicitacao_cliente,
        b.observacoes_internas, 'AGENDADA'
      );

      db.prepare("INSERT INTO agendamento_history (agendamento_id, user_id, status_novo, observacao) VALUES (?, ?, ?, ?)").run(
        info.lastInsertRowid, req.user!.id, 'AGENDADA', 'Agendamento criado.'
      );

      res.json({ id: info.lastInsertRowid, success: true });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.put("/api/agendamentos/:id/status", authenticateToken, (req, res) => {
    try {
      const { id } = req.params;
      const { status, motivo_paralisacao, isEntrada, isSaida, tipo_saida, responsavel_saida } = req.body;
      
      const current = db.prepare("SELECT * FROM agendamentos WHERE id = ? AND user_id = ?").get(id, req.user!.id) as any;
      if (!current) return res.status(404).json({ error: "Agendamento não encontrado" });

      const updates: string[] = ["status = ?", "motivo_paralisacao = ?"];
      const params: any[] = [status, motivo_paralisacao];

      if (isEntrada && !current.data_entrada) {
        updates.push("data_entrada = ?");
        params.push(new Date().toISOString());
      }

      if (isSaida && !current.data_saida) {
        updates.push("data_saida = ?");
        params.push(new Date().toISOString());
        updates.push("tipo_saida = ?");
        params.push(tipo_saida);
        updates.push("responsavel_saida = ?");
        params.push(responsavel_saida);
      }

      updates.push("updated_at = CURRENT_TIMESTAMP");
      params.push(id, req.user!.id);

      db.prepare(`UPDATE agendamentos SET ${updates.join(", ")} WHERE id = ? AND user_id = ?`).run(...params);

      if (current.status !== status) {
         db.prepare("INSERT INTO agendamento_history (agendamento_id, user_id, status_anterior, status_novo) VALUES (?, ?, ?, ?)").run(
           id, req.user!.id, current.status, status
         );
      }

      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.put("/api/agendamentos/:id", authenticateToken, (req, res) => {
    try {
      const { id } = req.params;
      const b = req.body;
      const stmt = db.prepare(`
        UPDATE agendamentos SET
          cliente_id = ?, motorcycle_id = ?, data_agendamento = ?, horario_agendamento = ?, 
          previsao_conclusao = ?, prioridade = ?, modo_chegada = ?, endereco_busca = ?, bairro_busca = ?, 
          cidade_busca = ?, referencia_busca = ?, responsavel_busca = ?, solicitacao_cliente = ?, 
          observacoes_internas = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND user_id = ?
      `);
      stmt.run(
        b.cliente_id, b.motorcycle_id || null, b.data_agendamento, b.horario_agendamento,
        b.previsao_conclusao, b.prioridade, b.modo_chegada, b.endereco_busca, b.bairro_busca,
        b.cidade_busca, b.referencia_busca, b.responsavel_busca, b.solicitacao_cliente,
        b.observacoes_internas, id, req.user!.id
      );
      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.get("/api/agendamentos/:id/history", authenticateToken, (req, res) => {
    try {
      const rows = db.prepare(`
        SELECT 
          h.*, 
          COALESCE(h.created_at, h.data_alteracao, CURRENT_TIMESTAMP) as created_at,
          COALESCE(u.username, 'Sistema') as user_name 
        FROM agendamento_history h
        LEFT JOIN users u ON h.user_id = u.id
        WHERE h.agendamento_id = ?
        ORDER BY h.id DESC
      `).all(req.params.id);
      res.json(rows || []);
    } catch (error: any) {
      console.error("[AGENDAMENTOS] Erro ao buscar histórico:", error);
      res.status(500).json({ error: error.message, rows: [] });
    }
  });

  app.post("/api/agendamentos/:id/os", authenticateToken, (req, res) => {
    try {
      const { id } = req.params;
      const ag = db.prepare(`
        SELECT a.*, c.name as customer_name, m.model as moto_model, m.plate as moto_plate, m.current_km, m.brand as moto_brand
        FROM agendamentos a 
        JOIN customers c ON a.cliente_id = c.id
        LEFT JOIN motorcycles m ON a.motorcycle_id = m.id
        WHERE a.id = ? AND a.user_id = ?
      `).get(id, req.user!.id) as any;

      if (!ag) return res.status(404).json({ error: "Agendamento não encontrado" });

      const newId = Date.now().toString() + Math.floor(Math.random() * 1000).toString();
      const motoDetails = `${ag.moto_brand || ''} ${ag.moto_model || ''} - ${ag.moto_plate || ''}`.trim();

      db.prepare(`
        INSERT INTO sales (
          id, user_id, customer_id, customer_name, type, status, 
          moto_details, motorcycle_id, motorcycle_km, service_description, total,
          labor_value, commission
        ) VALUES (?, ?, ?, ?, 'Oficina', 'Aberto', ?, ?, ?, ?, 0, 0, 0)
      `).run(
        newId, req.user!.id, ag.cliente_id, ag.customer_name, 
        motoDetails, ag.motorcycle_id, ag.current_km || 0, ag.solicitacao_cliente
      );

      db.prepare("UPDATE agendamentos SET sale_id = ? WHERE id = ?").run(newId, id);

      db.prepare("INSERT INTO agendamento_history (agendamento_id, user_id, status_novo, observacao) VALUES (?, ?, ?, ?)").run(
        id, req.user!.id, ag.status, `Ordem de Serviço ${newId} criada.`
      );

      res.json({ success: true, sale_id: newId });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // ==========================================
  // ESTORNO CONTÁBIL DE CAIXA (Idempotente e Auditado)
  // ==========================================
  app.post("/api/cash_transactions/:id/reverse", authenticateToken, requirePermission('financial:manage'), (req, res) => {
    const txId = req.params.id;
    const { reason } = req.body;
    const correlationId = (req as any).correlationId;

    const originalTx = db.prepare("SELECT * FROM cash_transactions WHERE id = ?").get(txId) as any;
    if (!originalTx) {
      return res.status(404).json({ error: "Lançamento de caixa não encontrado.", correlation_id: correlationId });
    }

    if (originalTx.is_reversed === 1) {
      return res.status(400).json({ error: "Este lançamento já foi estornado anteriormente.", correlation_id: correlationId });
    }

    try {
      let reversalId: any = null;
      const oppositeType = originalTx.type === 'Entrada' ? 'Saída' : 'Entrada';
      const reversalDesc = `[ESTORNO #${originalTx.id}] ${reason || originalTx.description || 'Estorno manual de caixa'}`;

      const runTx = db.transaction(() => {
        const insertResult = db.prepare(`
          INSERT INTO cash_transactions (user_id, session_id, type, amount, description, reversed_from_id, created_at)
          VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        `).run(
          req.user!.id,
          originalTx.session_id,
          oppositeType,
          originalTx.amount,
          reversalDesc,
          originalTx.id
        );
        reversalId = insertResult.lastInsertRowid;

        db.prepare("UPDATE cash_transactions SET is_reversed = 1 WHERE id = ?").run(originalTx.id);

        logAudit({
          correlation_id: correlationId,
          user_id: req.user!.id,
          username: req.user!.username,
          role: req.user!.role,
          action: 'CASH_REVERSAL',
          module: 'Financeiro/Caixa',
          record_id: txId,
          before_state: {
            type: originalTx.type,
            amount: originalTx.amount,
            description: originalTx.description
          },
          after_state: {
            reversal_transaction_id: reversalId,
            oppositeType,
            amount: originalTx.amount,
            reason
          },
          reason: String(reason || 'Estorno contábil de caixa'),
          ip_address: req.ip,
          user_agent: req.get('user-agent')
        });
      });

      runTx();

      res.json({ 
        success: true, 
        message: "Lançamento estornado com sucesso.", 
        reversal_id: reversalId,
        correlation_id: correlationId 
      });
    } catch (err: any) {
      console.error("[CASH REVERSAL ERROR]", err);
      res.status(500).json({ error: "Erro ao processar estorno de caixa: " + (err.message || err), correlation_id: correlationId });
    }
  });

  // ==========================================
  // TOKENS DE ACESSO DE USO ÚNICO (Boletos & Documentos)
  // ==========================================
  app.post("/api/boletos/generate-token", authenticateToken, (req, res) => {
    const { doc_type, doc_id, validity_minutes } = req.body;
    if (!doc_type || !doc_id) {
      return res.status(400).json({ error: "doc_type e doc_id são obrigatórios" });
    }

    try {
      const tokenId = crypto.randomUUID();
      const minutes = parseInt(validity_minutes) || 120;
      const expiresAt = new Date(Date.now() + minutes * 60 * 1000).toISOString();

      db.prepare(`
        INSERT INTO single_use_tokens (id, doc_type, doc_id, expires_at)
        VALUES (?, ?, ?, ?)
      `).run(tokenId, String(doc_type), String(doc_id), expiresAt);

      const baseUrl = `${req.protocol}://${req.get('host')}`;
      const accessUrl = `${baseUrl}/api/public/doc-access/${tokenId}`;

      res.json({
        token: tokenId,
        expires_at: expiresAt,
        access_url: accessUrl
      });
    } catch (err: any) {
      res.status(500).json({ error: "Erro ao gerar token de visualização única: " + err.message });
    }
  });

  app.get("/api/public/doc-access/:tokenId", (req, res) => {
    const { tokenId } = req.params;
    try {
      const tokenRecord = db.prepare("SELECT * FROM single_use_tokens WHERE id = ?").get(tokenId) as any;
      if (!tokenRecord) {
        return res.status(404).json({ error: "Token de visualização não encontrado ou inválido." });
      }

      if (tokenRecord.used_at) {
        return res.status(410).json({ 
          error: "Acesso expirado: este link de uso único já foi utilizado anteriormente.",
          used_at: tokenRecord.used_at
        });
      }

      const now = new Date();
      if (new Date(tokenRecord.expires_at) < now) {
        return res.status(410).json({ error: "Acesso expirado: o tempo limite deste link de visualização esgotou." });
      }

      // Marcar uso atômico
      db.prepare("UPDATE single_use_tokens SET used_at = ? WHERE id = ?").run(now.toISOString(), tokenId);

      if (tokenRecord.doc_type === 'boleto' || tokenRecord.doc_type === 'payable') {
        const doc = db.prepare("SELECT id, fornecedor, valor, due_date, linha_digitavel, codigo_pix, status FROM accounts_payable WHERE id = ?").get(tokenRecord.doc_id) as any;
        if (!doc) return res.status(404).json({ error: "Documento não localizado." });
        return res.json({ success: true, doc_type: tokenRecord.doc_type, data: doc });
      } else if (tokenRecord.doc_type === 'sale') {
        const sale = db.prepare("SELECT id, total, status, payment_method, date, due_date, customer_name FROM sales WHERE id = ?").get(tokenRecord.doc_id) as any;
        const items = db.prepare("SELECT description, quantity, price, type FROM sale_items WHERE sale_id = ?").all(tokenRecord.doc_id);
        if (!sale) return res.status(404).json({ error: "Venda não localizada." });
        return res.json({ success: true, doc_type: 'sale', sale, items });
      }

      res.json({ success: true, message: "Token validado com sucesso.", doc_id: tokenRecord.doc_id });
    } catch (err: any) {
      res.status(500).json({ error: "Erro ao processar token de visualização: " + err.message });
    }
  });

  // ==========================================
  // AUDIT LOGS & BACKUP EXPORT (Apenas ADMIN)
  // ==========================================
  app.get("/api/audit-logs", authenticateToken, (req, res) => {
    if (req.user!.role !== 'ADMIN') {
      return res.status(403).json({ error: "Acesso restrito a Administradores." });
    }
    try {
      const { limit = 50, offset = 0, module, correlation_id } = req.query as any;
      let query = "SELECT * FROM audit_logs WHERE 1=1";
      const params: any[] = [];
      if (module) {
        query += " AND module = ?";
        params.push(module);
      }
      if (correlation_id) {
        query += " AND correlation_id = ?";
        params.push(correlation_id);
      }
      query += " ORDER BY created_at DESC LIMIT ? OFFSET ?";
      params.push(Math.min(parseInt(limit) || 50, 200), parseInt(offset) || 0);

      const logs = db.prepare(query).all(...params);
      res.json(logs);
    } catch (err: any) {
      res.status(500).json({ error: "Erro ao consultar logs de auditoria: " + err.message });
    }
  });

  app.get("/api/admin/backup/export", authenticateToken, (req, res) => {
    if (req.user!.role !== 'ADMIN') {
      return res.status(403).json({ error: "Acesso restrito a Administradores." });
    }
    try {
      const activeDbPath = process.env.DB_PATH || "./kombat_moto_backup.db";
      const resolvedPath = path.resolve(activeDbPath);
      if (!fs.existsSync(resolvedPath)) {
        return res.status(404).json({ error: "Arquivo de banco de dados não localizado." });
      }

      const dateStr = new Date().toISOString().split('T')[0];
      const exportFileName = `kombat_backup_producao_${dateStr}.db`;

      logAudit({
        correlation_id: (req as any).correlationId,
        user_id: req.user!.id,
        username: req.user!.username,
        role: req.user!.role,
        action: 'BACKUP_EXPORT',
        module: 'Segurança/Backup',
        reason: 'Exportação manual de backup SQLite solicitada pelo Administrador para armazenamento externo',
        ip_address: req.ip,
        user_agent: req.get('user-agent')
      });

      res.download(resolvedPath, exportFileName);
    } catch (err: any) {
      res.status(500).json({ error: "Erro ao exportar backup: " + err.message });
    }
  });

  // Global Error Handler Middleware
  app.use((err: any, req: Request, res: Response, next: NextFunction) => {
    const correlationId = (req as any).correlationId || '-';
    console.error(`[UNHANDLED ERROR] [${correlationId}]`, err);
    res.status(500).json({
      error: "Erro interno no servidor ao processar a solicitação.",
      correlation_id: correlationId
    });
  });

  // Serve frontend (MUST BE LAST ROUTE)
  const isProduction = process.env.NODE_ENV === "production" || fs.existsSync(path.join(__dirname, "dist", "index.html"));
  if (!isProduction) {
    const vite = await createViteServer({
      server: { 
        middlewareMode: true,
        host: '0.0.0.0',
        hmr: { port: 24678 }
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.join(__dirname, "dist")));
    app.get("*", (req, res) => {
      const indexPath = path.join(__dirname, "dist", "index.html");
      // Server-side Open Graph + JSON-LD SEO injection for public product & catalog URLs
      if (req.path.startsWith('/catalogo')) {
        try {
          let html = fs.readFileSync(indexPath, 'utf-8');
          const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'https';
          const baseUrl = `${proto}://${req.get('host')}`;
          const settings = catalogService.getSettings();
          let title = `${settings.store_name} — Catálogo Digital Oficial`;
          let desc = settings.banner_subtitle || 'Peças, acessórios e oficina especializada em motos.';
          let ogImg = '';
          let canonical = `${baseUrl}${req.path}`;
          let jsonLd = '';

          const prodMatch = req.path.match(/^\/catalogo\/produto\/([^/]+)/);
          if (prodMatch) {
            const found = catalogService.getPublicProductBySlugOrId(baseUrl, decodeURIComponent(prodMatch[1]));
            if (found?.product) {
              const p = found.product;
              const priceStr = p.price_on_request ? 'Sob consulta' : `R$ ${Number(p.price || 0).toFixed(2).replace('.', ',')}`;
              title = `${p.name} | ${settings.store_name}`;
              desc = `${p.brand ? `${p.brand} • ` : ''}${p.application_summary ? `${p.application_summary} • ` : ''}${priceStr} — Confira no catálogo oficial da ${settings.store_name}.`;
              ogImg = p.image_url || '';
              canonical = `${baseUrl}/catalogo/produto/${p.slug}`;
              jsonLd = `<script type="application/ld+json">${JSON.stringify({
                '@context': 'https://schema.org',
                '@type': 'Product',
                name: p.name,
                sku: p.sku || String(p.id),
                brand: p.brand ? { '@type': 'Brand', name: p.brand } : undefined,
                image: p.images || [],
                description: desc,
                offers: {
                  '@type': 'Offer',
                  priceCurrency: 'BRL',
                  price: p.price,
                  availability: p.available ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
                  url: canonical
                }
              })}</script>`;
            }
          }

          const esc = (s: string) => String(s || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
          const metaTags = [
            `<title>${esc(title)}</title>`,
            `<meta name="description" content="${esc(desc)}" />`,
            `<link rel="canonical" href="${esc(canonical)}" />`,
            `<meta property="og:type" content="${prodMatch ? 'product' : 'website'}" />`,
            `<meta property="og:title" content="${esc(title)}" />`,
            `<meta property="og:description" content="${esc(desc)}" />`,
            `<meta property="og:url" content="${esc(canonical)}" />`,
            ogImg ? `<meta property="og:image" content="${esc(ogImg)}" />` : '',
            jsonLd
          ].filter(Boolean).join('\n    ');

          html = html.replace(/<title>.*?<\/title>/i, '').replace('</head>', `    ${metaTags}\n  </head>`);
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          return res.send(html);
        } catch (seoErr) {
          console.warn('[SEO INJECT WARN]', seoErr);
        }
      }
      res.sendFile(indexPath);
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`\n=================================================`);
    console.log(`🚀 ERP Kombat Moto Pecas - Sistema Pronto!`);
    console.log(`📞 Local: http://localhost:${PORT}`);
    console.log(`🌐 Rede: Disponivel em qualquer computador da oficina`);
    console.log(`   Use o seu IP seguido de :${PORT}`);
    console.log(`=================================================\n`);
  });
}

startServer().catch(err => {
  console.error("ERRO CRÍTICO AO INICIAR O SERVIDOR:", err);
  process.exit(1);
});

// Force redeploy - 2026-11-25 17:42:00 - Deploy completo das variacoes no PDV e OS
