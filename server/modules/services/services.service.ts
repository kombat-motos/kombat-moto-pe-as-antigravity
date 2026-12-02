// server/modules/services/services.service.ts
import type Database from 'better-sqlite3';
import {
  DEFAULT_SERVICE_CATEGORIES,
  PayoutMode,
  ServiceRecord,
  ServiceVariant,
  ServiceMechanicRule,
  CommissionReleaseRule,
  calculateServiceEconomics,
  distributeMechanicPayout,
  normalizeSearchText,
  roundCents
} from './services.types.js';

function formatPayoutSummary(mode: string, percent: number, fixed: number): string {
  if (mode === 'FIXO') return `Fixo R$ ${roundCents(fixed).toFixed(2)}`;
  if (mode === 'SEM_REPASSE') return 'Sem repasse';
  if (mode === 'PERSONALIZADO') return 'Personalizado por mecânico';
  return `${roundCents(percent)}% mão de obra`;
}

function applyRounding(value: number, mode?: string): number {
  const v = Math.max(0, value);
  if (!mode || mode === 'none') return roundCents(v);
  if (mode === 'nearest_1') return Math.round(v);
  if (mode === 'nearest_5') return Math.round(v / 5) * 5;
  if (mode === 'nearest_10') return Math.round(v / 10) * 10;
  if (mode === 'end_90') {
    const floor = Math.floor(v);
    return roundCents(floor + 0.9);
  }
  return roundCents(v);
}

/**
 * Pontuação de busca inteligente:
 * - Correspondência exata > código > prefixo > palavras/abreviações fora de ordem (ex: "LIMP CARB BIZ", "TRO CX DIR TITAN", "REM PNEU")
 */
export function scoreSmartServiceMatch(service: ServiceRecord, rawQuery: string): number {
  const query = normalizeSearchText(rawQuery);
  if (!query) return 1;

  const codeNorm = normalizeSearchText(service.code);
  const nameNorm = normalizeSearchText(service.name);
  const shortNorm = normalizeSearchText(service.short_name);
  const catNorm = normalizeSearchText(service.category);
  const subNorm = normalizeSearchText(service.subcategory);
  const brandNorm = normalizeSearchText(service.brand);
  const modelsNorm = normalizeSearchText(service.compatible_models);
  const variantsNorm = (service.variants || [])
    .map(v => `${normalizeSearchText(v.brand)} ${normalizeSearchText(v.model)} ${normalizeSearchText(v.application_label)} ${normalizeSearchText(v.code)}`)
    .join(' ');

  if (codeNorm === query) return 1000;
  if (nameNorm === query || shortNorm === query) return 950;
  if (nameNorm.startsWith(query)) return 850;
  if (codeNorm.includes(query)) return 800;

  const fullHaystack = `${nameNorm} ${shortNorm} ${catNorm} ${subNorm} ${brandNorm} ${modelsNorm} ${variantsNorm}`.trim();
  if (fullHaystack.includes(query)) return 750;

  // Token matching (suporta abreviações, iniciais e palavras fora de ordem)
  const queryTokens = query.split(' ').filter(Boolean);
  const hayWords = fullHaystack.split(' ').filter(Boolean);

  // Iniciais do nome (ex: "LCD" para "Limpeza Carburador Dafra")
  const initials = nameNorm.split(' ').filter(Boolean).map(w => w[0]).join('');
  if (queryTokens.length === 1 && queryTokens[0].length >= 2 && initials.startsWith(queryTokens[0])) {
    return 680;
  }

  let matchedTokens = 0;
  let score = 0;

  for (const qt of queryTokens) {
    // 1. Palavra exata
    if (hayWords.includes(qt)) {
      matchedTokens++;
      score += 120;
      continue;
    }
    // 2. Prefixo de qualquer palavra (ex: "limp" -> "limpeza", "carb" -> "carburador", "cx" -> "caixa", "dir" -> "direcao", "rem" -> "remendo")
    const prefixMatch = hayWords.find(hw => hw.startsWith(qt));
    if (prefixMatch) {
      matchedTokens++;
      score += 90;
      continue;
    }
    // 3. Abreviação consonantal curta (ex: "cx" -> "caixa", "rel" -> "relacao", "tro" -> "troca")
    const subseqMatch = hayWords.find(hw => {
      if (qt.length < 2 || hw[0] !== qt[0]) return false;
      let qi = 0;
      for (let hi = 0; hi < hw.length && qi < qt.length; hi++) {
        if (hw[hi] === qt[qi]) qi++;
      }
      return qi === qt.length;
    });
    if (subseqMatch) {
      matchedTokens++;
      score += 65;
      continue;
    }
    // 4. Substring dentro de alguma palavra (ex: "160" em "cg160")
    const containsMatch = hayWords.find(hw => hw.includes(qt));
    if (containsMatch) {
      matchedTokens++;
      score += 55;
      continue;
    }
  }

  // Todos os tokens da busca precisam casar para evitar ruído
  if (matchedTokens === queryTokens.length) {
    return 400 + score;
  }

  return 0;
}

export class ServicesService {
  constructor(private db: Database.Database) {}

  ensureCategoriesForUser(userId: number) {
    const count = (this.db.prepare("SELECT COUNT(*) as c FROM service_categories WHERE user_id = ?").get(userId) as any)?.c || 0;
    if (count === 0) {
      const insert = this.db.prepare(
        "INSERT INTO service_categories (user_id, name, icon, subcategories_json, sort_order, active) VALUES (?, ?, ?, ?, ?, 1)"
      );
      DEFAULT_SERVICE_CATEGORIES.forEach((cat, idx) => {
        insert.run(userId, cat.name, cat.icon, JSON.stringify(cat.subcategories), idx + 1);
      });
    }
  }

  getNextServiceCode(userId: number): string {
    const row = this.db.prepare("SELECT MAX(id) as maxId FROM registered_services WHERE user_id = ?").get(userId) as any;
    const nextNum = (row?.maxId || 0) + 1;
    return `SRV-${String(nextNum).padStart(4, '0')}`;
  }

