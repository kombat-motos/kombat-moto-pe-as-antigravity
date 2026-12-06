import crypto from 'crypto';
import Database from 'better-sqlite3';
import OpenAI from 'openai';
import { runSmartCadastroMigrations } from './smart-cadastro.migration.js';
import { parseNfeXml, ParsedNfeItem } from './smart-cadastro.xml.js';
import { decryptApiKey, estimateCallCost } from '../ozzy/ozzy.openai.js';

export interface DuplicateCandidate {
  id: number;
  description: string;
  sku: string;
  barcode: string;
  brand: string;
  alt_code: string;
  stock: number;
  sale_price: number;
  purchase_price: number;
  match_reasons: string[];
  score: number;
  variants_count: number;
}

export interface SmartCadastroStructuredFields {
  description?: string | null;
  brand?: string | null;
  manufacturer?: string | null;
  importer?: string | null;
  category?: string | null;
  unit?: string | null;
  application?: string | null;
  barcode?: string | null;
  alt_code?: string | null;
  reference?: string | null;
  color?: string | null;
  model?: string | null;
  size?: string | null;
  version?: string | null;
  year?: string | null;
  year_start?: string | null;
  year_end?: string | null;
  country_of_origin?: string | null;
  ncm?: string | null;
  cest?: string | null;
  quantity?: number | null;
  raw_label_text?: string | null;
  reading_quality_notes?: string | null;
  confidence_notes?: string | null;
}

const SMART_CADASTRO_PROMPT_VERSION = 'v2.1-structured-2026-12';

const UNIT_NORMALIZATION_MAP: Record<string, string> = {
  UN: 'UN',
  UND: 'UN',
  UNID: 'UN',
  UNIDADE: 'UN',
  UNIDADES: 'UN',
  PC: 'UN',
  PCA: 'UN',
  PECA: 'UN',
  PECAS: 'UN',
  PAR: 'PAR',
  PARES: 'PAR',
  JG: 'JG',
  JOGO: 'JG',
  JOGOS: 'JG',
  KIT: 'KIT',
  KITS: 'KIT',
  CJ: 'KIT',
  CONJUNTO: 'KIT',
  CX: 'CX',
  CAIXA: 'CX',
  L: 'L',
  LT: 'L',
  LITRO: 'L',
  LITROS: 'L',
  ML: 'ML',
};

function calcularDigitoVerificadorGS1(digitosSemDv: string): number {
  let soma = 0;
  for (let i = digitosSemDv.length - 1, pos = 0; i >= 0; i--, pos++) {
    const d = Number(digitosSemDv[i]);
    soma += pos % 2 === 0 ? d * 3 : d;
  }
  return (10 - (soma % 10)) % 10;
}

export function validateBackendBarcode(raw: string): {
  valid: boolean;
  clean: string;
  format: 'EAN-13' | 'EAN-8' | 'UPC-A' | 'OTHER' | 'INVALID';
  reason?: string;
} {
  const clean = String(raw || '').replace(/[\s-]/g, '').trim();
  if (!clean) return { valid: false, clean: '', format: 'INVALID', reason: 'Código vazio.' };
  if (/^\d+$/.test(clean)) {
    if (clean.length === 13) {
      const ok = calcularDigitoVerificadorGS1(clean.slice(0, 12)) === Number(clean[12]);
      return ok
        ? { valid: true, clean, format: 'EAN-13' }
        : { valid: false, clean, format: 'INVALID', reason: `EAN-13 "${clean}" com dígito verificador inválido.` };
    }
    if (clean.length === 8) {
      const ok = calcularDigitoVerificadorGS1(clean.slice(0, 7)) === Number(clean[7]);
      return ok
        ? { valid: true, clean, format: 'EAN-8' }
        : { valid: false, clean, format: 'INVALID', reason: `EAN-8 "${clean}" com dígito verificador inválido.` };
    }
    if (clean.length === 12) {
      const ok = calcularDigitoVerificadorGS1(clean.slice(0, 11)) === Number(clean[11]);
      return ok
        ? { valid: true, clean, format: 'UPC-A' }
        : { valid: false, clean, format: 'INVALID', reason: `UPC-A "${clean}" com dígito verificador inválido.` };
    }
  }
  if (clean.length >= 4 && clean.length <= 48) {
    return { valid: true, clean, format: 'OTHER' };
  }
  return { valid: false, clean, format: 'INVALID', reason: 'Formato de código de barras inválido.' };
}

