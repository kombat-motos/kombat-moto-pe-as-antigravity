// server/modules/ozzy/ozzy.openai.ts
// Motor Oficial OpenAI (Responses API + Models API + Criptografia AES-256-GCM + Controle Financeiro)
import OpenAI from 'openai';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { OzzyAnalyticsEngine } from './ozzy.analytics.js';

export interface OpenAIModelInfo {
  id: string;
  label: string;
  created: number;
  owned_by: string;
  tier: 'rapido' | 'padrao' | 'raciocinio';
  input_usd_per_1m: number;
  output_usd_per_1m: number;
}

export interface OpenAIUsageStats {
  today: {
    calls: number;
    limit_calls: number;
    input_tokens: number;
    output_tokens: number;
    total_tokens: number;
    cost_usd: number;
    cost_brl: number;
    budget_usd: number;
    budget_brl: number;
  };
  month: {
    calls: number;
    limit_calls: number;
    input_tokens: number;
    output_tokens: number;
    total_tokens: number;
    cost_usd: number;
    cost_brl: number;
    budget_usd: number;
    budget_brl: number;
  };
  daily_history: Array<{
    date: string;
    label: string;
    calls: number;
    tokens: number;
    cost_usd: number;
    cost_brl: number;
  }>;
  usd_to_brl_rate: number;
  limit_blocked: boolean;
  limit_reason: string | null;
}

function getSecretSalt(): Buffer {
  const baseSecret =
    process.env.JWT_SECRET ||
    process.env.SESSION_SECRET ||
    'kombat-moto-pecas-openai-vault-key-v1';
  return createHash('sha256').update(baseSecret).digest();
}

