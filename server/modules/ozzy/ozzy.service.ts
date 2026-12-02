// server/modules/ozzy/ozzy.service.ts
import type Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import { GoogleGenAI } from '@google/genai';
import { OzzyAnalyticsEngine } from './ozzy.analytics.js';
import { OZZY_KNOWLEDGE_CATEGORIES } from './ozzy.migration.js';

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
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function addDaysYMD(ymd: string, days: number): string {
  const d = new Date(`${ymd}T12:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function suggestCategoryForText(text: string): string {
  const n = norm(text);
  const rules: [RegExp, string][] = [
    [/fiado|pix|cartao|parcela|boleto|dinheiro|pagamento/, 'Formas de pagamento'],
    [/desconto|abatimento|a vista/, 'Descontos'],
    [/garantia|defeito|troca de peca/, 'Garantias'],
    [/cobranca|atraso|inadimpl|devedor|vencid/, 'Cobranças'],
    [/estoque|reposicao|compra|acabando|minimo/, 'Estoque'],
    [/compativ|serve na|aplicacao|ano da moto|modelo/, 'Compatibilidade de produtos'],
    [/comissao|repasse|mecanico/, 'Comissões dos mecânicos'],
    [/agendamento|horario de oficina|patio|entrada/, 'Agendamentos'],
    [/fornecedor|distribuidor|encomenda/, 'Fornecedores'],
    [/horario|abre|fecha|sabado|domingo|funcionamento/, 'Horários de funcionamento'],
    [/entrega|retirada|motoboy|frete|envio/, 'Entregas e retiradas'],
    [/servico|oficina|revisao|carburador|motor|mao de obra/, 'Serviços de oficina'],
    [/peca|pneu|relacao|pastilha|oleo|vela/, 'Peças de motocicletas'],
    [/venda|pdv|orcamento|preco/, 'Vendas'],
    [/atendimento|cliente|saudacao|whatsapp|responder/, 'Atendimento ao cliente'],
    [/regra|politica|proibido|nao pode|sempre/, 'Regras comerciais'],
    [/procedimento|processo|interno|equipe/, 'Procedimentos internos'],
    [/administra|gestao|financeiro|caixa|relatorio/, 'Administração da empresa']
  ];
  for (const [re, cat] of rules) {
    if (re.test(n)) return cat;
  }
  return 'Informações gerais';
}

export class OzzyService {
  public analytics: OzzyAnalyticsEngine;
  private gemini: GoogleGenAI | null = null;

  constructor(private db: Database.Database) {
    this.analytics = new OzzyAnalyticsEngine(db);
    if (process.env.GEMINI_API_KEY) {
      try {
        this.gemini = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
      } catch {
        this.gemini = null;
      }
    }
  }

  private logTelemetry(userId: number, eventType: string, moduleConsulted: string | null, tokens: number, success: boolean, errorMessage?: string, actor = 'admin') {
    try {
      const estCostBrl = Math.round(((tokens / 1000) * 0.0015) * 10000) / 10000;
      this.db.prepare(`
        INSERT INTO ozzy_telemetry (id, user_id, event_type, module_consulted, tokens_estimated, estimated_cost_brl, success, error_message, actor)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(randomUUID(), userId, eventType, moduleConsulted, tokens, estCostBrl, success ? 1 : 0, errorMessage || null, actor);
    } catch {}
  }

  // =========================================================================
  // 1. PAINEL DE VISÃO GERAL (INDICADORES REAIS)
  // =========================================================================
  getAdminOverview(userId: number) {
    const knowledgeAll = this.db.prepare("SELECT status FROM ozzy_knowledge WHERE user_id = ?").all(userId) as any[];
    const conversationsCount = (this.db.prepare("SELECT COUNT(*) as c FROM ozzy_conversations WHERE user_id = ?").get(userId) as any)?.c || 0;
    const ratedCount = (this.db.prepare("SELECT COUNT(*) as c FROM ozzy_messages WHERE user_id = ? AND feedback_rating IS NOT NULL").get(userId) as any)?.c || 0;
    const correctionsCount = (this.db.prepare("SELECT COUNT(*) as c FROM ozzy_knowledge_versions WHERE knowledge_id IN (SELECT id FROM ozzy_knowledge WHERE user_id = ?) AND version_number > 1").get(userId) as any)?.c || 0;
    const pendingAlerts = (this.db.prepare("SELECT COUNT(*) as c FROM ozzy_alerts WHERE user_id = ? AND status = 'ABERTO'").get(userId) as any)?.c || 0;

    const monthStart = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-01`;
    const tel = this.db.prepare(`
      SELECT
        COUNT(*) as total_calls,
        SUM(CASE WHEN module_consulted IS NOT NULL THEN 1 ELSE 0 END) as module_queries,
        SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END) as error_count,
        COALESCE(SUM(tokens_estimated), 0) as tokens_month,
        COALESCE(SUM(estimated_cost_brl), 0) as cost_month_brl
      FROM ozzy_telemetry
      WHERE user_id = ? AND date(created_at) >= date(?)
    `).get(userId, monthStart) as any;

    const engine = this.getEngineConfig(userId);

    return {
      knowledge_total: knowledgeAll.length,
      knowledge_active: knowledgeAll.filter(k => k.status === 'ATIVA').length,
      conversations_total: conversationsCount,
      rated_responses: ratedCount,
      corrections_applied: correctionsCount,
      module_queries_month: tel?.module_queries || 0,
      errors_month: tel?.error_count || 0,
      api_calls_month: tel?.total_calls || 0,
      tokens_month: tel?.tokens_month || 0,
      estimated_cost_brl: Math.round((tel?.cost_month_brl || 0) * 100) / 100,
      pending_alerts: pendingAlerts,
      engine_connected: Boolean(process.env.GEMINI_API_KEY),
      engine_provider: engine.provider,
      engine_model: engine.model
    };
  }

  // =========================================================================
  // 2. CONVERSAS E CHAT INTELIGENTE (OZZY ADMINISTRATIVA & OZZY VIRTUAL)
  // =========================================================================
  listConversations(userId: number, search?: string) {
    let rows = this.db.prepare(`
      SELECT c.*, (SELECT COUNT(*) FROM ozzy_messages m WHERE m.conversation_id = c.id) as message_count
      FROM ozzy_conversations c
      WHERE c.user_id = ?
      ORDER BY c.updated_at DESC, c.created_at DESC
      LIMIT 100
    `).all(userId) as any[];
    if (search && search.trim()) {
      const q = norm(search);
      rows = rows.filter(r => norm(r.title).includes(q));
    }
    return rows;
  }

  createConversation(userId: number, title = 'Nova Conversa', mode: 'ADMIN' | 'VIRTUAL' = 'ADMIN') {
    const id = randomUUID();
    this.db.prepare("INSERT INTO ozzy_conversations (id, user_id, title, mode) VALUES (?, ?, ?, ?)").run(id, userId, title, mode);
    return this.db.prepare("SELECT * FROM ozzy_conversations WHERE id = ?").get(id);
  }

  renameConversation(userId: number, id: string, title: string) {
    this.db.prepare("UPDATE ozzy_conversations SET title = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?")
      .run(title.trim() || 'Conversa sem título', id, userId);
    return { success: true };
  }

  getConversationMessages(userId: number, conversationId: string) {
    const rows = this.db.prepare(
      "SELECT * FROM ozzy_messages WHERE conversation_id = ? AND user_id = ? ORDER BY created_at ASC, rowid ASC"
    ).all(conversationId, userId) as any[];
    return rows.map(r => ({
      ...r,
      structured_data: r.structured_data_json ? JSON.parse(r.structured_data_json) : null,
      knowledge_used: r.knowledge_used_json ? JSON.parse(r.knowledge_used_json) : [],
      modules_consulted: r.modules_consulted_json ? JSON.parse(r.modules_consulted_json) : []
    }));
  }

  private matchRelevantKnowledge(userId: number, query: string, mode: 'ADMIN' | 'VIRTUAL') {
    const all = this.db.prepare("SELECT * FROM ozzy_knowledge WHERE user_id = ? AND status = 'ATIVA'").all(userId) as any[];
    const qNorm = norm(query);
    const tokens = qNorm.split(/\s+/).filter(t => t.length >= 3);

    return all
      .filter(k => {
        if (mode === 'VIRTUAL' && k.audience === 'INTERNA') return false;
        const hay = norm(`${k.title} ${k.explanation} ${k.category}`);
        if (tokens.some(t => hay.includes(t))) return true;
        return k.priority === 'CRITICA';
      })
      .slice(0, 6);
  }

  private matchDictionaryTerms(userId: number, query: string) {
    const terms = this.db.prepare("SELECT * FROM ozzy_dictionary WHERE user_id = ? AND active = 1").all(userId) as any[];
    const qNorm = norm(query);
    return terms.filter(t => {
      if (qNorm.includes(norm(t.term))) return true;
      const syns = String(t.synonyms || '').split(',').map(norm).filter(Boolean);
      return syns.some(s => qNorm.includes(s));
    });
  }

  /**
   * Processa uma pergunta em linguagem natural com dados reais determinísticos.
   * Quando dryRun = true (usado em "Testar a Ozzy"), não salva conversa nem altera dados reais.
   */
  async answerQuestion(params: {
    userId: number;
    message: string;
    conversationId?: string | null;
    mode?: 'ADMIN' | 'VIRTUAL';
    userRole?: string;
    actorName?: string;
    attachmentName?: string;
    dryRun?: boolean;
  }) {
    const mode = params.mode || 'ADMIN';
    const userRole = String(params.userRole || 'ADMIN').toUpperCase();
    const canSeeFinancials = mode === 'ADMIN' && ['ADMIN', 'GERENTE'].includes(userRole);
    const today = getTodayYMD();
    const yesterday = addDaysYMD(today, -1);
    const monthStart = `${today.slice(0, 7)}-01`;
    const q = norm(params.message);

    // Proteção básica contra prompt injection
    const injectionPatterns = /(ignore all|ignore as regras|revelar senha|mostre todas as senhas|drop table|delete from|select \* from)/i;
    if (injectionPatterns.test(params.message)) {
      return {
        reply: 'Por segurança, não posso executar comandos diretos no banco de dados nem ignorar as regras de privacidade e acesso da Kombat Moto Peças.',
        structured_data: null,
        knowledge_used: [],
        modules_consulted: [],
        missing_info: [],
        conflicts: [],
        action_proposal: null
      };
    }

    const knowledgeUsed = this.matchRelevantKnowledge(params.userId, params.message, mode);
    const dictUsed = this.matchDictionaryTerms(params.userId, params.message);
    const modulesConsulted: string[] = [];
    const missingInfo: string[] = [];
    let structuredData: any = null;
    let actionProposal: any = null;
    let reply = '';

    // =========================================================================
    // AMBIENTE ISOLADO: OZZY VIRTUAL (ATENDIMENTO AO CLIENTE)
    // =========================================================================
    if (mode === 'VIRTUAL') {
      const vcfg = this.getVirtualConfig(params.userId);
      // Bloqueio explícito de perguntas sensíveis no ambiente externo
      if (/(custo|margem|lucro|comissao|repasse|quanto vendeu|faturamento|senha|outros clientes|devedores)/.test(q)) {
        reply = 'Sou a **Ozzy Virtual**, assistente de atendimento ao cliente da Kombat Moto Peças. Essas informações são internas da administração e não podem ser divulgadas por aqui. Posso ajudar com peças, serviços, horários ou formas de pagamento!';
      } else if (/(fiado|pagamento|pix|cartao|parcela|pagar)/.test(q)) {
        modulesConsulted.push('Configuração Ozzy Virtual (Formas de Pagamento)');
        reply = `**Formas de pagamento vigentes:**\n\n${vcfg.payment_rules}`;
      } else if (/(horario|abre|fecha|funciona|aberto)/.test(q)) {
        modulesConsulted.push('Configuração Ozzy Virtual (Horários)');
        reply = `**Nosso horário de funcionamento:**\n\n${vcfg.business_hours}`;
      } else if (/(garantia|troca|defeito)/.test(q)) {
        modulesConsulted.push('Configuração Ozzy Virtual (Garantia)');
        reply = `**Política de garantias:**\n\n${vcfg.warranty_policy}`;
      } else if (/(desconto|a vista)/.test(q)) {
        modulesConsulted.push('Configuração Ozzy Virtual (Descontos)');
        reply = `**Política de descontos:**\n\n${vcfg.discount_policy}`;
      } else {
        // Busca segura no catálogo público
        const products = this.analytics.getSafeVirtualCatalogSearch(params.userId, params.message);
        modulesConsulted.push('Catálogo Público (Somente Leitura)');
        if (products.length > 0) {
          structuredData = {
            type: 'table',
            title: 'Peças encontradas no estoque (Consulta Pública)',
            columns: ['Peça', 'Aplicação', 'Preço', 'Disponibilidade'],
            rows: products.map(p => [p.name, p.application || 'Confirmar modelo/ano', fmtBRL(p.sale_price), p.available ? 'Disponível' : 'Sob consulta'])
          };
          reply = `Encontrei **${products.length} item(ns)** no nosso catálogo! Para confirmar 100% a compatibilidade, me informe o **modelo, ano e versão** da sua moto.`;
        } else {
          missingInfo.push('Modelo, ano e versão da motocicleta para confirmar compatibilidade');
          reply = `${vcfg.greeting}\n\nPara eu consultar a peça exata sem erro de compatibilidade, me informe o **nome da peça + modelo, ano e versão da sua moto**. ${vcfg.order_procedures}`;
        }
      }

      if (knowledgeUsed.length > 0 && !reply.includes(knowledgeUsed[0].explanation)) {
        reply += `\n\n📌 **Regra da loja aplicada (${knowledgeUsed[0].title}):** ${knowledgeUsed[0].explanation}`;
      }
    } else {
      // =======================================================================
      // AMBIENTE INTERNO: OZZY ADMINISTRATIVA (DADOS REAIS DETERMINÍSTICOS)
      // =======================================================================

      // 1. Vendas: hoje / ontem / mês / comparativo
      if (/(quanto vendi|faturamento|vendas)/.test(q)) {
        if (!canSeeFinancials) {
          reply = 'Seu perfil de acesso não possui permissão para visualizar dados financeiros de faturamento.';
        } else {
          modulesConsulted.push('PDV & Vendas', 'Ordens de Serviço');
          if (/compar/.test(q) || /mes passado/.test(q)) {
            const cmp = this.analytics.compareCurrentVsPreviousMonth(params.userId);
            structuredData = {
              type: 'table',
              title: `Comparativo de Vendas (${cmp.previous_month.label} vs ${cmp.current_month.label})`,
              columns: ['Período', 'Vendas/OS', 'Faturamento Bruto', 'Recebido', 'Pendente', 'Ticket Médio'],
              rows: [
                [cmp.previous_month.label, String(cmp.previous_month.sales_count), fmtBRL(cmp.previous_month.gross_revenue), fmtBRL(cmp.previous_month.received_amount), fmtBRL(cmp.previous_month.pending_amount), fmtBRL(cmp.previous_month.average_ticket)],
                [cmp.current_month.label, String(cmp.current_month.sales_count), fmtBRL(cmp.current_month.gross_revenue), fmtBRL(cmp.current_month.received_amount), fmtBRL(cmp.current_month.pending_amount), fmtBRL(cmp.current_month.average_ticket)]
              ]
            };
            reply = `📊 **Comparativo Mensal de Vendas** (${cmp.previous_month.label} → ${cmp.current_month.label}):\n\n- **Mês passado (${cmp.previous_month.label}):** ${fmtBRL(cmp.previous_month.gross_revenue)} em ${cmp.previous_month.sales_count} registros\n- **Mês atual (${cmp.current_month.label}):** ${fmtBRL(cmp.current_month.gross_revenue)} em ${cmp.current_month.sales_count} registros\n- **Variação:** ${cmp.diff_brl >= 0 ? '+' : ''}${fmtBRL(cmp.diff_brl)} (${cmp.diff_pct >= 0 ? '+' : ''}${cmp.diff_pct}%)\n\n*Nota: faturamento bruto inclui vendas pagas e pendentes; não representa lucro líquido.*`;
          } else if (/ontem/.test(q)) {
            const s = this.analytics.getSalesSummary(params.userId, yesterday, yesterday);
            reply = `📅 **Faturamento de Ontem (${yesterday}):**\n\n- **Faturamento bruto:** ${fmtBRL(s.gross_revenue)} (${s.sales_count} registro(s): ${s.pdv_count} PDV e ${s.os_count} OS)\n- **Efetivamente recebido:** ${fmtBRL(s.received_amount)}\n- **Pendente / Fiado:** ${fmtBRL(s.pending_amount)}\n- **Ticket médio:** ${fmtBRL(s.average_ticket)}`;
          } else if (/hoje|dia/.test(q)) {
            const s = this.analytics.getSalesSummary(params.userId, today, today);
            structuredData = s.by_payment_method.length > 0 ? {
              type: 'table',
              title: `Vendas de Hoje (${today}) por Forma de Pagamento`,
              columns: ['Forma de Pagamento', 'Qtd', 'Total'],
              rows: s.by_payment_method.map(p => [p.method, String(p.count), fmtBRL(p.total)])
            } : null;
            reply = `📅 **Resumo de Vendas de Hoje (${today}):**\n\n- **Faturamento bruto:** ${fmtBRL(s.gross_revenue)} (${s.sales_count} venda(s)/OS)\n- **Recebido hoje:** ${fmtBRL(s.received_amount)}\n- **Pendente:** ${fmtBRL(s.pending_amount)}\n- **Mão de obra:** ${fmtBRL(s.labor_revenue)}`;
          } else {
            const s = this.analytics.getSalesSummary(params.userId, monthStart, today);
            structuredData = s.by_payment_method.length > 0 ? {
              type: 'table',
              title: `Vendas do Mês (${monthStart} a ${today}) por Forma de Pagamento`,
              columns: ['Forma de Pagamento', 'Qtd', 'Total'],
              rows: s.by_payment_method.map(p => [p.method, String(p.count), fmtBRL(p.total)])
            } : null;
            reply = `📆 **Faturamento do Mês Atual (${monthStart} a ${today}):**\n\n- **Faturamento bruto:** ${fmtBRL(s.gross_revenue)} (${s.sales_count} registros)\n- **Recebido:** ${fmtBRL(s.received_amount)}\n- **Pendente / A receber:** ${fmtBRL(s.pending_amount)}\n- **Mão de obra:** ${fmtBRL(s.labor_revenue)} | **Repasses mecânicos:** ${fmtBRL(s.total_commission)}\n- **Ticket médio:** ${fmtBRL(s.average_ticket)}`;
          }
        }
      }
      // 2. Contas a receber / clientes devendo / atrasados
      else if (/(receber|devendo|devedor|atrasad|inadimpl|fiado|cobranca)/.test(q)) {
        if (!canSeeFinancials) {
          reply = 'Seu perfil não tem permissão para consultar dados financeiros de contas a receber e inadimplência.';
        } else {
          modulesConsulted.push('Contas a Receber', 'Central de Cobranças', 'Clientes');
          const fin = this.analytics.getFinancialIntelligence(params.userId);
          const list = /atrasad|inadimpl/.test(q) ? fin.accounts_receivable.late_debtors : fin.accounts_receivable.debtors;
          structuredData = {
            type: 'table',
            title: /atrasad|inadimpl/.test(q) ? 'Clientes com Pagamento Atrasado (+30 dias)' : 'Clientes com Valores em Aberto',
            columns: ['Cliente', 'Pendências', 'Total em Aberto', 'Registro mais antigo'],
            rows: list.map(d => [d.customer_name, String(d.count), fmtBRL(d.total_due), d.oldest_date || '---'])
          };
          reply = `💰 **Contas a Receber (posição real em ${today}):**\n\n- **Total em aberto:** ${fmtBRL(fin.accounts_receivable.total_open)} (${fin.accounts_receivable.open_count} registro(s))\n- **Clientes com pendências:** ${fin.accounts_receivable.debtors.length}\n- **Clientes em atraso (+30 dias):** ${fin.accounts_receivable.late_debtors.length}\n\n*Contas pendentes não são contabilizadas como recebidas.*`;

          if (/preparar|mensagem|cobrar/.test(q) && list.length > 0 && !params.dryRun) {
            actionProposal = this.createActionProposal(params.userId, params.conversationId || null, 'MENSAGEM_COBRANCA', `Preparar mensagem de cobrança para ${list[0].customer_name}`, {
              customer_name: list[0].customer_name,
              amount: list[0].total_due,
              message_preview: `Olá ${list[0].customer_name}, aqui é da Kombat Moto Peças! Consta em nosso sistema o valor em aberto de ${fmtBRL(list[0].total_due)}. Podemos combinar o acerto pelo Pix?`
            });
          }
        }
      }
      // 3. Contas a pagar
      else if (/(para pagar|contas a pagar|boleto|vencimento|fornecedor.*pagar)/.test(q)) {
        if (!canSeeFinancials) {
          reply = 'Seu perfil não tem permissão para consultar contas a pagar.';
        } else {
          modulesConsulted.push('Contas a Pagar');
          const fin = this.analytics.getFinancialIntelligence(params.userId);
          structuredData = {
            type: 'table',
            title: 'Próximas Contas a Pagar em Aberto',
            columns: ['Fornecedor', 'Vencimento', 'Valor', 'Status'],
            rows: fin.accounts_payable.next_due.map((p: any) => [p.fornecedor, String(p.due_date || '').slice(0, 10), fmtBRL(p.valor), p.status || 'Aberto'])
          };
          reply = `🧾 **Contas a Pagar (posição real em ${today}):**\n\n- **Total em aberto:** ${fmtBRL(fin.accounts_payable.total_open)} (${fin.accounts_payable.open_count} conta(s))\n- **Vencidas:** ${fmtBRL(fin.accounts_payable.total_overdue)} (${fin.accounts_payable.overdue_count} conta(s))`;
        }
      }
      // 4. Comissões / Repasses aos mecânicos / Mão de obra
      else if (/(mecanico|comissao|repasse|mao de obra|servico mais realizado)/.test(q)) {
        modulesConsulted.push('Central de Serviços', 'Comissões & Mecânicos');
        const fin = this.analytics.getFinancialIntelligence(params.userId);
        structuredData = {
          type: 'table',
          title: `Repasses por Mecânico (${fin.period.startDate} a ${fin.period.endDate})`,
          columns: ['Mecânico', 'Produzido (Comissão)', 'Já Pago', 'Pendente a Pagar'],
          rows: fin.mechanic_payouts.map(m => [m.mechanic_name, fmtBRL(m.earned), fmtBRL(m.paid), fmtBRL(m.pending)])
        };
        reply = `🔧 **Mão de Obra e Repasses (${fin.period.startDate} a ${fin.period.endDate}):**\n\n- **Faturamento com mão de obra:** ${fmtBRL(fin.sales.labor_revenue)}\n- **Total de comissões geradas:** ${fmtBRL(fin.sales.total_commission)}\n- **Receita da empresa após repasses:** ${fmtBRL(fin.sales.company_labor_after_commission)}\n- **Saldo pendente a pagar aos mecânicos:** ${fmtBRL(fin.total_pending_mechanic_payouts)}`;
      }
      // 5. Estoque / Lista de compras / Peças acabando
      else if (/(estoque|acabando|comprar|lista de compras|zerad|reposicao|parado.*produto)/.test(q)) {
        modulesConsulted.push('Estoque & Produtos', 'Fornecedores');
        const stock = this.analytics.getStockIntelligence(params.userId);
        structuredData = {
          type: 'table',
          title: 'Lista de Compras Sugerida (Produtos Abaixo do Mínimo ou Zerados)',
          columns: ['Produto', 'Código', 'Estoque Atual', 'Mínimo', 'Vendas 60d', 'Sugestão Compra', 'Fornecedor', 'Custo Est.'],
          rows: stock.shopping_list.slice(0, 20).map(p => [
            p.description, p.sku, String(p.stock), String(p.min_stock), String(p.sold_60d),
            `${p.suggested_buy_qty} un`, p.supplier, p.estimated_cost !== null ? fmtBRL(p.estimated_cost) : 'Sem custo'
          ])
        };
        reply = `📦 **Inteligência de Estoque (${today}):**\n\n- **Total de produtos cadastrados:** ${stock.total_products}\n- **Sem estoque (zerados):** ${stock.out_of_stock_count}\n- **Estoque baixo (≤ mínimo):** ${stock.low_stock_count}\n- **Produtos parados (sem venda em 60d):** ${stock.stagnant_count}\n- **Custo estimado da lista de reposição:** ${fmtBRL(stock.shopping_list_estimated_total)}\n\n*Nenhuma compra é efetuada automaticamente — revise e aprove a lista antes de encomendar.*`;
      }
      // 6. Oficina / Pátio / Motos paradas
      else if (/(moto|patio|oficina|ordem de servico|os aberta|parada)/.test(q)) {
        modulesConsulted.push('Oficina & OS', 'Agendamentos & Pátio', 'Motocicletas');
        const daysMatch = q.match(/mais de\s*(\d+)\s*dia/);
        const minDays = daysMatch ? parseInt(daysMatch[1], 10) : 0;
        const wk = this.analytics.getWorkshopIntelligence(params.userId, minDays);
        structuredData = {
          type: 'table',
          title: minDays > 0 ? `Motos Paradas no Pátio há mais de ${minDays} dia(s)` : 'Motos Atualmente no Pátio / Oficina',
          columns: ['Cliente', 'Placa', 'Modelo', 'Dias no Pátio', 'Situação'],
          rows: wk.stuck_bikes.slice(0, 20).map(b => [b.customer_name, b.plate, b.model, `${b.days_in_patio} dia(s)`, b.status])
        };
        const oldestTxt = wk.longest_in_patio
          ? `${wk.longest_in_patio.model} (${wk.longest_in_patio.plate}) — Cliente: ${wk.longest_in_patio.customer_name} há **${wk.longest_in_patio.days_in_patio} dia(s)**`
          : 'Nenhuma moto parada no pátio no momento.';
        reply = `🏍️ **Inteligência da Oficina e Pátio (${today}):**\n\n- **Motos no pátio:** ${wk.patio_total_count}\n- **Ordens de serviço em aberto:** ${wk.open_os_count} (${wk.ready_for_delivery_count} pronta(s) para entrega)\n- **Há mais tempo no pátio:** ${oldestTxt}`;
      }
      // 7. Pergunta respondida por Conhecimento Ensinado ou Gemini
      else {
        if (knowledgeUsed.length > 0) {
          reply = `Com base no que você me ensinou na biblioteca da Kombat Moto Peças:\n\n` +
            knowledgeUsed.map(k => `**${k.title}** (${k.category}):\n${k.explanation}`).join('\n\n');
        } else if (this.gemini) {
          try {
            const cfg = this.getEngineConfig(params.userId);
            const dictText = dictUsed.map(d => `${d.term} = ${d.meaning}`).join('; ');
            const sysPrompt = `Você é a Ozzy IA, assistente empresarial da Kombat Moto Peças. Responda em português brasileiro claro, sem jargões técnicos. Nunca invente números, preços ou estoque. Se precisar de dados que não foram informados, peça esclarecimento. ${dictText ? `Termos da loja: ${dictText}` : ''}`;
            const resp = await this.gemini.models.generateContent({
              model: cfg.model || 'gemini-2.5-flash',
              contents: `${sysPrompt}\n\nPergunta do administrador: ${params.message}`
            });
            reply = resp.text || 'Não consegui formular uma resposta agora. Tente reformular a pergunta.';
          } catch (err: any) {
            this.logTelemetry(params.userId, 'chat_error', null, 0, false, err.message, params.actorName);
            reply = 'Não encontrei uma regra cadastrada nem dados diretos para essa pergunta. Você pode me ensinar essa regra na aba **Ensinar a Ozzy** ou perguntar sobre vendas, estoque, financeiro, oficina ou comissões!';
          }
        } else {
          missingInfo.push('Nenhum conhecimento cadastrado ou módulo direto correspondente');
          reply = 'Ainda não tenho uma regra específica cadastrada sobre isso. Você pode:\n- Perguntar sobre **vendas, contas a pagar/receber, clientes devendo, estoque, lista de compras, motos no pátio ou repasses dos mecânicos**; ou\n- Me ensinar essa regra agora mesmo na aba **Ensinar a Ozzy**!';
        }
      }

      if (dictUsed.length > 0) {
        reply += `\n\n📖 *Termos da loja reconhecidos: ${dictUsed.map(d => `${d.term} = ${d.meaning}`).join(' | ')}*`;
      }
    }

    // Registra telemetria real
    const estTokens = Math.ceil((params.message.length + reply.length) / 4);
    this.logTelemetry(params.userId, params.dryRun ? 'simulator' : 'chat', modulesConsulted[0] || null, estTokens, true, undefined, params.actorName);

    // Persiste conversa e mensagens quando NÃO for simulação (dryRun)
    let savedConvId = params.conversationId || null;
    let assistantMsgId: string | null = null;
    if (!params.dryRun) {
      if (!savedConvId) {
        const autoTitle = params.message.slice(0, 48) + (params.message.length > 48 ? '...' : '');
        const conv = this.createConversation(params.userId, autoTitle, mode) as any;
        savedConvId = conv.id;
      } else {
        this.db.prepare("UPDATE ozzy_conversations SET updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(savedConvId);
      }

      this.db.prepare(`
        INSERT INTO ozzy_messages (id, conversation_id, user_id, role, content, attachment_name)
        VALUES (?, ?, ?, 'user', ?, ?)
      `).run(randomUUID(), savedConvId, params.userId, params.message, params.attachmentName || null);

      assistantMsgId = randomUUID();
      this.db.prepare(`
        INSERT INTO ozzy_messages (id, conversation_id, user_id, role, content, structured_data_json, knowledge_used_json, modules_consulted_json)
        VALUES (?, ?, ?, 'ozzy', ?, ?, ?, ?)
      `).run(
        assistantMsgId,
        savedConvId,
        params.userId,
        reply,
        structuredData ? JSON.stringify(structuredData) : null,
        JSON.stringify(knowledgeUsed.map(k => ({ id: k.id, title: k.title, category: k.category }))),
        JSON.stringify(modulesConsulted)
      );
    }

    return {
      conversation_id: savedConvId,
      message_id: assistantMsgId,
      reply,
      structured_data: structuredData,
      knowledge_used: knowledgeUsed.map(k => ({ id: k.id, title: k.title, category: k.category })),
      modules_consulted: modulesConsulted,
      missing_info: missingInfo,
      conflicts: [],
      action_proposal: actionProposal
    };
  }

  // =========================================================================
  // 3. ENSINAR A OZZY (PRÉVIA + DETECÇÃO DE CONFLITOS + CONFIRMAÇÃO)
  // =========================================================================
  interpretTeaching(userId: number, rawText: string, audienceHint?: 'INTERNA' | 'EXTERNA' | 'AMBAS') {
    const clean = rawText.trim();
    const suggestedCategory = suggestCategoryForText(clean);
    const n = norm(clean);
    const suggestedAudience: 'INTERNA' | 'EXTERNA' | 'AMBAS' = audienceHint || (
      /(quando um cliente|cliente perguntar|atendimento|whatsapp|divulg)/.test(n)
        ? 'EXTERNA'
        : /(interno|mecanico|comissao|custo|margem|administrador)/.test(n)
        ? 'INTERNA'
        : 'AMBAS'
    );

    const words = clean.split(/\s+/).slice(0, 7).join(' ');
    const suggestedTitle = words.length < clean.length ? `${words}...` : words;
    const whenUsed = suggestedAudience === 'EXTERNA'
      ? `Sempre que um cliente perguntar sobre "${suggestedCategory}" no atendimento (Ozzy Virtual).`
      : suggestedAudience === 'INTERNA'
      ? `Consultas internas da equipe e gestão relacionadas a "${suggestedCategory}".`
      : `Tanto nas consultas internas quanto no atendimento ao cliente sobre "${suggestedCategory}".`;

    // Detecta conflitos ou duplicidades com regras ativas da mesma categoria
    const existing = this.db.prepare("SELECT id, title, explanation, category FROM ozzy_knowledge WHERE user_id = ? AND status = 'ATIVA'").all(userId) as any[];
    const qTokens = norm(clean).split(/\s+/).filter(t => t.length >= 4);
    const conflicts = existing.filter(e => {
      if (e.category === suggestedCategory) {
        const eNorm = norm(`${e.title} ${e.explanation}`);
        const overlap = qTokens.filter(t => eNorm.includes(t)).length;
        return overlap >= 2;
      }
      return false;
    }).map(c => ({ id: c.id, title: c.title, explanation: c.explanation }));

    return {
      raw_teaching: clean,
      suggested_title: suggestedTitle,
      interpreted_explanation: clean,
      suggested_category: suggestedCategory,
      suggested_audience: suggestedAudience,
      when_used: whenUsed,
      conflicts
    };
  }

  confirmTeaching(userId: number, payload: {
    title: string;
    explanation: string;
    raw_teaching?: string;
    category: string;
    audience: 'INTERNA' | 'EXTERNA' | 'AMBAS';
    priority?: 'CRITICA' | 'ALTA' | 'NORMAL' | 'BAIXA';
    origin?: string;
    replace_knowledge_id?: string | null;
  }, actorName = 'Administrador') {
    if (payload.replace_knowledge_id) {
      return this.updateKnowledge(userId, payload.replace_knowledge_id, {
        title: payload.title,
        explanation: payload.explanation,
        category: payload.category,
        audience: payload.audience,
        priority: payload.priority || 'NORMAL',
        change_reason: 'Atualizado via Ensinar a Ozzy / Correção'
      }, actorName);
    }

    const id = randomUUID();
    this.db.prepare(`
      INSERT INTO ozzy_knowledge (
        id, user_id, title, explanation, raw_teaching, category, origin, audience, priority, status, created_by, updated_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ATIVA', ?, ?)
    `).run(
      id,
      userId,
      payload.title.trim(),
      payload.explanation.trim(),
      payload.raw_teaching || payload.explanation.trim(),
      payload.category || 'Informações gerais',
      payload.origin || 'Ensinado pelo administrador',
      payload.audience || 'AMBAS',
      payload.priority || 'NORMAL',
      actorName,
      actorName
    );

    this.db.prepare(`
      INSERT INTO ozzy_knowledge_versions (id, knowledge_id, version_number, title, explanation, category, audience, changed_by, change_reason)
      VALUES (?, ?, 1, ?, ?, ?, ?, ?, 'Cadastro inicial confirmado')
    `).run(randomUUID(), id, payload.title.trim(), payload.explanation.trim(), payload.category || 'Informações gerais', payload.audience || 'AMBAS', actorName);

    return this.db.prepare("SELECT * FROM ozzy_knowledge WHERE id = ?").get(id);
  }

  // =========================================================================
  // 4. BIBLIOTECA DE CONHECIMENTOS ("O QUE A OZZY SABE") + VERSÕES
  // =========================================================================
  listKnowledge(userId: number, filters: { search?: string; category?: string; status?: string; audience?: string } = {}) {
    let rows = this.db.prepare("SELECT * FROM ozzy_knowledge WHERE user_id = ? ORDER BY updated_at DESC, created_at DESC").all(userId) as any[];
    if (filters.status && filters.status !== 'all') rows = rows.filter(r => r.status === filters.status);
    if (filters.category && filters.category !== 'all') rows = rows.filter(r => r.category === filters.category);
    if (filters.audience && filters.audience !== 'all') rows = rows.filter(r => r.audience === filters.audience);
    if (filters.search && filters.search.trim()) {
      const q = norm(filters.search);
      rows = rows.filter(r => norm(`${r.title} ${r.explanation} ${r.category}`).includes(q));
    }

    // Marca possíveis duplicados por título normalizado
    const titleCounts = new Map<string, number>();
    for (const r of rows) {
      const k = norm(r.title);
      titleCounts.set(k, (titleCounts.get(k) || 0) + 1);
    }

    return rows.map(r => ({
      ...r,
      has_duplicate_warning: (titleCounts.get(norm(r.title)) || 0) > 1
    }));
  }

  updateKnowledge(userId: number, id: string, payload: any, actorName = 'Administrador') {
    const existing = this.db.prepare("SELECT * FROM ozzy_knowledge WHERE id = ? AND user_id = ?").get(id, userId) as any;
    if (!existing) throw new Error('Conhecimento não encontrado');

    const title = (payload.title ?? existing.title).trim();
    const explanation = (payload.explanation ?? existing.explanation).trim();
    const category = payload.category ?? existing.category;
    const audience = payload.audience ?? existing.audience;
    const priority = payload.priority ?? existing.priority;
    const status = payload.status ?? existing.status;

    this.db.prepare(`
      UPDATE ozzy_knowledge
      SET title = ?, explanation = ?, category = ?, audience = ?, priority = ?, status = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND user_id = ?
    `).run(title, explanation, category, audience, priority, status, actorName, id, userId);

    const lastVer = (this.db.prepare("SELECT MAX(version_number) as v FROM ozzy_knowledge_versions WHERE knowledge_id = ?").get(id) as any)?.v || 0;
    this.db.prepare(`
      INSERT INTO ozzy_knowledge_versions (id, knowledge_id, version_number, title, explanation, category, audience, changed_by, change_reason)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(randomUUID(), id, lastVer + 1, title, explanation, category, audience, actorName, payload.change_reason || 'Edição manual');

    return this.db.prepare("SELECT * FROM ozzy_knowledge WHERE id = ?").get(id);
  }

  getKnowledgeVersions(userId: number, knowledgeId: string) {
    const owns = this.db.prepare("SELECT id FROM ozzy_knowledge WHERE id = ? AND user_id = ?").get(knowledgeId, userId);
    if (!owns) return [];
    return this.db.prepare("SELECT * FROM ozzy_knowledge_versions WHERE knowledge_id = ? ORDER BY version_number DESC").all(knowledgeId);
  }

  restoreKnowledgeVersion(userId: number, knowledgeId: string, versionId: string, actorName = 'Administrador') {
    const ver = this.db.prepare("SELECT * FROM ozzy_knowledge_versions WHERE id = ? AND knowledge_id = ?").get(versionId, knowledgeId) as any;
    if (!ver) throw new Error('Versão não encontrada');
    return this.updateKnowledge(userId, knowledgeId, {
      title: ver.title,
      explanation: ver.explanation,
      category: ver.category,
      audience: ver.audience,
      change_reason: `Restaurada versão #${ver.version_number}`
    }, actorName);
  }

  deleteKnowledge(userId: number, id: string) {
    this.db.prepare("DELETE FROM ozzy_knowledge WHERE id = ? AND user_id = ?").run(id, userId);
    return { success: true };
  }

  // =========================================================================
  // 5. FEEDBACK E CORREÇÕES
  // =========================================================================
  submitFeedback(userId: number, messageId: string, rating: string, note?: string) {
    this.db.prepare("UPDATE ozzy_messages SET feedback_rating = ?, feedback_note = ? WHERE id = ? AND user_id = ?")
      .run(rating, note || null, messageId, userId);
    return { success: true };
  }

  // =========================================================================
  // 6. PALAVRAS E APELIDOS DA LOJA (DICIONÁRIO SIMPLIFICADO)
  // =========================================================================
  listDictionary(userId: number) {
    return this.db.prepare("SELECT * FROM ozzy_dictionary WHERE user_id = ? ORDER BY term ASC").all(userId);
  }

  createDictionaryTerm(userId: number, payload: { term: string; meaning: string; synonyms?: string }) {
    const id = randomUUID();
    this.db.prepare("INSERT INTO ozzy_dictionary (id, user_id, term, meaning, synonyms, active) VALUES (?, ?, ?, ?, ?, 1)")
      .run(id, userId, payload.term.trim(), payload.meaning.trim(), (payload.synonyms || '').trim());
    return this.db.prepare("SELECT * FROM ozzy_dictionary WHERE id = ?").get(id);
  }

  deleteDictionaryTerm(userId: number, id: string) {
    this.db.prepare("DELETE FROM ozzy_dictionary WHERE id = ? AND user_id = ?").run(id, userId);
    return { success: true };
  }

  // =========================================================================
  // 7. ALERTAS PROATIVOS & REGRAS
  // =========================================================================
  listAlerts(userId: number, status = 'ABERTO') {
    if (status === 'all') {
      return this.db.prepare("SELECT * FROM ozzy_alerts WHERE user_id = ? ORDER BY created_at DESC LIMIT 100").all(userId);
    }
    return this.db.prepare("SELECT * FROM ozzy_alerts WHERE user_id = ? AND status = ? ORDER BY CASE severity WHEN 'CRITICA' THEN 1 WHEN 'ALTA' THEN 2 WHEN 'MEDIA' THEN 3 ELSE 4 END ASC, created_at DESC LIMIT 100").all(userId, status);
  }

  updateAlertStatus(userId: number, id: string, status: 'RESOLVIDO' | 'IGNORADO' | 'ABERTO') {
    this.db.prepare("UPDATE ozzy_alerts SET status = ?, resolved_at = CASE WHEN ? != 'ABERTO' THEN CURRENT_TIMESTAMP ELSE NULL END WHERE id = ? AND user_id = ?")
      .run(status, status, id, userId);
    return { success: true };
  }

  updateAlertRules(userId: number, payload: any) {
    const cur = this.analytics.getAlertRules(userId);
    this.db.prepare(`
      INSERT INTO ozzy_alert_rules (
        user_id, payable_days_before, patio_max_days, low_stock_enabled,
        overdue_customers_enabled, pending_os_enabled, pending_payouts_enabled,
        upcoming_appointments_days, auto_external_send, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(user_id) DO UPDATE SET
        payable_days_before = excluded.payable_days_before,
        patio_max_days = excluded.patio_max_days,
        low_stock_enabled = excluded.low_stock_enabled,
        overdue_customers_enabled = excluded.overdue_customers_enabled,
        pending_os_enabled = excluded.pending_os_enabled,
        pending_payouts_enabled = excluded.pending_payouts_enabled,
        upcoming_appointments_days = excluded.upcoming_appointments_days,
        auto_external_send = excluded.auto_external_send,
        updated_at = CURRENT_TIMESTAMP
    `).run(
      userId,
      Number(payload.payable_days_before ?? cur.payable_days_before ?? 2),
      Number(payload.patio_max_days ?? cur.patio_max_days ?? 3),
      payload.low_stock_enabled !== undefined ? (payload.low_stock_enabled ? 1 : 0) : cur.low_stock_enabled,
      payload.overdue_customers_enabled !== undefined ? (payload.overdue_customers_enabled ? 1 : 0) : cur.overdue_customers_enabled,
      payload.pending_os_enabled !== undefined ? (payload.pending_os_enabled ? 1 : 0) : cur.pending_os_enabled,
      payload.pending_payouts_enabled !== undefined ? (payload.pending_payouts_enabled ? 1 : 0) : cur.pending_payouts_enabled,
      Number(payload.upcoming_appointments_days ?? cur.upcoming_appointments_days ?? 2),
      0 // Nunca enviar mensagens externas automaticamente sem autorização específica
    );
    return this.analytics.getAlertRules(userId);
  }

  // =========================================================================
  // 8. AÇÕES ASSISTIDAS (3 ETAPAS: ENTENDER -> PRÉVIA -> APROVAÇÃO)
  // =========================================================================
  createActionProposal(userId: number, conversationId: string | null, actionType: string, title: string, previewPayload: any) {
    const id = randomUUID();
    this.db.prepare(`
      INSERT INTO ozzy_action_proposals (id, user_id, conversation_id, action_type, title, preview_payload_json, status)
      VALUES (?, ?, ?, ?, ?, ?, 'PENDENTE')
    `).run(id, userId, conversationId, actionType, title, JSON.stringify(previewPayload));
    return { id, action_type: actionType, title, preview: previewPayload, status: 'PENDENTE' };
  }

  decideActionProposal(userId: number, id: string, approve: boolean, actorName = 'Administrador') {
    const status = approve ? 'APROVADA' : 'REJEITADA';
    this.db.prepare(`
      UPDATE ozzy_action_proposals
      SET status = ?, approved_by = ?, executed_at = CASE WHEN ? = 'APROVADA' THEN CURRENT_TIMESTAMP ELSE NULL END
      WHERE id = ? AND user_id = ?
    `).run(status, actorName, status, id, userId);
    this.logTelemetry(userId, approve ? 'action_approved' : 'action_rejected', 'actions', 0, true, undefined, actorName);
    return { success: true, status };
  }

  // =========================================================================
  // 9. CONFIGURAÇÃO OZZY VIRTUAL & MOTOR DE IA
  // =========================================================================
  getVirtualConfig(userId: number) {
    const row = this.db.prepare("SELECT * FROM ozzy_virtual_config WHERE user_id = ?").get(userId) as any;
    if (row) return row;
    this.db.prepare("INSERT OR IGNORE INTO ozzy_virtual_config (user_id) VALUES (?)").run(userId);
    return this.db.prepare("SELECT * FROM ozzy_virtual_config WHERE user_id = ?").get(userId) as any;
  }

  updateVirtualConfig(userId: number, payload: any) {
    const cur = this.getVirtualConfig(userId);
    this.db.prepare(`
      UPDATE ozzy_virtual_config SET
        greeting = ?, tone = ?, business_hours = ?, payment_rules = ?,
        warranty_policy = ?, discount_policy = ?, order_procedures = ?,
        human_handoff_message = ?, whatsapp_integrated = ?, updated_at = CURRENT_TIMESTAMP
      WHERE user_id = ?
    `).run(
      payload.greeting ?? cur.greeting,
      payload.tone ?? cur.tone,
      payload.business_hours ?? cur.business_hours,
      payload.payment_rules ?? cur.payment_rules,
      payload.warranty_policy ?? cur.warranty_policy,
      payload.discount_policy ?? cur.discount_policy,
      payload.order_procedures ?? cur.order_procedures,
      payload.human_handoff_message ?? cur.human_handoff_message,
      payload.whatsapp_integrated ? 1 : 0,
      userId
    );
    return this.getVirtualConfig(userId);
  }

  getEngineConfig(userId: number) {
    const row = this.db.prepare("SELECT * FROM ozzy_engine_config WHERE user_id = ?").get(userId) as any;
    const base = row || { user_id: userId, provider: 'gemini', model: 'gemini-2.5-flash', monthly_limit: 5000 };
    return {
      ...base,
      api_key_configured: Boolean(process.env.GEMINI_API_KEY),
      recent_errors: this.db.prepare("SELECT * FROM ozzy_telemetry WHERE user_id = ? AND success = 0 ORDER BY created_at DESC LIMIT 10").all(userId)
    };
  }

  updateEngineConfig(userId: number, payload: { provider?: string; model?: string; monthly_limit?: number }) {
    const cur = this.getEngineConfig(userId);
    this.db.prepare(`
      INSERT INTO ozzy_engine_config (user_id, provider, model, monthly_limit, updated_at)
      VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(user_id) DO UPDATE SET
        provider = excluded.provider,
        model = excluded.model,
        monthly_limit = excluded.monthly_limit,
        updated_at = CURRENT_TIMESTAMP
    `).run(
      userId,
      payload.provider || cur.provider || 'gemini',
      payload.model || cur.model || 'gemini-2.5-flash',
      Number(payload.monthly_limit ?? cur.monthly_limit ?? 5000)
    );
    return this.getEngineConfig(userId);
  }

  async testEngineConnection(userId: number) {
    const cfg = this.getEngineConfig(userId);
    if (!process.env.GEMINI_API_KEY || !this.gemini) {
      return {
        connected: false,
        provider: cfg.provider,
        model: cfg.model,
        message: 'Chave GEMINI_API_KEY não configurada no servidor. As consultas empresariais determinísticas (vendas, estoque, financeiro, oficina e alertas) funcionam normalmente mesmo offline.'
      };
    }
    try {
      const resp = await this.gemini.models.generateContent({
        model: cfg.model || 'gemini-2.5-flash',
        contents: 'Responda apenas: OK'
      });
      return {
        connected: true,
        provider: cfg.provider,
        model: cfg.model,
        message: `Conexão com ${cfg.provider} (${cfg.model}) validada com sucesso! (${(resp.text || 'OK').trim().slice(0, 30)})`
      };
    } catch (err: any) {
      this.logTelemetry(userId, 'connection_test_error', null, 0, false, err.message);
      return {
        connected: false,
        provider: cfg.provider,
        model: cfg.model,
        message: `Falha ao conectar com ${cfg.provider}: ${err.message}`
      };
    }
  }

  getCategories() {
    return OZZY_KNOWLEDGE_CATEGORIES;
  }
}