function cleanNullableString(val: unknown): string | null {
  if (typeof val === 'number' && Number.isFinite(val)) return String(val);
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed || /^(null|undefined|n\/a|na|desconhecido|não identificado|nao identificado|-)$/i.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function normalizeUnitCode(val: unknown): string | null {
  const s = cleanNullableString(val);
  if (!s) return null;
  const key = s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z]/g, '');
  return UNIT_NORMALIZATION_MAP[key] || s.toUpperCase().slice(0, 8);
}

const LABEL_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'description',
    'brand',
    'manufacturer',
    'importer',
    'alt_code',
    'reference',
    'barcode',
    'model',
    'application',
    'year_start',
    'year_end',
    'year',
    'quantity',
    'unit',
    'category',
    'country_of_origin',
    'color',
    'size',
    'version',
    'ncm',
    'cest',
    'raw_label_text',
    'reading_quality_notes',
    'confidence_notes',
  ],
  properties: {
    description: { type: ['string', 'null'] },
    brand: { type: ['string', 'null'] },
    manufacturer: { type: ['string', 'null'] },
    importer: { type: ['string', 'null'] },
    alt_code: { type: ['string', 'null'] },
    reference: { type: ['string', 'null'] },
    barcode: { type: ['string', 'null'] },
    model: { type: ['string', 'null'] },
    application: { type: ['string', 'null'] },
    year_start: { type: ['string', 'null'] },
    year_end: { type: ['string', 'null'] },
    year: { type: ['string', 'null'] },
    quantity: { type: ['number', 'null'] },
    unit: { type: ['string', 'null'] },
    category: { type: ['string', 'null'] },
    country_of_origin: { type: ['string', 'null'] },
    color: { type: ['string', 'null'] },
    size: { type: ['string', 'null'] },
    version: { type: ['string', 'null'] },
    ncm: { type: ['string', 'null'] },
    cest: { type: ['string', 'null'] },
    raw_label_text: { type: ['string', 'null'] },
    reading_quality_notes: { type: ['string', 'null'] },
    confidence_notes: { type: ['string', 'null'] },
  },
} as const;

