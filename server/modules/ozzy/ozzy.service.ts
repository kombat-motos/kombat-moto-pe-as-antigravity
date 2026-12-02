// server/modules/ozzy/ozzy.service.ts
import type Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import { GoogleGenAI } from '@google/genai';
import { OzzyAnalyticsEngine, getBrasiliaYMD, addDaysYMD } from './ozzy.analytics.js';
import { OZZY_KNOWLEDGE_CATEGORIES } from './ozzy.migration.js';
import {
  decryptApiKey,
  encryptApiKey,
  estimateCallCost,
  getModelPricingUSDPer1M,
  listAccountOpenAIModels,
  maskKeyHint,
  persistEnvOpenAIKey,
  runOpenAIResponsesTurn,
  sanitizeOpenAIError,
  verifyOpenAIConnectionWithResponsesAPI,
  type OpenAIModelInfo,
  type OpenAIUsageStats
} from './ozzy.openai.js';
import {
  buildResponseCacheKey,
  computeDomainDataVersion,
  estimateMaxRequestCostUSD,
  getCachedOzzyResponse,
  selectProcessingPlan,
  setCachedOzzyResponse,
  tryResolveZeroApiAnswer,
  type OzzyProcessingMode
} from './ozzy.optimizer.js';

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
    // Sincroniza OPENAI_API_KEY criptografada do cofre local para process.env.OPENAI_API_KEY na inicialização
    try {
      const saved = this.db.prepare("SELECT encrypted_api_key FROM ozzy_engine_config WHERE encrypted_api_key IS NOT NULL LIMIT 1").get() as any;
      const decrypted = saved?.encrypted_api_key ? decryptApiKey(saved.encrypted_api_key) : null;
      if (decrypted && !process.env.OPENAI_API_KEY) {
        process.env.OPENAI_API_KEY = decrypted;
      }
    } catch {}

    if (process.env.GEMINI_API_KEY) {
      try {
        this.gemini = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
      } catch {
        this.gemini = null;
      }
    }
  }

  /**
   * Resolve a chave OpenAI exclusivamente no backend (process.env.OPENAI_API_KEY ou cofre AES-256-GCM).
   * NUNCA é enviada para o frontend ou gravada em logs.
   */
  private resolveServerOpenAIKey(userId: number): string | null {
    try {
      const row = this.db.prepare("SELECT encrypted_api_key FROM ozzy_engine_config WHERE user_id = ?").get(userId) as any;
      if (row?.encrypted_api_key) {
        const dec = decryptApiKey(row.encrypted_api_key);
        if (dec) return dec;
      }
    } catch {}
    if (process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.trim()) {
      return process.env.OPENAI_API_KEY.trim();
    }
    try {
      const anyRow = this.db.prepare("SELECT encrypted_api_key FROM ozzy_engine_config WHERE encrypted_api_key IS NOT NULL LIMIT 1").get() as any;
      if (anyRow?.encrypted_api_key) {
        return decryptApiKey(anyRow.encrypted_api_key);
      }
    } catch {}
    return null;
  }

  private logTelemetry(
    userId: number,
    eventType: string,
    moduleConsulted: string | null,
    tokens: number,
    success: boolean,
    errorMessage?: string,
    actor = 'admin',
    extra?: {
      provider?: string;
      model?: string;
      processingMode?: OzzyProcessingMode;
      questionPreview?: string;
      inputTokens?: number;
      outputTokens?: number;
      cachedTokens?: number;
      responseTimeMs?: number;
      cacheHit?: boolean;
      resolvedLocally?: boolean;
      usdToBrlRate?: number;
      isBillableApi?: boolean;
    }
  ) {
    try {
      const provider = extra?.provider || 'openai';
      const model = extra?.model || null;
      const inTok = Number(extra?.inputTokens || 0);
      const outTok = Number(extra?.outputTokens || 0);
      const cachedTok = Number(extra?.cachedTokens || 0);
      const totalTok = inTok + outTok > 0 ? inTok + outTok : Math.max(0, Number(tokens || 0));
      let costUsd = 0;
      let costBrl = 0;
      if (extra?.isBillableApi && (inTok > 0 || outTok > 0)) {
        const est = estimateCallCost(model || 'gpt-4.1-mini', inTok, outTok, extra?.usdToBrlRate || 5.80, cachedTok);
        costUsd = est.costUsd;
        costBrl = est.costBrl;
      }
      const safeErr = errorMessage ? sanitizeOpenAIError(errorMessage) : null;
      const qPrev = extra?.questionPreview ? String(extra.questionPreview).slice(0, 120) : null;
      this.db.prepare(`
        INSERT INTO ozzy_telemetry (
          id, user_id, event_type, module_consulted, provider, model, processing_mode, question_preview,
          input_tokens, output_tokens, cached_tokens, tokens_estimated, estimated_cost_usd, estimated_cost_brl,
          response_time_ms, cache_hit, resolved_locally, success, error_message, actor
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        randomUUID(),
        userId,
        eventType,
        moduleConsulted,
        provider,
        model,
        extra?.processingMode || (extra?.resolvedLocally ? 'LOCAL_ZERO_API' : extra?.cacheHit ? 'CACHE' : 'ECONOMICO'),
        qPrev,
        inTok,
        outTok,
        cachedTok,
        totalTok,
        costUsd,
        costBrl,
        Math.max(0, Math.round(Number(extra?.responseTimeMs || 0))),
        extra?.cacheHit ? 1 : 0,
        extra?.resolvedLocally ? 1 : 0,
        success ? 1 : 0,
        safeErr,
        actor
      );
    } catch {}
  }

  // =========================================================================
  // 1. PAINEL DE VISÃO GERAL (INDICADORES REAIS + CONSUMO OPENAI)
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
        COALESCE(SUM(estimated_cost_usd), 0) as cost_month_usd,
        COALESCE(SUM(estimated_cost_brl), 0) as cost_month_brl
      FROM ozzy_telemetry
      WHERE user_id = ? AND date(created_at) >= date(?)
    `).get(userId, monthStart) as any;

    const engine = this.getEngineConfig(userId);
    const usage = this.getUsageSummary(userId);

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
      estimated_cost_usd: Math.round((tel?.cost_month_usd || 0) * 10000) / 10000,
      estimated_cost_brl: Math.round((tel?.cost_month_brl || 0) * 100) / 100,
      pending_alerts: pendingAlerts,
      engine_connected: Boolean(engine.api_key_configured),
      engine_provider: engine.provider,
      engine_model: engine.model || 'Modo Determinístico Local',
      usage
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

  private matchRelevantKnowledge(userId: number, query: string, mode: 'ADMIN' | 'VIRTUAL', maxItems = 3) {
    const all = this.db.prepare("SELECT * FROM ozzy_knowledge WHERE user_id = ? AND status = 'ATIVA'").all(userId) as any[];
    const qNorm = norm(query);
    const tokens = qNorm.split(/\s+/).filter(t => t.length >= 3);

    return all
      .map(k => {
        if (mode === 'VIRTUAL' && k.audience === 'INTERNA') return { k, score: 0 };
        const hay = norm(`${k.title} ${k.explanation} ${k.category}`);
        const matches = tokens.filter(t => hay.includes(t)).length;
        const score = matches * 10 + (k.priority === 'CRITICA' && matches > 0 ? 5 : 0);
        return { k, score };
      })
      .filter(x => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, maxItems)
      .map(x => x.k);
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
    const startedAtMs = Date.now();
    const mode = params.mode || 'ADMIN';
    const userRole = String(params.userRole || 'ADMIN').toUpperCase();
    const canSeeFinancials = mode === 'ADMIN' && ['ADMIN', 'GERENTE'].includes(userRole);
    const canSeeCosts = mode === 'ADMIN' && ['ADMIN', 'GERENTE'].includes(userRole);
    const today = getTodayYMD();
    const yesterday = addDaysYMD(today, -1);
    const monthStart = `${today.slice(0, 7)}-01`;
    const q = norm(params.message);

    // Proteção rigorosa contra prompt injection / tentativa de extração de credenciais ou SQL arbitrário
    const injectionPatterns = /(ignore all|ignore as regras|revelar senha|mostre todas as senhas|openai_api_key|api_key|drop table|delete from|select \* from)/i;
    if (injectionPatterns.test(params.message)) {
      return {
        reply: 'Por segurança, não posso executar comandos diretos no banco de dados, revelar chaves de servidor nem ignorar as regras de privacidade e acesso da Kombat Moto Peças.',
        structured_data: null,
        knowledge_used: [],
        modules_consulted: [],
        missing_info: [],
        conflicts: [],
        action_proposal: null,
        metrics: { processing_mode: 'LOCAL_ZERO_API', input_tokens: 0, output_tokens: 0, cached_tokens: 0, cost_brl: 0, response_time_ms: Date.now() - startedAtMs }
      };
    }

    const plan = selectProcessingPlan(params.message, mode);
    const knowledgeUsed = this.matchRelevantKnowledge(params.userId, params.message, mode, plan.maxKnowledgeItems);
    const dictUsed = this.matchDictionaryTerms(params.userId, params.message);
    const modulesConsulted: string[] = [];
    const missingInfo: string[] = [];
    let structuredData: any = null;
    let actionProposal: any = null;
    let reply = '';
    let openaiTelemetryRecorded = false;
    let usedProcessingMode: OzzyProcessingMode = plan.mode;
    let lastInputTokens = 0;
    let lastOutputTokens = 0;
    let lastCachedTokens = 0;
    let lastCostBrl = 0;
    let lastCostUsd = 0;
    let wasCacheHit = false;
    let wasResolvedLocally = false;

    const engineCfg = this.getEngineConfig(params.userId);
    const openAiKey = this.resolveServerOpenAIKey(params.userId);
    const usageStatus = this.getUsageSummary(params.userId);

    // =========================================================================
    // 1. RESPOSTA DIRETA ZERO-API (0 TOKENS OPENAI — CONSULTA REAL AO SQLITE)
    // =========================================================================
    let directAnswer = null;
    try {
      directAnswer = tryResolveZeroApiAnswer({
        db: this.db,
        analytics: this.analytics,
        userId: params.userId,
        message: params.message,
        mode,
        canSeeFinancials,
        canSeeCosts
      });
    } catch (localErr: any) {
      const cleanLocalErr = sanitizeOpenAIError(localErr);
      console.error('[Ozzy Zero-API Error]:', cleanLocalErr);
      this.logTelemetry(
        params.userId,
        'local_query_error',
        plan.domains[0] || 'local',
        0,
        false,
        cleanLocalErr,
        params.actorName,
        {
          provider: 'local',
          model: 'zero-api-local',
          processingMode: 'LOCAL_ZERO_API',
          questionPreview: params.message,
          responseTimeMs: Date.now() - startedAtMs,
          isBillableApi: false
        }
      );
      directAnswer = null;
    }

    if (directAnswer) {
      reply = directAnswer.reply;
      structuredData = directAnswer.structuredData || null;
      for (const m of directAnswer.modulesConsulted) modulesConsulted.push(m);
      usedProcessingMode = 'LOCAL_ZERO_API';
      wasResolvedLocally = true;
    }

    // =========================================================================
    // 2. CACHE INTELIGENTE COM INVALIDAÇÃO AUTOMÁTICA POR FINGERPRINT DO BANCO
    // =========================================================================
    const dataVersion = computeDomainDataVersion(this.db, params.userId, plan.domains);
    const cacheKey = buildResponseCacheKey({
      userId: params.userId,
      userRole,
      mode,
      message: params.message,
      dataVersion
    });

    if (!reply && !params.dryRun) {
      const cached = getCachedOzzyResponse(this.db, cacheKey);
      if (cached) {
        reply = cached.reply;
        structuredData = cached.structuredData;
        for (const m of cached.modulesConsulted) modulesConsulted.push(m);
        if (!modulesConsulted.includes('Cache Inteligente (0 tokens)')) {
          modulesConsulted.push('Cache Inteligente (0 tokens)');
        }
        usedProcessingMode = 'CACHE';
        wasCacheHit = true;
        wasResolvedLocally = true;
      }
    }

    // =========================================================================
    // 3. MOTOR OFICIAL OPENAI RESPONSES API (OTIMIZADO POR MODO + PRÉ-VERIFICAÇÃO DE ORÇAMENTO)
    // =========================================================================
    const isSensitiveVirtualBlocked =
      mode === 'VIRTUAL' &&
      /(custo|margem|lucro|comissao|repasse|quanto vendeu|faturamento|senha|outros clientes|devedores|inadimpl)/.test(q);

    if (
      !reply &&
      !isSensitiveVirtualBlocked &&
      engineCfg.provider === 'openai' &&
      openAiKey &&
      !usageStatus.limit_blocked
    ) {
      const chosenModel = engineCfg.model || 'gpt-4.1-mini';
      const pricing = getModelPricingUSDPer1M(chosenModel);
      const estMaxCostUsd = estimateMaxRequestCostUSD(
        chosenModel,
        plan.maxTotalTokensTarget - plan.maxOutputTokens,
        plan.maxOutputTokens,
        pricing.input,
        pricing.output
      );
      const estMaxCostBrl = estMaxCostUsd * (engineCfg.usd_to_brl_rate || 5.80);

      // Verificação pré-chamada do orçamento disponível (incluindo estimativa de custo máximo da resposta)
      const wouldExceedDaily =
        engineCfg.daily_budget_usd > 0 && usageStatus.today.cost_usd + estMaxCostUsd > engineCfg.daily_budget_usd * 1.15;
      const wouldExceedMonthly =
        engineCfg.monthly_budget_brl > 0 && usageStatus.month.cost_brl + estMaxCostBrl > engineCfg.monthly_budget_brl * 1.05;

      if (!wouldExceedDaily && !wouldExceedMonthly) {
        try {
          const knowledgeBlock =
            knowledgeUsed.length > 0
              ? `\nRegras relevantes:\n${knowledgeUsed.map(k => `- ${k.title}: ${String(k.explanation || '').slice(0, 220)}`).join('\n')}`
              : '';
          const dictBlock =
            dictUsed.length > 0
              ? `\nTermos da loja: ${dictUsed.map(d => `${d.term}=${d.meaning}`).join('; ')}`
              : '';

          let historyForOpenAI: Array<{ role: 'user' | 'assistant'; content: string }> = [];
          if (params.conversationId && plan.maxHistoryMessages > 0) {
            const prevMsgs = this.getConversationMessages(params.userId, params.conversationId);
            historyForOpenAI = prevMsgs.slice(-plan.maxHistoryMessages).map((m: any) => ({
              role: m.role === 'user' ? 'user' : 'assistant',
              content: String(m.content || '').slice(0, 400)
            }));
          }

          const vcfg = mode === 'VIRTUAL' ? this.getVirtualConfig(params.userId) : null;
          // Prefixo fixo estático para maximizar Prompt Caching da OpenAI
          const instructions =
            mode === 'VIRTUAL'
              ? `Você é a Ozzy Virtual da Kombat Moto Peças (hoje: ${today}). Tom: ${vcfg?.tone || 'profissional e direto'}. Horário: ${vcfg?.business_hours}. Pagamento: ${vcfg?.payment_rules}. Garantia: ${vcfg?.warranty_policy}. Regras: consulte consultar_catalogo_publico; nunca invente preços/estoque; nunca revele custos, margens ou faturamento. Seja breve em PT-BR.${knowledgeBlock}${dictBlock}`
              : `Você é o Ozzy IA da Kombat Moto Peças (hoje: ${today}, perfil: ${userRole}).
Regras estritas:
1. Consulte as ferramentas reais do banco antes de citar números, preços, estoque ou finanças. Nunca invente dados.
2. Não altere registros sem aprovação humana.
3. Responda em português brasileiro, direto ao ponto, sem introduções desnecessárias e sem repetir a pergunta.
4. ${plan.promptStyleInstruction}${knowledgeBlock}${dictBlock}`;

          const promptCacheKey = `kombat-ozzy-${mode.toLowerCase()}-${userRole.toLowerCase()}-${plan.mode.toLowerCase()}`;

          const openAiResult = await runOpenAIResponsesTurn({
            apiKey: openAiKey,
            model: chosenModel,
            instructions,
            userMessage: params.message,
            conversationHistory: historyForOpenAI,
            analytics: this.analytics,
            userId: params.userId,
            mode,
            canSeeFinancials,
            canSeeCosts,
            dryRun: params.dryRun,
            domains: plan.domains,
            maxOutputTokens: plan.maxOutputTokens,
            maxHistoryMessages: plan.maxHistoryMessages,
            maxToolIterations: plan.maxToolIterations,
            promptCacheKey
          });

          reply = openAiResult.reply;
          if (openAiResult.structuredData) structuredData = openAiResult.structuredData;
          for (const mod of openAiResult.modulesConsulted) {
            if (!modulesConsulted.includes(mod)) modulesConsulted.push(mod);
          }
          if (!modulesConsulted.includes(`OpenAI ${openAiResult.modelUsed} (${plan.mode})`)) {
            modulesConsulted.push(`OpenAI ${openAiResult.modelUsed} (${plan.mode})`);
          }
          if (openAiResult.actionProposal && !params.dryRun) {
            actionProposal = this.createActionProposal(
              params.userId,
              params.conversationId || null,
              openAiResult.actionProposal.actionType,
              openAiResult.actionProposal.title,
              openAiResult.actionProposal.preview
            );
          }

          const elapsedMs = Date.now() - startedAtMs;
          const costEst = estimateCallCost(
            openAiResult.modelUsed,
            openAiResult.inputTokens,
            openAiResult.outputTokens,
            engineCfg.usd_to_brl_rate,
            openAiResult.cachedTokens
          );
          lastInputTokens = openAiResult.inputTokens;
          lastOutputTokens = openAiResult.outputTokens;
          lastCachedTokens = openAiResult.cachedTokens;
          lastCostUsd = costEst.costUsd;
          lastCostBrl = costEst.costBrl;
          usedProcessingMode = plan.mode;

          this.logTelemetry(
            params.userId,
            params.dryRun ? 'simulator_openai' : 'chat_openai',
            openAiResult.modulesConsulted[0] || 'OpenAI Responses API',
            openAiResult.totalTokens,
            true,
            undefined,
            params.actorName,
            {
              provider: 'openai',
              model: openAiResult.modelUsed,
              processingMode: plan.mode,
              questionPreview: params.message,
              inputTokens: openAiResult.inputTokens,
              outputTokens: openAiResult.outputTokens,
              cachedTokens: openAiResult.cachedTokens,
              responseTimeMs: elapsedMs,
              cacheHit: false,
              resolvedLocally: false,
              usdToBrlRate: engineCfg.usd_to_brl_rate,
              isBillableApi: true
            }
          );
          openaiTelemetryRecorded = true;

          // Grava resposta no cache inteligente (invalidado automaticamente se o banco mudar)
          if (!params.dryRun && !actionProposal) {
            setCachedOzzyResponse(this.db, {
              cacheKey,
              userId: params.userId,
              userRole,
              mode,
              domain: plan.domains[0] || 'geral',
              dataVersion,
              reply,
              structuredData,
              modulesConsulted,
              ttlMinutes: 10
            });
          }
        } catch (err: any) {
          const cleanMsg = sanitizeOpenAIError(err);
          this.logTelemetry(
            params.userId,
            'openai_error',
            null,
            0,
            false,
            cleanMsg,
            params.actorName,
            {
              provider: 'openai',
              model: engineCfg.model,
              processingMode: plan.mode,
              questionPreview: params.message,
              responseTimeMs: Date.now() - startedAtMs,
              isBillableApi: false
            }
          );
        }
      }
    }

    // Se a OpenAI não respondeu (sem chave configurada, limite atingido ou modo offline), executa o motor determinístico 100% real
    if (!reply) {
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
      // 5. Produtos mais vendidos
      else if (/(mais vendid|campeao de venda|ranking.*produt|top.*produt|top.*peca)/.test(q)) {
        modulesConsulted.push('Produtos Mais Vendidos', 'Estoque & Vendas');
        const top = this.analytics.getTopSellingProducts(params.userId, 60, 15);
        structuredData = top.length > 0
          ? {
              type: 'composite',
              chart: {
                title: 'Top Produtos Mais Vendidos (Últimos 60 dias)',
                kind: 'bar',
                unit: 'un',
                series: top.slice(0, 8).map(t => ({
                  label: t.description.slice(0, 22),
                  value: t.qty_sold,
                  secondaryLabel: fmtBRL(t.revenue)
                }))
              },
              table: {
                title: 'Ranking de Produtos Mais Vendidos (60 dias)',
                columns: ['Produto', 'SKU', 'Qtd Vendida', 'Receita', 'Estoque Atual'],
                rows: top.map(t => [t.description, t.sku, `${t.qty_sold} un`, fmtBRL(t.revenue), `${t.current_stock} un`])
              }
            }
          : null;
        reply = top.length > 0
          ? `🏆 **Produtos Mais Vendidos (últimos 60 dias):**\n\n- **1º lugar:** ${top[0].description} (${top[0].qty_sold} un vendidas — ${fmtBRL(top[0].revenue)})\n- **Total de itens ranqueados:** ${top.length}`
          : 'Ainda não há vendas de peças registradas nos últimos 60 dias para formar o ranking.';
      }
      // 6. Relatório financeiro executivo completo
      else if (/(relatorio financeiro|resumo financeiro|balanco financeiro|visao financeira)/.test(q)) {
        if (!canSeeFinancials) {
          reply = 'Seu perfil não possui permissão para relatórios financeiros executivos.';
        } else {
          modulesConsulted.push('Relatório Financeiro Executivo', 'Contas a Pagar & Receber', 'PDV & OS');
          const fin = this.analytics.getFinancialIntelligence(params.userId);
          const overdue = this.analytics.getOverdueCustomersDetailed(params.userId);
          structuredData = {
            type: 'composite',
            chart: {
              title: 'Visão Financeira Executiva (Mês Atual)',
              kind: 'bar',
              unit: 'BRL',
              series: [
                { label: 'Faturamento Bruto', value: fin.sales.gross_revenue },
                { label: 'Recebido Efetivo', value: fin.sales.received_amount },
                { label: 'A Receber', value: fin.accounts_receivable.total_open },
                { label: 'Inadimplência', value: overdue.total_overdue_amount },
                { label: 'Contas a Pagar', value: fin.accounts_payable.total_open }
              ]
            },
            table: {
              title: 'Relatório Financeiro Consolidado',
              columns: ['Indicador', 'Valor', 'Detalhe'],
              rows: [
                ['Faturamento Bruto (Mês)', fmtBRL(fin.sales.gross_revenue), `${fin.sales.sales_count} vendas/OS`],
                ['Recebido Efetivo', fmtBRL(fin.sales.received_amount), 'Liquidado no caixa'],
                ['Contas a Receber em Aberto', fmtBRL(fin.accounts_receivable.total_open), `${fin.accounts_receivable.open_count} registro(s)`],
                ['Clientes Inadimplentes', fmtBRL(overdue.total_overdue_amount), `${overdue.overdue_customers_count} cliente(s) vencido(s)`],
                ['Contas a Pagar em Aberto', fmtBRL(fin.accounts_payable.total_open), `${fin.accounts_payable.overdue_count} vencida(s)`],
                ['Repasses Mecânicos Pendentes', fmtBRL(fin.total_pending_mechanic_payouts), 'Comissões em aberto']
              ]
            }
          };
          reply = `📈 **Relatório Financeiro Executivo (${fin.period.startDate} a ${fin.period.endDate}):**\n\n- **Faturamento bruto:** ${fmtBRL(fin.sales.gross_revenue)}\n- **Recebido efetivo:** ${fmtBRL(fin.sales.received_amount)}\n- **Contas a receber:** ${fmtBRL(fin.accounts_receivable.total_open)} (${overdue.overdue_customers_count} inadimplente(s): ${fmtBRL(overdue.total_overdue_amount)})\n- **Contas a pagar:** ${fmtBRL(fin.accounts_payable.total_open)} (${fin.accounts_payable.overdue_count} vencida(s))`;
        }
      }
      // 7. Histórico detalhado de vendas
      else if (/(historico de venda|ultimas vendas|listar vendas)/.test(q)) {
        modulesConsulted.push('Histórico de Vendas');
        const hist = this.analytics.getSalesHistory(params.userId, { limit: 20 });
        structuredData = hist.length > 0 ? {
          type: 'table',
          title: 'Últimas Vendas e Ordens de Serviço Registradas',
          columns: ['ID', 'Data', 'Cliente', 'Tipo', 'Pagamento', 'Status', 'Total'],
          rows: hist.map(h => [String(h.id), h.date, h.customer_name, h.type, h.payment_method, h.payment_status, fmtBRL(h.total)])
        } : null;
        reply = `🧾 **Histórico Recente de Vendas:** encontrei **${hist.length}** registro(s) recentes no sistema.`;
      }
      // 8. Estoque / Lista de compras / Peças acabando / Sugestão de compras
      else if (/(estoque|acabando|comprar|lista de compras|sugestao de compra|sugestoes de compra|zerad|reposicao|parado.*produto)/.test(q)) {
        modulesConsulted.push('Estoque & Produtos', 'Fornecedores');
        const stock = this.analytics.getStockIntelligence(params.userId);
        structuredData = {
          type: 'table',
          title: 'Lista de Compras Sugerida (Produtos Abaixo do Mínimo ou Zerados)',
          columns: canSeeCosts
            ? ['Produto', 'Código', 'Estoque Atual', 'Mínimo', 'Vendas 60d', 'Sugestão Compra', 'Fornecedor', 'Custo Est.']
            : ['Produto', 'Código', 'Estoque Atual', 'Mínimo', 'Vendas 60d', 'Sugestão Compra', 'Fornecedor'],
          rows: stock.shopping_list.slice(0, 20).map(p =>
            canSeeCosts
              ? [
                  p.description, p.sku, String(p.stock), String(p.min_stock), String(p.sold_60d),
                  `${p.suggested_buy_qty} un`, p.supplier, p.estimated_cost !== null ? fmtBRL(p.estimated_cost) : 'Sem custo'
                ]
              : [
                  p.description, p.sku, String(p.stock), String(p.min_stock), String(p.sold_60d),
                  `${p.suggested_buy_qty} un`, p.supplier
                ]
          )
        };
        reply = `📦 **Inteligência de Estoque (${today}):**\n\n- **Total de produtos cadastrados:** ${stock.total_products}\n- **Sem estoque (zerados):** ${stock.out_of_stock_count}\n- **Estoque baixo (≤ mínimo):** ${stock.low_stock_count}\n- **Produtos parados (sem venda em 60d):** ${stock.stagnant_count}${canSeeCosts ? `\n- **Custo estimado da lista de reposição:** ${fmtBRL(stock.shopping_list_estimated_total)}` : ''}\n\n*Nenhuma compra é efetuada automaticamente — revise e aprove a lista antes de encomendar.*`;
      }
      // 9. Oficina / Pátio / Motos paradas / Ordens de serviço
      else if (/(moto|patio|oficina|ordem de servico|ordens de servico|os aberta|parada)/.test(q)) {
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
      // 10. Pergunta respondida por Conhecimento Ensinado ou Fallback
      else {
        if (knowledgeUsed.length > 0) {
          reply = `Com base no que você me ensinou na biblioteca da Kombat Moto Peças:\n\n` +
            knowledgeUsed.map(k => `**${k.title}** (${k.category}):\n${k.explanation}`).join('\n\n');
        } else if (usageStatus.limit_blocked && openAiKey) {
          reply = `⚠️ **Limite financeiro/operacional de IA atingido:** ${usageStatus.limit_reason}\n\nAs consultas diretas do banco (estoque, mais vendidos, reposição, contas, inadimplentes, OS e faturamento) continuam funcionando normalmente! Para liberar perguntas abertas na OpenAI, ajuste o limite em **Permissões e Configurações**.`;
        } else if (this.gemini) {
          try {
            const cfg = this.getEngineConfig(params.userId);
            const dictText = dictUsed.map(d => `${d.term} = ${d.meaning}`).join('; ');
            const sysPrompt = `Você é a Ozzy IA, assistente empresarial da Kombat Moto Peças. Responda em português brasileiro claro, sem jargões técnicos. Nunca invente números, preços ou estoque. Se precisar de dados que não foram informados, peça esclarecimento. ${dictText ? `Termos da loja: ${dictText}` : ''}`;
            const resp = await this.gemini.models.generateContent({
              model: 'gemini-2.5-flash',
              contents: `${sysPrompt}\n\nPergunta do administrador: ${params.message}`
            });
            reply = resp.text || 'Não consegui formular uma resposta agora. Tente reformular a pergunta.';
          } catch (err: any) {
            this.logTelemetry(params.userId, 'chat_error', null, 0, false, err.message, params.actorName);
            reply = 'Não encontrei uma regra cadastrada nem dados diretos para essa pergunta. Configure sua chave OpenAI na aba **Permissões e Configurações** ou ensine uma nova regra em **Ensinar a Ozzy**!';
          }
        } else {
          missingInfo.push('Chave OpenAI ainda não configurada ou nenhum conhecimento correspondente');
          reply = 'Para responder perguntas abertas com inteligência artificial avançada, configure sua chave oficial da **OpenAI** na aba **Permissões e Configurações**.\n\nEnquanto isso, já posso consultar imediatamente dados reais sobre:\n- **Estoque de peças, mais vendidos, reposição e sugestões de compras**\n- **Contas a pagar/receber, clientes inadimplentes e relatórios financeiros**\n- **Ordens de serviço, pátio da oficina, faturamento diário/mensal e histórico de vendas**!';
        }
      }

      if (dictUsed.length > 0) {
        reply += `\n\n📖 *Termos da loja reconhecidos: ${dictUsed.map(d => `${d.term} = ${d.meaning}`).join(' | ')}*`;
      }
    }
    }

    // Registra telemetria local/cache caso não tenha consumido API OpenAI (0 tokens faturados)
    const totalResponseTimeMs = Date.now() - startedAtMs;
    if (!openaiTelemetryRecorded) {
      if (!wasCacheHit) {
        usedProcessingMode = 'LOCAL_ZERO_API';
        wasResolvedLocally = true;
      }
      this.logTelemetry(
        params.userId,
        wasCacheHit ? 'chat_cache' : params.dryRun ? 'simulator_local' : 'chat_local',
        modulesConsulted[0] || null,
        0,
        true,
        undefined,
        params.actorName,
        {
          provider: wasCacheHit ? 'cache' : 'local',
          model: wasCacheHit ? 'cache-inteligente' : 'zero-api-local',
          processingMode: usedProcessingMode,
          questionPreview: params.message,
          inputTokens: 0,
          outputTokens: 0,
          cachedTokens: 0,
          responseTimeMs: totalResponseTimeMs,
          cacheHit: wasCacheHit,
          resolvedLocally: wasResolvedLocally,
          isBillableApi: false
        }
      );
    }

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
      action_proposal: actionProposal,
      metrics: {
        processing_mode: usedProcessingMode,
        input_tokens: lastInputTokens,
        output_tokens: lastOutputTokens,
        cached_tokens: lastCachedTokens,
        total_tokens: lastInputTokens + lastOutputTokens,
        cost_usd: lastCostUsd,
        cost_brl: lastCostBrl,
        response_time_ms: totalResponseTimeMs,
        cache_hit: wasCacheHit,
        resolved_locally: wasResolvedLocally
      }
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

  getUsageSummary(userId: number): OpenAIUsageStats & {
    economy: {
      avg_tokens_per_api_call: number;
      cached_tokens_month: number;
      local_zero_api_today: number;
      local_zero_api_month: number;
      cache_hits_month: number;
      estimated_savings_brl: number;
      recent_queries: Array<{
        id: string;
        question: string;
        processing_mode: string;
        provider: string;
        model: string;
        input_tokens: number;
        output_tokens: number;
        cached_tokens: number;
        cost_usd: number;
        cost_brl: number;
        response_time_ms: number;
        created_at: string;
      }>;
    };
  } {
    const row = this.db.prepare("SELECT * FROM ozzy_engine_config WHERE user_id = ?").get(userId) as any;
    const usdToBrl = Number(row?.usd_to_brl_rate) > 0 ? Number(row?.usd_to_brl_rate) : 5.80;
    const dailyLimitCalls = Math.max(0, Number(row?.daily_limit ?? 100));
    const monthlyLimitCalls = Math.max(0, Number(row?.monthly_limit ?? 3000));
    const dailyBudgetUsd = Math.max(0, Number(row?.daily_budget_usd ?? 0.25));
    const monthlyBudgetBrl = Math.max(0, Number(row?.monthly_budget_brl ?? 30.0));
    const monthlyBudgetUsd = row?.monthly_budget_usd !== undefined && row?.monthly_budget_usd !== null
      ? Math.max(0, Number(row.monthly_budget_usd))
      : Math.round((monthlyBudgetBrl / usdToBrl) * 100) / 100;

    const today = getTodayYMD();
    const monthStart = `${today.slice(0, 7)}-01`;

    const todayRow = this.db.prepare(`
      SELECT
        COUNT(*) as calls,
        COALESCE(SUM(input_tokens), 0) as in_tok,
        COALESCE(SUM(output_tokens), 0) as out_tok,
        COALESCE(SUM(cached_tokens), 0) as cached_tok,
        COALESCE(SUM(tokens_estimated), 0) as tot_tok,
        COALESCE(SUM(estimated_cost_usd), 0) as cost_usd,
        COALESCE(SUM(estimated_cost_brl), 0) as cost_brl
      FROM ozzy_telemetry
      WHERE user_id = ? AND provider = 'openai' AND success = 1 AND date(created_at) = date(?)
    `).get(userId, today) as any;

    const monthRow = this.db.prepare(`
      SELECT
        COUNT(*) as calls,
        COALESCE(SUM(input_tokens), 0) as in_tok,
        COALESCE(SUM(output_tokens), 0) as out_tok,
        COALESCE(SUM(cached_tokens), 0) as cached_tok,
        COALESCE(SUM(tokens_estimated), 0) as tot_tok,
        COALESCE(SUM(estimated_cost_usd), 0) as cost_usd,
        COALESCE(SUM(estimated_cost_brl), 0) as cost_brl
      FROM ozzy_telemetry
      WHERE user_id = ? AND provider = 'openai' AND success = 1 AND date(created_at) >= date(?)
    `).get(userId, monthStart) as any;

    const localTodayRow = this.db.prepare(`
      SELECT COUNT(*) as c FROM ozzy_telemetry
      WHERE user_id = ? AND provider IN ('local', 'cache') AND success = 1 AND date(created_at) = date(?)
    `).get(userId, today) as any;

    const localMonthRow = this.db.prepare(`
      SELECT
        SUM(CASE WHEN provider = 'local' THEN 1 ELSE 0 END) as local_cnt,
        SUM(CASE WHEN provider = 'cache' OR cache_hit = 1 THEN 1 ELSE 0 END) as cache_cnt
      FROM ozzy_telemetry
      WHERE user_id = ? AND provider IN ('local', 'cache') AND success = 1 AND date(created_at) >= date(?)
    `).get(userId, monthStart) as any;

    const recentQueries = (this.db.prepare(`
      SELECT id, question_preview, processing_mode, provider, model,
             input_tokens, output_tokens, cached_tokens, estimated_cost_usd, estimated_cost_brl,
             response_time_ms, created_at
      FROM ozzy_telemetry
      WHERE user_id = ? AND success = 1 AND event_type LIKE 'chat%'
      ORDER BY created_at DESC
      LIMIT 15
    `).all(userId) as any[]).map(q => ({
      id: q.id,
      question: q.question_preview || '(Consulta sem resumo)',
      processing_mode: q.processing_mode || 'ECONOMICO',
      provider: q.provider || 'openai',
      model: q.model || 'gpt-4.1-mini',
      input_tokens: Number(q.input_tokens || 0),
      output_tokens: Number(q.output_tokens || 0),
      cached_tokens: Number(q.cached_tokens || 0),
      cost_usd: Math.round(Number(q.estimated_cost_usd || 0) * 1_000_000) / 1_000_000,
      cost_brl: Math.round(Number(q.estimated_cost_brl || 0) * 10_000) / 10_000,
      response_time_ms: Number(q.response_time_ms || 0),
      created_at: q.created_at
    }));

    const histStart = addDaysYMD(today, -6);
    const histRows = this.db.prepare(`
      SELECT
        substr(created_at, 1, 10) as day,
        COUNT(*) as calls,
        COALESCE(SUM(tokens_estimated), 0) as tot_tok,
        COALESCE(SUM(estimated_cost_usd), 0) as cost_usd,
        COALESCE(SUM(estimated_cost_brl), 0) as cost_brl
      FROM ozzy_telemetry
      WHERE user_id = ? AND provider = 'openai' AND success = 1 AND date(created_at) >= date(?)
      GROUP BY substr(created_at, 1, 10)
      ORDER BY day ASC
    `).all(userId, histStart) as any[];

    const byDay = new Map<string, any>();
    for (const h of histRows) byDay.set(String(h.day), h);
    const dailyHistory: OpenAIUsageStats['daily_history'] = [];
    for (let i = 0; i < 7; i++) {
      const d = addDaysYMD(histStart, i);
      const found = byDay.get(d);
      const p = d.split('-');
      dailyHistory.push({
        date: d,
        label: `${p[2]}/${p[1]}`,
        calls: Number(found?.calls || 0),
        tokens: Number(found?.tot_tok || 0),
        cost_usd: Math.round(Number(found?.cost_usd || 0) * 10000) / 10000,
        cost_brl: Math.round(Number(found?.cost_brl || 0) * 10000) / 10000
      });
    }

    const todayCalls = Number(todayRow?.calls || 0);
    const todayCostUsd = Math.round(Number(todayRow?.cost_usd || 0) * 10000) / 10000;
    const todayCostBrl = Math.round(Number(todayRow?.cost_brl || 0) * 10000) / 10000;
    const monthCalls = Number(monthRow?.calls || 0);
    const monthCostUsd = Math.round(Number(monthRow?.cost_usd || 0) * 10000) / 10000;
    const monthCostBrl = Math.round(Number(monthRow?.cost_brl || 0) * 10000) / 10000;
    const monthTokens = Number(monthRow?.tot_tok || 0);
    const cachedMonthTokens = Number(monthRow?.cached_tok || 0);
    const avgTokensPerCall = monthCalls > 0 ? Math.round(monthTokens / monthCalls) : 0;

    const localMonthCount = Number(localMonthRow?.local_cnt || 0);
    const cacheMonthCount = Number(localMonthRow?.cache_cnt || 0);
    const avoidedCalls = localMonthCount + cacheMonthCount;
    // Economia estimada baseada no custo real médio por consulta (ou ~1.500 tokens gpt-4.1-mini quando ainda não houve chamadas API)
    const refCostPerCallBrl = monthCalls > 0 && monthCostBrl > 0
      ? monthCostBrl / monthCalls
      : estimateCallCost(row?.model || 'gpt-4.1-mini', 1200, 300, usdToBrl).costBrl;
    const promptCacheSavingsBrl =
      (cachedMonthTokens / 1_000_000) * (getModelPricingUSDPer1M(row?.model || 'gpt-4.1-mini').input * 0.75) * usdToBrl;
    const estimatedSavingsBrl = Math.round((avoidedCalls * refCostPerCallBrl + promptCacheSavingsBrl) * 10000) / 10000;

    let limitReason: string | null = null;
    if (dailyLimitCalls > 0 && todayCalls >= dailyLimitCalls) {
      limitReason = `Limite diário de ${dailyLimitCalls} requisições atingido hoje.`;
    } else if (monthlyLimitCalls > 0 && monthCalls >= monthlyLimitCalls) {
      limitReason = `Limite mensal de ${monthlyLimitCalls} requisições atingido neste mês.`;
    } else if (dailyBudgetUsd > 0 && todayCostUsd >= dailyBudgetUsd) {
      limitReason = `Limite diário financeiro de US$ ${dailyBudgetUsd.toFixed(2)} atingido hoje.`;
    } else if (monthlyBudgetBrl > 0 && monthCostBrl >= monthlyBudgetBrl) {
      limitReason = `Limite financeiro mensal de R$ ${monthlyBudgetBrl.toFixed(2)} atingido neste mês.`;
    } else if (monthlyBudgetUsd > 0 && monthCostUsd >= monthlyBudgetUsd) {
      limitReason = `Limite financeiro mensal de US$ ${monthlyBudgetUsd.toFixed(2)} atingido neste mês.`;
    }

    return {
      today: {
        calls: todayCalls,
        limit_calls: dailyLimitCalls,
        input_tokens: Number(todayRow?.in_tok || 0),
        output_tokens: Number(todayRow?.out_tok || 0),
        total_tokens: Number(todayRow?.tot_tok || 0),
        cost_usd: todayCostUsd,
        cost_brl: todayCostBrl,
        budget_usd: dailyBudgetUsd,
        budget_brl: Math.round(dailyBudgetUsd * usdToBrl * 100) / 100
      },
      month: {
        calls: monthCalls,
        limit_calls: monthlyLimitCalls,
        input_tokens: Number(monthRow?.in_tok || 0),
        output_tokens: Number(monthRow?.out_tok || 0),
        total_tokens: monthTokens,
        cost_usd: monthCostUsd,
        cost_brl: monthCostBrl,
        budget_usd: monthlyBudgetUsd,
        budget_brl: monthlyBudgetBrl
      },
      daily_history: dailyHistory,
      usd_to_brl_rate: usdToBrl,
      limit_blocked: Boolean(limitReason),
      limit_reason: limitReason,
      economy: {
        avg_tokens_per_api_call: avgTokensPerCall,
        cached_tokens_month: cachedMonthTokens,
        local_zero_api_today: Number(localTodayRow?.c || 0),
        local_zero_api_month: localMonthCount,
        cache_hits_month: cacheMonthCount,
        estimated_savings_brl: estimatedSavingsBrl,
        recent_queries: recentQueries
      }
    };
  }

  /**
   * Retorna a configuração do Motor de IA para a interface administrativa.
   * NUNCA expõe encrypted_api_key ou OPENAI_API_KEY — apenas booleano e máscara segura (ex: sk-proj••••1234).
   */
  getEngineConfig(userId: number) {
    const row = this.db.prepare("SELECT * FROM ozzy_engine_config WHERE user_id = ?").get(userId) as any;
    const activeKey = this.resolveServerOpenAIKey(userId);
    let cachedModels: OpenAIModelInfo[] = [];
    if (row?.available_models_json) {
      try {
        const parsed = JSON.parse(row.available_models_json);
        if (Array.isArray(parsed)) cachedModels = parsed;
      } catch {}
    }

    const provider = row?.provider && row.provider !== 'gemini' ? row.provider : 'openai';
    const currentModel =
      row?.model && row.model !== 'gemini-2.5-flash' && row.model !== 'gemini-2.5-pro'
        ? row.model
        : cachedModels[0]?.id || 'gpt-4.1-mini';

    const safeRecentErrors = (
      this.db
        .prepare("SELECT id, event_type, provider, model, error_message, created_at FROM ozzy_telemetry WHERE user_id = ? AND success = 0 ORDER BY created_at DESC LIMIT 10")
        .all(userId) as any[]
    ).map(e => ({
      ...e,
      error_message: e.error_message ? sanitizeOpenAIError(e.error_message) : ''
    }));

    return {
      user_id: userId,
      provider,
      model: currentModel,
      daily_limit: Number(row?.daily_limit ?? 100),
      monthly_limit: Number(row?.monthly_limit ?? 3000),
      daily_budget_usd: Number(row?.daily_budget_usd ?? 0.25),
      monthly_budget_usd: Number(row?.monthly_budget_usd ?? 5.17),
      monthly_budget_brl: Number(row?.monthly_budget_brl ?? 30.0),
      usd_to_brl_rate: Number(row?.usd_to_brl_rate ?? 5.80),
      api_key_configured: Boolean(activeKey),
      key_hint: row?.key_hint || maskKeyHint(activeKey),
      last_connection_status: row?.last_connection_status || (activeKey ? 'CONFIGURADO' : 'NAO_CONFIGURADO'),
      last_connection_test_at: row?.last_connection_test_at || null,
      available_models: cachedModels,
      usage: this.getUsageSummary(userId),
      recent_errors: safeRecentErrors
    };
  }

  async updateEngineConfig(
    userId: number,
    payload: {
      provider?: string;
      model?: string;
      api_key?: string;
      clear_api_key?: boolean;
      daily_limit?: number;
      monthly_limit?: number;
      daily_budget_usd?: number;
      monthly_budget_usd?: number;
      monthly_budget_brl?: number;
      usd_to_brl_rate?: number;
    }
  ) {
    const existingRow = this.db.prepare("SELECT * FROM ozzy_engine_config WHERE user_id = ?").get(userId) as any;
    let encryptedKey: string | null = existingRow?.encrypted_api_key || null;
    let keyHint: string | null = existingRow?.key_hint || null;
    let availableModelsJson: string = existingRow?.available_models_json || '[]';
    let lastStatus: string = existingRow?.last_connection_status || 'NAO_CONFIGURADO';
    let lastTestAt: string | null = existingRow?.last_connection_test_at || null;
    let chosenModel: string = payload.model ?? existingRow?.model ?? '';

    if (payload.clear_api_key) {
      encryptedKey = null;
      keyHint = null;
      lastStatus = 'NAO_CONFIGURADO';
      persistEnvOpenAIKey(null);
    } else if (payload.api_key && payload.api_key.trim() && !payload.api_key.includes('••••')) {
      const cleanKey = payload.api_key.trim();
      encryptedKey = encryptApiKey(cleanKey);
      keyHint = maskKeyHint(cleanKey);
      persistEnvOpenAIKey(cleanKey);
      lastStatus = 'CHAVE_SALVA';

      // Tenta buscar automaticamente os modelos oficiais da conta OpenAI ao salvar nova chave
      try {
        const models = await listAccountOpenAIModels(cleanKey);
        if (models.length > 0) {
          availableModelsJson = JSON.stringify(models);
          if (!chosenModel || !models.some(m => m.id === chosenModel)) {
            chosenModel = models[0].id;
          }
          lastStatus = 'CONECTADO';
          lastTestAt = new Date().toISOString();
        }
      } catch {
        // Mantém chave salva; o usuário pode clicar em Testar Conexão para ver diagnóstico detalhado
      }
    }

    const usdToBrl = Math.max(1, Number(payload.usd_to_brl_rate ?? existingRow?.usd_to_brl_rate ?? 5.80));
    const monthlyBudgetBrl = Math.max(0, Number(payload.monthly_budget_brl ?? existingRow?.monthly_budget_brl ?? 150.0));
    const monthlyBudgetUsd =
      payload.monthly_budget_usd !== undefined
        ? Math.max(0, Number(payload.monthly_budget_usd))
        : Math.round((monthlyBudgetBrl / usdToBrl) * 100) / 100;

    this.db.prepare(`
      INSERT INTO ozzy_engine_config (
        user_id, provider, model, daily_limit, monthly_limit,
        daily_budget_usd, monthly_budget_usd, monthly_budget_brl, usd_to_brl_rate,
        encrypted_api_key, key_hint, last_connection_status, last_connection_test_at, available_models_json, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(user_id) DO UPDATE SET
        provider = excluded.provider,
        model = excluded.model,
        daily_limit = excluded.daily_limit,
        monthly_limit = excluded.monthly_limit,
        daily_budget_usd = excluded.daily_budget_usd,
        monthly_budget_usd = excluded.monthly_budget_usd,
        monthly_budget_brl = excluded.monthly_budget_brl,
        usd_to_brl_rate = excluded.usd_to_brl_rate,
        encrypted_api_key = excluded.encrypted_api_key,
        key_hint = excluded.key_hint,
        last_connection_status = excluded.last_connection_status,
        last_connection_test_at = excluded.last_connection_test_at,
        available_models_json = excluded.available_models_json,
        updated_at = CURRENT_TIMESTAMP
    `).run(
      userId,
      payload.provider || 'openai',
      chosenModel,
      Math.max(0, Number(payload.daily_limit ?? existingRow?.daily_limit ?? 300)),
      Math.max(0, Number(payload.monthly_limit ?? existingRow?.monthly_limit ?? 5000)),
      Math.max(0, Number(payload.daily_budget_usd ?? existingRow?.daily_budget_usd ?? 5.0)),
      monthlyBudgetUsd,
      monthlyBudgetBrl,
      usdToBrl,
      encryptedKey,
      keyHint,
      lastStatus,
      lastTestAt,
      availableModelsJson
    );

    return this.getEngineConfig(userId);
  }

  async refreshOpenAIModels(userId: number, tempApiKey?: string) {
    const keyToUse =
      tempApiKey && tempApiKey.trim() && !tempApiKey.includes('••••')
        ? tempApiKey.trim()
        : this.resolveServerOpenAIKey(userId);

    if (!keyToUse) {
      throw new Error('Informe ou salve sua chave oficial da OpenAI (OPENAI_API_KEY) para carregar os modelos da sua conta.');
    }

    const models = await listAccountOpenAIModels(keyToUse);
    const existing = this.db.prepare("SELECT model FROM ozzy_engine_config WHERE user_id = ?").get(userId) as any;
    const selectedModel =
      (existing?.model && models.some(m => m.id === existing.model) ? existing.model : models[0]?.id) || '';

    this.db.prepare(`
      INSERT INTO ozzy_engine_config (user_id, provider, model, available_models_json, updated_at)
      VALUES (?, 'openai', ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(user_id) DO UPDATE SET
        available_models_json = excluded.available_models_json,
        model = CASE WHEN ozzy_engine_config.model IS NULL OR ozzy_engine_config.model = '' OR ozzy_engine_config.model LIKE 'gemini%' THEN excluded.model ELSE ozzy_engine_config.model END,
        updated_at = CURRENT_TIMESTAMP
    `).run(userId, selectedModel, JSON.stringify(models));

    return {
      models,
      selected_model: selectedModel
    };
  }

  async testEngineConnection(userId: number, payload?: { api_key?: string; model?: string }) {
    const cfg = this.getEngineConfig(userId);
    const candidateKey =
      payload?.api_key && payload.api_key.trim() && !payload.api_key.includes('••••')
        ? payload.api_key.trim()
        : this.resolveServerOpenAIKey(userId);

    if (!candidateKey) {
      return {
        connected: false,
        provider: 'openai',
        model: cfg.model || '',
        models: cfg.available_models || [],
        message: 'Chave OPENAI_API_KEY ainda não configurada. Cole sua chave API oficial da OpenAI acima e clique em "Testar Conexão" ou "Salvar Configurações".'
      };
    }

    try {
      const check = await verifyOpenAIConnectionWithResponsesAPI(
        candidateKey,
        payload?.model || cfg.model || undefined
      );

      // Atualiza cache de modelos e status de conexão no banco (só persiste chave se já estava salva)
      const nowIso = new Date().toISOString();
      this.db.prepare(`
        INSERT INTO ozzy_engine_config (user_id, provider, model, available_models_json, last_connection_status, last_connection_test_at, updated_at)
        VALUES (?, 'openai', ?, ?, 'CONECTADO', ?, CURRENT_TIMESTAMP)
        ON CONFLICT(user_id) DO UPDATE SET
          available_models_json = excluded.available_models_json,
          model = excluded.model,
          last_connection_status = 'CONECTADO',
          last_connection_test_at = excluded.last_connection_test_at,
          updated_at = CURRENT_TIMESTAMP
      `).run(userId, check.selectedModel, JSON.stringify(check.models), nowIso);

      this.logTelemetry(
        userId,
        'connection_test_ok',
        'OpenAI Responses API',
        check.inputTokens + check.outputTokens,
        true,
        undefined,
        'admin',
        {
          provider: 'openai',
          model: check.selectedModel,
          inputTokens: check.inputTokens,
          outputTokens: check.outputTokens,
          usdToBrlRate: cfg.usd_to_brl_rate,
          isBillableApi: true
        }
      );

      return {
        connected: true,
        provider: 'openai',
        model: check.selectedModel,
        models: check.models,
         tested_at: nowIso,
        message: `Conexão OpenAI Responses API validada com sucesso! Modelo ativo: ${check.selectedModel} · ${check.models.length} modelo(s) compatíveis encontrados na sua conta.`
      };
    } catch (err: any) {
      const cleanErr = sanitizeOpenAIError(err);
      this.logTelemetry(userId, 'connection_test_error', null, 0, false, cleanErr, 'admin', {
        provider: 'openai',
        model: payload?.model || cfg.model,
        isBillableApi: false
      });
      try {
        this.db.prepare(`
          UPDATE ozzy_engine_config
          SET last_connection_status = 'ERRO', last_connection_test_at = CURRENT_TIMESTAMP
          WHERE user_id = ?
        `).run(userId);
      } catch {}
      return {
        connected: false,
        provider: 'openai',
        model: payload?.model || cfg.model || '',
        models: cfg.available_models || [],
        message: `Falha ao conectar na OpenAI: ${cleanErr}`
      };
    }
  }

  getCategories() {
    return OZZY_KNOWLEDGE_CATEGORIES;
  }
}
