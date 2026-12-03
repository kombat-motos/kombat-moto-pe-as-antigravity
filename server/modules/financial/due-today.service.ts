import Database from 'better-sqlite3';

export const DEFAULT_DUE_TODAY_TEMPLATE = `Olá, {nome_cliente}! Tudo bem?

Passando para lembrar que hoje, {data_vencimento}, vence seu pagamento referente à Kombat Moto Peças.

Valor: R$ {saldo_pendente}

Caso já tenha realizado o pagamento, desconsidere esta mensagem.

Obrigado pela preferência!

Kombat Moto Peças.`;

export function getBrasiliaDateYMD(baseDate = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(baseDate);
  const y = parts.find(p => p.type === 'year')?.value || '2026';
  const m = parts.find(p => p.type === 'month')?.value || '01';
  const d = parts.find(p => p.type === 'day')?.value || '01';
  return `${y}-${m}-${d}`;
}

export function getBrasiliaNowISO(): string {
  const now = new Date();
  const ymd = getBrasiliaDateYMD(now);
  const time = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).format(now);
  return `${ymd} ${time}`;
}

export function addDaysYMD(ymd: string, delta: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + delta));
  return dt.toISOString().slice(0, 10);
}

function roundCents(v: number): number {
  return Math.round((Number(v) || 0) * 100) / 100;
}

export interface DueTodayFilters {
  preset?: 'hoje' | 'amanha' | 'ontem' | 'proximos_7' | 'proximos_30' | 'vencidos' | 'personalizado';
  startDate?: string;
  endDate?: string;
  collectionFilter?: 'todos' | 'nao_cobrados' | 'cobrados';
  search?: string;
  includePaid?: boolean;
}

export class DueTodayService {
  private db: Database.Database;
  private colsCache = new Map<string, Set<string>>();

  constructor(db: Database.Database) {
    this.db = db;
    this.runMigrations();
  }

  private runMigrations() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS financial_due_collection_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL,
        collection_date TEXT NOT NULL,
        due_date_ref TEXT,
        credit_ids_json TEXT DEFAULT '[]',
        amount_charged REAL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'Cobrança realizada',
        message_text TEXT DEFAULT '',
        channel TEXT DEFAULT 'whatsapp',
        responsible_name TEXT NOT NULL DEFAULT 'Operador',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_fin_due_logs_date_cust
        ON financial_due_collection_logs(collection_date, customer_id);

