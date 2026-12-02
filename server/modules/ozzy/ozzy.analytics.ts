// server/modules/ozzy/ozzy.analytics.ts
// Consultas determinísticas, parametrizadas e 100% compatíveis com o schema real do SQLite Kombat Moto Peças.
// Utiliza fuso oficial de Brasília (America/Sao_Paulo) e tabela real sale_items.
import type Database from 'better-sqlite3';
import { randomUUID } from 'crypto';

function roundCents(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

/**
 * Retorna a data atual no fuso oficial de Brasília (America/Sao_Paulo) no formato YYYY-MM-DD,
 * mesmo quando o servidor roda em UTC (ex: Railway).
 */
export function getBrasiliaYMD(refDate: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(refDate);
    const y = parts.find(p => p.type === 'year')?.value;
    const m = parts.find(p => p.type === 'month')?.value;
    const d = parts.find(p => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {}
  const brt = new Date(refDate.getTime() - 3 * 60 * 60 * 1000);
  return brt.toISOString().slice(0, 10);
}

/**
 * Converte qualquer timestamp ISO/SQLite armazenado em `sales.date` para YYYY-MM-DD em Brasília.
 */
function toBrasiliaYMDFromStored(raw?: string | null): string {
  if (!raw) return '';
  const s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) {
    return getBrasiliaYMD(parsed);
  }
  return s.slice(0, 10);
}

export function addDaysYMD(ymd: string, days: number): string {
  const d = new Date(`${ymd}T12:00:00-03:00`);
  d.setDate(d.getDate() + days);
  return getBrasiliaYMD(d);
}

function getMonthBounds(offsetMonths = 0): { start: string; end: string; label: string } {
  const todayBrt = getBrasiliaYMD();
  const [yStr, mStr] = todayBrt.split('-');
  const d = new Date(Number(yStr), Number(mStr) - 1 + offsetMonths, 1);
  const y = d.getFullYear();
  const m = d.getMonth() + 1;
  const lastDay = new Date(y, m, 0).getDate();
  const start = `${y}-${String(m).padStart(2, '0')}-01`;
  const end = `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  const label = `${String(m).padStart(2, '0')}/${y}`;
  return { start, end, label };
}

export class OzzyAnalyticsEngine {
  private tableColsCache = new Map<string, Set<string>>();

  constructor(private db: Database.Database) {}

  private hasColumn(table: string, col: string): boolean {
    let cols = this.tableColsCache.get(table);
    if (!cols) {
      cols = new Set<string>();
      try {
        const info = this.db.prepare(`PRAGMA table_info(${table})`).all() as any[];
        for (const r of info) cols.add(String(r.name));
      } catch {}
      this.tableColsCache.set(table, cols);
    }
    return cols.has(col);
  }

  private hasTable(table: string): boolean {
    try {
      const r = this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table);
      return Boolean(r);
    } catch {
      return false;
    }
  }

  /**
   * Identifica se uma venda é Ordem de Serviço (Oficina) usando o schema real (`type = 'Oficina'` ou `is_os = 1`).
   */
  private isRowOS(r: any): boolean {
    if (Number(r?.is_os) === 1) return true;
    const t = String(r?.type || '').toLowerCase();
    return t.includes('oficina') || t === 'os';
  }

  private isRowCancelled(r: any): boolean {
    const s = String(r?.status || '').toLowerCase();
    const ps = String(r?.payment_status || '').toLowerCase();
    return s.includes('cancelad') || ps.includes('cancelad');
  }

  getSalesSummary(userId: number, startDate: string, endDate: string) {
    const hasIsOs = this.hasColumn('sales', 'is_os');
    const hasType = this.hasColumn('sales', 'type');
    const hasStatus = this.hasColumn('sales', 'status');

    const selectCols = [
      'id',
      'date',
      'total',
      'labor_value',
      'commission',
      'payment_method',
      'payment_status',
      'customer_name',
      hasStatus ? 'status' : "'' as status",
      hasType ? 'type' : "'Balcão' as type",
      hasIsOs ? 'is_os' : '0 as is_os'
    ].join(', ');

    // Busca com margem de +-1 dia em UTC e filtra exatamente pelo calendário de Brasília
    const queryStart = addDaysYMD(startDate, -1);
    const queryEnd = addDaysYMD(endDate, 1);

    const rawRows = this.db.prepare(`
      SELECT ${selectCols}
      FROM sales
      WHERE user_id = ?
        AND substr(date, 1, 10) >= ?
        AND substr(date, 1, 10) <= ?
      ORDER BY date DESC
    `).all(userId, queryStart, queryEnd) as any[];

    const rows = rawRows.filter(r => {
      if (this.isRowCancelled(r)) return false;
      const brtDay = toBrasiliaYMDFromStored(r.date);
      return brtDay >= startDate && brtDay <= endDate;
    });

    let grossRevenue = 0;
    let receivedAmount = 0;
    let pendingAmount = 0;
    let laborRevenue = 0;
    let totalCommission = 0;
    let osCount = 0;
    let pdvCount = 0;
    const byPaymentMethod = new Map<string, { method: string; count: number; total: number }>();

    for (const r of rows) {
      const tot = roundCents(Number(r.total) || 0);
      grossRevenue = roundCents(grossRevenue + tot);
      if (['pago', 'paga'].includes(String(r.payment_status || '').toLowerCase())) {
        receivedAmount = roundCents(receivedAmount + tot);
      } else {
        pendingAmount = roundCents(pendingAmount + tot);
      }
      laborRevenue = roundCents(laborRevenue + (Number(r.labor_value) || 0));
      totalCommission = roundCents(totalCommission + (Number(r.commission) || 0));
      if (this.isRowOS(r)) osCount++;
      else pdvCount++;

      const pm = r.payment_method || 'Não informado';
      const cur = byPaymentMethod.get(pm) || { method: pm, count: 0, total: 0 };
      cur.count += 1;
      cur.total = roundCents(cur.total + tot);
      byPaymentMethod.set(pm, cur);
    }

    return {
      period: { startDate, endDate },
      sales_count: rows.length,
      os_count: osCount,
      pdv_count: pdvCount,
      gross_revenue: grossRevenue,
      received_amount: receivedAmount,
      pending_amount: pendingAmount,
      labor_revenue: laborRevenue,
      total_commission: totalCommission,
      company_labor_after_commission: roundCents(laborRevenue - totalCommission),
      average_ticket: rows.length > 0 ? roundCents(grossRevenue / rows.length) : 0,
      by_payment_method: Array.from(byPaymentMethod.values()).sort((a, b) => b.total - a.total)
    };
  }

  compareCurrentVsPreviousMonth(userId: number) {
    const curBounds = getMonthBounds(0);
    const prevBounds = getMonthBounds(-1);
    const current = this.getSalesSummary(userId, curBounds.start, curBounds.end);
    const previous = this.getSalesSummary(userId, prevBounds.start, prevBounds.end);
    const diffBrl = roundCents(current.gross_revenue - previous.gross_revenue);
    const diffPct = previous.gross_revenue > 0
      ? roundCents((diffBrl / previous.gross_revenue) * 100)
      : (current.gross_revenue > 0 ? 100 : 0);
    return {
      current_month: { label: curBounds.label, ...current },
      previous_month: { label: prevBounds.label, ...previous },
      diff_brl: diffBrl,
      diff_pct: diffPct
    };
  }

  getFinancialIntelligence(userId: number, startDate?: string, endDate?: string) {
    const bounds = getMonthBounds(0);
    const sDate = startDate || bounds.start;
    const eDate = endDate || bounds.end;
    const today = getBrasiliaYMD();

    const sales = this.getSalesSummary(userId, sDate, eDate);

    // Contas a Pagar (compatível com schema real com ou sem coluna categoria)
    let payables: any[] = [];
    try {
      const hasCat = this.hasColumn('accounts_payable', 'categoria');
      payables = this.db.prepare(`
        SELECT id, fornecedor, valor, due_date, status, ${hasCat ? 'categoria' : "'' as categoria"}
        FROM accounts_payable
        WHERE user_id = ?
      `).all(userId) as any[];
    } catch {}

    const openPayables = payables.filter(p => !['pago', 'paga', 'cancelado', 'cancelada'].includes(String(p.status || '').toLowerCase()));
    const overduePayables = openPayables.filter(p => p.due_date && String(p.due_date).slice(0, 10) < today);
    const totalToPay = roundCents(openPayables.reduce((a, b) => a + (Number(b.valor) || 0), 0));
    const totalOverdueToPay = roundCents(overduePayables.reduce((a, b) => a + (Number(b.valor) || 0), 0));

    // Contas a Receber / Fiado (unifica tabela credit em aberto + vendas pendentes sem credit)
    const debtorsMap = new Map<string, { customer_id: any; customer_name: string; count: number; total_due: number; oldest_date: string }>();
    let openReceivableCount = 0;
    let totalToReceive = 0;

    if (this.hasTable('credit')) {
      try {
        const hasPaidVal = this.hasColumn('credit', 'paid_value');
        const creditRows = this.db.prepare(`
          SELECT cr.id, cr.customer_id, COALESCE(c.name, 'Cliente') as customer_name,
                 cr.original_value, ${hasPaidVal ? 'COALESCE(cr.paid_value, 0)' : '0'} as paid_value,
                 cr.due_date, cr.status
          FROM credit cr
          LEFT JOIN customers c ON c.id = cr.customer_id
          WHERE cr.user_id = ?
            AND LOWER(COALESCE(cr.status, '')) NOT IN ('pago', 'paga', 'cancelado', 'cancelada', 'estornado')
          ORDER BY cr.due_date ASC
        `).all(userId) as any[];

        for (const r of creditRows) {
          const bal = roundCents(Math.max(0, (Number(r.original_value) || 0) - (Number(r.paid_value) || 0)));
          if (bal <= 0) continue;
          openReceivableCount++;
          totalToReceive = roundCents(totalToReceive + bal);
          const key = String(r.customer_id || r.customer_name);
          const dStr = String(r.due_date || '').slice(0, 10);
          const cur = debtorsMap.get(key) || {
            customer_id: r.customer_id,
            customer_name: r.customer_name,
            count: 0,
            total_due: 0,
            oldest_date: dStr
          };
          cur.count += 1;
          cur.total_due = roundCents(cur.total_due + bal);
          if (dStr && (!cur.oldest_date || dStr < cur.oldest_date)) cur.oldest_date = dStr;
          debtorsMap.set(key, cur);
        }
      } catch {}
    }

    // Complementa com vendas pendentes que não estejam na tabela credit
    try {
      const hasSaleIdOnCredit = this.hasTable('credit') && this.hasColumn('credit', 'sale_id');
      const notInCredit = hasSaleIdOnCredit
        ? "AND NOT EXISTS (SELECT 1 FROM credit cr WHERE cr.sale_id = s.id)"
        : "";
      const openSales = this.db.prepare(`
        SELECT s.id, s.customer_id, COALESCE(c.name, s.customer_name, 'Cliente') as customer_name,
               s.total, s.date, s.payment_status, s.status
        FROM sales s
        LEFT JOIN customers c ON c.id = s.customer_id
        WHERE s.user_id = ?
          AND COALESCE(s.status, '') != 'Cancelado'
          AND LOWER(COALESCE(s.payment_status, '')) NOT IN ('pago', 'paga', 'cancelado', 'cancelada')
          ${notInCredit}
        ORDER BY s.date ASC
      `).all(userId) as any[];

      for (const r of openSales) {
        const tot = roundCents(Number(r.total) || 0);
        if (tot <= 0) continue;
        openReceivableCount++;
        totalToReceive = roundCents(totalToReceive + tot);
        const key = String(r.customer_id || r.customer_name);
        const dStr = toBrasiliaYMDFromStored(r.date);
        const cur = debtorsMap.get(key) || {
          customer_id: r.customer_id,
          customer_name: r.customer_name,
          count: 0,
          total_due: 0,
          oldest_date: dStr
        };
        cur.count += 1;
        cur.total_due = roundCents(cur.total_due + tot);
        if (dStr && (!cur.oldest_date || dStr < cur.oldest_date)) cur.oldest_date = dStr;
        debtorsMap.set(key, cur);
      }
    } catch {}

    const overdueCutoff = addDaysYMD(today, -30);
    const lateDebtors = Array.from(debtorsMap.values())
      .filter(d => d.oldest_date && d.oldest_date <= overdueCutoff)
      .sort((a, b) => b.total_due - a.total_due);

    // Repasses aos mecânicos pendentes
    let mechanicPayoutsSummary: any[] = [];
    try {
      const hasIsOs = this.hasColumn('sales', 'is_os');
      const osFilter = hasIsOs ? "(is_os = 1 OR LOWER(COALESCE(type, '')) = 'oficina')" : "LOWER(COALESCE(type, '')) = 'oficina'";
      const mechs = this.db.prepare("SELECT id, name FROM mechanics WHERE user_id = ?").all(userId) as any[];
      for (const m of mechs) {
        const osComm = (this.db.prepare(`
          SELECT COALESCE(SUM(commission), 0) as total
          FROM sales
          WHERE user_id = ? AND ${osFilter} AND mechanic_id = ?
            AND COALESCE(status, '') != 'Cancelado'
            AND substr(date, 1, 10) >= ? AND substr(date, 1, 10) <= ?
        `).get(userId, m.id, sDate, eDate) as any)?.total || 0;

        let paid = 0;
        if (this.hasTable('service_commission_payments')) {
          try {
            paid = (this.db.prepare(`
              SELECT COALESCE(SUM(amount), 0) as total
              FROM service_commission_payments
              WHERE user_id = ? AND mechanic_id = ? AND type = 'PAGAMENTO'
                AND substr(created_at, 1, 10) >= ? AND substr(created_at, 1, 10) <= ?
            `).get(userId, m.id, sDate, eDate) as any)?.total || 0;
          } catch {}
        }

        mechanicPayoutsSummary.push({
          mechanic_id: m.id,
          mechanic_name: m.name,
          earned: roundCents(osComm),
          paid: roundCents(paid),
          pending: roundCents(Math.max(0, osComm - paid))
        });
      }
    } catch {}

    return {
      period: { startDate: sDate, endDate: eDate },
      sales,
      accounts_payable: {
        open_count: openPayables.length,
        total_open: totalToPay,
        overdue_count: overduePayables.length,
        total_overdue: totalOverdueToPay,
        next_due: openPayables
          .sort((a, b) => String(a.due_date || '').localeCompare(String(b.due_date || '')))
          .slice(0, 10)
      },
      accounts_receivable: {
        open_count: openReceivableCount,
        total_open: totalToReceive,
        debtors: Array.from(debtorsMap.values()).sort((a, b) => b.total_due - a.total_due).slice(0, 20),
        late_debtors: lateDebtors.slice(0, 20)
      },
      mechanic_payouts: mechanicPayoutsSummary,
      total_pending_mechanic_payouts: roundCents(mechanicPayoutsSummary.reduce((a, b) => a + b.pending, 0))
    };
  }

  /**
   * Lê quantidades vendidas nos últimos N dias usando `sale_items` (schema real) com fallback para `sales.items` (testes).
   */
  private getSoldQuantityMap(userId: number, days = 60): Map<string, { qty: number; revenue: number; description: string }> {
    const since = addDaysYMD(getBrasiliaYMD(), -Math.max(1, days));
    const agg = new Map<string, { qty: number; revenue: number; description: string }>();

    if (this.hasTable('sale_items')) {
      try {
        const rows = this.db.prepare(`
          SELECT si.product_id, si.description, si.quantity, si.price, si.type
          FROM sale_items si
          JOIN sales s ON s.id = si.sale_id
          WHERE s.user_id = ?
            AND COALESCE(s.status, '') != 'Cancelado'
            AND substr(s.date, 1, 10) >= ?
        `).all(userId, since) as any[];

        for (const it of rows) {
          const t = String(it.type || '').toLowerCase();
          if (t.includes('servi')) continue;
          const qty = Number(it.quantity) || 1;
          const rev = roundCents((Number(it.price) || 0) * qty);
          const key = it.product_id ? `id:${it.product_id}` : `desc:${String(it.description || '').toLowerCase()}`;
          const cur = agg.get(key) || { qty: 0, revenue: 0, description: String(it.description || 'Item') };
          cur.qty += qty;
          cur.revenue = roundCents(cur.revenue + rev);
          agg.set(key, cur);
        }
        return agg;
      } catch {}
    }

    if (this.hasColumn('sales', 'items')) {
      try {
        const recentSales = this.db.prepare(`
          SELECT items FROM sales
          WHERE user_id = ? AND COALESCE(status, '') != 'Cancelado' AND substr(date, 1, 10) >= ?
        `).all(userId, since) as any[];

        for (const s of recentSales) {
          try {
            const items = typeof s.items === 'string' ? JSON.parse(s.items) : [];
            if (!Array.isArray(items)) continue;
            for (const it of items) {
              const t = String(it?.type || '').toLowerCase();
              if (t.includes('servi')) continue;
              const qty = Number(it.quantity) || 1;
              const price = Number(it.price ?? it.unit_value ?? 0) || 0;
              const rev = roundCents(Number(it.total ?? price * qty) || 0);
              const key = it.product_id ? `id:${it.product_id}` : `desc:${String(it.description || '').toLowerCase()}`;
              const cur = agg.get(key) || { qty: 0, revenue: 0, description: String(it.description || 'Item') };
              cur.qty += qty;
              cur.revenue = roundCents(cur.revenue + rev);
              agg.set(key, cur);
            }
          } catch {}
        }
      } catch {}
    }

    return agg;
  }

  getStockIntelligence(userId: number) {
    const hasMinStock = this.hasColumn('products', 'min_stock');
    const products = this.db.prepare(`
      SELECT id, description, sku, barcode, stock,
             ${hasMinStock ? 'COALESCE(min_stock, 3)' : '3'} as min_stock,
             purchase_price, sale_price, distributor, brand, category
      FROM products
      WHERE user_id = ?
      ORDER BY stock ASC, description ASC
    `).all(userId) as any[];

    const soldMap = this.getSoldQuantityMap(userId, 60);

    const enriched = products.map(p => {
      const soldEntry = soldMap.get(`id:${p.id}`) || soldMap.get(`desc:${String(p.description || '').toLowerCase()}`);
      const sold60 = soldEntry?.qty || 0;
      const minStock = Math.max(1, Number(p.min_stock) || 3);
      const curStock = Number(p.stock) || 0;
      const targetStock = Math.max(minStock * 2, sold60);
      const suggestedBuy = curStock <= minStock ? Math.max(1, targetStock - curStock) : 0;
      const unitCost = roundCents(Number(p.purchase_price) || 0);
      return {
        id: p.id,
        description: p.description,
        sku: p.sku || `#${p.id}`,
        stock: curStock,
        min_stock: minStock,
        sold_60d: sold60,
        suggested_buy_qty: suggestedBuy,
        supplier: p.distributor || 'Não informado',
        unit_cost: unitCost,
        estimated_cost: unitCost > 0 ? roundCents(unitCost * suggestedBuy) : null,
        sale_price: roundCents(Number(p.sale_price) || 0),
        brand: p.brand || ''
      };
    });

    const outOfStock = enriched.filter(p => p.stock <= 0);
    const lowStock = enriched.filter(p => p.stock > 0 && p.stock <= p.min_stock);
    const shoppingList = enriched
      .filter(p => p.stock <= p.min_stock)
      .sort((a, b) => a.stock - b.stock || b.sold_60d - a.sold_60d)
      .slice(0, 50);
    const topSelling = [...enriched].filter(p => p.sold_60d > 0).sort((a, b) => b.sold_60d - a.sold_60d).slice(0, 15);
    const stagnant = enriched.filter(p => p.stock > 0 && p.sold_60d === 0).slice(0, 20);

    return {
      total_products: products.length,
      out_of_stock_count: outOfStock.length,
      low_stock_count: lowStock.length,
      stagnant_count: stagnant.length,
      out_of_stock: outOfStock.slice(0, 25),
      low_stock: lowStock.slice(0, 25),
      shopping_list: shoppingList,
      shopping_list_estimated_total: roundCents(shoppingList.reduce((a, b) => a + (b.estimated_cost || 0), 0)),
      top_selling: topSelling,
      stagnant
    };
  }

  getWorkshopIntelligence(userId: number, minPatioDays = 0) {
    const today = new Date();
    const motorcyclesCount = (this.db.prepare("SELECT COUNT(*) as c FROM motorcycles WHERE user_id = ?").get(userId) as any)?.c || 0;

    // Agendamentos & Pátio
    let patioItems: any[] = [];
    if (this.hasTable('agendamentos')) {
      try {
        const ags = this.db.prepare(`
          SELECT a.*, c.name as customer_name, m.model as moto_model, m.plate as moto_plate
          FROM agendamentos a
          LEFT JOIN customers c ON c.id = a.cliente_id
          LEFT JOIN motorcycles m ON m.id = a.motorcycle_id
          WHERE a.user_id = ? AND COALESCE(a.status, '') NOT IN ('ENTREGUE / FINALIZADA', 'CANCELADO')
          ORDER BY COALESCE(a.data_entrada, a.data_agendamento) ASC
        `).all(userId) as any[];

        patioItems = ags.map(a => {
          const refDate = a.data_entrada || a.data_agendamento || a.created_at;
          const diffDays = refDate ? Math.max(0, Math.floor((today.getTime() - new Date(refDate).getTime()) / (1000 * 60 * 60 * 24))) : 0;
          return {
            id: a.id,
            customer_name: a.customer_name || 'Cliente',
            plate: a.moto_plate || 'Sem placa',
            model: a.moto_model || 'Moto não informada',
            days_in_patio: diffDays,
            status: a.status || 'AGENDADO',
            date: a.data_agendamento
          };
        });
      } catch {}
    }

    // OS Abertas / Em andamento / Prontas (compatível com type = 'Oficina' OU is_os = 1)
    const hasIsOs = this.hasColumn('sales', 'is_os');
    const hasType = this.hasColumn('sales', 'type');
    const osWhere = hasIsOs && hasType
      ? "(is_os = 1 OR LOWER(COALESCE(type, '')) = 'oficina')"
      : hasIsOs
        ? "is_os = 1"
        : hasType
          ? "LOWER(COALESCE(type, '')) = 'oficina'"
          : "1 = 0";

    const osRows = this.db.prepare(`
      SELECT id, customer_name, moto_details, status, payment_status, total, date, mechanic_name
      FROM sales
      WHERE user_id = ? AND ${osWhere} AND COALESCE(status, '') != 'Cancelado'
      ORDER BY date DESC
      LIMIT 100
    `).all(userId) as any[];

    const openOS = osRows.filter(o => !['entregue', 'finalizado', 'concluído', 'concluido'].includes(String(o.status || '').toLowerCase()));
    const readyOS = osRows.filter(o => String(o.status || '').toLowerCase() === 'pronto');
    const stuckBikes = patioItems.filter(p => p.days_in_patio >= minPatioDays).sort((a, b) => b.days_in_patio - a.days_in_patio);
    const longestInPatio = patioItems.length > 0 ? [...patioItems].sort((a, b) => b.days_in_patio - a.days_in_patio)[0] : null;

    return {
      motorcycles_count: motorcyclesCount,
      open_os_count: openOS.length,
      ready_for_delivery_count: readyOS.length,
      patio_total_count: patioItems.length,
      longest_in_patio: longestInPatio,
      stuck_bikes: stuckBikes,
      open_os: openOS.slice(0, 20)
    };
  }

  getDailySalesSeries(userId: number, days = 14) {
    const today = getBrasiliaYMD();
    const startDate = addDaysYMD(today, -(Math.max(1, days) - 1));
    const queryStart = addDaysYMD(startDate, -1);
    const queryEnd = addDaysYMD(today, 1);

    const rows = this.db.prepare(`
      SELECT date, total, payment_status, status
      FROM sales
      WHERE user_id = ?
        AND substr(date, 1, 10) >= ?
        AND substr(date, 1, 10) <= ?
    `).all(userId, queryStart, queryEnd) as any[];

    const byDay = new Map<string, { sales_count: number; gross_revenue: number; received_amount: number }>();
    for (const r of rows) {
      if (this.isRowCancelled(r)) continue;
      const d = toBrasiliaYMDFromStored(r.date);
      if (d < startDate || d > today) continue;
      const cur = byDay.get(d) || { sales_count: 0, gross_revenue: 0, received_amount: 0 };
      const tot = roundCents(Number(r.total) || 0);
      cur.sales_count += 1;
      cur.gross_revenue = roundCents(cur.gross_revenue + tot);
      if (['pago', 'paga'].includes(String(r.payment_status || '').toLowerCase())) {
        cur.received_amount = roundCents(cur.received_amount + tot);
      }
      byDay.set(d, cur);
    }

    const series: Array<{ date: string; label: string; sales_count: number; gross_revenue: number; received_amount: number }> = [];
    for (let i = 0; i < days; i++) {
      const d = addDaysYMD(startDate, i);
      const found = byDay.get(d);
      const parts = d.split('-');
      series.push({
        date: d,
        label: `${parts[2]}/${parts[1]}`,
        sales_count: Number(found?.sales_count || 0),
        gross_revenue: roundCents(Number(found?.gross_revenue || 0)),
        received_amount: roundCents(Number(found?.received_amount || 0))
      });
    }
    return {
      period: { startDate, endDate: today, days },
      total_revenue: roundCents(series.reduce((a, b) => a + b.gross_revenue, 0)),
      total_received: roundCents(series.reduce((a, b) => a + b.received_amount, 0)),
      series
    };
  }

  getMonthlyRevenueSeries(userId: number, months = 6) {
    const series: Array<{ month: string; gross_revenue: number; received_amount: number; sales_count: number }> = [];
    for (let m = -(months - 1); m <= 0; m++) {
      const b = getMonthBounds(m);
      const s = this.getSalesSummary(userId, b.start, b.end);
      series.push({
        month: b.label,
        gross_revenue: s.gross_revenue,
        received_amount: s.received_amount,
        sales_count: s.sales_count
      });
    }
    return series;
  }

  getSalesHistory(userId: number, opts: { search?: string; startDate?: string; endDate?: string; onlyOS?: boolean; status?: string; limit?: number } = {}) {
    const limit = Math.min(100, Math.max(1, Number(opts.limit || 25)));
    const hasIsOs = this.hasColumn('sales', 'is_os');
    const hasType = this.hasColumn('sales', 'type');
    let sql = `
      SELECT s.id, s.date, COALESCE(c.name, s.customer_name, 'Cliente Balcão') as customer_name,
             s.total, s.labor_value, s.payment_method, s.payment_status, s.status,
             ${hasType ? 's.type' : "'Balcão' as type"},
             ${hasIsOs ? 's.is_os' : '0 as is_os'},
             s.moto_details, s.mechanic_name
      FROM sales s
      LEFT JOIN customers c ON c.id = s.customer_id
      WHERE s.user_id = ? AND COALESCE(s.status, '') != 'Cancelado'
    `;
    const params: any[] = [userId];

    if (opts.startDate) {
      sql += " AND substr(s.date, 1, 10) >= ?";
      params.push(addDaysYMD(opts.startDate, -1));
    }
    if (opts.endDate) {
      sql += " AND substr(s.date, 1, 10) <= ?";
      params.push(addDaysYMD(opts.endDate, 1));
    }
    if (opts.onlyOS) {
      if (hasIsOs && hasType) {
        sql += " AND (s.is_os = 1 OR LOWER(COALESCE(s.type, '')) = 'oficina')";
      } else if (hasIsOs) {
        sql += " AND s.is_os = 1";
      } else if (hasType) {
        sql += " AND LOWER(COALESCE(s.type, '')) = 'oficina'";
      } else {
        sql += " AND 1 = 0";
      }
    }
    if (opts.status) {
      sql += " AND LOWER(COALESCE(s.status, '')) LIKE ?";
      params.push(`%${opts.status.toLowerCase()}%`);
    }
    if (opts.search && opts.search.trim()) {
      const q = `%${opts.search.trim().toLowerCase()}%`;
      sql += " AND (LOWER(COALESCE(c.name, s.customer_name, '')) LIKE ? OR LOWER(COALESCE(s.moto_details, '')) LIKE ? OR LOWER(CAST(s.id AS TEXT)) LIKE ?)";
      params.push(q, q, q);
    }

    sql += " ORDER BY s.date DESC LIMIT ?";
    params.push(limit);

    const rows = this.db.prepare(sql).all(...params) as any[];
    return rows
      .filter(r => {
        const d = toBrasiliaYMDFromStored(r.date);
        if (opts.startDate && d < opts.startDate) return false;
        if (opts.endDate && d > opts.endDate) return false;
        return true;
      })
      .map(r => ({
        id: r.id,
        date: toBrasiliaYMDFromStored(r.date),
        customer_name: r.customer_name,
        type: this.isRowOS(r) ? 'Ordem de Serviço' : 'Venda PDV',
        moto_details: r.moto_details || '',
        mechanic_name: r.mechanic_name || '',
        payment_method: r.payment_method || 'Não informado',
        payment_status: r.payment_status || 'Pago',
        status: r.status || 'Concluído',
        total: roundCents(Number(r.total) || 0),
        labor_value: roundCents(Number(r.labor_value) || 0)
      }));
  }

  searchInventoryProducts(userId: number, opts: { query?: string; onlyLowStock?: boolean; includeCost?: boolean; limit?: number } = {}) {
    const limit = Math.min(60, Math.max(1, Number(opts.limit || 25)));
    const hasMinStock = this.hasColumn('products', 'min_stock');
    let sql = `
      SELECT id, description, sku, barcode, brand, category, application, location, distributor,
             stock, ${hasMinStock ? 'COALESCE(min_stock, 3)' : '3'} as min_stock, purchase_price, sale_price
      FROM products
      WHERE user_id = ?
    `;
    const params: any[] = [userId];

    if (opts.query && opts.query.trim()) {
      const q = `%${opts.query.trim().toLowerCase()}%`;
      sql += " AND (LOWER(description) LIKE ? OR LOWER(COALESCE(sku, '')) LIKE ? OR LOWER(COALESCE(brand, '')) LIKE ? OR LOWER(COALESCE(application, '')) LIKE ? OR LOWER(COALESCE(category, '')) LIKE ?)";
      params.push(q, q, q, q, q);
    }
    if (opts.onlyLowStock) {
      sql += hasMinStock ? " AND stock <= COALESCE(min_stock, 3)" : " AND stock <= 3";
    }
    sql += " ORDER BY stock ASC, description ASC LIMIT ?";
    params.push(limit);

    const rows = this.db.prepare(sql).all(...params) as any[];
    return rows.map(p => ({
      id: p.id,
      description: p.description,
      sku: p.sku || `#${p.id}`,
      brand: p.brand || '',
      category: p.category || '',
      application: p.application || '',
      location: p.location || '',
      stock: Number(p.stock) || 0,
      min_stock: Number(p.min_stock) || 3,
      sale_price: roundCents(Number(p.sale_price) || 0),
      ...(opts.includeCost
        ? {
            purchase_price: roundCents(Number(p.purchase_price) || 0),
            supplier: p.distributor || 'Não informado'
          }
        : {})
    }));
  }

  getTopSellingProducts(userId: number, days = 60, limit = 15) {
    const soldMap = this.getSoldQuantityMap(userId, days);
    const productsById = new Map<number, any>();
    const productsByDesc = new Map<string, any>();
    const allProds = this.db.prepare("SELECT id, description, sku, stock, sale_price FROM products WHERE user_id = ?").all(userId) as any[];
    for (const p of allProds) {
      productsById.set(Number(p.id), p);
      productsByDesc.set(String(p.description || '').toLowerCase(), p);
    }

    const list: Array<{ description: string; sku: string; qty_sold: number; revenue: number; current_stock: number }> = [];
    for (const [key, val] of soldMap.entries()) {
      const prod = key.startsWith('id:')
        ? productsById.get(Number(key.slice(3)))
        : productsByDesc.get(key.slice(5));
      list.push({
        description: prod?.description || val.description,
        sku: prod?.sku || (prod?.id ? `#${prod.id}` : '-'),
        qty_sold: val.qty,
        revenue: val.revenue,
        current_stock: prod ? Number(prod.stock || 0) : 0
      });
    }

    return list
      .sort((a, b) => b.qty_sold - a.qty_sold || b.revenue - a.revenue)
      .slice(0, limit);
  }

  getOverdueCustomersDetailed(userId: number) {
    const today = getBrasiliaYMD();
    const byCust = new Map<string, { customer_id: any; customer_name: string; whatsapp: string; overdue_count: number; total_overdue: number; oldest_due_date: string }>();

    if (this.hasTable('credit')) {
      try {
        const hasPaidVal = this.hasColumn('credit', 'paid_value');
        const hasPhone = this.hasColumn('customers', 'phone');
        const creditRows = this.db.prepare(`
          SELECT cr.id, cr.customer_id, COALESCE(c.name, 'Cliente') as customer_name,
                 COALESCE(c.whatsapp, ${hasPhone ? 'c.phone,' : ''} '') as whatsapp,
                 cr.original_value, ${hasPaidVal ? 'COALESCE(cr.paid_value, 0)' : '0'} as paid_value,
                 cr.due_date, cr.status
          FROM credit cr
          LEFT JOIN customers c ON c.id = cr.customer_id
          WHERE cr.user_id = ?
            AND LOWER(COALESCE(cr.status, '')) NOT IN ('pago', 'paga', 'cancelado', 'cancelada', 'estornado')
            AND cr.due_date IS NOT NULL
            AND substr(cr.due_date, 1, 10) < ?
        `).all(userId, today) as any[];

        for (const r of creditRows) {
          const balance = roundCents(Math.max(0, (Number(r.original_value) || 0) - (Number(r.paid_value) || 0)));
          if (balance <= 0) continue;
          const key = r.customer_id ? `id:${r.customer_id}` : `name:${r.customer_name}`;
          const due = String(r.due_date).slice(0, 10);
          const cur = byCust.get(key) || {
            customer_id: r.customer_id,
            customer_name: r.customer_name,
            whatsapp: r.whatsapp || '',
            overdue_count: 0,
            total_overdue: 0,
            oldest_due_date: due
          };
          cur.overdue_count += 1;
          cur.total_overdue = roundCents(cur.total_overdue + balance);
          if (due < cur.oldest_due_date) cur.oldest_due_date = due;
          byCust.set(key, cur);
        }
      } catch {}
    }

    try {
      const cutoff30 = addDaysYMD(today, -30);
      const hasSaleIdOnCredit = this.hasTable('credit') && this.hasColumn('credit', 'sale_id');
      const notInCredit = hasSaleIdOnCredit ? "AND NOT EXISTS (SELECT 1 FROM credit cr WHERE cr.sale_id = s.id)" : "";
      const hasPhone = this.hasColumn('customers', 'phone');
      const salesOpen = this.db.prepare(`
        SELECT s.id, s.customer_id, COALESCE(c.name, s.customer_name, 'Cliente') as customer_name,
               COALESCE(c.whatsapp, ${hasPhone ? 'c.phone,' : ''} '') as whatsapp,
               s.total, s.date, s.due_date
        FROM sales s
        LEFT JOIN customers c ON c.id = s.customer_id
        WHERE s.user_id = ?
          AND COALESCE(s.status, '') != 'Cancelado'
          AND LOWER(COALESCE(s.payment_status, '')) NOT IN ('pago', 'paga', 'cancelado', 'cancelada')
          ${notInCredit}
      `).all(userId) as any[];

      for (const s of salesOpen) {
        const refDue = s.due_date ? String(s.due_date).slice(0, 10) : '';
        const saleDay = toBrasiliaYMDFromStored(s.date);
        const isLate = refDue ? refDue < today : (saleDay && saleDay <= cutoff30);
        if (!isLate) continue;
        const key = s.customer_id ? `id:${s.customer_id}` : `name:${s.customer_name}`;
        const cur = byCust.get(key) || {
          customer_id: s.customer_id,
          customer_name: s.customer_name,
          whatsapp: s.whatsapp || '',
          overdue_count: 0,
          total_overdue: 0,
          oldest_due_date: refDue || saleDay
        };
        cur.overdue_count += 1;
        cur.total_overdue = roundCents(cur.total_overdue + (Number(s.total) || 0));
        const candDate = refDue || saleDay;
        if (candDate && candDate < cur.oldest_due_date) cur.oldest_due_date = candDate;
        byCust.set(key, cur);
      }
    } catch {}

    const list = Array.from(byCust.values()).sort((a, b) => b.total_overdue - a.total_overdue);
    return {
      overdue_customers_count: list.length,
      total_overdue_amount: roundCents(list.reduce((a, b) => a + b.total_overdue, 0)),
      customers: list
    };
  }

  getSafeVirtualCatalogSearch(userId: number, query: string) {
    const q = `%${query.trim().toLowerCase()}%`;
    const products = this.db.prepare(`
      SELECT id, description, sku, brand, application, sale_price, stock
      FROM products
      WHERE user_id = ?
        AND (LOWER(description) LIKE ? OR LOWER(COALESCE(sku, '')) LIKE ? OR LOWER(COALESCE(application, '')) LIKE ? OR LOWER(COALESCE(brand, '')) LIKE ?)
      ORDER BY stock DESC, description ASC
      LIMIT 8
    `).all(userId, q, q, q, q) as any[];

    return products.map(p => ({
      id: p.id,
      name: p.description,
      sku: p.sku || '',
      brand: p.brand || '',
      application: p.application || '',
      sale_price: roundCents(Number(p.sale_price) || 0),
      available: (Number(p.stock) || 0) > 0
    }));
  }

  getAlertRules(userId: number) {
    const row = this.db.prepare("SELECT * FROM ozzy_alert_rules WHERE user_id = ?").get(userId) as any;
    if (!row) {
      return {
        user_id: userId,
        payable_days_before: 2,
        patio_max_days: 3,
        low_stock_enabled: 1,
        overdue_customers_enabled: 1,
        pending_os_enabled: 1,
        pending_payouts_enabled: 1,
        upcoming_appointments_days: 2,
        auto_external_send: 0
      };
    }
    return row;
  }

  runAlertSweep(userId: number) {
    const rules = this.getAlertRules(userId);
    const today = getBrasiliaYMD();
    const payableCutoff = addDaysYMD(today, Number(rules.payable_days_before ?? 2));
    const generated: any[] = [];

    const upsertAlert = (a: {
      dedup_key: string;
      alert_type: string;
      severity: 'CRITICA' | 'ALTA' | 'MEDIA' | 'INFO';
      title: string;
      description: string;
      entity_type?: string;
      entity_id?: string;
      due_date?: string;
    }) => {
      const existing = this.db.prepare(
        "SELECT id, status FROM ozzy_alerts WHERE user_id = ? AND dedup_key = ? AND status = 'ABERTO'"
      ).get(userId, a.dedup_key) as any;
      if (existing) return;
      const id = randomUUID();
      this.db.prepare(`
        INSERT INTO ozzy_alerts (id, user_id, dedup_key, alert_type, severity, title, description, entity_type, entity_id, due_date, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ABERTO')
      `).run(id, userId, a.dedup_key, a.alert_type, a.severity, a.title, a.description, a.entity_type || null, a.entity_id || null, a.due_date || null);
      generated.push({ id, ...a });
    };

    try {
      const payables = this.db.prepare(`
        SELECT id, fornecedor, valor, due_date, status
        FROM accounts_payable
        WHERE user_id = ? AND LOWER(COALESCE(status, '')) NOT IN ('pago', 'paga', 'cancelado', 'cancelada')
      `).all(userId) as any[];

      for (const p of payables) {
        const due = String(p.due_date || '').slice(0, 10);
        if (!due) continue;
        if (due < today) {
          upsertAlert({
            dedup_key: `payable_overdue:${p.id}`,
            alert_type: 'CONTA_VENCIDA',
            severity: 'CRITICA',
            title: `Conta vencida: ${p.fornecedor}`,
            description: `Valor de R$ ${Number(p.valor || 0).toFixed(2)} venceu em ${due}.`,
            entity_type: 'accounts_payable',
            entity_id: String(p.id),
            due_date: due
          });
        } else if (due <= payableCutoff) {
          upsertAlert({
            dedup_key: `payable_soon:${p.id}:${due}`,
            alert_type: 'CONTA_A_VENCER',
            severity: 'ALTA',
            title: `Conta próxima do vencimento: ${p.fornecedor}`,
            description: `Valor de R$ ${Number(p.valor || 0).toFixed(2)} vence em ${due} (alerta configurado para ${rules.payable_days_before} dia(s) antes).`,
            entity_type: 'accounts_payable',
            entity_id: String(p.id),
            due_date: due
          });
        }
      }
    } catch {}

    if (rules.low_stock_enabled) {
      const stock = this.getStockIntelligence(userId);
      if (stock.out_of_stock_count > 0) {
        upsertAlert({
          dedup_key: `stock_zero:${today}`,
          alert_type: 'ESTOQUE_ZERADO',
          severity: 'CRITICA',
          title: `${stock.out_of_stock_count} produto(s) sem estoque`,
          description: `Exemplos: ${stock.out_of_stock.slice(0, 4).map(p => p.description).join(', ')}.`,
          entity_type: 'inventory'
        });
      }
      if (stock.low_stock_count > 0) {
        upsertAlert({
          dedup_key: `stock_low:${today}`,
          alert_type: 'ESTOQUE_BAIXO',
          severity: 'MEDIA',
          title: `${stock.low_stock_count} produto(s) abaixo do estoque mínimo`,
          description: `Peças próximas de acabar: ${stock.low_stock.slice(0, 4).map(p => `${p.description} (${p.stock} un)`).join(', ')}.`,
          entity_type: 'inventory'
        });
      }
    }

    const workshop = this.getWorkshopIntelligence(userId, Number(rules.patio_max_days ?? 3));
    for (const bike of workshop.stuck_bikes.slice(0, 10)) {
      upsertAlert({
        dedup_key: `patio_stuck:${bike.id}:${today}`,
        alert_type: 'MOTO_PARADA_PATIO',
        severity: 'ALTA',
        title: `Moto parada há ${bike.days_in_patio} dia(s): ${bike.model} (${bike.plate})`,
        description: `Cliente: ${bike.customer_name} | Situação: ${bike.status}.`,
        entity_type: 'agendamento',
        entity_id: String(bike.id)
      });
    }

    if (rules.overdue_customers_enabled) {
      const fin = this.getFinancialIntelligence(userId);
      if (fin.accounts_receivable.late_debtors.length > 0) {
        upsertAlert({
          dedup_key: `late_customers:${today}`,
          alert_type: 'CLIENTES_ATRASADOS',
          severity: 'ALTA',
          title: `${fin.accounts_receivable.late_debtors.length} cliente(s) com pagamento atrasado`,
          description: `Maiores pendências: ${fin.accounts_receivable.late_debtors.slice(0, 3).map(d => `${d.customer_name} (R$ ${d.total_due.toFixed(2)})`).join(', ')}.`,
          entity_type: 'cobranca'
        });
      }
      if (rules.pending_payouts_enabled && fin.total_pending_mechanic_payouts > 0) {
        upsertAlert({
          dedup_key: `pending_payouts:${today}`,
          alert_type: 'REPASSE_PENDENTE',
          severity: 'MEDIA',
          title: `Repasses pendentes aos mecânicos: R$ ${fin.total_pending_mechanic_payouts.toFixed(2)}`,
          description: `Confira a aba Comissões & Mecânicos para programação de pagamento.`,
          entity_type: 'commissions'
        });
      }
    }

    return { generated_count: generated.length, generated };
  }
}
