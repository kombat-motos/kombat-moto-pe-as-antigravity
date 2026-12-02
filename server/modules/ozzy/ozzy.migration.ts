// server/modules/ozzy/ozzy.migration.ts
import type Database from 'better-sqlite3';
import { randomUUID } from 'crypto';

export const OZZY_KNOWLEDGE_CATEGORIES = [
  'Atendimento ao cliente',
  'Regras comerciais',
  'Formas de pagamento',
  'Vendas',
  'Descontos',
  'Garantias',
  'Cobranças',
  'Estoque',
  'Peças de motocicletas',
  'Compatibilidade de produtos',
  'Serviços de oficina',
  'Comissões dos mecânicos',
  'Agendamentos',
  'Fornecedores',
  'Horários de funcionamento',
  'Entregas e retiradas',
  'Procedimentos internos',
  'Administração da empresa',
  'Informações gerais'
] as const;

export interface OzzyMigrationReport {
  tablesCreated: number;
  instructionsMigrated: number;
  dictionaryMigrated: number;
}

export function runOzzyMigration(db: Database.Database): OzzyMigrationReport {
  const report: OzzyMigrationReport = {
    tablesCreated: 0,
    instructionsMigrated: 0,
    dictionaryMigrated: 0
  };

  const tables = [
    `CREATE TABLE IF NOT EXISTS ozzy_knowledge (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      explanation TEXT NOT NULL,
      raw_teaching TEXT,
      category TEXT DEFAULT 'Informações gerais',
      origin TEXT DEFAULT 'Ensinado pelo administrador',
      audience TEXT DEFAULT 'AMBAS',
      priority TEXT DEFAULT 'NORMAL',
      status TEXT DEFAULT 'ATIVA',
      created_by TEXT DEFAULT 'Administrador',
      updated_by TEXT DEFAULT 'Administrador',
      legacy_instruction_id TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS ozzy_knowledge_versions (
      id TEXT PRIMARY KEY,
      knowledge_id TEXT NOT NULL,
      version_number INTEGER NOT NULL,
      title TEXT NOT NULL,
      explanation TEXT NOT NULL,
      category TEXT,
      audience TEXT,
      changed_by TEXT,
      change_reason TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (knowledge_id) REFERENCES ozzy_knowledge(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS ozzy_dictionary (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      term TEXT NOT NULL,
      meaning TEXT NOT NULL,
      synonyms TEXT,
      multiple_meanings_json TEXT DEFAULT '[]',
      linked_product_ids_json TEXT DEFAULT '[]',
      active INTEGER DEFAULT 1,
      legacy_dict_id TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS ozzy_conversations (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL DEFAULT 'Nova Conversa',
      mode TEXT DEFAULT 'ADMIN',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS ozzy_messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      user_id INTEGER NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      structured_data_json TEXT,
      knowledge_used_json TEXT,
      modules_consulted_json TEXT,
      feedback_rating TEXT,
      feedback_note TEXT,
      attachment_name TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (conversation_id) REFERENCES ozzy_conversations(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS ozzy_alerts (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      dedup_key TEXT,
      alert_type TEXT NOT NULL,
      severity TEXT DEFAULT 'MEDIA',
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      entity_type TEXT,
      entity_id TEXT,
      due_date TEXT,
      status TEXT DEFAULT 'ABERTO',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      resolved_at TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS ozzy_alert_rules (
      user_id INTEGER PRIMARY KEY,
      payable_days_before INTEGER DEFAULT 2,
      patio_max_days INTEGER DEFAULT 3,
      low_stock_enabled INTEGER DEFAULT 1,
      overdue_customers_enabled INTEGER DEFAULT 1,
      pending_os_enabled INTEGER DEFAULT 1,
      pending_payouts_enabled INTEGER DEFAULT 1,
      upcoming_appointments_days INTEGER DEFAULT 2,
      auto_external_send INTEGER DEFAULT 0,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS ozzy_virtual_config (
      user_id INTEGER PRIMARY KEY,
      greeting TEXT DEFAULT 'Fala, piloto! Sou a Ozzy, assistente virtual da Kombat Moto Peças. Como posso ajudar você e sua moto hoje?',
      tone TEXT DEFAULT 'Amigável, profissional e direto ao ponto',
      business_hours TEXT DEFAULT 'Segunda a Sexta das 08:00 às 18:00 | Sábado das 08:00 às 12:00',
      payment_rules TEXT DEFAULT 'Aceitamos Pix, Dinheiro e Cartão de Débito/Crédito (consulte condições de parcelamento).',
      warranty_policy TEXT DEFAULT 'Garantia legal de 90 dias para peças e serviços conforme nota e avaliação técnica.',
      discount_policy TEXT DEFAULT 'Descontos especiais para pagamento à vista no Pix ou dinheiro conforme política vigente da loja.',
      order_procedures TEXT DEFAULT 'Peças sob encomenda são solicitadas mediante confirmação do modelo, ano e versão da moto.',
      human_handoff_message TEXT DEFAULT 'Vou chamar um de nossos atendentes humanos para concluir isso com você agora mesmo!',
      whatsapp_integrated INTEGER DEFAULT 0,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS ozzy_engine_config (
      user_id INTEGER PRIMARY KEY,
      provider TEXT DEFAULT 'openai',
      model TEXT DEFAULT 'gpt-4.1-mini',
      monthly_limit INTEGER DEFAULT 3000,
      daily_limit INTEGER DEFAULT 100,
      daily_budget_usd REAL DEFAULT 0.25,
      monthly_budget_usd REAL DEFAULT 5.17,
      monthly_budget_brl REAL DEFAULT 30.0,
      usd_to_brl_rate REAL DEFAULT 5.80,
      encrypted_api_key TEXT,
      key_hint TEXT,
      last_connection_status TEXT DEFAULT 'NAO_CONFIGURADO',
      last_connection_test_at TEXT,
      available_models_json TEXT DEFAULT '[]',
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS ozzy_telemetry (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      event_type TEXT NOT NULL,
      module_consulted TEXT,
      provider TEXT DEFAULT 'openai',
      model TEXT,
      processing_mode TEXT DEFAULT 'ECONOMICO',
      question_preview TEXT,
      input_tokens INTEGER DEFAULT 0,
      output_tokens INTEGER DEFAULT 0,
      cached_tokens INTEGER DEFAULT 0,
      tokens_estimated INTEGER DEFAULT 0,
      estimated_cost_usd REAL DEFAULT 0,
      estimated_cost_brl REAL DEFAULT 0,
      response_time_ms INTEGER DEFAULT 0,
      cache_hit INTEGER DEFAULT 0,
      resolved_locally INTEGER DEFAULT 0,
      success INTEGER DEFAULT 1,
      error_message TEXT,
      actor TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS ozzy_response_cache (
      cache_key TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      user_role TEXT NOT NULL,
      mode TEXT NOT NULL,
      domain TEXT NOT NULL,
      data_version TEXT NOT NULL,
      reply TEXT NOT NULL,
      structured_data_json TEXT,
      modules_consulted_json TEXT,
      processing_mode TEXT DEFAULT 'CACHE',
      expires_at TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS ozzy_action_proposals (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      conversation_id TEXT,
      action_type TEXT NOT NULL,
      title TEXT NOT NULL,
      preview_payload_json TEXT NOT NULL,
      status TEXT DEFAULT 'PENDENTE',
      approved_by TEXT,
      executed_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`
  ];

  for (const sql of tables) {
    db.prepare(sql).run();
    report.tablesCreated++;
  }

  const indexes = [
    "CREATE INDEX IF NOT EXISTS idx_ozzy_know_user ON ozzy_knowledge(user_id, status)",
    "CREATE INDEX IF NOT EXISTS idx_ozzy_msg_conv ON ozzy_messages(conversation_id, created_at)",
    "CREATE INDEX IF NOT EXISTS idx_ozzy_alert_user ON ozzy_alerts(user_id, status)",
    "CREATE INDEX IF NOT EXISTS idx_ozzy_alert_dedup ON ozzy_alerts(user_id, dedup_key)",
    "CREATE INDEX IF NOT EXISTS idx_ozzy_tel_user ON ozzy_telemetry(user_id, created_at)"
  ];
  for (const idx of indexes) {
    try { db.prepare(idx).run(); } catch {}
  }

  // Colunas adicionais não-destrutivas para bancos já existentes (OpenAI + Controle Financeiro + Painel de Economia)
  const alterStmts = [
    "ALTER TABLE ozzy_engine_config ADD COLUMN daily_limit INTEGER DEFAULT 100",
    "ALTER TABLE ozzy_engine_config ADD COLUMN daily_budget_usd REAL DEFAULT 0.25",
    "ALTER TABLE ozzy_engine_config ADD COLUMN monthly_budget_usd REAL DEFAULT 5.17",
    "ALTER TABLE ozzy_engine_config ADD COLUMN monthly_budget_brl REAL DEFAULT 30.0",
    "ALTER TABLE ozzy_engine_config ADD COLUMN usd_to_brl_rate REAL DEFAULT 5.80",
    "ALTER TABLE ozzy_engine_config ADD COLUMN encrypted_api_key TEXT",
    "ALTER TABLE ozzy_engine_config ADD COLUMN key_hint TEXT",
    "ALTER TABLE ozzy_engine_config ADD COLUMN last_connection_status TEXT DEFAULT 'NAO_CONFIGURADO'",
    "ALTER TABLE ozzy_engine_config ADD COLUMN last_connection_test_at TEXT",
    "ALTER TABLE ozzy_engine_config ADD COLUMN available_models_json TEXT DEFAULT '[]'",
    "ALTER TABLE ozzy_telemetry ADD COLUMN provider TEXT DEFAULT 'openai'",
    "ALTER TABLE ozzy_telemetry ADD COLUMN model TEXT",
    "ALTER TABLE ozzy_telemetry ADD COLUMN processing_mode TEXT DEFAULT 'ECONOMICO'",
    "ALTER TABLE ozzy_telemetry ADD COLUMN question_preview TEXT",
    "ALTER TABLE ozzy_telemetry ADD COLUMN input_tokens INTEGER DEFAULT 0",
    "ALTER TABLE ozzy_telemetry ADD COLUMN output_tokens INTEGER DEFAULT 0",
    "ALTER TABLE ozzy_telemetry ADD COLUMN cached_tokens INTEGER DEFAULT 0",
    "ALTER TABLE ozzy_telemetry ADD COLUMN estimated_cost_usd REAL DEFAULT 0",
    "ALTER TABLE ozzy_telemetry ADD COLUMN response_time_ms INTEGER DEFAULT 0",
    "ALTER TABLE ozzy_telemetry ADD COLUMN cache_hit INTEGER DEFAULT 0",
    "ALTER TABLE ozzy_telemetry ADD COLUMN resolved_locally INTEGER DEFAULT 0"
  ];
  for (const stmt of alterStmts) {
    try { db.prepare(stmt).run(); } catch {}
  }
  try {
    db.prepare("CREATE INDEX IF NOT EXISTS idx_ozzy_cache_lookup ON ozzy_response_cache(user_id, user_role, domain)").run();
  } catch {}

  // Migração NÃO DESTRUTIVA das instruções antigas (ai_instructions -> ozzy_knowledge)
  try {
    const legacyRows = db.prepare("SELECT * FROM ai_instructions").all() as any[];
    for (const row of legacyRows) {
      const exists = db.prepare("SELECT id FROM ozzy_knowledge WHERE legacy_instruction_id = ?").get(String(row.id));
      if (exists) continue;

      const newId = randomUUID();
      const userId = Number(row.created_by) || 1;
      const statusMap = String(row.status || 'ativa').toLowerCase() === 'ativa' ? 'ATIVA' : 'INATIVA';
      const prioRaw = String(row.priority || 'normal').toUpperCase();
      const priority = prioRaw.includes('CRIT') ? 'CRITICA' : prioRaw.includes('ALT') ? 'ALTA' : prioRaw.includes('BAIX') ? 'BAIXA' : 'NORMAL';

      db.prepare(`
        INSERT INTO ozzy_knowledge (
          id, user_id, title, explanation, raw_teaching, category, origin,
          audience, priority, status, created_by, updated_by, legacy_instruction_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'Migrado da Central de Instruções anterior', 'AMBAS', ?, ?, 'Sistema (Migração)', 'Sistema (Migração)', ?, COALESCE(?, CURRENT_TIMESTAMP), COALESCE(?, CURRENT_TIMESTAMP))
      `).run(
        newId,
        userId,
        row.title || 'Instrução Migrada',
        row.content || row.description || '',
        row.content || '',
        row.category || 'Informações gerais',
        priority,
        statusMap,
        String(row.id),
        row.created_at,
        row.updated_at
      );

      db.prepare(`
        INSERT INTO ozzy_knowledge_versions (id, knowledge_id, version_number, title, explanation, category, audience, changed_by, change_reason)
        VALUES (?, ?, 1, ?, ?, ?, 'AMBAS', 'Migração Automática', 'Versão inicial migrada de ai_instructions')
      `).run(randomUUID(), newId, row.title || 'Instrução Migrada', row.content || row.description || '', row.category || 'Informações gerais');

      report.instructionsMigrated++;
    }
  } catch {
    // Tabela legada pode não existir em bancos novos
  }

  // Migração NÃO DESTRUTIVA do dicionário antigo (ai_dictionary -> ozzy_dictionary)
  try {
    const legacyDict = db.prepare("SELECT * FROM ai_dictionary").all() as any[];
    for (const d of legacyDict) {
      const exists = db.prepare("SELECT id FROM ozzy_dictionary WHERE legacy_dict_id = ?").get(String(d.id));
      if (exists) continue;
      db.prepare(`
        INSERT INTO ozzy_dictionary (id, user_id, term, meaning, synonyms, active, legacy_dict_id)
        VALUES (?, 1, ?, ?, ?, ?, ?)
      `).run(
        randomUUID(),
        d.term || '',
        d.meaning || '',
        d.synonyms || '',
        String(d.status || 'active') === 'active' ? 1 : 0,
        String(d.id)
      );
      report.dictionaryMigrated++;
    }
  } catch {
    // Ignora se tabela legada não existir
  }

  // Seed inicial útil de apelidos da loja caso o dicionário esteja vazio
  const users = db.prepare("SELECT DISTINCT id FROM users").all() as { id: number }[];
  const defaultTerms = [
    { term: 'Kit rel', meaning: 'Kit relação (corrente, coroa e pinhão)', synonyms: 'kit relacao, relacao, transmissao' },
    { term: 'Carb', meaning: 'Carburador', synonyms: 'carburador, limpeza carb' },
    { term: 'Amort', meaning: 'Amortecedor', synonyms: 'amortecedor traseiro, mola' },
    { term: 'CX DIR', meaning: 'Caixa de direção', synonyms: 'caixa direcao, rolamento direcao' },
    { term: 'Ret', meaning: 'Retentor', synonyms: 'retentor bengala, retentor motor' },
    { term: 'Cebolinha', meaning: 'Termo popular que pode significar interruptor de freio, sensor de neutro ou sensor de óleo — confirmar contexto', synonyms: 'interruptor freio, sensor neutro, sensor oleo' }
  ];
  for (const u of users) {
    const cnt = (db.prepare("SELECT COUNT(*) as c FROM ozzy_dictionary WHERE user_id = ?").get(u.id) as any)?.c || 0;
    if (cnt === 0) {
      const ins = db.prepare("INSERT INTO ozzy_dictionary (id, user_id, term, meaning, synonyms, active) VALUES (?, ?, ?, ?, ?, 1)");
      for (const dt of defaultTerms) {
        ins.run(randomUUID(), u.id, dt.term, dt.meaning, dt.synonyms);
      }
    }
  }

  return report;
}
