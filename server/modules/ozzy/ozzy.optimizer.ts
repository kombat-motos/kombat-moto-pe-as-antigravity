// server/modules/ozzy/ozzy.optimizer.ts
// Motor de Otimização Inteligente do Ozzy IA 2.0:
// - 3 Modos de Processamento (Econômico, Inteligente, Avançado)
// - Detecção de Domínio/Módulo para envio seletivo de ferramentas e dados enxutos
// - Respostas diretas Zero-API (0 tokens OpenAI) para perguntas objetivas
// - Cache inteligente com invalidação automática por fingerprint real do banco e isolamento por cargo
import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import { OzzyAnalyticsEngine, getBrasiliaYMD, addDaysYMD } from './ozzy.analytics.js';

export type OzzyProcessingMode = 'ECONOMICO' | 'INTELIGENTE' | 'AVANCADO' | 'LOCAL_ZERO_API' | 'CACHE';

export type OzzyDomain =
  | 'estoque'
  | 'financeiro'
  | 'clientes'
  | 'vendas'
  | 'os'
  | 'oficina'
  | 'agendamentos'
  | 'fornecedores'
  | 'geral';

export interface ProcessingPlan {
  mode: 'ECONOMICO' | 'INTELIGENTE' | 'AVANCADO';
  domains: OzzyDomain[];
  maxTotalTokensTarget: number;
  maxOutputTokens: number;
  maxHistoryMessages: number;
  maxKnowledgeItems: number;
  maxToolIterations: number;
  promptStyleInstruction: string;
}

export interface DirectLocalAnswer {
  reply: string;
  structuredData?: any;
  modulesConsulted: string[];
  domain: OzzyDomain;
  actionProposal?: {
    actionType: string;
    title: string;
    preview: any;
  };
}

