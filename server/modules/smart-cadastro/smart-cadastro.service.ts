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
  description?: string;
  brand?: string;
  category?: string;
  unit?: string;
  application?: string;
  barcode?: string;
  alt_code?: string;
  reference?: string;
  color?: string;
  model?: string;
  size?: string;
  version?: string;
  year?: string;
  ncm?: string;
  cest?: string;
  quantity?: number | null;
  confidence_notes?: string;
}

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
    const barcode = String(payload.barcode || '').trim();
    const imageBase64 = payload.use_vision ? String(payload.image_base64 || '').trim() : '';

    if (!ocrText && !imageBase64) {
      throw new Error('Envie o texto extraído pelo OCR ou uma imagem recortada da etiqueta.');
    }

    // 1. Cache por hash para evitar chamadas duplicadas
    const hash = crypto
      .createHash('sha256')
      .update(`${barcode}|${ocrText}|${imageBase64 ? imageBase64.slice(0, 2000) : ''}`)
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
        usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0, estimated_cost_usd: 0, estimated_cost_brl: 0 }
      };
    }

    // 2. Validar orçamento financeiro da IA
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
      'Você é o motor estruturado do KOMBAT SMART CADASTRO (loja de moto peças).',
      'Extraia APENAS informações explicitamente presentes no texto OCR ou na imagem da etiqueta.',
      'NUNCA invente campos, preços, NCM, marcas ou códigos que não estejam visíveis.',
      'Retorne SOMENTE um objeto JSON válido com as chaves opcionais:',
      '{"description":"","brand":"","category":"","unit":"","application":"","barcode":"","alt_code":"","reference":"","color":"","model":"","size":"","version":"","year":"","ncm":"","cest":"","quantity":null,"confidence_notes":""}',
      'Deixe string vazia "" para qualquer campo não encontrado.'
    ].join('\n');

    const userContent: any[] = [];
    if (ocrText) {
      userContent.push({
        type: 'input_text',
        text: `Código de barras lido (se houver): ${barcode || 'nenhum'}\nTexto OCR da etiqueta:\n${ocrText.slice(0, 2500)}`
      });
    } else {
      userContent.push({
        type: 'input_text',
        text: `Código de barras lido (se houver): ${barcode || 'nenhum'}\nExtraia os dados da etiqueta na imagem.`
      });
    }

    if (imageBase64 && imageBase64.startsWith('data:image/')) {
      userContent.push({
        type: 'input_image',
        image_url: imageBase64
      });
    }

    const response: any = await client.responses.create({
      model: budget.model,
      instructions: systemPrompt,
      input: [{ role: 'user', content: userContent }],
      max_output_tokens: 350,
      temperature: 0.1
    });

    const rawText = String(response?.output_text || '').trim();
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      throw new Error('A IA não retornou um JSON estruturado válido.');
    }

    const parsed = JSON.parse(jsonMatch[0]) as SmartCadastroStructuredFields;
    const inputTokens = Number(response?.usage?.input_tokens || 0);
    const outputTokens = Number(response?.usage?.output_tokens || 0);
    const totalTokens = inputTokens + outputTokens;
    const costInfo = estimateCallCost(budget.model, inputTokens, outputTokens, budget.usdToBrl);
    const costUsd = costInfo.costUsd;
    const costBrl = costInfo.costBrl;

    // Salva em cache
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
