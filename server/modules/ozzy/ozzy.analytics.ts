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