function norm(text?: string | null): string {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function fmtBRL(v: number): string {
  return `R$ ${(Number(v) || 0).toFixed(2).replace('.', ',')}`;
}

function getTodayYMD(): string {
  return getBrasiliaYMD();
}

/**
 * 1. Identifica quais módulos do ERP estão relacionados à pergunta para evitar enviar todas as ferramentas e dados.
 */
export function detectQuestionDomains(message: string): OzzyDomain[] {
  const q = norm(message);
  const domains: OzzyDomain[] = [];

  if (/(estoque|peca|produto|reposicao|acabando|zerad|minimo|mais vendid|compra|pneu|oleo|pastilha|relacao|filtro|vela|bateria|sku|codigo)/.test(q)) {
    domains.push('estoque');
  }
  if (/(fornecedor|distribuidor|lista de compra|sugestao de compra|encomenda)/.test(q)) {
    domains.push('fornecedores');
  }
  if (/(faturamento|lucro|receber|pagar|boleto|venc|inadimpl|atrasad|devendo|devedor|fiado|cobranca|financeiro|caixa|comissao|repasse|relatorio financeiro)/.test(q)) {
    domains.push('financeiro');
  }
  if (/(cliente|inadimpl|devedor|devendo|whatsapp|cadastro)/.test(q)) {
    domains.push('clientes');
  }
  if (/(vendi|venda|pdv|balcao|ticket|historico de venda|faturamento)/.test(q)) {
    domains.push('vendas');
  }
  if (/(ordem de servico|ordens de servico|\bos\b|mecanico|mao de obra|servico)/.test(q)) {
    domains.push('os');
  }
  if (/(oficina|patio|moto|parada|entrega|pronta)/.test(q)) {
    domains.push('oficina');
  }
  if (/(agendamento|agenda|horario|marcad)/.test(q)) {
    domains.push('agendamentos');
  }

  return domains.length > 0 ? Array.from(new Set(domains)) : ['geral'];
}

/**
 * 2. Seleciona automaticamente o nível de processamento adequado (Econômico, Inteligente ou Avançado).
 */
export function selectProcessingPlan(message: string, mode: 'ADMIN' | 'VIRTUAL'): ProcessingPlan {
  const q = norm(message);
  const domains = detectQuestionDomains(message);

  // Modo Avançado: apenas relatórios completos, comparações multi-período ou planejamento estratégico
  const isAdvanced =
    mode === 'ADMIN' &&
    /(relatorio completo|relatorio financeiro|planejamento|estrategia|compar|evolucao|tendencia|ultimos 6 meses|previsao|diagnostico completo|plano de acao|analise detalhada)/.test(q);

  if (isAdvanced) {
    return {
      mode: 'AVANCADO',
      domains,
      maxTotalTokensTarget: 7000,
      maxOutputTokens: 1200,
      maxHistoryMessages: 4,
      maxKnowledgeItems: 3,
      maxToolIterations: 3,
      promptStyleInstruction:
        'Apresente primeiro um resumo executivo curto em tópicos objetivos; detalhes completos ficam nas tabelas/gráficos da interface.'
    };
  }

  // Modo Inteligente: análises operacionais de estoque, financeiro, vendas ou oficina com múltiplos fatores
  const isIntelligent =
    mode === 'ADMIN' &&
    (domains.length >= 2 ||
      /(analis|sugest|ranking|mais vendid|reposicao|inadimpl|historico|resumo|balanco|comissao|repasse)/.test(q));

  if (isIntelligent) {
    return {
      mode: 'INTELIGENTE',
      domains,
      maxTotalTokensTarget: 4000,
      maxOutputTokens: 800,
      maxHistoryMessages: 3,
      maxKnowledgeItems: 2,
      maxToolIterations: 2,
      promptStyleInstruction:
        'Seja direto e objetivo. Máximo de 800 tokens. Sem introduções longas, sem repetir a pergunta. Use tópicos curtos.'
    };
  }

  // Modo Econômico: padrão para consultas simples e objetivas
  return {
    mode: 'ECONOMICO',
    domains,
    maxTotalTokensTarget: 1500,
    maxOutputTokens: 300,
    maxHistoryMessages: 2,
    maxKnowledgeItems: 2,
    maxToolIterations: 2,
    promptStyleInstruction:
      'Responda de forma ultra-enxuta (até 300 tokens). Sem saudações longas, sem repetir a pergunta, apenas os números e fatos essenciais.'
  };
}

/**
 * 3. Respostas diretas ZERO-API (0 tokens OpenAI) para perguntas objetivas e seguras.
 * Sempre consulta o banco SQLite em tempo real e respeita permissões do cargo.
 */
export function tryResolveZeroApiAnswer(params: {
  db: Database.Database;
  analytics: OzzyAnalyticsEngine;
  userId: number;
  message: string;
  mode: 'ADMIN' | 'VIRTUAL';
  canSeeFinancials: boolean;
  canSeeCosts: boolean;
}): DirectLocalAnswer | null {
  if (params.mode === 'VIRTUAL') return null;

  const { db, analytics, userId, canSeeFinancials, canSeeCosts } = params;
  const q = norm(params.message);
  const today = getTodayYMD();
  const tomorrow = addDaysYMD(today, 1);

  // Não intercepta perguntas que peçam análise aberta, planejamento, estratégia ou redação criativa
  if (/(estrategia|planejamento|por que|como melhorar|explique em detalhes|escreva uma mensagem personalizada|sugira um plano)/.test(q)) {
    return null;
  }

  // 3.1. Quanto vendi hoje?
  if (/^(ozzy[,:\s]*)?(quanto|qual|total).*(vendi|faturamento|vendas).*(hoje|dia de hoje)\??$/.test(q) || /^vendas de hoje\??$/.test(q)) {
    if (!canSeeFinancials) {
      return {
        reply: 'Seu perfil não possui permissão para consultar dados financeiros de faturamento.',
        modulesConsulted: ['Controle de Permissões'],
        domain: 'financeiro'
      };
    }
    const s = analytics.getSalesSummary(userId, today, today);
    return {
      reply: `**Vendas de hoje (${today} — Horário de Brasília):**\n- **Faturamento bruto:** ${fmtBRL(s.gross_revenue)} (${s.sales_count} registro(s): ${s.pdv_count} PDV e ${s.os_count} OS)\n- **Recebido hoje:** ${fmtBRL(s.received_amount)}\n- **Pendente / Fiado:** ${fmtBRL(s.pending_amount)}\n- **Ticket médio:** ${fmtBRL(s.average_ticket)}`,
      structuredData: s.by_payment_method.length > 0
        ? {
            type: 'table',
            title: `Vendas de Hoje (${today}) por Forma de Pagamento`,
            columns: ['Forma de Pagamento', 'Qtd', 'Total'],
            rows: s.by_payment_method.map(p => [p.method, String(p.count), fmtBRL(p.total)])
          }
        : null,
      modulesConsulted: ['Vendas & PDV (Consulta Direta)'],
      domain: 'vendas'
    };
  }

  // 3.1b. Quanto vendi neste mês?
  if (/^(ozzy[,:\s]*)?(quanto|qual|total).*(vendi|faturamento|vendas).*(neste mes|esse mes|este mes|mes atual|no mes)\??$/.test(q)) {
    if (!canSeeFinancials) {
      return {
        reply: 'Seu perfil não possui permissão para consultar dados financeiros de faturamento.',
        modulesConsulted: ['Controle de Permissões'],
        domain: 'financeiro'
      };
    }
    const monthStart = `${today.slice(0, 7)}-01`;
    const s = analytics.getSalesSummary(userId, monthStart, today);
    return {
      reply: `**Vendas do mês atual (${monthStart} a ${today}):**\n- **Faturamento bruto:** ${fmtBRL(s.gross_revenue)} (${s.sales_count} registro(s): ${s.pdv_count} PDV e ${s.os_count} OS)\n- **Recebido:** ${fmtBRL(s.received_amount)}\n- **Pendente / A receber:** ${fmtBRL(s.pending_amount)}\n- **Mão de obra:** ${fmtBRL(s.labor_revenue)} · **Ticket médio:** ${fmtBRL(s.average_ticket)}`,
      structuredData: s.by_payment_method.length > 0
        ? {
            type: 'table',
            title: `Vendas do Mês (${monthStart} a ${today}) por Forma de Pagamento`,
            columns: ['Forma de Pagamento', 'Qtd', 'Total'],
            rows: s.by_payment_method.map(p => [p.method, String(p.count), fmtBRL(p.total)])
          }
        : null,
      modulesConsulted: ['Vendas & PDV (Consulta Direta)'],
      domain: 'vendas'
    };
  }

  // 3.2. Quantas motos estão na oficina / pátio?
  if (/(quantas|quais).*(motos|motocicletas).*(oficina|patio)/.test(q) && !/mais de/.test(q)) {
    const wk = analytics.getWorkshopIntelligence(userId, 0);
    return {
      reply: `**Oficina e Pátio (${today}):**\n- **Motos no pátio agora:** ${wk.patio_total_count}\n- **Ordens de serviço abertas:** ${wk.open_os_count} (${wk.ready_for_delivery_count} pronta(s) para entrega)`,
      structuredData: wk.stuck_bikes.length > 0
        ? {
            type: 'table',
            title: 'Motos Atualmente na Oficina / Pátio',
            columns: ['Cliente', 'Placa', 'Modelo', 'Dias', 'Situação'],
            rows: wk.stuck_bikes.slice(0, 20).map(b => [b.customer_name, b.plate, b.model, `${b.days_in_patio}d`, b.status])
          }
        : wk.open_os.length > 0
        ? {
            type: 'table',
            title: 'Ordens de Serviço em Aberto na Oficina',
            columns: ['OS #', 'Cliente', 'Moto', 'Status', 'Total'],
            rows: wk.open_os.slice(0, 20).map((o: any) => [String(o.id), o.customer_name || 'Cliente', o.moto_details || '-', o.status || 'Aberto', fmtBRL(o.total)])
          }
        : null,
      modulesConsulted: ['Oficina & Pátio (Consulta Direta)'],
      domain: 'oficina'
    };
  }

  // 3.3. Quais contas estão atrasadas / vencidas?
  if (/(total|quanto|quais).*(contas|boletos).*(atrasad|vencid)/.test(q)) {
    if (!canSeeFinancials) {
      return {
        reply: 'Seu perfil não possui permissão para consultar contas a pagar ou inadimplência.',
        modulesConsulted: ['Controle de Permissões'],
        domain: 'financeiro'
      };
    }
    const fin = analytics.getFinancialIntelligence(userId);
    const overdueCust = analytics.getOverdueCustomersDetailed(userId);
    const overduePayables = fin.accounts_payable.next_due.filter((p: any) => p.due_date && String(p.due_date).slice(0, 10) < today);
    return {
      reply: `**Contas em Atraso (${today}):**\n- **Contas a pagar vencidas:** ${fmtBRL(fin.accounts_payable.total_overdue)} (${fin.accounts_payable.overdue_count} conta(s))\n- **Clientes inadimplentes (a receber vencido):** ${fmtBRL(overdueCust.total_overdue_amount)} (${overdueCust.overdue_customers_count} cliente(s))`,
      structuredData: overduePayables.length > 0
        ? {
            type: 'table',
            title: 'Contas a Pagar Vencidas',
            columns: ['Fornecedor', 'Vencimento', 'Valor', 'Status'],
            rows: overduePayables.map((p: any) => [p.fornecedor, String(p.due_date || '').slice(0, 10), fmtBRL(p.valor), p.status || 'Aberto'])
          }
        : overdueCust.customers.length > 0
        ? {
            type: 'table',
            title: 'Clientes com Pagamento Vencido',
            columns: ['Cliente', 'Títulos', 'Total Vencido', 'Mais Antigo'],
            rows: overdueCust.customers.slice(0, 20).map(c => [c.customer_name, String(c.overdue_count), fmtBRL(c.total_overdue), c.oldest_due_date])
          }
        : null,
      modulesConsulted: ['Contas a Pagar & Receber (Consulta Direta)'],
      domain: 'financeiro'
    };
  }

  // 3.4. Quanto tenho para receber?
  if (/^(ozzy[,:\s]*)?(quanto|qual).*(tenho|tem|total).*(para receber|a receber)\??$/.test(q)) {
    if (!canSeeFinancials) {
      return {
        reply: 'Seu perfil não possui permissão para consultar contas a receber.',
        modulesConsulted: ['Controle de Permissões'],
        domain: 'financeiro'
      };
    }
    const fin = analytics.getFinancialIntelligence(userId);
    const overdue = analytics.getOverdueCustomersDetailed(userId);
    return {
      reply: `**Contas a Receber (${today}):**\n- **Total em aberto:** ${fmtBRL(fin.accounts_receivable.total_open)} (${fin.accounts_receivable.open_count} registro(s))\n- **Vencido (inadimplentes):** ${fmtBRL(overdue.total_overdue_amount)} (${overdue.overdue_customers_count} cliente(s))`,
      structuredData: fin.accounts_receivable.debtors.length > 0
        ? {
            type: 'table',
            title: 'Clientes com Valores a Receber',
            columns: ['Cliente', 'Pendências', 'Total em Aberto', 'Desde'],
            rows: fin.accounts_receivable.debtors.slice(0, 20).map(d => [d.customer_name, String(d.count), fmtBRL(d.total_due), d.oldest_date || '-'])
          }
        : null,
      modulesConsulted: ['Contas a Receber (Consulta Direta)'],
      domain: 'financeiro'
    };
  }

  // 3.5. Quais contas vencem amanhã (ou hoje)?
  if (/(quais|tem|alguma).*(contas|boletos).*(vencem|vence).*(amanha|hoje)/.test(q)) {
    if (!canSeeFinancials) {
      return {
        reply: 'Seu perfil não possui permissão para consultar contas a pagar.',
        modulesConsulted: ['Controle de Permissões'],
        domain: 'financeiro'
      };
    }
    const isTomorrow = /amanha/.test(q);
    const targetDate = isTomorrow ? tomorrow : today;
    const label = isTomorrow ? `amanhã (${tomorrow})` : `hoje (${today})`;
    let rows: any[] = [];
    try {
      rows = db.prepare(`
        SELECT id, fornecedor, valor, due_date, status
        FROM accounts_payable
        WHERE user_id = ?
          AND LOWER(COALESCE(status, '')) NOT IN ('pago', 'paga', 'cancelado', 'cancelada')
          AND substr(due_date, 1, 10) = ?
        ORDER BY valor DESC
      `).all(userId, targetDate) as any[];
    } catch {}

    const total = rows.reduce((a, b) => a + (Number(b.valor) || 0), 0);
    return {
      reply: rows.length > 0
        ? `**Contas com vencimento ${label}:**\n- **Quantidade:** ${rows.length} conta(s)\n- **Valor total:** ${fmtBRL(total)}`
        : `Nenhuma conta a pagar em aberto com vencimento para **${label}**.`,
      structuredData: rows.length > 0
        ? {
            type: 'table',
            title: `Contas a Pagar — Vencimento ${targetDate}`,
            columns: ['Fornecedor', 'Vencimento', 'Valor', 'Status'],
            rows: rows.map(r => [r.fornecedor, targetDate, fmtBRL(r.valor), r.status || 'Pendente'])
          }
        : null,
      modulesConsulted: ['Contas a Pagar (Consulta Direta)'],
      domain: 'financeiro'
    };
  }

  // 3.6. Quantos produtos estão com estoque zerado / sem estoque?
  if (/(quantos|quais).*(produtos|pecas|itens).*(sem estoque|estoque zerado|zerad)/.test(q)) {
    const stock = analytics.getStockIntelligence(userId);
    return {
      reply: `**Produtos com Estoque Zerado (${today}):**\n- **Zerados:** ${stock.out_of_stock_count} de ${stock.total_products} produto(s)\n- **Abaixo do mínimo:** ${stock.low_stock_count}`,
      structuredData: stock.out_of_stock.length > 0
        ? {
            type: 'table',
            title: 'Produtos com Estoque Zerado',
            columns: ['Produto', 'SKU', 'Mínimo', 'Vendas 60d', 'Fornecedor'],
            rows: stock.out_of_stock.slice(0, 25).map(p => [p.description, p.sku, String(p.min_stock), String(p.sold_60d), p.supplier])
          }
        : null,
      modulesConsulted: ['Estoque (Consulta Direta)'],
      domain: 'estoque'
    };
  }

  // 3.6b. Quais produtos precisam de reposição?
  if (/(quais|listar|mostre).*(produtos|pecas|itens).*(precisam de reposicao|reposicao|acabando|estoque baixo)/.test(q)) {
    const stock = analytics.getStockIntelligence(userId);
    return {
      reply: `**Produtos que Precisam de Reposição (${today}):**\n- **Sem estoque (zerados):** ${stock.out_of_stock_count}\n- **Estoque baixo (≤ mínimo):** ${stock.low_stock_count}\n- **Itens na lista de reposição:** ${stock.shopping_list.length}${canSeeCosts ? `\n- **Custo estimado:** ${fmtBRL(stock.shopping_list_estimated_total)}` : ''}`,
      structuredData: stock.shopping_list.length > 0
        ? {
            type: 'table',
            title: 'Produtos para Reposição de Estoque',
            columns: canSeeCosts
              ? ['Produto', 'SKU', 'Atual', 'Mínimo', 'Sugestão', 'Fornecedor', 'Custo Est.']
              : ['Produto', 'SKU', 'Atual', 'Mínimo', 'Sugestão', 'Fornecedor'],
            rows: stock.shopping_list.slice(0, 25).map(p =>
              canSeeCosts
                ? [p.description, p.sku, String(p.stock), String(p.min_stock), `${p.suggested_buy_qty} un`, p.supplier, p.estimated_cost !== null ? fmtBRL(p.estimated_cost) : 'Sem custo']
                : [p.description, p.sku, String(p.stock), String(p.min_stock), `${p.suggested_buy_qty} un`, p.supplier]
            )
          }
        : null,
      modulesConsulted: ['Estoque & Reposição (Consulta Direta)'],
      domain: 'estoque'
    };
  }

  // 3.7. Qual o estoque de determinada peça? (ex: "qual o estoque de pastilha titan 160", "tem oleo mobil no estoque?")
  const pieceMatch = q.match(/(?:qual o estoque d[eao]s?|quant[oa]s? tem d[eao]|estoque d[eao]|tem)\s+([a-z0-9\s/-]{3,40}?)(?:\s+no estoque|\s+em estoque|\?|$)/);
  if (pieceMatch && pieceMatch[1] && !/(baixo|minimo|zerad|acabando|geral|total|todos|pecas)$/.test(pieceMatch[1].trim())) {
    const term = pieceMatch[1].trim();
    const items = analytics.searchInventoryProducts(userId, {
      query: term,
      onlyLowStock: false,
      includeCost: canSeeCosts,
      limit: 15
    });
    if (items.length > 0) {
      const topLine = items.slice(0, 3).map(p => `- **${p.description}** (${p.sku}): **${p.stock} un** · ${fmtBRL(p.sale_price)}`).join('\n');
      return {
        reply: `**Estoque encontrado para "${term}" (${items.length} item(ns)):**\n${topLine}`,
        structuredData: {
          type: 'table',
          title: `Estoque — "${term}"`,
          columns: ['Peça', 'SKU', 'Marca', 'Estoque', 'Mínimo', 'Preço Venda'],
          rows: items.map((p: any) => [p.description, p.sku, p.brand || '-', String(p.stock), String(p.min_stock), fmtBRL(p.sale_price)])
        },
        modulesConsulted: ['Estoque (Consulta Direta)'],
        domain: 'estoque'
      };
    }
  }

  return null;
}

/**
 * 4. Calcula um fingerprint real e instantâneo dos dados do domínio no SQLite.
 * Qualquer alteração em vendas, produtos, contas, OS ou agendamentos invalida o cache imediatamente!
 */
export function computeDomainDataVersion(db: Database.Database, userId: number, domains: OzzyDomain[]): string {
  const parts: string[] = [getTodayYMD()];
  const check = (label: string, sql: string) => {
    try {
      const r = db.prepare(sql).get(userId) as any;
      parts.push(`${label}:${r?.c ?? 0}:${r?.v ?? 0}`);
    } catch {
      parts.push(`${label}:0`);
    }
  };

  const set = new Set(domains);
  if (set.has('estoque') || set.has('fornecedores') || set.has('geral')) {
    check('prod', "SELECT COUNT(*) as c, COALESCE(SUM(stock), 0) as v FROM products WHERE user_id = ?");
  }
  if (set.has('vendas') || set.has('financeiro') || set.has('os') || set.has('geral')) {
    check('sales', "SELECT COUNT(*) as c, COALESCE(SUM(total), 0) as v FROM sales WHERE user_id = ?");
  }
  if (set.has('financeiro') || set.has('clientes')) {
    check('ap', "SELECT COUNT(*) as c, COALESCE(SUM(valor), 0) as v FROM accounts_payable WHERE user_id = ?");
    check('cr', "SELECT COUNT(*) as c, COALESCE(SUM(COALESCE(paid_value, 0)), 0) as v FROM credit WHERE user_id = ?");
  }
  if (set.has('oficina') || set.has('agendamentos')) {
    check('ag', "SELECT COUNT(*) as c, COALESCE(MAX(id), 0) as v FROM agendamentos WHERE user_id = ?");
  }
  check('know', "SELECT COUNT(*) as c, COALESCE(MAX(updated_at), '') as v FROM ozzy_knowledge WHERE user_id = ? AND status = 'ATIVA'");

  return createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 16);
}