      CREATE TABLE IF NOT EXISTS financial_due_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        message_template TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  }

  private hasTable(name: string): boolean {
    return !!this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(name);
  }

  private hasColumn(table: string, col: string): boolean {
    let set = this.colsCache.get(table);
    if (!set) {
      set = new Set<string>();
      if (this.hasTable(table)) {
        const rows = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
        for (const r of rows) set.add(String(r.name).toLowerCase());
      }
      this.colsCache.set(table, set);
    }
    return set.has(col.toLowerCase());
  }

  getTemplate(): string {
    const row = this.db.prepare('SELECT message_template FROM financial_due_settings WHERE id = 1').get() as any;
    return row?.message_template || DEFAULT_DUE_TODAY_TEMPLATE;
  }

  saveTemplate(template: string): string {
    const clean = String(template || '').trim() || DEFAULT_DUE_TODAY_TEMPLATE;
    this.db.prepare(`
      INSERT INTO financial_due_settings (id, message_template, updated_at)
      VALUES (1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET message_template = excluded.message_template, updated_at = excluded.updated_at
    `).run(clean, getBrasiliaNowISO());
    return clean;
  }

  confirmCollection(
    payload: {
      customer_id: number;
      due_date_ref?: string;
      credit_ids?: number[];
      amount_charged?: number;
      status?: 'Cobrança realizada' | 'Aguardando pagamento';
      message_text?: string;
      channel?: string;
    },
    responsibleName: string
  ) {
    const today = getBrasiliaDateYMD();
    const nowIso = getBrasiliaNowISO();
    const status = payload.status || 'Cobrança realizada';

    const info = this.db.prepare(`
      INSERT INTO financial_due_collection_logs (
        customer_id, collection_date, due_date_ref, credit_ids_json,
        amount_charged, status, message_text, channel, responsible_name, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      Number(payload.customer_id),
      today,
      payload.due_date_ref || today,
      JSON.stringify(Array.isArray(payload.credit_ids) ? payload.credit_ids : []),
      roundCents(Number(payload.amount_charged || 0)),
      status,
      String(payload.message_text || ''),
      payload.channel || 'whatsapp',
      responsibleName || 'Operador',
      nowIso
    );

    return this.db.prepare('SELECT * FROM financial_due_collection_logs WHERE id = ?').get(info.lastInsertRowid);
  }

  getDueSummaryAndList(filters: DueTodayFilters = {}) {
    const today = getBrasiliaDateYMD();
    const preset = filters.preset || 'hoje';

    let rangeStart = today;
    let rangeEnd = today;
    let onlyOverdue = false;

    if (preset === 'amanha') {
      rangeStart = addDaysYMD(today, 1);
      rangeEnd = rangeStart;
    } else if (preset === 'ontem') {
      rangeStart = addDaysYMD(today, -1);
      rangeEnd = rangeStart;
    } else if (preset === 'proximos_7') {
      rangeStart = today;
      rangeEnd = addDaysYMD(today, 7);
    } else if (preset === 'proximos_30') {
      rangeStart = today;
      rangeEnd = addDaysYMD(today, 30);
    } else if (preset === 'vencidos') {
      onlyOverdue = true;
      rangeStart = '2000-01-01';
      rangeEnd = addDaysYMD(today, -1);
    } else if (preset === 'personalizado') {
      rangeStart = filters.startDate || today;
      rangeEnd = filters.endDate || rangeStart;
    }

    const hasPaidValue = this.hasColumn('credit', 'paid_value');
    const hasSaleId = this.hasColumn('credit', 'sale_id');
    const hasPhone = this.hasColumn('customers', 'phone');
    const hasBillingDay = this.hasColumn('customers', 'billing_day');

    const rawRows = this.db.prepare(`
      SELECT cr.id as credit_id,
             cr.customer_id,
             ${hasSaleId ? 'cr.sale_id' : 'NULL as sale_id'},
             cr.original_value,
             ${hasPaidValue ? 'COALESCE(cr.paid_value, 0)' : '0'} as paid_value,
             substr(COALESCE(cr.due_date, ''), 1, 10) as due_date,
             COALESCE(cr.status, 'Pendente') as status,
             COALESCE(c.name, 'Cliente') as customer_name,
             COALESCE(c.whatsapp, ${hasPhone ? 'c.phone,' : ''} '') as whatsapp
             ${hasBillingDay ? ', c.billing_day' : ', NULL as billing_day'}
      FROM credit cr
      LEFT JOIN customers c ON c.id = cr.customer_id
      WHERE LOWER(COALESCE(cr.status, '')) NOT IN ('cancelado', 'cancelada', 'estornado', 'estornada')
    `).all() as any[];

    // Logs de cobrança confirmados hoje (fuso de Brasília)
    const todayLogs = this.db.prepare(`
      SELECT * FROM financial_due_collection_logs
      WHERE collection_date = ?
      ORDER BY id DESC
    `).all(today) as any[];

    const latestLogByCustomer = new Map<number, any>();
    for (const log of todayLogs) {
      const cid = Number(log.customer_id);
      if (!latestLogByCustomer.has(cid)) latestLogByCustomer.set(cid, log);
    }

    // 1. Indicadores fixos de HOJE (sempre refletem o dia atual em America/Sao_Paulo)
    let totalToReceiveToday = 0;
    let totalReceivedFromTodayDues = 0;
    const customersDueTodaySet = new Set<number>();

    for (const r of rawRows) {
      const due = String(r.due_date || '');
      if (due !== today) continue;
      const orig = roundCents(Number(r.original_value || 0));
      const paid = roundCents(Number(r.paid_value || 0));
      const pending = roundCents(Math.max(0, orig - paid));
      const isPaidStatus = ['pago', 'paga', 'quitado'].includes(String(r.status || '').toLowerCase());

      if (paid > 0) totalReceivedFromTodayDues = roundCents(totalReceivedFromTodayDues + paid);
      if (pending > 0 && !isPaidStatus) {
        totalToReceiveToday = roundCents(totalToReceiveToday + pending);
        customersDueTodaySet.add(Number(r.customer_id));
      }
    }

    let customersCollectedTodayCount = 0;
    for (const cid of customersDueTodaySet) {
      if (latestLogByCustomer.has(cid)) customersCollectedTodayCount++;
    }

    // 2. Filtrar notas do período selecionado e agrupar por cliente
    const grouped = new Map<
      number,
      {
        customer_id: number;
        customer_name: string;
        whatsapp: string;
        has_whatsapp: boolean;
        billing_day: number | null;
        total_original: number;
        total_paid: number;
        total_pending: number;
        earliest_due_date: string;
        is_overdue: boolean;
        collection_status: string;
        already_collected_today: boolean;
        last_collection: any | null;
        notes: Array<{
          credit_id: number;
          sale_id: number | null;
          due_date: string;
          original_value: number;
          paid_value: number;
          pending_value: number;
          status: string;
          is_overdue: boolean;
        }>;
      }
    >();

    const searchNorm = String(filters.search || '').trim().toLowerCase();

    for (const r of rawRows) {
      const due = String(r.due_date || '');
      if (!due) continue;
      if (onlyOverdue) {
        if (due >= today) continue;
      } else {
        if (due < rangeStart || due > rangeEnd) continue;
      }

      const orig = roundCents(Number(r.original_value || 0));
      const paid = roundCents(Number(r.paid_value || 0));
      const pending = roundCents(Math.max(0, orig - paid));
      const isPaid = pending <= 0.009 || ['pago', 'paga', 'quitado'].includes(String(r.status || '').toLowerCase());

      // Clientes com pagamento integral saem da lista pendente (a menos que includePaid=true)
      if (isPaid && !filters.includePaid) continue;

      if (searchNorm && !String(r.customer_name || '').toLowerCase().includes(searchNorm)) {
        continue;
      }

      const cid = Number(r.customer_id);
      const cleanPhone = String(r.whatsapp || '').replace(/\D/g, '');
      const hasWhatsapp = cleanPhone.length >= 10;
      const lastLog = latestLogByCustomer.get(cid) || null;

      let entry = grouped.get(cid);
      if (!entry) {
        entry = {
          customer_id: cid,
          customer_name: String(r.customer_name || 'Cliente').trim(),
          whatsapp: String(r.whatsapp || '').trim(),
          has_whatsapp: hasWhatsapp,
          billing_day: r.billing_day ? Number(r.billing_day) : null,
          total_original: 0,
          total_paid: 0,
          total_pending: 0,
          earliest_due_date: due,
          is_overdue: due < today,
          collection_status: 'Pendente de cobrança',
          already_collected_today: Boolean(lastLog),
          last_collection: lastLog
            ? {
                id: lastLog.id,
                status: lastLog.status,
                responsible_name: lastLog.responsible_name,
                created_at: lastLog.created_at
              }
            : null,
          notes: []
        };
        grouped.set(cid, entry);
      }

      entry.total_original = roundCents(entry.total_original + orig);
      entry.total_paid = roundCents(entry.total_paid + paid);
      entry.total_pending = roundCents(entry.total_pending + (isPaid ? 0 : pending));
      if (due < entry.earliest_due_date) entry.earliest_due_date = due;
      if (due < today && !isPaid) entry.is_overdue = true;

      entry.notes.push({
        credit_id: Number(r.credit_id),
        sale_id: r.sale_id ? Number(r.sale_id) : null,
        due_date: due,
        original_value: orig,
        paid_value: paid,
        pending_value: isPaid ? 0 : pending,
        status: isPaid ? 'Pago' : paid > 0 ? 'Parcial' : due < today ? 'Atrasado' : 'Pendente',
        is_overdue: due < today && !isPaid
      });
    }

    // Determinar status consolidado de cobrança e aplicar filtro cobrados/não cobrados
    let customers = Array.from(grouped.values()).map(c => {
      let status = 'Pendente de cobrança';
      if (c.total_pending <= 0.009) {
        status = 'Pagamento recebido';
      } else if (!c.has_whatsapp) {
        status = 'Sem WhatsApp cadastrado';
      } else if (c.total_paid > 0) {
        status = 'Pagamento parcial';
      } else if (c.already_collected_today) {
        status = c.last_collection?.status || 'Cobrança realizada';
      }
      return { ...c, collection_status: status };
    });

    if (filters.collectionFilter === 'nao_cobrados') {
      customers = customers.filter(c => !c.already_collected_today && c.total_pending > 0);
    } else if (filters.collectionFilter === 'cobrados') {
      customers = customers.filter(c => c.already_collected_today);
    }

    // Ordem alfabética pelo nome do cliente
    customers.sort((a, b) => a.customer_name.localeCompare(b.customer_name, 'pt-BR'));

    return {
      today_date: today,
      range: { start: rangeStart, end: rangeEnd, preset },
      kpis: {
        total_to_receive_today: totalToReceiveToday,
        customers_due_today_count: customersDueTodaySet.size,
        customers_collected_today_count: customersCollectedTodayCount,
        total_received_from_today_dues: totalReceivedFromTodayDues
      },
      template: this.getTemplate(),
      customers
    };
  }
}