function normalizeText(val: string): string {
  return String(val || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenSimilarity(a: string, b: string): number {
  const ta = new Set(normalizeText(a).split(' ').filter(t => t.length >= 2));
  const tb = new Set(normalizeText(b).split(' ').filter(t => t.length >= 2));
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / Math.max(ta.size, tb.size);
}

export class SmartCadastroService {
  private db: Database.Database;
  private tableColumnsCache = new Map<string, Set<string>>();

  constructor(db: Database.Database) {
    this.db = db;
    runSmartCadastroMigrations(db);
  }

  private hasTable(tableName: string): boolean {
    const row = this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(tableName);
    return !!row;
  }

  private hasColumn(tableName: string, columnName: string): boolean {
    let cols = this.tableColumnsCache.get(tableName);
    if (!cols) {
      cols = new Set<string>();
      if (this.hasTable(tableName)) {
        const rows = this.db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
        for (const r of rows) cols.add(String(r.name).toLowerCase());
      }
      this.tableColumnsCache.set(tableName, cols);
    }
    return cols.has(columnName.toLowerCase());
  }

  lookupBarcode(userId: number, barcode: string) {
    const clean = String(barcode || '').trim();
    if (!clean) return { found: false, product: null, variant: null };

    const prod = this.db.prepare(`
      SELECT * FROM products WHERE user_id = ? AND (barcode = ? OR sku = ?) LIMIT 1
    `).get(userId, clean, clean) as any;

    if (prod) {
      return { found: true, source: 'database', product: prod, variant: null };
    }

    if (this.hasTable('product_variants')) {
      try {
        const variant = this.db.prepare(`
          SELECT v.*, p.description as parent_description, p.brand as parent_brand, p.category as parent_category
          FROM product_variants v
          JOIN products p ON p.id = v.product_id
          WHERE p.user_id = ? AND (v.barcode = ? OR v.sku = ?)
          LIMIT 1
        `).get(userId, clean, clean) as any;

        if (variant) {
          const parent = this.db.prepare('SELECT * FROM products WHERE id = ? AND user_id = ?').get(variant.product_id, userId);
          return { found: true, source: 'database', product: parent, variant };
        }
      } catch {}
    }

    return { found: false, product: null, variant: null };
  }

  checkDuplicates(
    userId: number,
    payload: {
      barcode?: string;
      sku?: string;
      alt_code?: string;
      brand?: string;
      description?: string;
      exclude_product_id?: number;
    }
  ): DuplicateCandidate[] {
    const barcode = String(payload.barcode || '').trim();
    const sku = String(payload.sku || '').trim();
    const altCode = String(payload.alt_code || '').trim();
    const brand = normalizeText(payload.brand || '');
    const description = String(payload.description || '').trim();
    const excludeId = payload.exclude_product_id ? Number(payload.exclude_product_id) : null;

    if (!barcode && !sku && !altCode && !description) return [];

    const hasAltCode = this.hasColumn('products', 'alt_code');
    const rows = this.db.prepare(`
      SELECT id, description, sku, barcode, brand,
             ${hasAltCode ? 'alt_code' : "'' as alt_code"},
             stock, sale_price, purchase_price
      FROM products
      WHERE user_id = ?
      LIMIT 3000
    `).all(userId) as any[];

    const variantBarcodeMap = new Map<number, string[]>();
    if (this.hasTable('product_variants')) {
      try {
        const vRows = this.db.prepare(`
          SELECT v.product_id, v.barcode, v.sku
          FROM product_variants v
          JOIN products p ON p.id = v.product_id
          WHERE p.user_id = ?
        `).all(userId) as any[];
        for (const v of vRows) {
          const arr = variantBarcodeMap.get(Number(v.product_id)) || [];
          if (v.barcode) arr.push(String(v.barcode).trim());
          if (v.sku) arr.push(String(v.sku).trim());
          variantBarcodeMap.set(Number(v.product_id), arr);
        }
      } catch {}
    }

    const candidates: DuplicateCandidate[] = [];

    for (const p of rows) {
      if (excludeId && Number(p.id) === excludeId) continue;

      const reasons: string[] = [];
      let score = 0;

      const pBarcode = String(p.barcode || '').trim();
      const pSku = String(p.sku || '').trim();
      const pAlt = String(p.alt_code || '').trim();
      const pBrand = normalizeText(p.brand || '');
      const variantCodes = variantBarcodeMap.get(Number(p.id)) || [];

      if (barcode && (pBarcode === barcode || variantCodes.includes(barcode))) {
        reasons.push('Código de barras idêntico');
        score += 100;
      }
      if (sku && (pSku.toLowerCase() === sku.toLowerCase() || variantCodes.some(c => c.toLowerCase() === sku.toLowerCase()))) {
        reasons.push('SKU idêntico');
        score += 90;
      }
      if (altCode && pAlt && pAlt.toLowerCase() === altCode.toLowerCase()) {
        if (!brand || !pBrand || brand === pBrand) {
          reasons.push('Código do fabricante + marca coincidentes');
          score += 85;
        } else {
          reasons.push('Mesmo código do fabricante');
          score += 55;
        }
      }
      if (description && p.description) {
        const sim = tokenSimilarity(description, p.description);
        if (sim >= 0.65) {
          reasons.push(`Descrição semelhante (${Math.round(sim * 100)}%)`);
          score += Math.round(sim * 60);
        }
      }

      if (reasons.length > 0) {
        candidates.push({
          id: Number(p.id),
          description: p.description || '',
          sku: pSku,
          barcode: pBarcode,
          brand: p.brand || '',
          alt_code: pAlt,
          stock: Number(p.stock || 0),
          sale_price: Number(p.sale_price || 0),
          purchase_price: Number(p.purchase_price || 0),
          match_reasons: reasons,
          score,
          variants_count: variantCodes.length > 0 ? Math.ceil(variantCodes.length / 2) : 0
        });
      }
    }

    return candidates.sort((a, b) => b.score - a.score).slice(0, 8);
  }

  private getOzzyBudgetStatus(userId: number) {
    let config: any = null;
    if (this.hasTable('ozzy_config')) {
      config = this.db.prepare('SELECT * FROM ozzy_config WHERE user_id = ?').get(userId) as any;
    }

    const model = config?.model || 'gpt-4.1-mini';
    const usdToBrl = Number(config?.usd_to_brl || 5.8);
    const monthlyLimitBrl = Number(config?.monthly_limit_brl ?? 30);
    const dailyLimitUsd = Number(config?.daily_limit_usd ?? 0.25);
    const maxDailyReqs = Number(config?.max_daily_requests ?? 100);

    let dailyUsd = 0;
    let monthlyBrl = 0;
    let dailyReqs = 0;

    if (this.hasTable('ozzy_usage_logs')) {
      const todayRow = this.db.prepare(`
        SELECT COUNT(*) as reqs, COALESCE(SUM(estimated_cost_usd), 0) as usd
        FROM ozzy_usage_logs
        WHERE user_id = ? AND date(created_at) = date('now') AND status = 'success'
      `).get(userId) as any;
      dailyUsd = Number(todayRow?.usd || 0);
      dailyReqs = Number(todayRow?.reqs || 0);

      const monthRow = this.db.prepare(`
        SELECT COALESCE(SUM(estimated_cost_brl), 0) as brl
        FROM ozzy_usage_logs
        WHERE user_id = ? AND strftime('%Y-%m', created_at) = strftime('%Y-%m', 'now') AND status = 'success'
      `).get(userId) as any;
      monthlyBrl = Number(monthRow?.brl || 0);
    }

    const blockedReason =
      monthlyLimitBrl > 0 && monthlyBrl >= monthlyLimitBrl
        ? `Limite mensal da IA atingido (R$ ${monthlyBrl.toFixed(2)} / R$ ${monthlyLimitBrl.toFixed(2)}).`
        : dailyLimitUsd > 0 && dailyUsd >= dailyLimitUsd
          ? `Limite diário da IA atingido (US$ ${dailyUsd.toFixed(4)} / US$ ${dailyLimitUsd.toFixed(2)}).`
          : maxDailyReqs > 0 && dailyReqs >= maxDailyReqs
            ? `Limite diário de requisições da IA atingido (${dailyReqs}/${maxDailyReqs}).`
            : null;

    return { model, usdToBrl, blockedReason, config };
  }

  async interpretWithOzzyIA(
    userId: number,
    payload: {
      ocr_text?: string;
      barcode?: string;
      image_base64?: string;
      use_vision?: boolean;
    }
  ) {
    const ocrText = String(payload.ocr_text || '').trim();
    const rawBarcode = String(payload.barcode || '').trim();
    const readerBarcodeCheck = rawBarcode ? validateBackendBarcode(rawBarcode) : null;
    const barcode = readerBarcodeCheck?.valid ? readerBarcodeCheck.clean : '';
    const imageBase64 = payload.use_vision ? String(payload.image_base64 || '').trim() : '';

    if (!ocrText && !imageBase64) {
      throw new Error('Envie o texto extraído pelo OCR ou uma imagem recortada da etiqueta.');
    }

    // 1. Cache versionado por prompt + hash integral da imagem para nunca reaproveitar resultados do prompt antigo
    const imageFingerprint = imageBase64
      ? crypto.createHash('sha256').update(imageBase64).digest('hex')
      : '';
    const hash = crypto
      .createHash('sha256')
      .update(`${SMART_CADASTRO_PROMPT_VERSION}|${barcode}|${ocrText}|${imageFingerprint}`)
      .digest('hex');

    const cached = this.db.prepare(
      'SELECT response_json, model FROM smart_cadastro_cache WHERE user_id = ? AND request_hash = ?'
    ).get(userId, hash) as any;

    if (cached) {
      this.recordEvent(userId, {
        source: 'ozzy_ia',
        barcode,
        tokens_input: 0,
        tokens_output: 0,
        tokens_total: 0,
        estimated_cost_usd: 0,
        estimated_cost_brl: 0,
        cache_hit: true,
        model: cached.model || 'cache',
        status: 'success'
      });
      return {
        fields: JSON.parse(cached.response_json) as SmartCadastroStructuredFields,
        cache_hit: true,
        model: cached.model,
        prompt_version: SMART_CADASTRO_PROMPT_VERSION,
        used_ocr: Boolean(ocrText),
        usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0, estimated_cost_usd: 0, estimated_cost_brl: 0 }
      };
    }

    // 2. Validar orçamento financeiro da IA (preserva 100% os limites configurados)
    const budget = this.getOzzyBudgetStatus(userId);
    if (budget.blockedReason) {
      throw new Error(budget.blockedReason);
    }

    const apiKey =
      process.env.OPENAI_API_KEY ||
      decryptApiKey(budget.config?.openai_api_key_encrypted) ||
      '';
    if (!apiKey) {
      throw new Error('Chave API da OpenAI (OPENAI_API_KEY) não configurada no servidor.');
    }

    const client = new OpenAI({ apiKey });

    const systemPrompt = [
      'Você é o motor estruturado do KOMBAT SMART CADASTRO, especialista em etiquetas de moto peças no Brasil.',
      'Extraia APENAS informações explicitamente presentes na fotografia da etiqueta e/ou no texto OCR.',
      'REGRAS OBRIGATÓRIAS:',
      '1. Retorne null para qualquer campo que não esteja claramente legível ou presente.',
      '2. NUNCA invente nomes, marcas, fabricantes, importadores, códigos, EAN, aplicações, anos, NCM, CEST ou preços.',
      '3. NUNCA inclua observações técnicas da análise ou qualidade da foto em description; use apenas reading_quality_notes.',
      '4. Separe claramente: brand (marca comercial), manufacturer (fabricante/indústria), importer (importador/distribuidor), alt_code (código do fabricante) e reference (referência/código interno da etiqueta).',
      '5. Interprete abreviações reais de moto peças quando presentes na etiqueta (ex.: DIANT. = Dianteira, TRAS. = Traseira, ESQ. = Esquerda, DIR. = Direita, SUP. = Superior, INF. = Inferior, CG/TITAN/FAN/START/BROS/NXR/BIZ/POP/XRE/CB/TWISTER/FAZER/YBR/FACTOR/LANDER/CROSSER/PCX/NMAX), mantendo fidelidade absoluta ao que está escrito.',
      '6. Separe ano inicial em year_start (4 dígitos) e ano final em year_end (4 dígitos), preenchendo year com a faixa (ex.: "2016-2024") apenas quando o ano constar na etiqueta.',
      '7. Padronize unit como UN, PAR, JG, KIT, L, ML ou CX somente quando identificável; em quantity informe apenas a quantidade contida na embalagem (nunca estoque).',
      '8. Em raw_label_text transcreva fielmente o texto visível na etiqueta.',
    ].join('\n');

    const userContent: any[] = [];
    if (ocrText) {
      userContent.push({
        type: 'input_text',
        text: `Código de barras confirmado pelo leitor (prioritário, não alterar): ${barcode || 'nenhum'}\nTexto OCR extraído da etiqueta:\n${ocrText.slice(0, 2500)}\nAnalise o texto OCR em conjunto com a imagem (se enviada) e preencha o JSON estruturado.`
      });
    } else {
      userContent.push({
        type: 'input_text',
        text: `Código de barras confirmado pelo leitor (prioritário, não alterar): ${barcode || 'nenhum'}\nLeia a imagem da etiqueta, transcreva o texto visível em raw_label_text e preencha apenas os campos claramente identificados.`
      });
    }

    if (imageBase64 && imageBase64.startsWith('data:image/')) {
      userContent.push({
        type: 'input_image',
        image_url: imageBase64
      });
    }

    let response: any;
    try {
      response = await client.responses.create({
        model: budget.model,
        instructions: systemPrompt,
        input: [{ role: 'user', content: userContent }],
        text: {
          format: {
            type: 'json_schema',
            name: 'smart_cadastro_etiqueta_v2',
            strict: true,
            schema: LABEL_JSON_SCHEMA as any,
          },
        },
        max_output_tokens: 600,
        temperature: 0,
      });
    } catch {
      // Fallback seguro caso o modelo selecionado não suporte json_schema estrito
      response = await client.responses.create({
        model: budget.model,
        instructions: systemPrompt + '\nRetorne SOMENTE um objeto JSON válido.',
        input: [{ role: 'user', content: userContent }],
        max_output_tokens: 600,
        temperature: 0,
      });
    }

    const rawText = String(response?.output_text || '').trim();
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      throw new Error('A IA não retornou um JSON estruturado válido.');
    }

    const rawParsed = JSON.parse(jsonMatch[0]) as SmartCadastroStructuredFields;

    // 3. Sanitização, validação matemática de EAN e preservação absoluta do código do leitor
    const qualityNotes: string[] = [];
    const baseQualityNote = cleanNullableString(rawParsed.reading_quality_notes) || cleanNullableString(rawParsed.confidence_notes);
    if (baseQualityNote) qualityNotes.push(baseQualityNote);

    const aiBarcodeRaw = cleanNullableString(rawParsed.barcode);
    let finalBarcode: string | null = null;
    if (barcode) {
      finalBarcode = barcode;
      if (aiBarcodeRaw && aiBarcodeRaw.replace(/[\s-]/g, '') !== barcode) {
        qualityNotes.push(`Divergência de EAN: leitor confirmou ${barcode}, IA leu ${aiBarcodeRaw} (código do leitor preservado).`);
      }
    } else if (aiBarcodeRaw) {
      const aiCheck = validateBackendBarcode(aiBarcodeRaw);
      if (aiCheck.valid) {
        finalBarcode = aiCheck.clean;
      } else {
        qualityNotes.push(aiCheck.reason || `Código ${aiBarcodeRaw} descartado por ser inválido.`);
      }
    }

    const yearStart = cleanNullableString(rawParsed.year_start);
    const yearEnd = cleanNullableString(rawParsed.year_end);
    const yearCombined =
      cleanNullableString(rawParsed.year) ||
      (yearStart && yearEnd && yearStart !== yearEnd ? `${yearStart}-${yearEnd}` : yearStart || yearEnd);

    const qtyNum =
      rawParsed.quantity !== null && rawParsed.quantity !== undefined && Number.isFinite(Number(rawParsed.quantity)) && Number(rawParsed.quantity) > 0
        ? Number(rawParsed.quantity)
        : null;

    const finalQualityText = qualityNotes.length > 0 ? qualityNotes.join(' | ') : null;

    const parsed: SmartCadastroStructuredFields = {
      description: cleanNullableString(rawParsed.description),
      brand: cleanNullableString(rawParsed.brand),
      manufacturer: cleanNullableString(rawParsed.manufacturer),
      importer: cleanNullableString(rawParsed.importer),
      alt_code: cleanNullableString(rawParsed.alt_code),
      reference: cleanNullableString(rawParsed.reference),
      barcode: finalBarcode,
      model: cleanNullableString(rawParsed.model),
      application: cleanNullableString(rawParsed.application),
      year_start: yearStart,
      year_end: yearEnd,
      year: yearCombined,
      quantity: qtyNum,
      unit: normalizeUnitCode(rawParsed.unit),
      category: cleanNullableString(rawParsed.category),
      country_of_origin: cleanNullableString(rawParsed.country_of_origin),
      color: cleanNullableString(rawParsed.color),
      size: cleanNullableString(rawParsed.size),
      version: cleanNullableString(rawParsed.version),
      ncm: cleanNullableString(rawParsed.ncm),
      cest: cleanNullableString(rawParsed.cest),
      raw_label_text: cleanNullableString(rawParsed.raw_label_text),
      reading_quality_notes: finalQualityText,
      confidence_notes: finalQualityText,
    };

    const inputTokens = Number(response?.usage?.input_tokens || 0);
    const outputTokens = Number(response?.usage?.output_tokens || 0);
    const totalTokens = inputTokens + outputTokens;
    const costInfo = estimateCallCost(budget.model, inputTokens, outputTokens, budget.usdToBrl);
    const costUsd = costInfo.costUsd;
    const costBrl = costInfo.costBrl;

    // Salva em cache versionado
    this.db.prepare(`
      INSERT OR REPLACE INTO smart_cadastro_cache (user_id, request_hash, response_json, model)
      VALUES (?, ?, ?, ?)
    `).run(userId, hash, JSON.stringify(parsed), budget.model);

    // Registra log no Smart Cadastro e no Ozzy Usage Logs
    this.recordEvent(userId, {
      source: 'ozzy_ia',
      barcode: parsed.barcode || barcode,
      tokens_input: inputTokens,
      tokens_output: outputTokens,
      tokens_total: totalTokens,
      estimated_cost_usd: costUsd,
      estimated_cost_brl: costBrl,
      cache_hit: false,
      model: budget.model,
      status: 'success'
    });

    if (this.hasTable('ozzy_usage_logs')) {
      try {
        this.db.prepare(`
          INSERT INTO ozzy_usage_logs (user_id, model, input_tokens, output_tokens, total_tokens, estimated_cost_usd, estimated_cost_brl, status, endpoint)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'success', 'smart_cadastro')
        `).run(userId, budget.model, inputTokens, outputTokens, totalTokens, costUsd, costBrl);
      } catch {}
    }

    return {
      fields: parsed,
      cache_hit: false,
      model: budget.model,
      prompt_version: SMART_CADASTRO_PROMPT_VERSION,
      used_ocr: Boolean(ocrText),
      usage: {
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        total_tokens: totalTokens,
        estimated_cost_usd: costUsd,
        estimated_cost_brl: costBrl
      }
    };
  }

  parseAndMatchNfeXml(userId: number, xmlContent: string) {
    const doc = parseNfeXml(xmlContent);

    const existingImport = this.db.prepare(
      'SELECT id, imported_at, items_count FROM smart_cadastro_xml_imports WHERE user_id = ? AND nfe_key = ?'
    ).get(userId, doc.nfe_key) as any;

    const enrichedItems = doc.items.map((item: ParsedNfeItem) => {
      const duplicates = this.checkDuplicates(userId, {
        barcode: item.barcode,
        description: item.xProd
      });

      const exactMatch = duplicates.find(d => d.score >= 90) || null;
      return {
        ...item,
        matched_product: exactMatch,
        possible_matches: duplicates,
        action: exactMatch ? 'link_existing' : 'create_new'
      };
    });

    return {
      already_imported: !!existingImport,
      existing_import: existingImport || null,
      document: {
        ...doc,
        items: enrichedItems
      }
    };
  }

  confirmXmlImport(
    userId: number,
    payload: {
      nfe_key: string;
      nfe_number?: string;
      nfe_series?: string;
      supplier_name?: string;
      supplier_cnpj?: string;
      total_value?: number;
      register_stock_entry: boolean;
      items: Array<{
        action: 'create_new' | 'link_existing' | 'skip';
        linked_product_id?: number;
        cProd: string;
        xProd: string;
        barcode?: string;
        ncm?: string;
        cest?: string;
        uCom?: string;
        qCom: number;
        vUnCom: number;
        sale_price?: number;
        brand?: string;
        category?: string;
      }>;
    }
  ) {
    const existing = this.db.prepare(
      'SELECT id FROM smart_cadastro_xml_imports WHERE user_id = ? AND nfe_key = ?'
    ).get(userId, payload.nfe_key);

    if (existing) {
      throw new Error(`Esta NF-e (chave ${payload.nfe_key}) já foi importada anteriormente. Importação bloqueada para evitar duplicidade.`);
    }

    const createdIds: number[] = [];
    const linkedIds: number[] = [];
    const registerStock = Boolean(payload.register_stock_entry);

    const tx = this.db.transaction(() => {
      for (const item of payload.items || []) {
        if (item.action === 'skip') continue;

        if (item.action === 'link_existing' && item.linked_product_id) {
          linkedIds.push(Number(item.linked_product_id));
          if (registerStock && Number(item.qCom) > 0) {
            this.db.prepare(`
              UPDATE products
              SET stock = COALESCE(stock, 0) + ?,
                  purchase_price = CASE WHEN ? > 0 THEN ? ELSE purchase_price END,
                  distributor = CASE WHEN COALESCE(distributor, '') = '' THEN ? ELSE distributor END
              WHERE id = ? AND user_id = ?
            `).run(
              Number(item.qCom),
              Number(item.vUnCom || 0),
              Number(item.vUnCom || 0),
              payload.supplier_name || '',
              Number(item.linked_product_id),
              userId
            );
          }
          continue;
        }

        if (item.action === 'create_new') {
          const sku = `XML-${Date.now().toString().slice(-5)}-${Math.floor(Math.random() * 900 + 100)}`;
          const initialStock = registerStock ? Number(item.qCom || 0) : 0;
          const purchasePrice = Number(item.vUnCom || 0);
          const salePrice = Number(item.sale_price || 0);

          const hasNcm = this.hasColumn('products', 'ncm');
          const hasCest = this.hasColumn('products', 'cest');

          const info = this.db.prepare(`
            INSERT INTO products (
              user_id, description, sku, barcode, brand, category, unit,
              distributor, purchase_price, sale_price, stock
              ${hasNcm ? ', ncm' : ''}
              ${hasCest ? ', cest' : ''}
            ) VALUES (
              ?, ?, ?, ?, ?, ?, ?,
              ?, ?, ?, ?
              ${hasNcm ? ', ?' : ''}
              ${hasCest ? ', ?' : ''}
            )
          `).run(
            ...[
              userId,
              item.xProd,
              sku,
              item.barcode || '',
              item.brand || '',
              item.category || 'Peças',
              item.uCom || 'UN',
              payload.supplier_name || '',
              purchasePrice,
              salePrice,
              initialStock,
              ...(hasNcm ? [item.ncm || ''] : []),
              ...(hasCest ? [item.cest || ''] : [])
            ]
          );

          const newId = Number(info.lastInsertRowid);
          createdIds.push(newId);

          if (this.hasTable('product_suppliers') && payload.supplier_name) {
            try {
              this.db.prepare(`
                INSERT INTO product_suppliers (product_id, supplier_name, supplier_code, last_cost)
                VALUES (?, ?, ?, ?)
              `).run(newId, payload.supplier_name, item.cProd || '', purchasePrice);
            } catch {}
          }
        }
      }

      this.db.prepare(`
        INSERT INTO smart_cadastro_xml_imports (
          user_id, nfe_key, nfe_number, nfe_series, supplier_name, supplier_cnpj,
          items_count, total_value, stock_entered
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        userId,
        payload.nfe_key,
        payload.nfe_number || '',
        payload.nfe_series || '',
        payload.supplier_name || '',
        payload.supplier_cnpj || '',
        createdIds.length + linkedIds.length,
        Number(payload.total_value || 0),
        registerStock ? 1 : 0
      );
    });

    tx();

    this.recordEvent(userId, {
      source: 'xml',
      tokens_total: 0,
      estimated_cost_usd: 0,
      estimated_cost_brl: 0,
      status: 'success'
    });

    return {
      success: true,
      created_count: createdIds.length,
      linked_count: linkedIds.length,
      stock_entered: registerStock,
      created_ids: createdIds,
      linked_ids: linkedIds
    };
  }

  recordEvent(
    userId: number,
    event: {
      source: 'scanner' | 'ocr' | 'xml' | 'ozzy_ia' | 'manual';
      product_id?: number | null;
      barcode?: string;
      tokens_input?: number;
      tokens_output?: number;
      tokens_total?: number;
      estimated_cost_usd?: number;
      estimated_cost_brl?: number;
      cache_hit?: boolean;
      model?: string;
      status?: string;
      error_message?: string;
    }
  ) {
    this.db.prepare(`
      INSERT INTO smart_cadastro_logs (
        user_id, source, product_id, barcode,
        tokens_input, tokens_output, tokens_total,
        estimated_cost_usd, estimated_cost_brl,
        cache_hit, model, status, error_message
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      userId,
      event.source,
      event.product_id ?? null,
      event.barcode || '',
      Number(event.tokens_input || 0),
      Number(event.tokens_output || 0),
      Number(event.tokens_total || 0),
      Number(event.estimated_cost_usd || 0),
      Number(event.estimated_cost_brl || 0),
      event.cache_hit ? 1 : 0,
      event.model || '',
      event.status || 'success',
      event.error_message || ''
    );
  }

  getStats(userId: number) {
    const bySource = this.db.prepare(`
      SELECT source,
             COUNT(*) as total_events,
             COALESCE(SUM(tokens_total), 0) as tokens_total,
             COALESCE(SUM(estimated_cost_usd), 0) as cost_usd,
             COALESCE(SUM(estimated_cost_brl), 0) as cost_brl,
             COALESCE(SUM(cache_hit), 0) as cache_hits
      FROM smart_cadastro_logs
      WHERE user_id = ? AND status = 'success'
      GROUP BY source
    `).all(userId) as any[];

    const map: Record<string, any> = {};
    for (const r of bySource) map[r.source] = r;

    const xmlImports = (this.db.prepare(
      'SELECT COUNT(*) as c FROM smart_cadastro_xml_imports WHERE user_id = ?'
    ).get(userId) as any)?.c || 0;

    return {
      scanner_count: Number(map.scanner?.total_events || 0),
      ocr_count: Number(map.ocr?.total_events || 0),
      xml_count: Number(xmlImports || map.xml?.total_events || 0),
      ozzy_ia_count: Number(map.ozzy_ia?.total_events || 0),
      cache_hits: Number(map.ozzy_ia?.cache_hits || 0),
      tokens_total: Number(map.ozzy_ia?.tokens_total || 0),
      estimated_cost_usd: Number(Number(map.ozzy_ia?.cost_usd || 0).toFixed(5)),
      estimated_cost_brl: Number(Number(map.ozzy_ia?.cost_brl || 0).toFixed(4))
    };
  }
}