export function buildResponseCacheKey(params: {
  userId: number;
  userRole: string;
  mode: string;
  message: string;
  dataVersion: string;
}): string {
  const normalized = norm(params.message).replace(/\s+/g, ' ');
  return createHash('sha256')
    .update(`${params.userId}|${params.userRole.toUpperCase()}|${params.mode}|${params.dataVersion}|${normalized}`)
    .digest('hex');
}

export function getCachedOzzyResponse(db: Database.Database, cacheKey: string): {
  reply: string;
  structuredData: any;
  modulesConsulted: string[];
} | null {
  try {
    const row = db.prepare(`
      SELECT reply, structured_data_json, modules_consulted_json, expires_at
      FROM ozzy_response_cache
      WHERE cache_key = ?
    `).get(cacheKey) as any;

    if (!row) return null;
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      db.prepare("DELETE FROM ozzy_response_cache WHERE cache_key = ?").run(cacheKey);
      return null;
    }
    return {
      reply: row.reply,
      structuredData: row.structured_data_json ? JSON.parse(row.structured_data_json) : null,
      modulesConsulted: row.modules_consulted_json ? JSON.parse(row.modules_consulted_json) : []
    };
  } catch {
    return null;
  }
}

export function setCachedOzzyResponse(
  db: Database.Database,
  params: {
    cacheKey: string;
    userId: number;
    userRole: string;
    mode: string;
    domain: string;
    dataVersion: string;
    reply: string;
    structuredData: any;
    modulesConsulted: string[];
    ttlMinutes?: number;
  }
) {
  try {
    const expiresAt = new Date(Date.now() + (params.ttlMinutes || 10) * 60_000).toISOString();
    db.prepare(`
      INSERT OR REPLACE INTO ozzy_response_cache (
        cache_key, user_id, user_role, mode, domain, data_version,
        reply, structured_data_json, modules_consulted_json, processing_mode, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'CACHE', ?)
    `).run(
      params.cacheKey,
      params.userId,
      params.userRole.toUpperCase(),
      params.mode,
      params.domain,
      params.dataVersion,
      params.reply,
      params.structuredData ? JSON.stringify(params.structuredData) : null,
      JSON.stringify(params.modulesConsulted || []),
      expiresAt
    );
  } catch {}
}

/**
 * 5. Estimativa pré-chamada do custo máximo (USD/BRL) para proteger o orçamento antes de chamar a OpenAI.
 */
export function estimateMaxRequestCostUSD(
  modelId: string,
  estimatedInputTokens: number,
  maxOutputTokens: number,
  inputPricePer1M: number,
  outputPricePer1M: number
): number {
  const usd =
    (Math.max(0, estimatedInputTokens) / 1_000_000) * inputPricePer1M +
    (Math.max(0, maxOutputTokens) / 1_000_000) * outputPricePer1M;
  return Math.round(usd * 1_000_000) / 1_000_000;
}