  private hydrateServices(userId: number, rows: any[], includeFinancials = true): ServiceRecord[] {
    if (!rows.length) return [];
    const ids = rows.map(r => r.id);
    const placeholders = ids.map(() => '?').join(',');

    const variantsAll = this.db.prepare(
      `SELECT * FROM service_variants WHERE service_id IN (${placeholders}) ORDER BY id ASC`
    ).all(...ids) as any[];

    const rulesAll = this.db.prepare(
      `SELECT r.*, m.name as mechanic_name FROM service_mechanic_rules r LEFT JOIN mechanics m ON m.id = r.mechanic_id WHERE r.service_id IN (${placeholders})`
    ).all(...ids) as any[];

    const usageRows = this.db.prepare(
      `SELECT service_id, COUNT(*) as cnt FROM service_os_executions WHERE user_id = ? AND service_id IN (${placeholders}) AND status != 'CANCELADO' GROUP BY service_id`
    ).all(userId, ...ids) as any[];

    const variantsByService = new Map<number, ServiceVariant[]>();
    for (const v of variantsAll) {
      const list = variantsByService.get(v.service_id) || [];
      list.push(v);
      variantsByService.set(v.service_id, list);
    }

    const rulesByService = new Map<number, ServiceMechanicRule[]>();
    for (const r of rulesAll) {
      const list = rulesByService.get(r.service_id) || [];
      list.push(r);
      rulesByService.set(r.service_id, list);
    }

    const usageMap = new Map<number, number>();
    for (const u of usageRows) usageMap.set(u.service_id, u.cnt);

    return rows.map(r => {
      const payoutMode = (r.payout_mode || 'PERCENTUAL') as PayoutMode;
      const basePrice = roundCents(Number(r.base_price) || 0);
      const promoPrice = roundCents(Number(r.promo_price) || 0);
      const payoutPercent = Number(r.payout_percent ?? 50);
      const payoutFixed = roundCents(Number(r.payout_fixed) || 0);
      const consumablesCost = roundCents(Number(r.consumables_cost) || 0);
      const otherDirectCosts = roundCents(Number(r.other_direct_costs) || 0);

      const economics = calculateServiceEconomics({
        base_price: basePrice,
        promo_price: promoPrice,
        consumables_cost: consumablesCost,
        other_direct_costs: otherDirectCosts,
        payout_mode: payoutMode,
        payout_percent: payoutPercent,
        payout_fixed: payoutFixed,
        discount_affects_payout: r.discount_affects_payout ?? 1
      });

      const rec: ServiceRecord = {
        ...r,
        code: r.code || `SRV-${String(r.id).padStart(4, '0')}`,
        base_price: basePrice,
        price: basePrice,
        min_price: roundCents(Number(r.min_price) || 0),
        promo_price: promoPrice,
        consumables_cost: includeFinancials ? consumablesCost : 0,
        other_direct_costs: includeFinancials ? otherDirectCosts : 0,
        max_discount_pct: Number(r.max_discount_pct ?? 10),
        payout_mode: payoutMode,
        payout_percent: includeFinancials ? payoutPercent : 0,
        payout_fixed: includeFinancials ? payoutFixed : 0,
        discount_affects_payout: r.discount_affects_payout ?? 1,
        active: r.active ?? 1,
        is_universal: r.is_universal ?? 1,
        estimated_minutes: Number(r.estimated_minutes) || 30,
        difficulty: r.difficulty || 'MEDIA',
        warranty_days: Number(r.warranty_days ?? 90),
        variants: (variantsByService.get(r.id) || []).map(v => ({
          ...v,
          sale_price: roundCents(Number(v.sale_price) || 0),
          payout_percent: includeFinancials ? Number(v.payout_percent ?? 50) : 0,
          payout_fixed: includeFinancials ? roundCents(Number(v.payout_fixed) || 0) : 0
        })),
        mechanic_rules: includeFinancials ? (rulesByService.get(r.id) || []) : [],
        economics: includeFinancials ? economics : {
          final_price: economics.final_price,
          mechanic_payout: 0,
          company_revenue_after_payout: 0,
          direct_costs: 0,
          contribution_margin_brl: 0,
          contribution_margin_pct: 0
        },
        os_usage_count: usageMap.get(r.id) || 0
      };
      return rec;
    });
  }

  listServices(
    userId: number,
    filters: {
      search?: string;
      category?: string;
      status?: 'all' | 'active' | 'inactive';
      payout_mode?: string;
      brand?: string;
      includeFinancials?: boolean;
    } = {}
  ): ServiceRecord[] {
    this.ensureCategoriesForUser(userId);
    const rows = this.db.prepare("SELECT * FROM registered_services WHERE user_id = ? ORDER BY id DESC").all(userId) as any[];
    let hydrated = this.hydrateServices(userId, rows, filters.includeFinancials !== false);

    if (filters.status === 'active') hydrated = hydrated.filter(s => s.active === 1);
    if (filters.status === 'inactive') hydrated = hydrated.filter(s => s.active === 0);
    if (filters.category && filters.category !== 'all') {
      const catNorm = normalizeSearchText(filters.category);
      hydrated = hydrated.filter(s => normalizeSearchText(s.category) === catNorm);
    }
    if (filters.payout_mode && filters.payout_mode !== 'all') {
      hydrated = hydrated.filter(s => s.payout_mode === filters.payout_mode);
    }
    if (filters.brand && filters.brand !== 'all') {
      const brandNorm = normalizeSearchText(filters.brand);
      hydrated = hydrated.filter(s =>
        normalizeSearchText(s.brand).includes(brandNorm) ||
        (s.variants || []).some(v => normalizeSearchText(v.brand).includes(brandNorm))
      );
    }

    if (filters.search && filters.search.trim()) {
      const scored = hydrated
        .map(s => ({ s, score: scoreSmartServiceMatch(s, filters.search!) }))
        .filter(item => item.score > 0)
        .sort((a, b) => b.score - a.score);
      return scored.map(i => i.s);
    }

    return hydrated;
  }

  getServiceById(userId: number, id: number, includeFinancials = true): ServiceRecord | null {
    const row = this.db.prepare("SELECT * FROM registered_services WHERE id = ? AND user_id = ?").get(id, userId) as any;
    if (!row) return null;
    return this.hydrateServices(userId, [row], includeFinancials)[0] || null;
  }

  createService(userId: number, payload: any, actorName = 'admin'): ServiceRecord {
    const tx = this.db.transaction(() => {
      const code = (payload.code || '').trim() || this.getNextServiceCode(userId);
      const basePrice = roundCents(Number(payload.base_price ?? payload.price ?? 0));
      const payoutMode: PayoutMode = payload.payout_mode || 'PERCENTUAL';
      const payoutPercent = payoutMode === 'PERCENTUAL' ? Number(payload.payout_percent ?? 50) : Number(payload.payout_percent ?? 50);
      const payoutFixed = roundCents(Number(payload.payout_fixed ?? 0));

      const info = this.db.prepare(`
        INSERT INTO registered_services (
          user_id, code, name, short_name, description, category, category_id, subcategory,
          brand, compatible_models, year_start, year_end, is_universal,
          estimated_minutes, difficulty, warranty_days, internal_notes, active,
          base_price, min_price, promo_price, consumables_cost, other_direct_costs,
          max_discount_pct, payout_mode, payout_percent, payout_fixed, discount_affects_payout,
          updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      `).run(
        userId,
        code,
        (payload.name || '').trim(),
        (payload.short_name || '').trim() || null,
        (payload.description || '').trim() || null,
        (payload.category || 'Outros serviços').trim(),
        payload.category_id || null,
        (payload.subcategory || '').trim() || null,
        (payload.brand || '').trim() || null,
        (payload.compatible_models || '').trim() || null,
        (payload.year_start || '').trim() || null,
        (payload.year_end || '').trim() || null,
        payload.is_universal === false || payload.is_universal === 0 ? 0 : 1,
        Number(payload.estimated_minutes) || 30,
        payload.difficulty || 'MEDIA',
        Number(payload.warranty_days ?? 90),
        (payload.internal_notes || '').trim() || null,
        payload.active === false || payload.active === 0 ? 0 : 1,
        basePrice,
        roundCents(Number(payload.min_price ?? 0)),
        roundCents(Number(payload.promo_price ?? 0)),
        roundCents(Number(payload.consumables_cost ?? 0)),
        roundCents(Number(payload.other_direct_costs ?? 0)),
        Number(payload.max_discount_pct ?? 10),
        payoutMode,
        payoutPercent,
        payoutFixed,
        payload.discount_affects_payout === false || payload.discount_affects_payout === 0 ? 0 : 1
      );

      const newId = parseInt(info.lastInsertRowid.toString(), 10);

      // Salva variações se enviadas
      if (Array.isArray(payload.variants)) {
        this.replaceVariants(userId, newId, code, payload.variants);
      }

      // Salva regras personalizadas por mecânico
      if (Array.isArray(payload.mechanic_rules)) {
        this.replaceMechanicRules(userId, newId, payload.mechanic_rules);
      }

      // Registra criação no histórico de preços
      this.db.prepare(`
        INSERT INTO service_price_history (
          service_id, user_id, previous_price, new_price, previous_payout_summary, new_payout_summary, changed_by, reason
        ) VALUES (?, ?, 0, ?, 'Novo cadastro', ?, ?, ?)
      `).run(
        newId,
        userId,
        basePrice,
        formatPayoutSummary(payoutMode, payoutPercent, payoutFixed),
        actorName,
        'Cadastro inicial do serviço'
      );

      return newId;
    });

    const newId = tx();
    return this.getServiceById(userId, newId, true)!;
  }