export function encryptApiKey(plainKey: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', getSecretSalt(), iv);
  const enc = Buffer.concat([cipher.update(plainKey, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

export function decryptApiKey(payload?: string | null): string | null {
  if (!payload || !payload.includes(':')) return null;
  try {
    const [ivHex, tagHex, dataHex] = payload.split(':');
    if (!ivHex || !tagHex || !dataHex) return null;
    const decipher = createDecipheriv(
      'aes-256-gcm',
      getSecretSalt(),
      Buffer.from(ivHex, 'hex')
    );
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const dec = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final()
    ]);
    return dec.toString('utf8');
  } catch {
    return null;
  }
}

export function maskKeyHint(key?: string | null): string | null {
  if (!key || key.length < 8) return null;
  const clean = key.trim();
  return `${clean.slice(0, 7)}••••••••${clean.slice(-4)}`;
}

/**
 * Atualiza de forma segura a variável OPENAI_API_KEY em memória (process.env.OPENAI_API_KEY)
 * e, quando existir .env local gravável, persiste sem jamais expor a chave em logs ou frontend.
 */
export function persistEnvOpenAIKey(apiKey: string | null) {
  if (apiKey && apiKey.trim()) {
    process.env.OPENAI_API_KEY = apiKey.trim();
  } else {
    delete process.env.OPENAI_API_KEY;
  }

  try {
    const envPath = path.resolve(process.cwd(), '.env');
    if (fs.existsSync(envPath)) {
      const content = fs.readFileSync(envPath, 'utf8');
      const lines = content.split(/\r?\n/).filter(l => !l.trim().startsWith('OPENAI_API_KEY='));
      if (apiKey && apiKey.trim()) {
        lines.push(`OPENAI_API_KEY=${apiKey.trim()}`);
      }
      fs.writeFileSync(envPath, lines.join('\n').trim() + '\n', 'utf8');
    }
  } catch {
    // Em containers somente-leitura (ex: Railway), a persistência criptografada no SQLite já garante funcionamento pleno.
  }
}

/**
 * Tabela oficial aproximada de preços OpenAI (USD por 1 milhão de tokens) por família de modelo,
 * para cálculo transparente de estimativa em dólares e reais.
 */
export function getModelPricingUSDPer1M(modelId: string): {
  input: number;
  output: number;
  tier: 'rapido' | 'padrao' | 'raciocinio';
} {
  const m = String(modelId || '').toLowerCase();
  if (m.includes('nano')) return { input: 0.10, output: 0.40, tier: 'rapido' };
  if (m.includes('gpt-4.1-mini') || m.includes('gpt-5-mini') || m.includes('o4-mini') || m.includes('o3-mini')) {
    return { input: 0.40, output: 1.60, tier: 'rapido' };
  }
  if (m.includes('gpt-4o-mini')) return { input: 0.15, output: 0.60, tier: 'rapido' };
  if (m.includes('o1') || m.includes('o3') || m.includes('pro')) {
    return { input: 2.00, output: 8.00, tier: 'raciocinio' };
  }
  if (m.includes('gpt-5')) return { input: 1.25, output: 10.00, tier: 'padrao' };
  if (m.includes('gpt-4.1')) return { input: 2.00, output: 8.00, tier: 'padrao' };
  if (m.includes('gpt-4o')) return { input: 2.50, output: 10.00, tier: 'padrao' };
  return { input: 0.50, output: 2.00, tier: 'padrao' };
}

export function estimateCallCost(
  modelId: string,
  inputTokens: number,
  outputTokens: number,
  usdToBrlRate = 5.80,
  cachedTokens = 0
): { costUsd: number; costBrl: number } {
  const pricing = getModelPricingUSDPer1M(modelId);
  const safeCached = Math.min(Math.max(0, cachedTokens), Math.max(0, inputTokens));
  const billableInput = Math.max(0, inputTokens - safeCached);
  // OpenAI Prompt Cache aplica 75% de desconto nos tokens em cache (25% do valor de entrada)
  const costUsd =
    (billableInput / 1_000_000) * pricing.input +
    (safeCached / 1_000_000) * (pricing.input * 0.25) +
    (Math.max(0, outputTokens) / 1_000_000) * pricing.output;
  const roundedUsd = Math.round(costUsd * 1_000_000) / 1_000_000;
  const roundedBrl = Math.round(costUsd * (usdToBrlRate > 0 ? usdToBrlRate : 5.80) * 10_000) / 10_000;
  return { costUsd: roundedUsd, costBrl: roundedBrl };
}

/**
 * Filtra estritamente modelos compatíveis com geração de texto + Function Calling na Responses API,
 * descartando modelos de áudio, TTS, Whisper, DALL-E/imagem, embeddings, moderação e realtime.
 */
export function filterCompatibleResponsesModels(rawModels: Array<{ id: string; created?: number; owned_by?: string }>): OpenAIModelInfo[] {
  const excludedSubstrings = [
    'whisper',
    'tts',
    'dall-e',
    'gpt-image',
    'image',
    'embedding',
    'moderation',
    'omni-moderation',
    'realtime',
    'audio',
    'transcribe',
    'search-preview',
    'computer-use',
    'codex-mini',
    'davinci',
    'babbage',
    'instruct',
    'vision-preview'
  ];

  const compatible = rawModels.filter(m => {
    const id = String(m.id || '').toLowerCase();
    if (!id) return false;
    if (excludedSubstrings.some(ex => id.includes(ex))) return false;
    // Aceita famílias oficiais de chat/reasoning suportadas na Responses API
    return (
      id.startsWith('gpt-5') ||
      id.startsWith('gpt-4.1') ||
      id.startsWith('gpt-4o') ||
      id.startsWith('o4') ||
      id.startsWith('o3') ||
      id.startsWith('o1')
    );
  });

  // Ordena priorizando os modelos mais modernos e econômicos da conta
  const rankModel = (id: string): number => {
    const m = id.toLowerCase();
    if (m === 'gpt-4.1-mini') return 1000;
    if (m === 'gpt-5-mini') return 995;
    if (m === 'gpt-4o-mini') return 990;
    if (m === 'gpt-4.1') return 980;
    if (m === 'gpt-5') return 975;
    if (m === 'gpt-4o') return 970;
    if (m === 'gpt-4.1-nano' || m === 'gpt-5-nano') return 960;
    if (m.startsWith('o4-mini')) return 950;
    if (m.startsWith('o3-mini')) return 940;
    // Versões sem sufixo de data vêm antes dos snapshots datados
    if (!/\d{4}-\d{2}-\d{2}/.test(m)) return 800;
    return 500;
  };

  return compatible
    .map(m => {
      const pricing = getModelPricingUSDPer1M(m.id);
      const tierLabel =
        pricing.tier === 'rapido'
          ? 'Rápido & Econômico'
          : pricing.tier === 'raciocinio'
          ? 'Raciocínio Avançado'
          : 'Alta Precisão';
      return {
        id: m.id,
        label: `${m.id} (${tierLabel} · US$ ${pricing.input.toFixed(2)}/1M ent.)`,
        created: Number(m.created || 0),
        owned_by: m.owned_by || 'openai',
        tier: pricing.tier,
        input_usd_per_1m: pricing.input,
        output_usd_per_1m: pricing.output
      };
    })
    .sort((a, b) => rankModel(b.id) - rankModel(a.id) || b.created - a.created);
}

/**
 * Sanitiza mensagens de erro antes de gravar em log ou enviar ao frontend (nunca vaza sk-...).
 */
export function sanitizeOpenAIError(err: any): string {
  const raw = String(err?.message || err || 'Erro desconhecido na comunicação com a OpenAI');
  return raw.replace(/sk-[A-Za-z0-9_-]{6,}/g, 'sk-***PROTEGIDA***');
}

export interface ToolExecutionArtifact {
  moduleLabel: string;
  structuredData?: any;
  actionProposal?: {
    actionType: string;
    title: string;
    preview: any;
  };
}

/**
 * Declarações de ferramentas (Function Calling da Responses API) para o Ozzy Virtual Empresarial.
 * Restritas conforme o perfil do colaborador e estritamente somente-leitura no banco de dados.
 */
export function buildOzzyOpenAITools(opts: {
  mode: 'ADMIN' | 'VIRTUAL';
  canSeeFinancials: boolean;
  canSeeCosts: boolean;
  domains?: string[];
}): any[] {
  if (opts.mode === 'VIRTUAL') {
    return [
      {
        type: 'function',
        name: 'consultar_catalogo_publico',
        description: 'Busca peças disponíveis no catálogo público da loja (nome, aplicação, preço de venda e disponibilidade). Nunca retorna custos internos.',
        parameters: {
          type: 'object',
          properties: {
            termo: { type: 'string', description: 'Nome da peça, código ou modelo da motocicleta (ex: pastilha titan 160, kit relação bros)' }
          },
          required: ['termo'],
          additionalProperties: false
        },
        strict: true
      }
    ];
  }

  const tools: any[] = [
    {
      type: 'function',
      name: 'consultar_estoque_pecas',
      description: 'Consulta o estoque real de peças cadastradas no sistema por nome, SKU, marca, categoria ou aplicação de moto.',
      parameters: {
        type: 'object',
        properties: {
          busca: { type: 'string', description: 'Termo de pesquisa da peça, marca ou moto (vazio lista geral)' },
          apenas_estoque_baixo: { type: 'boolean', description: 'Se verdadeiro, retorna apenas itens zerados ou abaixo do estoque mínimo' },
          limite: { type: 'number', description: 'Quantidade máxima de itens (ex: 20)' }
        },
        required: ['busca', 'apenas_estoque_baixo', 'limite'],
        additionalProperties: false
      },
      strict: true
    },
    {
      type: 'function',
      name: 'consultar_produtos_mais_vendidos',
      description: 'Retorna o ranking dos produtos e peças mais vendidos na loja com quantidade vendida, receita e estoque atual.',
      parameters: {
        type: 'object',
        properties: {
          dias: { type: 'number', description: 'Período em dias para análise (ex: 30, 60 ou 90)' },
          limite: { type: 'number', description: 'Quantidade de produtos no ranking (ex: 10 ou 15)' }
        },
        required: ['dias', 'limite'],
        additionalProperties: false
      },
      strict: true
    },
    {
      type: 'function',
      name: 'consultar_reposicao_e_sugestao_compras',
      description: 'Consulta produtos que precisam de reposição (zerados ou abaixo do mínimo) e gera sugestão inteligente de compras com fornecedor e custo estimado.',
      parameters: {
        type: 'object',
        properties: {
          limite: { type: 'number', description: 'Quantidade máxima de itens sugeridos para compra (ex: 25)' }
        },
        required: ['limite'],
        additionalProperties: false
      },
      strict: true
    },
    {
      type: 'function',
      name: 'consultar_ordens_de_servico_e_patio',
      description: 'Consulta ordens de serviço (OS) em aberto, prontas para entrega e motocicletas paradas no pátio da oficina.',
      parameters: {
        type: 'object',
        properties: {
          dias_minimos_patio: { type: 'number', description: 'Filtrar motos paradas há pelo menos X dias (0 para todas)' }
        },
        required: ['dias_minimos_patio'],
        additionalProperties: false
      },
      strict: true
    },
    {
      type: 'function',
      name: 'consultar_historico_vendas',
      description: 'Consulta o histórico detalhado de vendas no balcão (PDV) e ordens de serviço filtrando por cliente, placa/moto ou período.',
      parameters: {
        type: 'object',
        properties: {
          busca: { type: 'string', description: 'Nome do cliente, placa, moto ou número da venda/OS (vazio para todas)' },
          data_inicio: { type: 'string', description: 'Data inicial YYYY-MM-DD (ou vazio)' },
          data_fim: { type: 'string', description: 'Data final YYYY-MM-DD (ou vazio)' },
          somente_os: { type: 'boolean', description: 'Se verdadeiro, traz apenas Ordens de Serviço da oficina' },
          limite: { type: 'number', description: 'Quantidade máxima de registros (ex: 20)' }
        },
        required: ['busca', 'data_inicio', 'data_fim', 'somente_os', 'limite'],
        additionalProperties: false
      },
      strict: true
    }
  ];

  if (opts.canSeeFinancials) {
    tools.push(
      {
        type: 'function',
        name: 'consultar_faturamento_diario_e_mensal',
        description: 'Consulta faturamento diário, mensal, comparativo com o mês anterior, evolução diária para gráfico e divisão por forma de pagamento.',
        parameters: {
          type: 'object',
          properties: {
            periodo: {
              type: 'string',
              enum: ['hoje', 'ontem', 'mes_atual', 'comparativo_mensal', 'ultimos_14_dias', 'ultimos_6_meses'],
              description: 'Recorte temporal do faturamento desejado'
            }
          },
          required: ['periodo'],
          additionalProperties: false
        },
        strict: true
      },
      {
        type: 'function',
        name: 'consultar_contas_pagar_e_receber',
        description: 'Consulta contas a pagar (fornecedores, boletos vencidos e a vencer) e resumo de contas a receber de clientes.',
        parameters: {
          type: 'object',
          properties: {
            foco: {
              type: 'string',
              enum: ['pagar', 'receber', 'ambos'],
              description: 'Se deve focar em contas a pagar, contas a receber ou ambos'
            }
          },
          required: ['foco'],
          additionalProperties: false
        },
        strict: true
      },
      {
        type: 'function',
        name: 'consultar_clientes_inadimplentes',
        description: 'Lista clientes inadimplentes com parcelas ou vendas vencidas em aberto, valores devidos e data do vencimento mais antigo.',
        parameters: {
          type: 'object',
          properties: {
            preparar_previa_cobranca: {
              type: 'boolean',
              description: 'Se verdadeiro, prepara uma prévia de mensagem de cobrança para aprovação humana (sem enviar automaticamente)'
            }
          },
          required: ['preparar_previa_cobranca'],
          additionalProperties: false
        },
        strict: true
      },
      {
        type: 'function',
        name: 'gerar_relatorio_financeiro_executivo',
        description: 'Gera um relatório financeiro executivo consolidado da empresa com faturamento, recebido efetivo, contas a pagar/receber, repasses de mecânicos e gráfico dos últimos 6 meses.',
        parameters: {
          type: 'object',
          properties: {
            incluir_grafico_mensal: { type: 'boolean', description: 'Se verdadeiro, inclui gráfico comparativo dos últimos 6 meses' }
          },
          required: ['incluir_grafico_mensal'],
          additionalProperties: false
        },
        strict: true
      }
    );
  }

  // Filtragem seletiva por domínio: envia à OpenAI apenas as ferramentas relevantes à pergunta
  if (opts.domains && opts.domains.length > 0 && !opts.domains.includes('geral')) {
    const allowed = new Set<string>();
    for (const d of opts.domains) {
      if (d === 'estoque' || d === 'fornecedores') {
        allowed.add('consultar_estoque_pecas');
        allowed.add('consultar_produtos_mais_vendidos');
        allowed.add('consultar_reposicao_e_sugestao_compras');
      }
      if (d === 'vendas') {
        allowed.add('consultar_historico_vendas');
        allowed.add('consultar_faturamento_diario_e_mensal');
        allowed.add('consultar_produtos_mais_vendidos');
      }
      if (d === 'financeiro') {
        allowed.add('consultar_faturamento_diario_e_mensal');
        allowed.add('consultar_contas_pagar_e_receber');
        allowed.add('consultar_clientes_inadimplentes');
        allowed.add('gerar_relatorio_financeiro_executivo');
      }
      if (d === 'clientes') {
        allowed.add('consultar_clientes_inadimplentes');
        allowed.add('consultar_historico_vendas');
      }
      if (d === 'os' || d === 'oficina' || d === 'agendamentos') {
        allowed.add('consultar_ordens_de_servico_e_patio');
        allowed.add('consultar_historico_vendas');
      }
    }
    const filtered = tools.filter(t => allowed.has(t.name));
    if (filtered.length > 0) return filtered;
  }

  return tools;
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

/**
 * Executa de forma 100% determinística e somente-leitura uma ferramenta chamada pela Responses API,
 * retornando tanto o JSON factual para a OpenAI quanto tabelas/gráficos ricos para o painel da Ozzy.
 */
export function executeOzzyOpenAITool(params: {
  analytics: OzzyAnalyticsEngine;
  userId: number;
  toolName: string;
  args: any;
  canSeeFinancials: boolean;
  canSeeCosts: boolean;
  dryRun?: boolean;
}): { output: any; artifact: ToolExecutionArtifact } {
  const { analytics, userId, toolName, args, canSeeFinancials, canSeeCosts } = params;
  const today = getTodayYMD();

  switch (toolName) {
    case 'consultar_catalogo_publico': {
      const items = analytics.getSafeVirtualCatalogSearch(userId, String(args?.termo || ''));
      return {
        output: { total_encontrado: items.length, pecas: items },
        artifact: {
          moduleLabel: 'Catálogo Público (Somente Leitura)',
          structuredData: items.length > 0
            ? {
                type: 'table',
                title: 'Peças encontradas no catálogo',
                columns: ['Peça', 'Aplicação', 'Preço', 'Disponibilidade'],
                rows: items.map(p => [
                  p.name,
                  p.application || 'Confirmar modelo/ano',
                  fmtBRL(p.sale_price),
                  p.available ? 'Disponível' : 'Sob consulta'
                ])
              }
            : undefined
        }
      };
    }

    case 'consultar_estoque_pecas': {
      const items = analytics.searchInventoryProducts(userId, {
        query: String(args?.busca || ''),
        onlyLowStock: Boolean(args?.apenas_estoque_baixo),
        includeCost: canSeeCosts,
        limit: Number(args?.limite) || 25
      });
      const columns = canSeeCosts
        ? ['Peça', 'SKU', 'Marca', 'Estoque', 'Mínimo', 'Preço Venda', 'Custo']
        : ['Peça', 'SKU', 'Marca', 'Estoque', 'Mínimo', 'Preço Venda'];
      const rows = items.map((p: any) =>
        canSeeCosts
          ? [p.description, p.sku, p.brand || '-', String(p.stock), String(p.min_stock), fmtBRL(p.sale_price), fmtBRL(p.purchase_price || 0)]
          : [p.description, p.sku, p.brand || '-', String(p.stock), String(p.min_stock), fmtBRL(p.sale_price)]
      );
      return {
        output: { total_retornado: items.length, produtos: items },
        artifact: {
          moduleLabel: 'Estoque de Peças',
          structuredData: items.length > 0
            ? {
                type: 'table',
                title: args?.busca ? `Estoque de Peças — "${args.busca}"` : 'Consulta de Estoque de Peças',
                columns,
                rows
              }
            : undefined
        }
      };
    }

    case 'consultar_produtos_mais_vendidos': {
      const days = Math.max(1, Number(args?.dias) || 60);
      const limit = Math.min(25, Math.max(1, Number(args?.limite) || 10));
      const top = analytics.getTopSellingProducts(userId, days, limit);
      return {
        output: { periodo_dias: days, produtos_mais_vendidos: top },
        artifact: {
          moduleLabel: 'Produtos Mais Vendidos',
          structuredData: top.length > 0
            ? {
                type: 'composite',
                chart: {
                  title: `Top Produtos Mais Vendidos (${days} dias)`,
                  kind: 'bar',
                  unit: 'un',
                  series: top.slice(0, 8).map(t => ({
                    label: t.description.slice(0, 24),
                    value: t.qty_sold,
                    secondaryLabel: fmtBRL(t.revenue)
                  }))
                },
                table: {
                  title: `Ranking de Produtos Mais Vendidos (Últimos ${days} dias)`,
                  columns: ['Produto', 'SKU', 'Qtd Vendida', 'Receita Gerada', 'Estoque Atual'],
                  rows: top.map(t => [
                    t.description,
                    t.sku,
                    `${t.qty_sold} un`,
                    fmtBRL(t.revenue),
                    `${t.current_stock} un`
                  ])
                }
              }
            : undefined
        }
      };
    }

    case 'consultar_reposicao_e_sugestao_compras': {
      const stock = analytics.getStockIntelligence(userId);
      const limit = Math.min(50, Math.max(1, Number(args?.limite) || 25));
      const list = stock.shopping_list.slice(0, limit).map(p =>
        canSeeCosts
          ? p
          : {
              id: p.id,
              description: p.description,
              sku: p.sku,
              stock: p.stock,
              min_stock: p.min_stock,
              sold_60d: p.sold_60d,
              suggested_buy_qty: p.suggested_buy_qty,
              supplier: p.supplier
            }
      );
      return {
        output: {
          resumo: {
            total_produtos: stock.total_products,
            zerados: stock.out_of_stock_count,
            abaixo_do_minimo: stock.low_stock_count,
            custo_estimado_reposicao_brl: canSeeCosts ? stock.shopping_list_estimated_total : undefined
          },
          sugestoes_compra: list
        },
        artifact: {
          moduleLabel: 'Reposição & Sugestão de Compras',
          structuredData: list.length > 0
            ? {
                type: 'table',
                title: 'Sugestão de Compras e Reposição de Estoque',
                columns: canSeeCosts
                  ? ['Produto', 'Código', 'Estoque', 'Mínimo', 'Vendas 60d', 'Sugestão Compra', 'Fornecedor', 'Custo Est.']
                  : ['Produto', 'Código', 'Estoque', 'Mínimo', 'Vendas 60d', 'Sugestão Compra', 'Fornecedor'],
                rows: stock.shopping_list.slice(0, limit).map(p =>
                  canSeeCosts
                    ? [
                        p.description,
                        p.sku,
                        String(p.stock),
                        String(p.min_stock),
                        String(p.sold_60d),
                        `${p.suggested_buy_qty} un`,
                        p.supplier,
                        p.estimated_cost !== null ? fmtBRL(p.estimated_cost) : 'Sem custo'
                      ]
                    : [
                        p.description,
                        p.sku,
                        String(p.stock),
                        String(p.min_stock),
                        String(p.sold_60d),
                        `${p.suggested_buy_qty} un`,
                        p.supplier
                      ]
                )
              }
            : undefined
        }
      };
    }

    case 'consultar_ordens_de_servico_e_patio': {
      const minDays = Math.max(0, Number(args?.dias_minimos_patio) || 0);
      const wk = analytics.getWorkshopIntelligence(userId, minDays);
      return {
        output: wk,
        artifact: {
          moduleLabel: 'Ordens de Serviço & Pátio',
          structuredData:
            wk.open_os.length > 0
              ? {
                  type: 'table',
                  title: 'Ordens de Serviço em Aberto / Oficina',
                  columns: ['OS #', 'Cliente', 'Moto', 'Mecânico', 'Status', 'Total'],
                  rows: wk.open_os.map((o: any) => [
                    String(o.id),
                    o.customer_name || 'Cliente',
                    o.moto_details || '-',
                    o.mechanic_name || '-',
                    o.status || 'Aberto',
                    fmtBRL(o.total)
                  ])
                }
              : wk.stuck_bikes.length > 0
              ? {
                  type: 'table',
                  title: 'Motocicletas no Pátio da Oficina',
                  columns: ['Cliente', 'Placa', 'Modelo', 'Dias no Pátio', 'Situação'],
                  rows: wk.stuck_bikes.map((b: any) => [
                    b.customer_name,
                    b.plate,
                    b.model,
                    `${b.days_in_patio} dia(s)`,
                    b.status
                  ])
                }
              : undefined
        }
      };
    }

    case 'consultar_historico_vendas': {
      const rows = analytics.getSalesHistory(userId, {
        search: args?.busca || undefined,
        startDate: args?.data_inicio || undefined,
        endDate: args?.data_fim || undefined,
        onlyOS: Boolean(args?.somente_os),
        limit: Number(args?.limite) || 20
      });
      const safeRows = canSeeFinancials
        ? rows
        : rows.map(r => ({ ...r, labor_value: undefined }));
      return {
        output: { total_registros: safeRows.length, vendas: safeRows },
        artifact: {
          moduleLabel: 'Histórico de Vendas & OS',
          structuredData: rows.length > 0
            ? {
                type: 'table',
                title: 'Histórico de Vendas e Ordens de Serviço',
                columns: ['ID', 'Data', 'Cliente', 'Tipo', 'Pagamento', 'Status', 'Valor'],
                rows: rows.map(r => [
                  String(r.id),
                  r.date,
                  r.customer_name,
                  r.type,
                  r.payment_method,
                  r.payment_status,
                  fmtBRL(r.total)
                ])
              }
            : undefined
        }
      };
    }

    case 'consultar_faturamento_diario_e_mensal': {
      if (!canSeeFinancials) {
        return {
          output: { erro: 'Usuário sem permissão financeira para consultar faturamento.' },
          artifact: { moduleLabel: 'Permissão Restrita' }
        };
      }
      const p = String(args?.periodo || 'mes_atual');
      if (p === 'hoje' || p === 'ontem') {
        const target = p === 'hoje' ? today : addDaysYMD(today, -1);
        const s = analytics.getSalesSummary(userId, target, target);
        return {
          output: s,
          artifact: {
            moduleLabel: 'Faturamento Diário',
            structuredData: s.by_payment_method.length > 0
              ? {
                  type: 'composite',
                  chart: {
                    title: `Faturamento (${target}) por Forma de Pagamento`,
                    kind: 'bar',
                    unit: 'BRL',
                    series: s.by_payment_method.map(pm => ({
                      label: pm.method,
                      value: pm.total,
                      secondaryLabel: `${pm.count} venda(s)`
                    }))
                  },
                  table: {
                    title: `Detalhamento por Pagamento (${target})`,
                    columns: ['Forma de Pagamento', 'Quantidade', 'Valor Total'],
                    rows: s.by_payment_method.map(pm => [pm.method, String(pm.count), fmtBRL(pm.total)])
                  }
                }
              : undefined
          }
        };
      }

      if (p === 'ultimos_14_dias') {
        const daily = analytics.getDailySalesSeries(userId, 14);
        return {
          output: daily,
          artifact: {
            moduleLabel: 'Faturamento Diário (14 dias)',
            structuredData: {
              type: 'composite',
              chart: {
                title: 'Evolução do Faturamento Diário (Últimos 14 dias)',
                kind: 'bar',
                unit: 'BRL',
                series: daily.series.map(d => ({
                  label: d.label,
                  value: d.gross_revenue,
                  secondaryLabel: `${d.sales_count} reg.`
                }))
              },
              table: {
                title: 'Faturamento Diário Detalhado (14 dias)',
                columns: ['Data', 'Vendas/OS', 'Faturamento Bruto', 'Recebido'],
                rows: daily.series.filter(d => d.sales_count > 0 || d.gross_revenue > 0).map(d => [
                  d.date,
                  String(d.sales_count),
                  fmtBRL(d.gross_revenue),
                  fmtBRL(d.received_amount)
                ])
              }
            }
          }
        };
      }

      if (p === 'ultimos_6_meses' || p === 'comparativo_mensal') {
        const cmp = analytics.compareCurrentVsPreviousMonth(userId);
        const months = analytics.getMonthlyRevenueSeries(userId, 6);
        return {
          output: { comparativo: cmp, ultimos_6_meses: months },
          artifact: {
            moduleLabel: 'Faturamento Mensal',
            structuredData: {
              type: 'composite',
              chart: {
                title: 'Evolução de Faturamento Mensal (Últimos 6 Meses)',
                kind: 'bar',
                unit: 'BRL',
                series: months.map(m => ({
                  label: m.month,
                  value: m.gross_revenue,
                  secondaryLabel: `${m.sales_count} reg.`
                }))
              },
              table: {
                title: 'Histórico Mensal de Faturamento',
                columns: ['Mês', 'Vendas/OS', 'Faturamento Bruto', 'Recebido Efetivo'],
                rows: months.map(m => [m.month, String(m.sales_count), fmtBRL(m.gross_revenue), fmtBRL(m.received_amount)])
              }
            }
          }
        };
      }

      const monthStart = `${today.slice(0, 7)}-01`;
      const s = analytics.getSalesSummary(userId, monthStart, today);
      return {
        output: s,
        artifact: {
          moduleLabel: 'Faturamento Mensal',
          structuredData: s.by_payment_method.length > 0
            ? {
                type: 'composite',
                chart: {
                  title: `Faturamento do Mês por Forma de Pagamento`,
                  kind: 'bar',
                  unit: 'BRL',
                  series: s.by_payment_method.map(pm => ({
                    label: pm.method,
                    value: pm.total,
                    secondaryLabel: `${pm.count} reg.`
                  }))
                },
                table: {
                  title: `Vendas do Mês (${monthStart} a ${today})`,
                  columns: ['Forma de Pagamento', 'Quantidade', 'Total'],
                  rows: s.by_payment_method.map(pm => [pm.method, String(pm.count), fmtBRL(pm.total)])
                }
              }
            : undefined
        }
      };
    }

    case 'consultar_contas_pagar_e_receber': {
      if (!canSeeFinancials) {
        return {
          output: { erro: 'Usuário sem permissão financeira.' },
          artifact: { moduleLabel: 'Permissão Restrita' }
        };
      }
      const fin = analytics.getFinancialIntelligence(userId);
      const foco = String(args?.foco || 'ambos');
      const structuredData =
        foco === 'pagar'
          ? {
              type: 'table',
              title: 'Próximas Contas a Pagar em Aberto',
              columns: ['Fornecedor', 'Vencimento', 'Valor', 'Status'],
              rows: fin.accounts_payable.next_due.map((p: any) => [
                p.fornecedor,
                String(p.due_date || '').slice(0, 10),
                fmtBRL(p.valor),
                p.status || 'Aberto'
              ])
            }
          : foco === 'receber'
          ? {
              type: 'table',
              title: 'Contas a Receber por Cliente',
              columns: ['Cliente', 'Pendências', 'Total em Aberto', 'Desde'],
              rows: fin.accounts_receivable.debtors.map(d => [
                d.customer_name,
                String(d.count),
                fmtBRL(d.total_due),
                d.oldest_date || '-'
              ])
            }
          : {
              type: 'composite',
              chart: {
                title: 'Balanço de Compromissos em Aberto',
                kind: 'bar',
                unit: 'BRL',
                series: [
                  { label: 'A Receber', value: fin.accounts_receivable.total_open, secondaryLabel: `${fin.accounts_receivable.open_count} tít.` },
                  { label: 'A Pagar', value: fin.accounts_payable.total_open, secondaryLabel: `${fin.accounts_payable.open_count} contas` },
                  { label: 'Vencido a Pagar', value: fin.accounts_payable.total_overdue, secondaryLabel: `${fin.accounts_payable.overdue_count} venc.` }
                ]
              },
              table: {
                title: 'Contas a Pagar Próximas / Vencidas',
                columns: ['Fornecedor', 'Vencimento', 'Valor', 'Status'],
                rows: fin.accounts_payable.next_due.map((p: any) => [
                  p.fornecedor,
                  String(p.due_date || '').slice(0, 10),
                  fmtBRL(p.valor),
                  p.status || 'Aberto'
                ])
              }
            };

      return {
        output: {
          contas_a_pagar: fin.accounts_payable,
          contas_a_receber: fin.accounts_receivable
        },
        artifact: {
          moduleLabel: 'Contas a Pagar & Receber',
          structuredData
        }
      };
    }

    case 'consultar_clientes_inadimplentes': {
      if (!canSeeFinancials) {
        return {
          output: { erro: 'Usuário sem permissão financeira para consultar inadimplência.' },
          artifact: { moduleLabel: 'Permissão Restrita' }
        };
      }
      const overdue = analytics.getOverdueCustomersDetailed(userId);
      let actionProposal: ToolExecutionArtifact['actionProposal'] = undefined;
      if (args?.preparar_previa_cobranca && overdue.customers.length > 0 && !params.dryRun) {
        const top = overdue.customers[0];
        actionProposal = {
          actionType: 'MENSAGEM_COBRANCA',
          title: `Preparar mensagem de cobrança para ${top.customer_name}`,
          preview: {
            customer_name: top.customer_name,
            whatsapp: top.whatsapp,
            amount: top.total_overdue,
            message_preview: `Olá ${top.customer_name}, tudo bem? Aqui é da Kombat Moto Peças. Identificamos em nosso sistema título(s) vencido(s) no valor total de ${fmtBRL(top.total_overdue)} (desde ${top.oldest_due_date}). Podemos combinar a regularização via Pix?`
          }
        };
      }
      return {
        output: overdue,
        artifact: {
          moduleLabel: 'Clientes Inadimplentes & Cobrança',
          structuredData: overdue.customers.length > 0
            ? {
                type: 'table',
                title: 'Clientes Inadimplentes (Títulos Vencidos em Aberto)',
                columns: ['Cliente', 'WhatsApp', 'Títulos Vencidos', 'Total Vencido', 'Vencimento Mais Antigo'],
                rows: overdue.customers.map(c => [
                  c.customer_name,
                  c.whatsapp || '-',
                  String(c.overdue_count),
                  fmtBRL(c.total_overdue),
                  c.oldest_due_date || '-'
                ])
              }
            : undefined,
          actionProposal
        }
      };
    }

    case 'gerar_relatorio_financeiro_executivo': {
      if (!canSeeFinancials) {
        return {
          output: { erro: 'Usuário sem permissão para relatórios financeiros.' },
          artifact: { moduleLabel: 'Permissão Restrita' }
        };
      }
      const fin = analytics.getFinancialIntelligence(userId);
      const overdue = analytics.getOverdueCustomersDetailed(userId);
      const months = analytics.getMonthlyRevenueSeries(userId, 6);
      return {
        output: {
          periodo_atual: fin.period,
          faturamento_mes: fin.sales,
          contas_a_pagar: fin.accounts_payable,
          contas_a_receber: fin.accounts_receivable,
          inadimplencia: {
            clientes_inadimplentes: overdue.overdue_customers_count,
            valor_total_vencido: overdue.total_overdue_amount
          },
          repasses_mecanicos: {
            pendente_total: fin.total_pending_mechanic_payouts,
            por_mecanico: fin.mechanic_payouts
          },
          historico_6_meses: months
        },
        artifact: {
          moduleLabel: 'Relatório Financeiro Executivo',
          structuredData: {
            type: 'composite',
            chart: {
              title: 'Visão Financeira Executiva (Mês Atual vs Obrigações)',
              kind: 'bar',
              unit: 'BRL',
              series: [
                { label: 'Faturamento Bruto', value: fin.sales.gross_revenue },
                { label: 'Recebido Efetivo', value: fin.sales.received_amount },
                { label: 'Contas a Receber', value: fin.accounts_receivable.total_open },
                { label: 'Inadimplência', value: overdue.total_overdue_amount },
                { label: 'Contas a Pagar', value: fin.accounts_payable.total_open }
              ]
            },
            table: {
              title: 'Indicadores Financeiros Consolidados',
              columns: ['Indicador', 'Valor (R$)', 'Observação'],
              rows: [
                ['Faturamento Bruto do Mês', fmtBRL(fin.sales.gross_revenue), `${fin.sales.sales_count} vendas/OS`],
                ['Recebido Efetivamente no Caixa', fmtBRL(fin.sales.received_amount), 'Pagamentos liquidados'],
                ['Total a Receber em Aberto', fmtBRL(fin.accounts_receivable.total_open), `${fin.accounts_receivable.open_count} registro(s)`],
                ['Inadimplência Vencida', fmtBRL(overdue.total_overdue_amount), `${overdue.overdue_customers_count} cliente(s) vencido(s)`],
                ['Contas a Pagar em Aberto', fmtBRL(fin.accounts_payable.total_open), `${fin.accounts_payable.overdue_count} vencida(s)`],
                ['Repasses Pendentes aos Mecânicos', fmtBRL(fin.total_pending_mechanic_payouts), 'Comissões a liquidar']
              ]
            }
          }
        }
      };
    }

    default:
      return {
        output: { erro: `Ferramenta desconhecida: ${toolName}` },
        artifact: { moduleLabel: 'Consulta Geral' }
      };
  }
}

/**
 * Compacta o retorno JSON de uma ferramenta antes de enviar à OpenAI (evita arrays gigantes e economiza 60-80% de tokens).
 * A interface continua recebendo os dados completos em `artifact.structuredData`.
 */
export function compactToolOutputForModel(output: any, maxArrayItems = 10): string {
  const shrink = (val: any, depth = 0): any => {
    if (val === null || val === undefined) return val;
    if (Array.isArray(val)) {
      const sliced = val.slice(0, maxArrayItems).map(item => shrink(item, depth + 1));
      if (val.length > maxArrayItems) {
        return { itens_exibidos: sliced, total_real_registros: val.length, nota: 'Lista completa já exibida na tabela da interface.' };
      }
      return sliced;
    }
    if (typeof val === 'object' && depth < 4) {
      const out: Record<string, any> = {};
      for (const [k, v] of Object.entries(val)) {
        if (v === undefined || v === null || v === '') continue;
        out[k] = shrink(v, depth + 1);
      }
      return out;
    }
    return val;
  };
  const json = JSON.stringify(shrink(output));
  return json.length > 3600 ? json.slice(0, 3600) + '..."}' : json;
}

/**
 * Executa uma rodada completa na Responses API oficial da OpenAI (`client.responses.create`),
 * com orçamento de tokens, seleção de ferramentas por domínio, histórico enxuto e leitura de cached_tokens.
 */
export async function runOpenAIResponsesTurn(params: {
  apiKey: string;
  model: string;
  instructions: string;
  userMessage: string;
  conversationHistory?: Array<{ role: 'user' | 'assistant'; content: string }>;
  analytics: OzzyAnalyticsEngine;
  userId: number;
  mode: 'ADMIN' | 'VIRTUAL';
  canSeeFinancials: boolean;
  canSeeCosts: boolean;
  dryRun?: boolean;
  domains?: string[];
  maxOutputTokens?: number;
  maxHistoryMessages?: number;
  maxToolIterations?: number;
  promptCacheKey?: string;
}): Promise<{
  reply: string;
  modelUsed: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  modulesConsulted: string[];
  structuredData: any;
  actionProposal: ToolExecutionArtifact['actionProposal'] | null;
}> {
  const client = new OpenAI({ apiKey: params.apiKey, timeout: 45_000, maxRetries: 0 });
  const tools = buildOzzyOpenAITools({
    mode: params.mode,
    canSeeFinancials: params.canSeeFinancials,
    canSeeCosts: params.canSeeCosts,
    domains: params.domains
  });

  const maxHist = Math.max(0, Math.min(6, params.maxHistoryMessages ?? 2));
  const inputItems: any[] = [];
  if (params.conversationHistory && params.conversationHistory.length > 0 && maxHist > 0) {
    for (const h of params.conversationHistory.slice(-maxHist)) {
      if (!h.content) continue;
      inputItems.push({
        role: h.role,
        content: String(h.content).slice(0, 450)
      });
    }
  }
  inputItems.push({
    role: 'user',
    content: params.userMessage
  });

  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCachedTokens = 0;
  const modulesSet = new Set<string>();
  let latestStructuredData: any = null;
  let latestActionProposal: ToolExecutionArtifact['actionProposal'] | null = null;

  const baseReq: any = {
    model: params.model,
    instructions: params.instructions,
    input: inputItems,
    tools,
    max_output_tokens: params.maxOutputTokens || 450
  };
  if (params.promptCacheKey) {
    baseReq.prompt_cache_key = params.promptCacheKey;
  }

  let response = await client.responses.create(baseReq);

  totalInputTokens += Number(response.usage?.input_tokens || 0);
  totalOutputTokens += Number(response.usage?.output_tokens || 0);
  totalCachedTokens += Number((response.usage as any)?.input_tokens_details?.cached_tokens || 0);

  // Loop de Function Calling enxuto (padrão 2 iterações, máximo 3 no Modo Avançado)
  const maxIter = Math.min(3, Math.max(1, params.maxToolIterations ?? 2));
  let iterations = 0;
  while (iterations < maxIter) {
    const functionCalls = (response.output || []).filter(
      (item: any) => item?.type === 'function_call'
    ) as Array<{ call_id: string; name: string; arguments: string }>;

    if (functionCalls.length === 0) break;
    iterations++;

    const toolOutputs: any[] = [];
    for (const call of functionCalls) {
      let parsedArgs: any = {};
      try {
        parsedArgs = call.arguments ? JSON.parse(call.arguments) : {};
      } catch {
        parsedArgs = {};
      }

      const exec = executeOzzyOpenAITool({
        analytics: params.analytics,
        userId: params.userId,
        toolName: call.name,
        args: parsedArgs,
        canSeeFinancials: params.canSeeFinancials,
        canSeeCosts: params.canSeeCosts,
        dryRun: params.dryRun
      });

      if (exec.artifact.moduleLabel) modulesSet.add(exec.artifact.moduleLabel);
      if (exec.artifact.structuredData) latestStructuredData = exec.artifact.structuredData;
      if (exec.artifact.actionProposal) latestActionProposal = exec.artifact.actionProposal;

      toolOutputs.push({
        type: 'function_call_output',
        call_id: call.call_id,
        output: compactToolOutputForModel(exec.output, 10)
      });
    }

    const followUpReq: any = {
      model: params.model,
      instructions: params.instructions,
      previous_response_id: response.id,
      input: toolOutputs,
      tools,
      max_output_tokens: params.maxOutputTokens || 450
    };
    if (params.promptCacheKey) {
      followUpReq.prompt_cache_key = params.promptCacheKey;
    }

    response = await client.responses.create(followUpReq);

    totalInputTokens += Number(response.usage?.input_tokens || 0);
    totalOutputTokens += Number(response.usage?.output_tokens || 0);
    totalCachedTokens += Number((response.usage as any)?.input_tokens_details?.cached_tokens || 0);
  }

  const finalText =
    (response.output_text || '').trim() ||
    'Consulta concluída com base nos dados reais do sistema.';

  return {
    reply: finalText,
    modelUsed: response.model || params.model,
    inputTokens: totalInputTokens,
    outputTokens: totalOutputTokens,
    cachedTokens: totalCachedTokens,
    totalTokens: totalInputTokens + totalOutputTokens,
    modulesConsulted: Array.from(modulesSet),
    structuredData: latestStructuredData,
    actionProposal: latestActionProposal
  };
}

/**
 * Consulta os modelos oficiais disponíveis na conta OpenAI do cliente (`client.models.list()`)
 * e testa a Responses API com um ping real mínimo.
 */
export async function listAccountOpenAIModels(apiKey: string): Promise<OpenAIModelInfo[]> {
  const client = new OpenAI({ apiKey, timeout: 25_000, maxRetries: 1 });
  const page = await client.models.list();
  const rawList: Array<{ id: string; created?: number; owned_by?: string }> = [];
  for (const m of page.data || []) {
    rawList.push({ id: m.id, created: m.created, owned_by: m.owned_by });
  }
  return filterCompatibleResponsesModels(rawList);
}

export async function verifyOpenAIConnectionWithResponsesAPI(
  apiKey: string,
  preferredModel?: string
): Promise<{
  connected: boolean;
  selectedModel: string;
  models: OpenAIModelInfo[];
  inputTokens: number;
  outputTokens: number;
  sampleReply: string;
}> {
  const models = await listAccountOpenAIModels(apiKey);
  if (models.length === 0) {
    throw new Error('Sua conta OpenAI conectou, mas nenhum modelo compatível com a Responses API foi retornado.');
  }

  const chosen =
    (preferredModel && models.find(m => m.id === preferredModel)?.id) ||
    models[0].id;

  const client = new OpenAI({ apiKey, timeout: 25_000, maxRetries: 1 });
  const resp = await client.responses.create({
    model: chosen,
    input: 'Responda apenas: CONEXAO_OPENAI_KOMBAT_OK'
  });

  return {
    connected: true,
    selectedModel: chosen,
    models,
    inputTokens: Number(resp.usage?.input_tokens || 0),
    outputTokens: Number(resp.usage?.output_tokens || 0),
    sampleReply: (resp.output_text || 'OK').trim().slice(0, 60)
  };
}
