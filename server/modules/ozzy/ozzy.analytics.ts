// server/modules/ozzy/ozzy.analytics.ts
// Consultas determinísticas, parametrizadas e seguras (ZERO SQL arbitrário da IA)
import type Database from 'better-sqlite3';
import { randomUUID } from 'crypto';

function roundCents(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

function getTodayYMD(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function addDaysYMD(ymd: string, days: number): string {
  const d = new Date(`${ymd}T12:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getMonthBounds(offsetMonths = 0): { start: string; end: string; label: string } {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth() + offsetMonths, 1);
  const start = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0);
  const end = `${lastDay.getFullYear()}-${String(lastDay.getMonth() + 1).padStart(2, '0')}-${String(lastDay.getDate()).padStart(2, '0')}`;
  const label = `${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
  return { start, end, label };
}

export class OzzyAnalyticsEngine {
  constructor(private db: Database.Database) {}

  getSalesSummary(userId: number, startDate: string, endDate: string) {
    const rows = this.db.prepare(`
      SELECT id, date, total, labor_value, commission, payment_method, payment_status, status, is_os, customer_name
      FROM sales
      WHERE user_id = ?
        AND COALESCE(status, '') != 'Cancelado'
        AND date(date) >= date(?)
        AND date(date) <= date(?)
      ORDER BY date DESC
    `).all(userId, startDate, endDate) as any[];

    let grossRevenue = 0;
    let receivedAmount = 0;
    let pendingAmount = 0;
    let laborRevenue = 0;
    let totalCommission = 0;
    const byPaymentMethod = new Map<string, { method: string; count: number; total: number }>();

    for (const r of rows) {
      const tot = roundCents(Number(r.total) || 0);
      grossRevenue = roundCents(grossRevenue + tot);
      if (String(r.payment_status || '').toLowerCase() === 'pago') {
        receivedAmount = roundCents(receivedAmount + tot);
      } else {
        pendingAmount = roundCents(pendingAmount + tot);
      }
      laborRevenue = roundCents(laborRevenue + (Number(r.labor_value) || 0));
      totalCommission = roundCents(totalCommission + (Number(r.commission) || 0));

      const pm = r.payment_method || 'Não informado';
      const cur = byPaymentMethod.get(pm) || { method: pm, count: 0, total: 0 };
      cur.count += 1;
      cur.total = roundCents(cur.total + tot);
      byPaymentMethod.set(pm, cur);
    }

    return {
      period: { startDate, endDate },
      sales_count: rows.length,
      os_count: rows.filter(r => Number(r.is_os) === 1).length,
      pdv_count: rows.filter(r => Number(r.is_os) !== 1).length,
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
    const today = getTodayYMD();

    const sales = this.getSalesSummary(userId, sDate, eDate);

    // Contas a Pagar
    let payables: any[] = [];
    try {
      payables = this.db.prepare(`
        SELECT id, fornecedor, valor, due_date, status, categoria
        FROM accounts_payable
        WHERE user_id = ?
      `).all(userId) as any[];
    } catch {}

    const openPayables = payables.filter(p => !['pago', 'paga', 'cancelado', 'cancelada'].includes(String(p.status || '').toLowerCase()));
    const overduePayables = openPayables.filter(p => p.due_date && String(p.due_date).slice(0, 10) < today);
    const totalToPay = roundCents(openPayables.reduce((a, b) => a + (Number(b.valor) || 0), 0));
    const totalOverdueToPay = roundCents(overduePayables.reduce((a, b) => a + (Number(b.valor) || 0), 0));

    // Contas a Receber / Fiado (sales com payment_status != Pago ou tabela credit)
    let openReceivables: any[] = [];
    try {
      openReceivables = this.db.prepare(`
        SELECT s.id, s.customer_id, COALESCE(c.name, s.customer_name, 'Cliente') as customer_name,
               s.total, s.date, s.payment_status, s.payment_method
        FROM sales s
        LEFT JOIN customers c ON c.id = s.customer_id
        WHERE s.user_id = ?
          AND COALESCE(s.status, '') != 'Cancelado'
          AND LOWER(COALESCE(s.payment_status, '')) NOT IN ('pago', 'paga')
        ORDER BY s.date ASC
      `).all(userId) as any[];
    } catch {}

    const debtorsMap = new Map<string, { customer_id: any; customer_name: string; count: number; total_due: number; oldest_date: string }>();
    for (const r of openReceivables) {
      const key = String(r.customer_id || r.customer_name);
      const cur = debtorsMap.get(key) || {
        customer_id: r.customer_id,
        customer_name: r.customer_name,
        count: 0,
        total_due: 0,
        oldest_date: String(r.date || '').slice(0, 10)
      };
      cur.count += 1;
      cur.total_due = roundCents(cur.total_due + (Number(r.total) || 0));
      debtorsMap.set(key, cur);
    }

    const totalToReceive = roundCents(openReceivables.reduce((a, b) => a + (Number(b.total) || 0), 0));
    const overdueCutoff = addDaysYMD(today, -30);
    const lateDebtors = Array.from(debtorsMap.values())
      .filter(d => d.oldest_date && d.oldest_date <= overdueCutoff)
      .sort((a, b) => b.total_due - a.total_due);

    // Repasses aos mecânicos pendentes
    let mechanicPayoutsSummary: any[] = [];
    try {
      const mechs = this.db.prepare("SELECT id, name FROM mechanics WHERE user_id = ?").all(userId) as any[];
      for (const m of mechs) {
        const osComm = (this.db.prepare(`
          SELECT COALESCE(SUM(commission), 0) as total
          FROM sales
          WHERE user_id = ? AND is_os = 1 AND mechanic_id = ?
            AND COALESCE(status, '') != 'Cancelado'
            AND date(date) >= date(?) AND date(date) <= date(?)
        `).get(userId, m.id, sDate, eDate) as any)?.total || 0;

        let paid = 0;
        try {
          paid = (this.db.prepare(`
            SELECT COALESCE(SUM(amount), 0) as total
            FROM service_commission_payments
            WHERE user_id = ? AND mechanic_id = ? AND type = 'PAGAMENTO'
              AND date(created_at) >= date(?) AND date(created_at) <= date(?)
          `).get(userId, m.id, sDate, eDate) as any)?.total || 0;
        } catch {}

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
        open_count: openReceivables.length,
        total_open: totalToReceive,
        debtors: Array.from(debtorsMap.values()).sort((a, b) => b.total_due - a.total_due).slice(0, 20),
        late_debtors: lateDebtors.slice(0, 20)
      },
      mechanic_payouts: mechanicPayoutsSummary,
      total_pending_mechanic_payouts: roundCents(mechanicPayoutsSummary.reduce((a, b) => a + b.pending, 0))
    };
  }

  getStockIntelligence(userId: number) {
    const products = this.db.prepare(`
      SELECT id, description, sku, barcode, stock, COALESCE(min_stock, 3) as min_stock,
             purchase_price, sale_price, distributor, brand, category
      FROM products
      WHERE user_id = ?
      ORDER BY stock ASC, description ASC
    `).all(userId) as any[];

    // Histórico de vendas dos últimos 60 dias por produto
    const since60 = addDaysYMD(getTodayYMD(), -60);
    const recentSales = this.db.prepare(`
      SELECT items FROM sales
      WHERE user_id = ? AND COALESCE(status, '') != 'Cancelado' AND date(date) >= date(?)
    `).all(userId, since60) as any[];

    const soldQtyMap = new Map<string, number>();
    for (const s of recentSales) {
      try {
        const items = typeof s.items === 'string' ? JSON.parse(s.items) : [];
        for (const it of items) {
          if (it.type === 'service') continue;
          const qty = Number(it.quantity) || 1;
          const keyId = it.product_id ? `id:${it.product_id}` : `desc:${String(it.description || '').toLowerCase()}`;
          soldQtyMap.set(keyId, (soldQtyMap.get(keyId) || 0) + qty);
        }
      } catch {}
    }

    const enriched = products.map(p => {
      const sold60 = soldQtyMap.get(`id:${p.id}`) || soldQtyMap.get(`desc:${String(p.description || '').toLowerCase()}`) || 0;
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

    // OS Abertas / Em andamento / Prontas
    const osRows = this.db.prepare(`
      SELECT id, customer_name, moto_details, status, payment_status, total, date, mechanic_name
      FROM sales
      WHERE user_id = ? AND is_os = 1 AND COALESCE(status, '') != 'Cancelado'
      ORDER BY date DESC
      LIMIT 100
    `).all(userId) as any[];

    const openOS = osRows.filter(o => !['Entregue', 'Finalizado', 'Concluído'].includes(o.status || ''));
    const readyOS = osRows.filter(o => o.status === 'Pronto');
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

  /**
   * Série diária de faturamento (para gráficos e relatórios financeiros).
   */
  getDailySalesSeries(userId: number, days = 14) {
    const today = getTodayYMD();
    const startDate = addDaysYMD(today, -(Math.max(1, days) - 1));
    const rows = this.db.prepare(`
      SELECT substr(date, 1, 10) as day,
             COUNT(*) as sales_count,
             COALESCE(SUM(total), 0) as gross_revenue,
             COALESCE(SUM(CASE WHEN LOWER(COALESCE(payment_status, '')) IN ('pago', 'paga') THEN total ELSE 0 END), 0) as received_amount
      FROM sales
      WHERE user_id = ?
        AND COALESCE(status, '') != 'Cancelado'
        AND date(date) >= date(?)
        AND date(date) <= date(?)
      GROUP BY substr(date, 1, 10)
      ORDER BY day ASC
    `).all(userId, startDate, today) as any[];

    const byDay = new Map<string, any>();
    for (const r of rows) byDay.set(String(r.day), r);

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

  /**
   * Série mensal de faturamento (últimos N meses).
   */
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

  /**
   * Histórico detalhado de vendas e OS com filtro por cliente, período ou tipo.
   */
  getSalesHistory(userId: number, opts: { search?: string; startDate?: string; endDate?: string; onlyOS?: boolean; status?: string; limit?: number } = {}) {
    const limit = Math.min(100, Math.max(1, Number(opts.limit || 25)));
    let sql = `
      SELECT s.id, s.date, COALESCE(c.name, s.customer_name, 'Cliente Balcão') as customer_name,
             s.total, s.labor_value, s.payment_method, s.payment_status, s.status, s.is_os, s.moto_details, s.mechanic_name
      FROM sales s
      LEFT JOIN customers c ON c.id = s.customer_id
      WHERE s.user_id = ? AND COALESCE(s.status, '') != 'Cancelado'
    `;
    const params: any[] = [userId];

    if (opts.startDate) {
      sql += " AND date(s.date) >= date(?)";
      params.push(opts.startDate);
    }
    if (opts.endDate) {
      sql += " AND date(s.date) <= date(?)";
      params.push(opts.endDate);
    }
    if (opts.onlyOS) {
      sql += " AND s.is_os = 1";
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
    return rows.map(r => ({
      id: r.id,
      date: String(r.date || '').slice(0, 10),
      customer_name: r.customer_name,
      type: Number(r.is_os) === 1 ? 'Ordem de Serviço' : 'Venda PDV',
      moto_details: r.moto_details || '',
      mechanic_name: r.mechanic_name || '',
      payment_method: r.payment_method || 'Não informado',
      payment_status: r.payment_status || 'Pago',
      status: r.status || 'Concluído',
      total: roundCents(Number(r.total) || 0),
      labor_value: roundCents(Number(r.labor_value) || 0)
    }));
  }

  /**
   * Busca parametrizada e segura de peças no estoque interno (para consulta de colaboradores).
   * Oculta preço de custo se includeCost = false.
   */
  searchInventoryProducts(userId: number, opts: { query?: string; onlyLowStock?: boolean; includeCost?: boolean; limit?: number } = {}) {
    const limit = Math.min(60, Math.max(1, Number(opts.limit || 25)));
    let sql = `
      SELECT id, description, sku, barcode, brand, category, application, location, distributor,
             stock, COALESCE(min_stock, 3) as min_stock, purchase_price, sale_price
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
      sql += " AND stock <= COALESCE(min_stock, 3)";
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

  /**
   * Ranking real dos produtos mais vendidos no período informado.
   */
  getTopSellingProducts(userId: number, days = 60, limit = 15) {
    const since = addDaysYMD(getTodayYMD(), -Math.max(1, days));
    const sales = this.db.prepare(`
      SELECT items FROM sales
      WHERE user_id = ? AND COALESCE(status, '') != 'Cancelado' AND date(date) >= date(?)
    `).all(userId, since) as any[];

    const agg = new Map<string, { description: string; sku: string; qty_sold: number; revenue: number; current_stock: number }>();
    const productsById = new Map<number, any>();
    const productsByDesc = new Map<string, any>();
    const allProds = this.db.prepare("SELECT id, description, sku, stock, sale_price FROM products WHERE user_id = ?").all(userId) as any[];
    for (const p of allProds) {
      productsById.set(Number(p.id), p);
      productsByDesc.set(String(p.description || '').toLowerCase(), p);
    }

    for (const s of sales) {
      try {
        const items = typeof s.items === 'string' ? JSON.parse(s.items) : [];
        if (!Array.isArray(items)) continue;
        for (const it of items) {
          const t = String(it?.type || '').toLowerCase();
          if (t.includes('servi')) continue;
          const qty = Number(it?.quantity) || 1;
          const price = Number(it?.price ?? it?.unit_value ?? 0) || 0;
          const total = Number(it?.total ?? price * qty) || 0;
          const prod = (it?.product_id && productsById.get(Number(it.product_id))) || productsByDesc.get(String(it?.description || '').toLowerCase());
          const key = prod ? `id:${prod.id}` : `desc:${String(it?.description || '').toUpperCase()}`;
          const cur = agg.get(key) || {
            description: prod?.description || String(it?.description || 'Item'),
            sku: prod?.sku || (prod?.id ? `#${prod.id}` : '-'),
            qty_sold: 0,
            revenue: 0,
            current_stock: prod ? Number(prod.stock || 0) : 0
          };
          cur.qty_sold += qty;
          cur.revenue = roundCents(cur.revenue + total);
          agg.set(key, cur);
        }
      } catch {}
    }

    return Array.from(agg.values())
      .sort((a, b) => b.qty_sold - a.qty_sold || b.revenue - a.revenue)
      .slice(0, limit);
  }

  /**
   * Clientes inadimplentes consolidados (combinando tabela credit vencida + vendas pendentes vencidas).
   */
  getOverdueCustomersDetailed(userId: number) {
    const today = getTodayYMD();
    const byCust = new Map<string, { customer_id: any; customer_name: string; whatsapp: string; overdue_count: number; total_overdue: number; oldest_due_date: string }>();

    // 1. Títulos na tabela credit vencidos e em aberto
    try {
      const creditRows = this.db.prepare(`
        SELECT cr.id, cr.customer_id, COALESCE(c.name, 'Cliente') as customer_name,
               COALESCE(c.whatsapp, c.phone, '') as whatsapp,
               cr.original_value, COALESCE(cr.paid_value, 0) as paid_value,
               cr.due_date, cr.status
        FROM credit cr
        LEFT JOIN customers c ON c.id = cr.customer_id
        WHERE cr.user_id = ?
          AND LOWER(COALESCE(cr.status, '')) NOT IN ('pago', 'paga', 'cancelado', 'estornado')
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

    // 2. Caso existam vendas pendentes sem registro correspondente em credit (mais antigas ou com due_date vencido)
    try {
      const cutoff30 = addDaysYMD(today, -30);
      const salesOpen = this.db.prepare(`
        SELECT s.id, s.customer_id, COALESCE(c.name, s.customer_name, 'Cliente') as customer_name,
               COALESCE(c.whatsapp, c.phone, '') as whatsapp,
               s.total, s.date, s.due_date
        FROM sales s
        LEFT JOIN customers c ON c.id = s.customer_id
        WHERE s.user_id = ?
          AND COALESCE(s.status, '') != 'Cancelado'
          AND LOWER(COALESCE(s.payment_status, '')) NOT IN ('pago', 'paga')
          AND NOT EXISTS (SELECT 1 FROM credit cr WHERE cr.sale_id = s.id)
      `).all(userId) as any[];

      for (const s of salesOpen) {
        const refDue = s.due_date ? String(s.due_date).slice(0, 10) : '';
        const saleDay = String(s.date || '').slice(0, 10);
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

  /**
   * Consulta ESTRITAMENTE ISOLADA para Ozzy Virtual (atendimento ao cliente).
   * NUNCA retorna custos, margens, comissões ou dados de outros clientes.
   */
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

  /**
   * Varredura proativa de alertas (roda em background e sob demanda).
   */
  runAlertSweep(userId: number) {
    const rules = this.getAlertRules(userId);
    const today = getTodayYMD();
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

    // 1. Contas a pagar vencidas ou próximas (padrão 2 dias antes)
    try {
      const payables = this.db.prepare(`
        SELECT id, fornecedor, valor, due_date, status
        FROM accounts_payable
        WHERE user_id = ? AND LOWER(COALESCE(status, '')) NOT IN ('pago', 'paga', 'cancelado')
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

    // 2. Estoque zerado e baixo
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

    // 3. Motos paradas no pátio acima do limite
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

    // 4. Clientes em atraso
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