  updateService(userId: number, id: number, payload: any, actorName = 'admin', reason = 'Edição manual'): ServiceRecord {
    const existing = this.getServiceById(userId, id, true);
    if (!existing) throw new Error('Serviço não encontrado');

    const tx = this.db.transaction(() => {
      const code = (payload.code || existing.code || `SRV-${String(id).padStart(4, '0')}`).trim();
      const basePrice = roundCents(Number(payload.base_price ?? payload.price ?? existing.base_price));
      const payoutMode: PayoutMode = payload.payout_mode || existing.payout_mode || 'PERCENTUAL';
      const payoutPercent = Number(payload.payout_percent ?? existing.payout_percent ?? 50);
      const payoutFixed = roundCents(Number(payload.payout_fixed ?? existing.payout_fixed ?? 0));

      this.db.prepare(`
        UPDATE registered_services SET
          code = ?, name = ?, short_name = ?, description = ?, category = ?, category_id = ?, subcategory = ?,
          brand = ?, compatible_models = ?, year_start = ?, year_end = ?, is_universal = ?,
          estimated_minutes = ?, difficulty = ?, warranty_days = ?, internal_notes = ?, active = ?,
          base_price = ?, min_price = ?, promo_price = ?, consumables_cost = ?, other_direct_costs = ?,
          max_discount_pct = ?, payout_mode = ?, payout_percent = ?, payout_fixed = ?, discount_affects_payout = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND user_id = ?
      `).run(
        code,
        (payload.name ?? existing.name).trim(),
        (payload.short_name ?? existing.short_name ?? '').trim() || null,
        (payload.description ?? existing.description ?? '').trim() || null,
        (payload.category ?? existing.category ?? 'Outros serviços').trim(),
        payload.category_id !== undefined ? payload.category_id : (existing.category_id ?? null),
        (payload.subcategory ?? existing.subcategory ?? '').trim() || null,
        (payload.brand ?? existing.brand ?? '').trim() || null,
        (payload.compatible_models ?? existing.compatible_models ?? '').trim() || null,
        (payload.year_start ?? existing.year_start ?? '').trim() || null,
        (payload.year_end ?? existing.year_end ?? '').trim() || null,
        payload.is_universal !== undefined ? (payload.is_universal ? 1 : 0) : existing.is_universal,
        Number(payload.estimated_minutes ?? existing.estimated_minutes ?? 30),
        payload.difficulty ?? existing.difficulty ?? 'MEDIA',
        Number(payload.warranty_days ?? existing.warranty_days ?? 90),
        (payload.internal_notes ?? existing.internal_notes ?? '').trim() || null,
        payload.active !== undefined ? (payload.active ? 1 : 0) : existing.active,
        basePrice,
        roundCents(Number(payload.min_price ?? existing.min_price ?? 0)),
        roundCents(Number(payload.promo_price ?? existing.promo_price ?? 0)),
        roundCents(Number(payload.consumables_cost ?? existing.consumables_cost ?? 0)),
        roundCents(Number(payload.other_direct_costs ?? existing.other_direct_costs ?? 0)),
        Number(payload.max_discount_pct ?? existing.max_discount_pct ?? 10),
        payoutMode,
        payoutPercent,
        payoutFixed,
        payload.discount_affects_payout !== undefined ? (payload.discount_affects_payout ? 1 : 0) : existing.discount_affects_payout,
        id,
        userId
      );

      if (Array.isArray(payload.variants)) {
        this.replaceVariants(userId, id, code, payload.variants);
      }
      if (Array.isArray(payload.mechanic_rules)) {
        this.replaceMechanicRules(userId, id, payload.mechanic_rules);
      }

      const prevSummary = formatPayoutSummary(existing.payout_mode, existing.payout_percent, existing.payout_fixed);
      const newSummary = formatPayoutSummary(payoutMode, payoutPercent, payoutFixed);
      if (existing.base_price !== basePrice || prevSummary !== newSummary) {
        this.db.prepare(`
          INSERT INTO service_price_history (
            service_id, user_id, previous_price, new_price, previous_payout_summary, new_payout_summary, changed_by, reason
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, userId, existing.base_price, basePrice, prevSummary, newSummary, actorName, reason || 'Alteração cadastral');
      }
    });

    tx();
    return this.getServiceById(userId, id, true)!;
  }

  private replaceVariants(userId: number, serviceId: number, parentCode: string, variants: any[]) {
    this.db.prepare("DELETE FROM service_variants WHERE service_id = ? AND user_id = ?").run(serviceId, userId);
    const insert = this.db.prepare(`
      INSERT INTO service_variants (
        service_id, user_id, code, brand, model, application_label,
        sale_price, payout_mode, payout_percent, payout_fixed, estimated_minutes, active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    variants.forEach((v, idx) => {
      if (!v || !String(v.model || v.application_label || '').trim()) return;
      const vCode = (v.code || '').trim() || `${parentCode}-V${idx + 1}`;
      insert.run(
        serviceId,
        userId,
        vCode,
        (v.brand || '').trim() || null,
        (v.model || v.application_label || '').trim(),
        (v.application_label || `${v.brand || ''} ${v.model || ''}`).trim(),
        roundCents(Number(v.sale_price ?? v.price ?? 0)),
        v.payout_mode || 'PERCENTUAL',
        Number(v.payout_percent ?? 50),
        roundCents(Number(v.payout_fixed ?? 0)),
        Number(v.estimated_minutes) || 30,
        v.active === false || v.active === 0 ? 0 : 1
      );
    });
  }

  private replaceMechanicRules(userId: number, serviceId: number, rules: any[]) {
    this.db.prepare("DELETE FROM service_mechanic_rules WHERE service_id = ? AND user_id = ?").run(serviceId, userId);
    const insert = this.db.prepare(`
      INSERT INTO service_mechanic_rules (
        service_id, mechanic_id, user_id, payout_mode, payout_percent, payout_fixed
      ) VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const r of rules) {
      if (!r || !r.mechanic_id) continue;
      insert.run(
        serviceId,
        Number(r.mechanic_id),
        userId,
        r.payout_mode || 'PERCENTUAL',
        Number(r.payout_percent ?? 50),
        roundCents(Number(r.payout_fixed ?? 0))
      );
    }
  }

  duplicateService(userId: number, id: number, actorName = 'admin'): ServiceRecord {
    const existing = this.getServiceById(userId, id, true);
    if (!existing) throw new Error('Serviço não encontrado');
    return this.createService(userId, {
      ...existing,
      code: this.getNextServiceCode(userId),
      name: `${existing.name} (Cópia)`,
      variants: (existing.variants || []).map(v => ({ ...v, code: undefined })),
      mechanic_rules: existing.mechanic_rules || []
    }, actorName);
  }

  toggleServiceStatus(userId: number, id: number): ServiceRecord {
    const existing = this.getServiceById(userId, id, true);
    if (!existing) throw new Error('Serviço não encontrado');
    const nextActive = existing.active === 1 ? 0 : 1;
    this.db.prepare("UPDATE registered_services SET active = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?")
      .run(nextActive, id, userId);
    return this.getServiceById(userId, id, true)!;
  }

  deleteService(userId: number, id: number): { deleted: boolean; reason?: string } {
    const usageCount = (this.db.prepare(
      "SELECT COUNT(*) as c FROM service_os_executions WHERE user_id = ? AND service_id = ?"
    ).get(userId, id) as any)?.c || 0;

    if (usageCount > 0) {
      return {
        deleted: false,
        reason: `Este serviço possui ${usageCount} registro(s) em ordens de serviço e não pode ser excluído definitivamente. Utilize a opção Inativar.`
      };
    }

    // Também checa se o nome do serviço existe no histórico de sales (is_os = 1)
    const srv = this.db.prepare("SELECT name FROM registered_services WHERE id = ? AND user_id = ?").get(id, userId) as any;
    if (srv?.name) {
      const inSales = (this.db.prepare(
        "SELECT COUNT(*) as c FROM sales WHERE user_id = ? AND is_os = 1 AND items LIKE ?"
      ).get(userId, `%${srv.name}%`) as any)?.c || 0;
      if (inSales > 0) {
        return {
          deleted: false,
          reason: `Este serviço possui histórico em ${inSales} ordem(ns) de serviço. Para preservar o histórico, inative o serviço em vez de excluir.`
        };
      }
    }

    this.db.prepare("DELETE FROM registered_services WHERE id = ? AND user_id = ?").run(id, userId);
    return { deleted: true };
  }

  getPriceHistory(userId: number, serviceId?: number) {
    if (serviceId) {
      return this.db.prepare(`
        SELECT h.*, s.name as service_name, s.code as service_code
        FROM service_price_history h
        LEFT JOIN registered_services s ON s.id = h.service_id
        WHERE h.user_id = ? AND h.service_id = ?
        ORDER BY h.created_at DESC, h.id DESC
      `).all(userId, serviceId);
    }
    return this.db.prepare(`
      SELECT h.*, s.name as service_name, s.code as service_code
      FROM service_price_history h
      LEFT JOIN registered_services s ON s.id = h.service_id
      WHERE h.user_id = ?
      ORDER BY h.created_at DESC, h.id DESC
      LIMIT 200
    `).all(userId);
  }

  // =========================================================================
  // CATEGORIAS
  // =========================================================================
  listCategories(userId: number) {
    this.ensureCategoriesForUser(userId);
    const rows = this.db.prepare("SELECT * FROM service_categories WHERE user_id = ? ORDER BY sort_order ASC, name ASC").all(userId) as any[];
    return rows.map(r => ({
      ...r,
      subcategories: (() => {
        try { return JSON.parse(r.subcategories_json || '[]'); } catch { return []; }
      })()
    }));
  }

  createCategory(userId: number, payload: { name: string; icon?: string; subcategories?: string[]; sort_order?: number }) {
    const maxOrder = (this.db.prepare("SELECT MAX(sort_order) as m FROM service_categories WHERE user_id = ?").get(userId) as any)?.m || 0;
    const info = this.db.prepare(
      "INSERT INTO service_categories (user_id, name, icon, subcategories_json, sort_order, active) VALUES (?, ?, ?, ?, ?, 1)"
    ).run(
      userId,
      payload.name.trim(),
      payload.icon || 'Wrench',
      JSON.stringify(payload.subcategories || []),
      payload.sort_order ?? (maxOrder + 1)
    );
    return { id: parseInt(info.lastInsertRowid.toString(), 10) };
  }

  updateCategory(userId: number, id: number, payload: { name?: string; icon?: string; subcategories?: string[]; sort_order?: number; active?: number | boolean }) {
    const existing = this.db.prepare("SELECT * FROM service_categories WHERE id = ? AND user_id = ?").get(id, userId) as any;
    if (!existing) throw new Error('Categoria não encontrada');
    this.db.prepare(
      "UPDATE service_categories SET name = ?, icon = ?, subcategories_json = ?, sort_order = ?, active = ? WHERE id = ? AND user_id = ?"
    ).run(
      (payload.name ?? existing.name).trim(),
      payload.icon ?? existing.icon,
      payload.subcategories !== undefined ? JSON.stringify(payload.subcategories) : existing.subcategories_json,
      payload.sort_order ?? existing.sort_order,
      payload.active !== undefined ? (payload.active ? 1 : 0) : existing.active,
      id,
      userId
    );
    return { success: true };
  }

  // =========================================================================
  // CONFERÊNCIA DE MIGRAÇÃO DE REPASSES ANTIGOS (fixed_services)
  // =========================================================================
  listLegacyRepasses(userId: number) {
    const fixed = this.db.prepare("SELECT * FROM fixed_services WHERE user_id = ? ORDER BY id ASC").all(userId) as any[];
    const services = this.listServices(userId, { includeFinancials: true });

    return fixed.map(fs => {
      const suggestions = services
        .map(s => ({ id: s.id, code: s.code, name: s.name, base_price: s.base_price, score: scoreSmartServiceMatch(s, fs.name) }))
        .filter(x => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 3);

      return {
        ...fs,
        migration_status: fs.migration_status || (fs.migrated_to_service_id ? 'MIGRADO_MANUAL' : 'PENDENTE'),
        suggestions
      };
    });
  }

  linkLegacyRepasse(userId: number, fixedServiceId: number, targetServiceId: number, actorName = 'admin') {
    const fs = this.db.prepare("SELECT * FROM fixed_services WHERE id = ? AND user_id = ?").get(fixedServiceId, userId) as any;
    if (!fs) throw new Error('Repasse antigo não encontrado');
    const target = this.getServiceById(userId, targetServiceId, true);
    if (!target) throw new Error('Serviço de destino não encontrado');

    this.updateService(userId, targetServiceId, {
      payout_mode: 'FIXO',
      payout_fixed: roundCents(Number(fs.payout) || 0),
      base_price: target.base_price > 0 ? target.base_price : roundCents(Number(fs.price) || 0)
    }, actorName, `Associação manual do repasse legado "${fs.name}"`);

    this.db.prepare("UPDATE registered_services SET legacy_fixed_service_id = ? WHERE id = ? AND user_id = ?")
      .run(fixedServiceId, targetServiceId, userId);

    this.db.prepare("UPDATE fixed_services SET migrated_to_service_id = ?, migration_status = 'MIGRADO_MANUAL' WHERE id = ? AND user_id = ?")
      .run(targetServiceId, fixedServiceId, userId);

    return { success: true };
  }

  convertLegacyRepasseToService(userId: number, fixedServiceId: number, actorName = 'admin') {
    const fs = this.db.prepare("SELECT * FROM fixed_services WHERE id = ? AND user_id = ?").get(fixedServiceId, userId) as any;
    if (!fs) throw new Error('Repasse antigo não encontrado');

    const created = this.createService(userId, {
      name: fs.name,
      category: 'Outros serviços',
      base_price: roundCents(Number(fs.price) || Number(fs.payout) * 2 || 0),
      payout_mode: 'FIXO',
      payout_fixed: roundCents(Number(fs.payout) || 0)
    }, actorName);

    this.db.prepare("UPDATE registered_services SET legacy_fixed_service_id = ? WHERE id = ? AND user_id = ?")
      .run(fixedServiceId, created.id, userId);

    this.db.prepare("UPDATE fixed_services SET migrated_to_service_id = ?, migration_status = 'CONVERTIDO' WHERE id = ? AND user_id = ?")
      .run(created.id, fixedServiceId, userId);

    return created;
  }

  // =========================================================================
  // REAJUSTE DE PREÇOS EM LOTE
  // =========================================================================
  private selectServicesForBatch(userId: number, filter: {
    scope: 'selected' | 'all' | 'category' | 'brand';
    service_ids?: number[];
    category?: string;
    brand?: string;
  }): ServiceRecord[] {
    const all = this.listServices(userId, { includeFinancials: true });
    if (filter.scope === 'selected') {
      const idSet = new Set((filter.service_ids || []).map(Number));
      return all.filter(s => idSet.has(s.id));
    }
    if (filter.scope === 'category' && filter.category) {
      const norm = normalizeSearchText(filter.category);
      return all.filter(s => normalizeSearchText(s.category) === norm);
    }
    if (filter.scope === 'brand' && filter.brand) {
      const norm = normalizeSearchText(filter.brand);
      return all.filter(s =>
        normalizeSearchText(s.brand).includes(norm) ||
        normalizeSearchText(s.compatible_models).includes(norm) ||
        (s.variants || []).some(v => normalizeSearchText(v.brand).includes(norm) || normalizeSearchText(v.model).includes(norm))
      );
    }
    return all;
  }

  previewBatchAdjust(userId: number, config: {
    scope: 'selected' | 'all' | 'category' | 'brand';
    service_ids?: number[];
    category?: string;
    brand?: string;
    price_action: 'none' | 'increase_pct' | 'decrease_pct' | 'increase_fixed' | 'decrease_fixed';
    price_value: number;
    rounding?: 'none' | 'nearest_1' | 'nearest_5' | 'nearest_10' | 'end_90';
    payout_percent_new?: number | null;
    payout_fixed_action?: 'none' | 'increase_pct' | 'increase_fixed' | 'set_fixed';
    payout_fixed_value?: number;
    authorize_fixed_payout_change?: boolean;
  }) {
    const targets = this.selectServicesForBatch(userId, config);
    const val = Number(config.price_value) || 0;

    return targets.map(s => {
      let newPrice = s.base_price;
      if (config.price_action === 'increase_pct') newPrice = s.base_price * (1 + val / 100);
      else if (config.price_action === 'decrease_pct') newPrice = s.base_price * (1 - val / 100);
      else if (config.price_action === 'increase_fixed') newPrice = s.base_price + val;
      else if (config.price_action === 'decrease_fixed') newPrice = Math.max(0, s.base_price - val);
      newPrice = applyRounding(newPrice, config.rounding);

      let newPayoutPercent = s.payout_percent;
      let newPayoutFixed = s.payout_fixed;

      if (s.payout_mode === 'PERCENTUAL' && config.payout_percent_new !== null && config.payout_percent_new !== undefined && config.payout_percent_new !== ('' as any)) {
        newPayoutPercent = Math.max(0, Math.min(100, Number(config.payout_percent_new)));
      }

      // Nunca altera repasses fixos sem autorização explícita do administrador
      if (s.payout_mode === 'FIXO' && config.authorize_fixed_payout_change && config.payout_fixed_action && config.payout_fixed_action !== 'none') {
        const fv = Number(config.payout_fixed_value) || 0;
        if (config.payout_fixed_action === 'increase_pct') newPayoutFixed = roundCents(s.payout_fixed * (1 + fv / 100));
        else if (config.payout_fixed_action === 'increase_fixed') newPayoutFixed = roundCents(Math.max(0, s.payout_fixed + fv));
        else if (config.payout_fixed_action === 'set_fixed') newPayoutFixed = roundCents(Math.max(0, fv));
      }

      const prevEcon = s.economics!;
      const nextEcon = calculateServiceEconomics({
        base_price: newPrice,
        consumables_cost: s.consumables_cost,
        other_direct_costs: s.other_direct_costs,
        payout_mode: s.payout_mode,
        payout_percent: newPayoutPercent,
        payout_fixed: newPayoutFixed,
        discount_affects_payout: s.discount_affects_payout
      });

      return {
        id: s.id,
        code: s.code,
        name: s.name,
        category: s.category,
        payout_mode: s.payout_mode,
        previous_price: s.base_price,
        new_price: newPrice,
        previous_payout: prevEcon.mechanic_payout,
        new_payout: nextEcon.mechanic_payout,
        new_payout_percent: newPayoutPercent,
        new_payout_fixed: newPayoutFixed,
        previous_company_revenue: prevEcon.company_revenue_after_payout,
        new_company_revenue: nextEcon.company_revenue_after_payout
      };
    });
  }

  applyBatchAdjust(userId: number, config: any, actorName = 'admin') {
    const preview = this.previewBatchAdjust(userId, config);
    const reason = (config.reason || 'Reajuste de preços em lote').trim();

    const tx = this.db.transaction(() => {
      let updatedCount = 0;
      for (const item of preview) {
        const changed =
          item.previous_price !== item.new_price ||
          item.previous_payout !== item.new_payout;
        if (!changed) continue;

        this.updateService(userId, item.id, {
          base_price: item.new_price,
          payout_percent: item.new_payout_percent,
          payout_fixed: item.new_payout_fixed
        }, actorName, reason);
        updatedCount++;
      }
      return updatedCount;
    });

    const updatedCount = tx();
    return { updatedCount, preview };
  }

  // =========================================================================
  // EXECUÇÕES EM ORDENS DE SERVIÇO (SNAPSHOT IMUTÁVEL + RATEIO ENTRE MECÂNICOS)
  // =========================================================================
  recordOSExecutions(
    userId: number,
    saleId: string,
    executions: {
      service_id?: number | null;
      variant_id?: number | null;
      service_name: string;
      variant_label?: string;
      category?: string;
      quantity?: number;
      unit_price: number;
      discount_value?: number;
      payout_mode?: PayoutMode;
      payout_percent?: number;
      payout_fixed?: number;
      consumables_cost?: number;
      other_direct_costs?: number;
      discount_affects_payout?: number | boolean;
      estimated_minutes?: number;
      actual_minutes?: number | null;
      mechanics?: { mechanic_id: number; mechanic_name?: string; share_percent?: number }[];
    }[]
  ) {
    const settings = this.getSettings(userId);
    const tx = this.db.transaction(() => {
      // Remove execuções anteriores desta mesma OS (em caso de edição da OS) para evitar duplicidade
      this.db.prepare("DELETE FROM service_os_executions WHERE user_id = ? AND sale_id = ?").run(userId, saleId);

      const insert = this.db.prepare(`
        INSERT INTO service_os_executions (
          user_id, sale_id, service_id, variant_id, service_name_snapshot, variant_label_snapshot,
          category_snapshot, quantity, unit_price_snapshot, discount_value, final_price,
          payout_mode_snapshot, payout_percent_snapshot, payout_fixed_snapshot,
          total_payout, company_revenue, direct_costs, estimated_minutes_snapshot, actual_minutes,
          mechanics_split_json, status, commission_release_rule
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ATIVO', ?)
      `);

      const saved: any[] = [];
      for (const ex of executions) {
        const qty = Math.max(1, Number(ex.quantity) || 1);
        let serviceRecord: ServiceRecord | null = null;
        if (ex.service_id) serviceRecord = this.getServiceById(userId, Number(ex.service_id), true);

        const payoutMode: PayoutMode = ex.payout_mode || serviceRecord?.payout_mode || 'PERCENTUAL';
        const payoutPercent = ex.payout_percent ?? serviceRecord?.payout_percent ?? 50;
        const payoutFixed = ex.payout_fixed ?? serviceRecord?.payout_fixed ?? 0;

        // Se for PERSONALIZADO e houver 1 mecânico principal, busca a regra dele
        let mechRule: ServiceMechanicRule | null = null;
        if (payoutMode === 'PERSONALIZADO' && serviceRecord && ex.mechanics && ex.mechanics.length > 0) {
          mechRule = (serviceRecord.mechanic_rules || []).find(r => r.mechanic_id === Number(ex.mechanics![0].mechanic_id)) || null;
        }

        const econ = calculateServiceEconomics({
          base_price: roundCents((Number(ex.unit_price) || 0) * qty),
          discount_value: roundCents(Number(ex.discount_value) || 0),
          consumables_cost: roundCents((Number(ex.consumables_cost ?? serviceRecord?.consumables_cost ?? 0)) * qty),
          other_direct_costs: roundCents((Number(ex.other_direct_costs ?? serviceRecord?.other_direct_costs ?? 0)) * qty),
          payout_mode: payoutMode,
          payout_percent: payoutPercent,
          payout_fixed: roundCents(payoutFixed * qty),
          discount_affects_payout: ex.discount_affects_payout ?? serviceRecord?.discount_affects_payout ?? 1,
          mechanic_rule: mechRule
        });

        const split = distributeMechanicPayout(econ.mechanic_payout, ex.mechanics || []);

        const info = insert.run(
          userId,
          saleId,
          ex.service_id || null,
          ex.variant_id || null,
          ex.service_name || serviceRecord?.name || 'Serviço',
          ex.variant_label || null,
          ex.category || serviceRecord?.category || 'Outros serviços',
          qty,
          roundCents(Number(ex.unit_price) || 0),
          roundCents(Number(ex.discount_value) || 0),
          econ.final_price,
          payoutMode,
          payoutPercent,
          roundCents(payoutFixed),
          econ.mechanic_payout,
          econ.company_revenue_after_payout,
          econ.direct_costs,
          Number(ex.estimated_minutes ?? serviceRecord?.estimated_minutes ?? 30),
          ex.actual_minutes ?? null,
          JSON.stringify(split),
          settings.commission_release_trigger
        );
        saved.push({ id: parseInt(info.lastInsertRowid.toString(), 10), ...econ, split });
      }
      return saved;
    });

    return tx();
  }

  cancelOSExecutions(userId: number, saleId: string) {
    this.db.prepare("UPDATE service_os_executions SET status = 'CANCELADO' WHERE user_id = ? AND sale_id = ?")
      .run(userId, saleId);
    return { success: true };
  }

  // =========================================================================
  // INDICADORES REAIS (KPIs) — ZERO DADOS FICTÍCIOS
  // =========================================================================
  getKPIs(userId: number, filters: { startDate?: string; endDate?: string; mechanicId?: number | null } = {}) {
    const allServices = this.db.prepare("SELECT id, active FROM registered_services WHERE user_id = ?").all(userId) as any[];
    const totalServices = allServices.length;
    const activeServices = allServices.filter(s => (s.active ?? 1) === 1).length;
    const inactiveServices = totalServices - activeServices;

    // Default: mês atual se não passar período
    const now = new Date();
    const defaultStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
    const startDate = filters.startDate || defaultStart;
    const endDate = filters.endDate || now.toISOString().slice(0, 10);

    // 1. Execuções registradas na tabela nova service_os_executions
    const execRows = this.db.prepare(`
      SELECT e.*, s.status as os_status, s.payment_status as os_payment_status, s.date as os_date
      FROM service_os_executions e
      LEFT JOIN sales s ON s.id = e.sale_id
      WHERE e.user_id = ?
        AND e.status != 'CANCELADO'
        AND date(COALESCE(s.date, e.created_at)) >= date(?)
        AND date(COALESCE(s.date, e.created_at)) <= date(?)
    `).all(userId, startDate, endDate) as any[];

    const recordedSaleIds = new Set(execRows.map(e => e.sale_id).filter(Boolean));

    // 2. Fallback para OS legadas (em sales com is_os = 1) que ainda não têm linhas em service_os_executions
    // Evita duplicidade excluindo sale_ids já contabilizados em service_os_executions!
    const legacySales = this.db.prepare(`
      SELECT id, date, labor_value, commission, mechanic_id, items, status, payment_status
      FROM sales
      WHERE user_id = ?
        AND is_os = 1
        AND COALESCE(status, '') != 'Cancelado'
        AND date(date) >= date(?)
        AND date(date) <= date(?)
    `).all(userId, startDate, endDate) as any[];

    let executedCount = 0;
    let laborRevenue = 0;
    let totalPayouts = 0;
    const freqMap = new Map<string, number>();

    for (const ex of execRows) {
      const splits: any[] = (() => { try { return JSON.parse(ex.mechanics_split_json || '[]'); } catch { return []; } })();
      if (filters.mechanicId) {
        const mechEntry = splits.find(sp => Number(sp.mechanic_id) === Number(filters.mechanicId));
        if (!mechEntry) continue;
        executedCount += Number(ex.quantity) || 1;
        const shareRatio = (Number(mechEntry.share_percent) || 100) / 100;
        laborRevenue += roundCents((Number(ex.final_price) || 0) * shareRatio);
        totalPayouts += roundCents(Number(mechEntry.payout_amount) || 0);
      } else {
        executedCount += Number(ex.quantity) || 1;
        laborRevenue += roundCents(Number(ex.final_price) || 0);
        totalPayouts += roundCents(Number(ex.total_payout) || 0);
      }
      const key = ex.service_name_snapshot || 'Serviço';
      freqMap.set(key, (freqMap.get(key) || 0) + (Number(ex.quantity) || 1));
    }

    for (const sale of legacySales) {
      if (recordedSaleIds.has(sale.id)) continue;
      if (filters.mechanicId && Number(sale.mechanic_id) !== Number(filters.mechanicId)) continue;

      let saleLabor = Number(sale.labor_value) || 0;
      const saleComm = Number(sale.commission) || 0;
      let saleItemsCount = 0;

      try {
        const items = typeof sale.items === 'string' ? JSON.parse(sale.items) : (sale.items || []);
        for (const it of items) {
          if (it.type === 'service' || it.is_service || it.category === 'Serviço') {
            const qty = Number(it.quantity) || 1;
            const sub = (Number(it.price) || 0) * qty;
            if (saleLabor === 0) saleLabor += sub;
            saleItemsCount += qty;
            const label = it.description || it.name || 'Serviço';
            freqMap.set(label, (freqMap.get(label) || 0) + qty);
          }
        }
      } catch {}

      if (saleLabor > 0 || saleItemsCount > 0) {
        executedCount += saleItemsCount > 0 ? saleItemsCount : 1;
        laborRevenue += roundCents(saleLabor);
        totalPayouts += roundCents(saleComm);
      }
    }

    laborRevenue = roundCents(laborRevenue);
    totalPayouts = roundCents(totalPayouts);
    const companyRevenueAfterPayout = roundCents(laborRevenue - totalPayouts);
    const averageTicket = executedCount > 0 ? roundCents(laborRevenue / executedCount) : 0;

    let mostPerformedService: { name: string; count: number } | null = null;
    for (const [name, count] of freqMap.entries()) {
      if (!mostPerformedService || count > mostPerformedService.count) {
        mostPerformedService = { name, count };
      }
    }

    return {
      period: { startDate, endDate },
      total_services: totalServices,
      active_services: activeServices,
      inactive_services: inactiveServices,
      executed_in_period: executedCount,
      labor_revenue: laborRevenue,
      total_payouts: totalPayouts,
      company_revenue_after_payout: companyRevenueAfterPayout,
      average_ticket: averageTicket,
      most_performed_service: mostPerformedService
    };
  }

  // =========================================================================
  // COMISSÕES E FINANCEIRO POR MECÂNICO
  // =========================================================================
  getSettings(userId: number): { commission_release_trigger: CommissionReleaseRule; default_payout_percent: number } {
    const row = this.db.prepare("SELECT * FROM service_settings WHERE user_id = ?").get(userId) as any;
    if (!row) {
      return { commission_release_trigger: 'OS_PAGA', default_payout_percent: 50 };
    }
    return {
      commission_release_trigger: (row.commission_release_trigger || 'OS_PAGA') as CommissionReleaseRule,
      default_payout_percent: Number(row.default_payout_percent ?? 50)
    };
  }

  updateSettings(userId: number, payload: { commission_release_trigger?: CommissionReleaseRule; default_payout_percent?: number }) {
    const current = this.getSettings(userId);
    const trigger = payload.commission_release_trigger || current.commission_release_trigger;
    const pct = payload.default_payout_percent ?? current.default_payout_percent;
    this.db.prepare(`
      INSERT INTO service_settings (user_id, commission_release_trigger, default_payout_percent, updated_at)
      VALUES (?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(user_id) DO UPDATE SET
        commission_release_trigger = excluded.commission_release_trigger,
        default_payout_percent = excluded.default_payout_percent,
        updated_at = CURRENT_TIMESTAMP
    `).run(userId, trigger, pct);
    return this.getSettings(userId);
  }

  getCommissionsSummary(userId: number, filters: { startDate?: string; endDate?: string; mechanicId?: number | null } = {}) {
    const settings = this.getSettings(userId);
    const now = new Date();
    const startDate = filters.startDate || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
    const endDate = filters.endDate || now.toISOString().slice(0, 10);

    const mechanics = this.db.prepare("SELECT * FROM mechanics WHERE user_id = ? ORDER BY name ASC").all(userId) as any[];
    const byMech = new Map<number, any>();
    for (const m of mechanics) {
      if (filters.mechanicId && Number(m.id) !== Number(filters.mechanicId)) continue;
      byMech.set(m.id, {
        mechanic_id: m.id,
        mechanic_name: m.name,
        active: m.active,
        services_count: 0,
        labor_produced: 0,
        percent_commissions: 0,
        fixed_payouts: 0,
        total_earned: 0,
        adjustments: 0,
        paid_amount: 0,
        pending_amount: 0
      });
    }

    const isEligible = (osStatus?: string, paymentStatus?: string) => {
      if (settings.commission_release_trigger === 'OS_CRIADA') return true;
      if (settings.commission_release_trigger === 'OS_FINALIZADA') {
        return ['Pronto', 'Entregue', 'Finalizado', 'Concluído'].includes(osStatus || '') || paymentStatus === 'Pago';
      }
      // OS_PAGA
      return paymentStatus === 'Pago' || !osStatus;
    };

    const execRows = this.db.prepare(`
      SELECT e.*, s.status as os_status, s.payment_status as os_payment_status, s.date as os_date
      FROM service_os_executions e
      LEFT JOIN sales s ON s.id = e.sale_id
      WHERE e.user_id = ?
        AND e.status != 'CANCELADO'
        AND date(COALESCE(s.date, e.created_at)) >= date(?)
        AND date(COALESCE(s.date, e.created_at)) <= date(?)
    `).all(userId, startDate, endDate) as any[];

    const recordedSaleIds = new Set(execRows.map(e => e.sale_id).filter(Boolean));

    for (const ex of execRows) {
      if (ex.sale_id && !isEligible(ex.os_status, ex.os_payment_status)) continue;
      const splits: any[] = (() => { try { return JSON.parse(ex.mechanics_split_json || '[]'); } catch { return []; } })();
      for (const sp of splits) {
        const entry = byMech.get(Number(sp.mechanic_id));
        if (!entry) continue;
        const shareRatio = (Number(sp.share_percent) || 100) / 100;
        entry.services_count += Number(ex.quantity) || 1;
        entry.labor_produced = roundCents(entry.labor_produced + (Number(ex.final_price) || 0) * shareRatio);
        const payout = roundCents(Number(sp.payout_amount) || 0);
        if (ex.payout_mode_snapshot === 'FIXO') {
          entry.fixed_payouts = roundCents(entry.fixed_payouts + payout);
        } else {
          entry.percent_commissions = roundCents(entry.percent_commissions + payout);
        }
        entry.total_earned = roundCents(entry.total_earned + payout);
      }
    }

    // OS legadas sem duplicidade
    const legacySales = this.db.prepare(`
      SELECT id, date, labor_value, commission, mechanic_id, status, payment_status
      FROM sales
      WHERE user_id = ? AND is_os = 1 AND COALESCE(status, '') != 'Cancelado'
        AND date(date) >= date(?) AND date(date) <= date(?)
    `).all(userId, startDate, endDate) as any[];

    for (const sale of legacySales) {
      if (recordedSaleIds.has(sale.id)) continue;
      if (!isEligible(sale.status, sale.payment_status)) continue;
      const entry = byMech.get(Number(sale.mechanic_id));
      if (!entry) continue;
      const comm = roundCents(Number(sale.commission) || 0);
      const labor = roundCents(Number(sale.labor_value) || 0);
      if (labor > 0 || comm > 0) {
        entry.services_count += 1;
        entry.labor_produced = roundCents(entry.labor_produced + labor);
        entry.percent_commissions = roundCents(entry.percent_commissions + comm);
        entry.total_earned = roundCents(entry.total_earned + comm);
      }
    }

    // Pagamentos, ajustes e estornos
    const payments = this.db.prepare(`
      SELECT p.*, m.name as mechanic_name
      FROM service_commission_payments p
      LEFT JOIN mechanics m ON m.id = p.mechanic_id
      WHERE p.user_id = ?
        AND date(p.created_at) >= date(?) AND date(p.created_at) <= date(?)
      ORDER BY p.created_at DESC, p.id DESC
    `).all(userId, startDate, endDate) as any[];

    for (const p of payments) {
      const entry = byMech.get(Number(p.mechanic_id));
      if (!entry) continue;
      const amt = roundCents(Number(p.amount) || 0);
      if (p.type === 'PAGAMENTO') {
        entry.paid_amount = roundCents(entry.paid_amount + amt);
      } else if (p.type === 'ESTORNO') {
        entry.adjustments = roundCents(entry.adjustments - Math.abs(amt));
      } else {
        entry.adjustments = roundCents(entry.adjustments + amt);
      }
    }

    const summary = Array.from(byMech.values()).map(m => ({
      ...m,
      pending_amount: roundCents(Math.max(0, m.total_earned + m.adjustments - m.paid_amount))
    }));

    return {
      period: { startDate, endDate },
      settings,
      mechanics: summary,
      payments: filters.mechanicId ? payments.filter(p => Number(p.mechanic_id) === Number(filters.mechanicId)) : payments
    };
  }

  recordCommissionPayment(userId: number, payload: {
    mechanic_id: number;
    amount: number;
    type: 'PAGAMENTO' | 'AJUSTE' | 'ESTORNO';
    notes?: string;
    reference_period?: string;
  }, actorName = 'admin') {
    const info = this.db.prepare(`
      INSERT INTO service_commission_payments (user_id, mechanic_id, amount, type, notes, reference_period, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      userId,
      Number(payload.mechanic_id),
      roundCents(Number(payload.amount) || 0),
      payload.type || 'PAGAMENTO',
      (payload.notes || '').trim() || null,
      payload.reference_period || null,
      actorName
    );
    return { id: parseInt(info.lastInsertRowid.toString(), 10) };
  }

  // =========================================================================
  // RELATÓRIOS DE DESEMPENHO
  // =========================================================================
  getReports(userId: number, filters: { startDate?: string; endDate?: string; category?: string; serviceId?: number | null; mechanicId?: number | null } = {}) {
    const now = new Date();
    const startDate = filters.startDate || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
    const endDate = filters.endDate || now.toISOString().slice(0, 10);

    const services = this.listServices(userId, { includeFinancials: true });
    const execRows = this.db.prepare(`
      SELECT e.*, s.date as os_date
      FROM service_os_executions e
      LEFT JOIN sales s ON s.id = e.sale_id
      WHERE e.user_id = ?
        AND e.status != 'CANCELADO'
        AND date(COALESCE(s.date, e.created_at)) >= date(?)
        AND date(COALESCE(s.date, e.created_at)) <= date(?)
    `).all(userId, startDate, endDate) as any[];

    const byService = new Map<string, {
      service_id: number | null;
      name: string;
      category: string;
      count: number;
      revenue: number;
      payouts: number;
      direct_costs: number;
      company_revenue: number;
      contribution_margin: number;
      avg_minutes: number;
      minutes_samples: number;
    }>();

    const monthlyMap = new Map<string, { month: string; revenue: number; payouts: number; company_revenue: number; count: number }>();

    for (const ex of execRows) {
      if (filters.category && filters.category !== 'all' && normalizeSearchText(ex.category_snapshot) !== normalizeSearchText(filters.category)) continue;
      if (filters.serviceId && Number(ex.service_id) !== Number(filters.serviceId)) continue;
      const splits: any[] = (() => { try { return JSON.parse(ex.mechanics_split_json || '[]'); } catch { return []; } })();
      if (filters.mechanicId && !splits.some(sp => Number(sp.mechanic_id) === Number(filters.mechanicId))) continue;

      const key = ex.service_id ? `id:${ex.service_id}` : `name:${ex.service_name_snapshot}`;
      const cur = byService.get(key) || {
        service_id: ex.service_id || null,
        name: ex.service_name_snapshot,
        category: ex.category_snapshot || 'Outros serviços',
        count: 0,
        revenue: 0,
        payouts: 0,
        direct_costs: 0,
        company_revenue: 0,
        contribution_margin: 0,
        avg_minutes: 0,
        minutes_samples: 0
      };
      cur.count += Number(ex.quantity) || 1;
      cur.revenue = roundCents(cur.revenue + (Number(ex.final_price) || 0));
      cur.payouts = roundCents(cur.payouts + (Number(ex.total_payout) || 0));
      cur.direct_costs = roundCents(cur.direct_costs + (Number(ex.direct_costs) || 0));
      cur.company_revenue = roundCents(cur.revenue - cur.payouts);
      cur.contribution_margin = roundCents(cur.company_revenue - cur.direct_costs);
      if (ex.actual_minutes && Number(ex.actual_minutes) > 0) {
        cur.avg_minutes = roundCents(((cur.avg_minutes * cur.minutes_samples) + Number(ex.actual_minutes)) / (cur.minutes_samples + 1));
        cur.minutes_samples++;
      }
      byService.set(key, cur);

      const dt = String(ex.os_date || ex.created_at || '').slice(0, 7);
      if (dt) {
        const m = monthlyMap.get(dt) || { month: dt, revenue: 0, payouts: 0, company_revenue: 0, count: 0 };
        m.count += Number(ex.quantity) || 1;
        m.revenue = roundCents(m.revenue + (Number(ex.final_price) || 0));
        m.payouts = roundCents(m.payouts + (Number(ex.total_payout) || 0));
        m.company_revenue = roundCents(m.revenue - m.payouts);
        monthlyMap.set(dt, m);
      }
    }

    const perfList = Array.from(byService.values());
    const executedIds = new Set(perfList.map(p => p.service_id).filter(Boolean));
    const zeroMovement = services
      .filter(s => s.active === 1 && !executedIds.has(s.id))
      .map(s => ({ id: s.id, code: s.code, name: s.name, category: s.category, base_price: s.base_price }));

    const lowMargin = services
      .filter(s => s.active === 1 && (s.economics?.contribution_margin_pct ?? 100) < 35)
      .sort((a, b) => (a.economics?.contribution_margin_pct ?? 0) - (b.economics?.contribution_margin_pct ?? 0))
      .map(s => ({
        id: s.id,
        code: s.code,
        name: s.name,
        category: s.category,
        base_price: s.base_price,
        margin_brl: s.economics?.contribution_margin_brl ?? 0,
        margin_pct: s.economics?.contribution_margin_pct ?? 0
      }));

    const commissions = this.getCommissionsSummary(userId, { startDate, endDate, mechanicId: filters.mechanicId });

    return {
      period: { startDate, endDate },
      totals: {
        labor_revenue: roundCents(perfList.reduce((a, b) => a + b.revenue, 0)),
        total_payouts: roundCents(perfList.reduce((a, b) => a + b.payouts, 0)),
        direct_costs: roundCents(perfList.reduce((a, b) => a + b.direct_costs, 0)),
        company_revenue: roundCents(perfList.reduce((a, b) => a + b.company_revenue, 0)),
        contribution_margin: roundCents(perfList.reduce((a, b) => a + b.contribution_margin, 0))
      },
      most_performed: [...perfList].sort((a, b) => b.count - a.count).slice(0, 15),
      highest_revenue: [...perfList].sort((a, b) => b.revenue - a.revenue).slice(0, 15),
      highest_margin: [...perfList].sort((a, b) => b.contribution_margin - a.contribution_margin).slice(0, 15),
      low_margin: lowMargin.slice(0, 15),
      zero_movement: zeroMovement,
      mechanic_performance: commissions.mechanics,
      monthly_comparison: Array.from(monthlyMap.values()).sort((a, b) => a.month.localeCompare(b.month))
    };
  }

  // =========================================================================
  // IMPORTAÇÃO E EXPORTAÇÃO
  // =========================================================================
  previewImport(userId: number, rows: any[]) {
    const existing = this.listServices(userId, { includeFinancials: true });
    const byCode = new Map(existing.map(s => [normalizeSearchText(s.code), s]));
    const byName = new Map(existing.map(s => [normalizeSearchText(s.name), s]));

    return (rows || []).map((row, idx) => {
      const name = String(row.name || row['Nome do serviço'] || row['Serviço'] || '').trim();
      const code = String(row.code || row['Código'] || '').trim();
      const category = String(row.category || row['Categoria'] || 'Outros serviços').trim();
      const compatible_models = String(row.compatible_models || row['Aplicação'] || '').trim();
      const base_price = roundCents(parseFloat(String(row.base_price ?? row['Preço de venda'] ?? '0').replace(',', '.')) || 0);
      const rawType = String(row.payout_mode || row['Tipo de repasse'] || 'PERCENTUAL').toUpperCase();
      const payout_mode: PayoutMode = rawType.includes('FIX')
        ? 'FIXO'
        : rawType.includes('SEM')
        ? 'SEM_REPASSE'
        : rawType.includes('PERS')
        ? 'PERSONALIZADO'
        : 'PERCENTUAL';
      const rawPayoutVal = parseFloat(String(row.payout_value ?? row['Valor ou percentual de repasse'] ?? (payout_mode === 'PERCENTUAL' ? '50' : '0')).replace(',', '.')) || 0;
      const estimated_minutes = parseInt(String(row.estimated_minutes ?? row['Tempo estimado'] ?? '30'), 10) || 30;
      const rawStatus = String(row.status ?? row['Status'] ?? 'Ativo').toLowerCase();
      const active = rawStatus.includes('inat') ? 0 : 1;

      const dup = (code && byCode.get(normalizeSearchText(code))) || (name && byName.get(normalizeSearchText(name))) || null;
      const errors: string[] = [];
      if (!name) errors.push('Nome do serviço obrigatório');
      if (base_price < 0) errors.push('Preço inválido');

      return {
        row_index: idx + 1,
        code,
        name,
        category,
        compatible_models,
        base_price,
        payout_mode,
        payout_percent: payout_mode === 'PERCENTUAL' ? rawPayoutVal : 50,
        payout_fixed: payout_mode === 'FIXO' ? roundCents(rawPayoutVal) : 0,
        estimated_minutes,
        active,
        is_duplicate: Boolean(dup),
        duplicate_service_id: dup?.id || null,
        errors
      };
    });
  }

  applyImport(userId: number, rows: any[], duplicateStrategy: 'skip' | 'update' = 'skip', actorName = 'admin') {
    const preview = this.previewImport(userId, rows);
    let created = 0;
    let updated = 0;
    let skipped = 0;

    for (const item of preview) {
      if (item.errors.length > 0) {
        skipped++;
        continue;
      }
      if (item.is_duplicate && item.duplicate_service_id) {
        if (duplicateStrategy === 'update') {
          this.updateService(userId, item.duplicate_service_id, item, actorName, 'Atualização via importação de planilha');
          updated++;
        } else {
          skipped++;
        }
      } else {
        this.createService(userId, item, actorName);
        created++;
      }
    }

    return { created, updated, skipped };
  }
}
