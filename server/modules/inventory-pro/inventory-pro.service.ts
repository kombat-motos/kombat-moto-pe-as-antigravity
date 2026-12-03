import crypto from 'crypto';
import Database from 'better-sqlite3';
import { runInventoryProMigrations } from './inventory-pro.migration.js';

export type SessionStatus =
  | 'aberto'
  | 'em_andamento'
  | 'em_revisao'
  | 'aguardando_aprovacao'
  | 'finalizado'
  | 'cancelado';

export interface InventoryActor {
  id: number;
  name: string;
  role: string;
  isAdmin: boolean;
}

function normalizeStr(s: string): string {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export class InventoryProService {
  private db: Database.Database;
  private tableColsCache = new Map<string, Set<string>>();

  constructor(db: Database.Database) {
    this.db = db;
    runInventoryProMigrations(db);
  }

  private hasTable(tableName: string): boolean {
    return !!this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(tableName);
  }

  private hasColumn(tableName: string, columnName: string): boolean {
    let cols = this.tableColsCache.get(tableName);
    if (!cols) {
      cols = new Set<string>();
      if (this.hasTable(tableName)) {
        const rows = this.db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
        for (const r of rows) cols.add(String(r.name).toLowerCase());
      }
      this.tableColsCache.set(tableName, cols);
    }
    return cols.has(columnName.toLowerCase());
  }

  createSession(
    userId: number,
    actor: InventoryActor,
    payload: {
      title?: string;
      scope_type?: 'rapido' | 'completo' | 'setor' | 'prateleira' | 'caixa';
      scope_value?: string;
      count_mode?: 'manual' | 'unitario' | 'cego' | 'recontagem';
      notes?: string;
    }
  ) {
    const scopeType = payload.scope_type || 'completo';
    const scopeValue = String(payload.scope_value || '').trim();
    const countMode = payload.count_mode || 'manual';
    const title =
      String(payload.title || '').trim() ||
      `Inventário ${scopeType.toUpperCase()}${scopeValue ? ` - ${scopeValue}` : ''} (${new Date().toLocaleDateString('pt-BR')})`;

    const info = this.db.prepare(`
      INSERT INTO inventory_pro_sessions (
        user_id, title, scope_type, scope_value, count_mode, status, created_by, notes, last_sync_at
      ) VALUES (?, ?, ?, ?, ?, 'em_andamento', ?, ?, CURRENT_TIMESTAMP)
    `).run(userId, title, scopeType, scopeValue, countMode, actor.name, payload.notes || '');

    return this.db.prepare('SELECT * FROM inventory_pro_sessions WHERE id = ?').get(info.lastInsertRowid);
  }

  listSessions(userId: number) {
    return this.db.prepare(`
      SELECT s.*,
             (SELECT COUNT(*) FROM inventory_pro_counts c WHERE c.session_id = s.id) as counted_items,
             (SELECT COALESCE(SUM(CASE WHEN c.divergence_qty != 0 THEN 1 ELSE 0 END), 0) FROM inventory_pro_counts c WHERE c.session_id = s.id) as divergent_items,
             (SELECT COALESCE(SUM(c.divergence_value), 0) FROM inventory_pro_counts c WHERE c.session_id = s.id) as total_divergence_value
      FROM inventory_pro_sessions s
      WHERE s.user_id = ?
      ORDER BY s.created_at DESC
      LIMIT 100
    `).all(userId);
  }

  getSessionDetail(userId: number, sessionId: number) {
    const session = this.db.prepare('SELECT * FROM inventory_pro_sessions WHERE id = ? AND user_id = ?').get(sessionId, userId) as any;
    if (!session) throw new Error('Sessão de inventário não encontrada.');

    const hasAltCode = this.hasColumn('products', 'alt_code');
    const counts = this.db.prepare(`
      SELECT c.*,
             p.description as product_name,
             p.sku as product_sku,
             p.barcode as product_barcode,
             p.brand as product_brand,
             p.category as product_category,
             p.location as product_location,
             p.stock as current_system_stock,
             ${hasAltCode ? 'p.alt_code' : "''"} as product_alt_code
      FROM inventory_pro_counts c
      LEFT JOIN products p ON p.id = c.product_id
      WHERE c.session_id = ? AND c.user_id = ?
      ORDER BY c.counted_at DESC
    `).all(sessionId, userId);

    return { session, counts };
  }

  updateSessionStatus(userId: number, actor: InventoryActor, sessionId: number, status: SessionStatus, notes?: string) {
    const session = this.db.prepare('SELECT * FROM inventory_pro_sessions WHERE id = ? AND user_id = ?').get(sessionId, userId) as any;
    if (!session) throw new Error('Sessão de inventário não encontrada.');

    if (['finalizado', 'cancelado'].includes(status) && !actor.isAdmin) {
      throw new Error('Apenas administradores podem finalizar ou cancelar uma sessão de inventário.');
    }
    if (session.status === 'finalizado') {
      throw new Error('Sessão já finalizada não pode ser alterada.');
    }

    this.db.prepare(`
      UPDATE inventory_pro_sessions
      SET status = ?,
          notes = CASE WHEN ? != '' THEN ? ELSE notes END,
          updated_at = CURRENT_TIMESTAMP,
          finished_at = CASE WHEN ? IN ('finalizado', 'cancelado') THEN CURRENT_TIMESTAMP ELSE finished_at END
      WHERE id = ? AND user_id = ?
    `).run(status, notes || '', notes || '', status, sessionId, userId);

    return this.db.prepare('SELECT * FROM inventory_pro_sessions WHERE id = ?').get(sessionId);
  }

  searchProducts(userId: number, query: string, limit = 30) {
    const raw = String(query || '').trim();
    const norm = normalizeStr(raw);
    const hasAltCode = this.hasColumn('products', 'alt_code');
    const hasSector = this.hasColumn('products', 'sector');
    const hasShelf = this.hasColumn('products', 'shelf');

    const rows = this.db.prepare(`
      SELECT id, description, sku, barcode, brand, category, application, location,
             ${hasSector ? 'sector,' : "'' as sector,"}
             ${hasShelf ? 'shelf,' : "'' as shelf,"}
             ${hasAltCode ? 'alt_code,' : "'' as alt_code,"}
             stock, purchase_price, sale_price, image_url
      FROM products
      WHERE user_id = ?
      LIMIT 3000
    `).all(userId) as any[];

    const variantsByProd = new Map<number, any[]>();
    if (this.hasTable('product_variants')) {
      try {
        const vRows = this.db.prepare(`
          SELECT v.*
          FROM product_variants v
          JOIN products p ON p.id = v.product_id
          WHERE p.user_id = ?
        `).all(userId) as any[];
        for (const v of vRows) {
          const arr = variantsByProd.get(Number(v.product_id)) || [];
          arr.push(v);
          variantsByProd.set(Number(v.product_id), arr);
        }
      } catch {}
    }

    if (!norm) {
      return rows.slice(0, limit).map(p => ({ ...p, variants: variantsByProd.get(Number(p.id)) || [] }));
    }

    const tokens = norm.split(/\s+/).filter(Boolean);
    const scored: Array<{ score: number; product: any }> = [];

    for (const p of rows) {
      const variants = variantsByProd.get(Number(p.id)) || [];
      const pBarcode = normalizeStr(p.barcode);
      const pSku = normalizeStr(p.sku);
      const pAlt = normalizeStr(p.alt_code);
      const pDesc = normalizeStr(p.description);
      const pBrand = normalizeStr(p.brand);
      const pApp = normalizeStr(p.application);
      const pLoc = normalizeStr(`${p.location || ''} ${p.sector || ''} ${p.shelf || ''}`);
      const variantMatch = variants.some(v => normalizeStr(v.barcode) === norm || normalizeStr(v.sku) === norm);

      let score = 0;
      if (pBarcode === norm || variantMatch) score += 200;
      else if (pSku === norm || pAlt === norm) score += 150;
      else {
        const haystack = `${pDesc} ${pSku} ${pBarcode} ${pAlt} ${pBrand} ${pApp} ${pLoc}`;
        const allMatch = tokens.every(t => haystack.includes(t));
        if (allMatch) score += 80;
        else {
          // Busca por iniciais (ex: "pf cg" -> "pastilha freio cg")
          const words = pDesc.split(/\s+/).filter(Boolean);
          const initials = words.map(w => w[0]).join('');
          if (initials.includes(norm.replace(/\s+/g, ''))) score += 45;
        }
      }

      if (score > 0) {
        scored.push({ score, product: { ...p, variants } });
      }
    }

    return scored
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(s => s.product);
  }

  recordCount(
    userId: number,
    actor: InventoryActor,
    payload: {
      session_id: number;
      operation_id?: string;
      product_id: number;
      variant_id?: number | null;
      counted_qty: number;
      location_found?: string;
      recount_round?: number;
      notes?: string;
      counted_at?: string;
    }
  ) {
    const session = this.db.prepare('SELECT * FROM inventory_pro_sessions WHERE id = ? AND user_id = ?').get(payload.session_id, userId) as any;
    if (!session) throw new Error('Sessão de inventário não encontrada.');
    if (['finalizado', 'cancelado'].includes(session.status)) {
      throw new Error(`Não é possível registrar contagem em sessão com status "${session.status}".`);
    }

    const opId = String(payload.operation_id || crypto.randomUUID());

    // Idempotência: se já existe operation_id, retorna o registro existente sem duplicar
    const existingOp = this.db.prepare(
      'SELECT * FROM inventory_pro_counts WHERE user_id = ? AND operation_id = ?'
    ).get(userId, opId) as any;
    if (existingOp) {
      return { record: existingOp, deduplicated: true };
    }

    const product = this.db.prepare('SELECT * FROM products WHERE id = ? AND user_id = ?').get(payload.product_id, userId) as any;
    if (!product) throw new Error('Produto não encontrado.');

    let expectedQty = Number(product.stock || 0);
    let unitCost = Number(product.purchase_price || 0);
    let locationExpected = String(product.location || '').trim();

    if (payload.variant_id && this.hasTable('product_variants')) {
      const variant = this.db.prepare('SELECT * FROM product_variants WHERE id = ? AND product_id = ?').get(payload.variant_id, payload.product_id) as any;
      if (variant) {
        expectedQty = Number(variant.stock || 0);
        if (Number(variant.purchase_price || 0) > 0) unitCost = Number(variant.purchase_price);
        if (variant.location) locationExpected = String(variant.location).trim();
      }
    }

    const countedQty = Number(payload.counted_qty);
    if (!Number.isFinite(countedQty) || countedQty < 0) {
      throw new Error('Quantidade contada inválida.');
    }

    const divergenceQty = Number((countedQty - expectedQty).toFixed(4));
    const divergenceValue = Number((divergenceQty * unitCost).toFixed(2));
    const locationFound = String(payload.location_found || '').trim();
    const wrongLocation =
      locationFound && locationExpected && normalizeStr(locationFound) !== normalizeStr(locationExpected) ? 1 : 0;

    const info = this.db.prepare(`
      INSERT INTO inventory_pro_counts (
        user_id, session_id, operation_id, product_id, variant_id,
        expected_qty, counted_qty, divergence_qty, unit_cost, divergence_value,
        location_expected, location_found, wrong_location, recount_round,
        status, counted_by, counted_at, synced_at, notes
      ) VALUES (
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        'conferido', ?, COALESCE(?, CURRENT_TIMESTAMP), CURRENT_TIMESTAMP, ?
      )
    `).run(
      userId,
      payload.session_id,
      opId,
      payload.product_id,
      payload.variant_id ?? null,
      expectedQty,
      countedQty,
      divergenceQty,
      unitCost,
      divergenceValue,
      locationExpected,
      locationFound,
      wrongLocation,
      Number(payload.recount_round || 1),
      actor.name,
      payload.counted_at || null,
      payload.notes || ''
    );

    this.db.prepare(
      "UPDATE inventory_pro_sessions SET last_sync_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
    ).run(payload.session_id);

    const record = this.db.prepare('SELECT * FROM inventory_pro_counts WHERE id = ?').get(info.lastInsertRowid);
    return { record, deduplicated: false };
  }

  syncOfflineCounts(
    userId: number,
    actor: InventoryActor,
    counts: Array<{
      session_id: number;
      operation_id: string;
      product_id: number;
      variant_id?: number | null;
      counted_qty: number;
      location_found?: string;
      recount_round?: number;
      notes?: string;
      counted_at?: string;
    }>
  ) {
    const synced: any[] = [];
    const conflicts: any[] = [];
    const errors: any[] = [];

    for (const item of counts || []) {
      try {
        // Verifica se houve movimentação de venda/OS após o horário da contagem offline
        let hasMovementConflict = false;
        if (item.counted_at && this.hasTable('sale_items') && this.hasTable('sales')) {
          const moved = this.db.prepare(`
            SELECT COUNT(*) as c
            FROM sale_items si
            JOIN sales s ON s.id = si.sale_id
            WHERE s.user_id = ? AND si.product_id = ?
              AND COALESCE(s.status, '') != 'Cancelado'
              AND datetime(s.date) > datetime(?)
          `).get(userId, item.product_id, item.counted_at) as any;
          if (Number(moved?.c || 0) > 0) hasMovementConflict = true;
        }

        const res = this.recordCount(userId, actor, item);
        if (hasMovementConflict && !res.deduplicated) {
          this.db.prepare(`
            UPDATE inventory_pro_counts
            SET status = 'conflito',
                conflict_reason = 'Movimentação (venda/OS) detectada após a contagem offline — revisar antes de aprovar.'
            WHERE id = ?
          `).run(res.record.id);
          conflicts.push({ operation_id: item.operation_id, product_id: item.product_id, reason: 'Venda/OS após contagem offline' });
        }
        synced.push({ operation_id: item.operation_id, deduplicated: res.deduplicated });
      } catch (err: any) {
        errors.push({ operation_id: item.operation_id, error: err?.message || 'Erro ao sincronizar' });
      }
    }

    return { synced_count: synced.length, conflicts, errors };
  }

  approveSession(
    userId: number,
    actor: InventoryActor,
    sessionId: number,
    options: { reason?: string; reconcile_movements?: boolean } = {}
  ) {
    if (!actor.isAdmin) {
      throw new Error('Apenas administradores podem aprovar e efetivar ajustes de inventário.');
    }

    const session = this.db.prepare('SELECT * FROM inventory_pro_sessions WHERE id = ? AND user_id = ?').get(sessionId, userId) as any;
    if (!session) throw new Error('Sessão de inventário não encontrada.');
    if (session.status === 'finalizado') {
      throw new Error('Esta sessão de inventário já foi finalizada.');
    }
    if (session.status === 'cancelado') {
      throw new Error('Não é possível aprovar uma sessão cancelada.');
    }

    // Pega a última contagem de cada (product_id, variant_id) na sessão
    const allCounts = this.db.prepare(`
      SELECT * FROM inventory_pro_counts
      WHERE session_id = ? AND user_id = ?
      ORDER BY recount_round DESC, id DESC
    `).all(sessionId, userId) as any[];

    const latestByKey = new Map<string, any>();
    for (const c of allCounts) {
      const k = `${c.product_id}:${c.variant_id || 0}`;
      if (!latestByKey.has(k)) latestByKey.set(k, c);
    }

    const conflicts: any[] = [];
    let adjustedCount = 0;

    const tx = this.db.transaction(() => {
      for (const c of latestByKey.values()) {
        // Verifica se o estoque atual mudou desde a contagem (ex: venda simultânea no PDV/OS)
        let currentStock = 0;
        if (c.variant_id && this.hasTable('product_variants')) {
          const v = this.db.prepare('SELECT stock FROM product_variants WHERE id = ?').get(c.variant_id) as any;
          currentStock = Number(v?.stock || 0);
        } else {
          const p = this.db.prepare('SELECT stock FROM products WHERE id = ? AND user_id = ?').get(c.product_id, userId) as any;
          currentStock = Number(p?.stock || 0);
        }

        const movementDelta = Number((currentStock - Number(c.expected_qty || 0)).toFixed(4));
        if (movementDelta !== 0 && !options.reconcile_movements) {
          this.db.prepare(`
            UPDATE inventory_pro_counts
            SET status = 'conflito',
                conflict_reason = ?
            WHERE id = ?
          `).run(
            `Movimentação simultânea detectada (${movementDelta > 0 ? '+' : ''}${movementDelta} un.) após a contagem.`,
            c.id
          );
          conflicts.push({
            count_id: c.id,
            product_id: c.product_id,
            variant_id: c.variant_id,
            expected_at_count: c.expected_qty,
            current_stock: currentStock,
            movement_delta: movementDelta
          });
          continue;
        }

        // Se reconcile_movements = true, reconcilia: estoque_final = contado + delta_movimentos_simultaneos
        const targetStock = Math.max(0, Number((Number(c.counted_qty) + movementDelta).toFixed(4)));
        const adjustedQty = Number((targetStock - currentStock).toFixed(4));

        if (c.variant_id && this.hasTable('product_variants')) {
          // Atualiza apenas a variação específica sem corromper o saldo da peça principal
          this.db.prepare('UPDATE product_variants SET stock = ? WHERE id = ?').run(targetStock, c.variant_id);
        } else {
          this.db.prepare('UPDATE products SET stock = ? WHERE id = ? AND user_id = ?').run(targetStock, c.product_id, userId);
        }

        const auditOpId = `APPROVE-S${sessionId}-P${c.product_id}-V${c.variant_id || 0}`;
        this.db.prepare(`
          INSERT OR IGNORE INTO inventory_pro_audit_logs (
            user_id, session_id, operation_id, product_id, variant_id,
            previous_qty, counted_qty, adjusted_qty, reason, responsible
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          userId,
          sessionId,
          auditOpId,
          c.product_id,
          c.variant_id ?? null,
          currentStock,
          Number(c.counted_qty),
          adjustedQty,
          options.reason || `Aprovação Inventário #${sessionId}${movementDelta !== 0 ? ` (reconciliado delta ${movementDelta})` : ''}`,
          actor.name
        );

        this.db.prepare("UPDATE inventory_pro_counts SET status = 'aprovado' WHERE id = ?").run(c.id);
        adjustedCount++;
      }

      if (conflicts.length === 0) {
        this.db.prepare(`
          UPDATE inventory_pro_sessions
          SET status = 'finalizado',
              approved_by = ?,
              finished_at = CURRENT_TIMESTAMP,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND user_id = ?
        `).run(actor.name, sessionId, userId);
      } else {
        this.db.prepare(`
          UPDATE inventory_pro_sessions
          SET status = 'em_revisao',
              updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND user_id = ?
        `).run(sessionId, userId);
      }
    });

    tx();

    return {
      approved: conflicts.length === 0,
      adjusted_count: adjustedCount,
      conflicts
    };
  }

  individualAdjust(
    userId: number,
    actor: InventoryActor,
    payload: {
      operation_id?: string;
      product_id: number;
      variant_id?: number | null;
      new_qty: number;
      reason: string;
    }
  ) {
    if (!actor.isAdmin) {
      throw new Error('Permissão insuficiente: apenas administradores podem efetuar ajuste individual direto.');
    }
    if (!String(payload.reason || '').trim()) {
      throw new Error('Justificativa obrigatória para ajuste individual de estoque.');
    }

    const opId = String(payload.operation_id || crypto.randomUUID());
    const dup = this.db.prepare('SELECT * FROM inventory_pro_audit_logs WHERE user_id = ? AND operation_id = ?').get(userId, opId);
    if (dup) return { deduplicated: true, audit: dup };

    const newQty = Number(payload.new_qty);
    if (!Number.isFinite(newQty) || newQty < 0) throw new Error('Quantidade inválida.');

    let previousQty = 0;
    const tx = this.db.transaction(() => {
      if (payload.variant_id && this.hasTable('product_variants')) {
        const v = this.db.prepare('SELECT stock FROM product_variants WHERE id = ? AND product_id = ?').get(payload.variant_id, payload.product_id) as any;
        if (!v) throw new Error('Variação não encontrada.');
        previousQty = Number(v.stock || 0);
        this.db.prepare('UPDATE product_variants SET stock = ? WHERE id = ?').run(newQty, payload.variant_id);
      } else {
        const p = this.db.prepare('SELECT stock FROM products WHERE id = ? AND user_id = ?').get(payload.product_id, userId) as any;
        if (!p) throw new Error('Produto não encontrado.');
        previousQty = Number(p.stock || 0);
        this.db.prepare('UPDATE products SET stock = ? WHERE id = ? AND user_id = ?').run(newQty, payload.product_id, userId);
      }

      const adjustedQty = Number((newQty - previousQty).toFixed(4));
      this.db.prepare(`
        INSERT INTO inventory_pro_audit_logs (
          user_id, session_id, operation_id, product_id, variant_id,
          previous_qty, counted_qty, adjusted_qty, reason, responsible
        ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        userId,
        opId,
        payload.product_id,
        payload.variant_id ?? null,
        previousQty,
        newQty,
        adjustedQty,
        payload.reason.trim(),
        actor.name
      );
    });

    tx();

    const audit = this.db.prepare('SELECT * FROM inventory_pro_audit_logs WHERE user_id = ? AND operation_id = ?').get(userId, opId);
    return { deduplicated: false, audit };
  }

  getDashboard(userId: number, sessionId?: number) {
    const products = this.db.prepare(`
      SELECT id, description, sku, barcode, brand, category, location, stock, purchase_price
      FROM products
      WHERE user_id = ?
    `).all(userId) as any[];

    const totalRegistered = products.length;
    const withoutLocation = products.filter(p => !String(p.location || '').trim()).length;
    const withoutBarcode = products.filter(p => !String(p.barcode || '').trim()).length;

    let activeSession: any = null;
    if (sessionId) {
      activeSession = this.db.prepare('SELECT * FROM inventory_pro_sessions WHERE id = ? AND user_id = ?').get(sessionId, userId);
    } else {
      activeSession = this.db.prepare(`
        SELECT * FROM inventory_pro_sessions
        WHERE user_id = ?
        ORDER BY CASE WHEN status IN ('em_andamento', 'aberto', 'em_revisao', 'aguardando_aprovacao') THEN 0 ELSE 1 END, updated_at DESC
        LIMIT 1
      `).get(userId);
    }

    let counts: any[] = [];
    if (activeSession) {
      counts = this.db.prepare(`
        SELECT * FROM inventory_pro_counts
        WHERE session_id = ? AND user_id = ?
        ORDER BY recount_round DESC, id DESC
      `).all(activeSession.id, userId) as any[];
    }

    const latestByProd = new Map<number, any>();
    const responsibles = new Set<string>();
    for (const c of counts) {
      if (!latestByProd.has(Number(c.product_id))) latestByProd.set(Number(c.product_id), c);
      if (c.counted_by) responsibles.add(c.counted_by);
    }

    const countedProducts = latestByProd.size;
    const pendingProducts = Math.max(0, totalRegistered - countedProducts);
    let shortages = 0;
    let surpluses = 0;
    let divergenceFinancialValue = 0;

    for (const c of latestByProd.values()) {
      const div = Number(c.divergence_qty || 0);
      if (div < 0) shortages++;
      else if (div > 0) surpluses++;
      divergenceFinancialValue += Number(c.divergence_value || 0);
    }

    // Progresso por categoria/localização
    const byCategory = new Map<string, { total: number; counted: number; divergent: number }>();
    for (const p of products) {
      const cat = String(p.category || 'Sem Categoria').trim() || 'Sem Categoria';
      const cur = byCategory.get(cat) || { total: 0, counted: 0, divergent: 0 };
      cur.total++;
      const c = latestByProd.get(Number(p.id));
      if (c) {
        cur.counted++;
        if (Number(c.divergence_qty || 0) !== 0) cur.divergent++;
      }
      byCategory.set(cat, cur);
    }

    const completionPercent = totalRegistered > 0 ? Number(((countedProducts / totalRegistered) * 100).toFixed(1)) : 0;

    return {
      active_session: activeSession,
      total_registered: totalRegistered,
      counted_products: countedProducts,
      pending_products: pendingProducts,
      shortages_count: shortages,
      surpluses_count: surpluses,
      without_location_count: withoutLocation,
      without_barcode_count: withoutBarcode,
      completion_percent: completionPercent,
      divergence_financial_value: Number(divergenceFinancialValue.toFixed(2)),
      responsibles: Array.from(responsibles),
      last_sync_at: activeSession?.last_sync_at || null,
      progress_by_category: Array.from(byCategory.entries()).map(([name, v]) => ({
        name,
        ...v,
        percent: v.total > 0 ? Math.round((v.counted / v.total) * 100) : 0
      }))
    };
  }

  getLocationAudit(userId: number, sessionId: number, locationFilter: string) {
    const normLoc = normalizeStr(locationFilter);
    const products = this.db.prepare(`
      SELECT id, description, sku, barcode, brand, location, stock, purchase_price
      FROM products
      WHERE user_id = ?
    `).all(userId) as any[];

    const expected = products.filter(p => normLoc && normalizeStr(p.location).includes(normLoc));
    const counts = this.db.prepare(`
      SELECT * FROM inventory_pro_counts WHERE session_id = ? AND user_id = ?
    `).all(sessionId, userId) as any[];

    const countedIds = new Set(counts.map(c => Number(c.product_id)));
    const countedExpected = expected.filter(p => countedIds.has(Number(p.id)));
    const pendingExpected = expected.filter(p => !countedIds.has(Number(p.id)));
    const wrongLocation = counts.filter(c => Number(c.wrong_location) === 1);
    const divergent = counts.filter(c => Number(c.divergence_qty) !== 0);

    return {
      location: locationFilter,
      expected_count: expected.length,
      counted_count: countedExpected.length,
      pending_count: pendingExpected.length,
      wrong_location_count: wrongLocation.length,
      divergent_count: divergent.length,
      completion_percent: expected.length > 0 ? Math.round((countedExpected.length / expected.length) * 100) : 0,
      pending_products: pendingExpected,
      wrong_location_items: wrongLocation
    };
  }

  getProductsWithoutBarcode(userId: number) {
    return this.db.prepare(`
      SELECT id, description, sku, brand, category, location, stock, sale_price
      FROM products
      WHERE user_id = ? AND TRIM(COALESCE(barcode, '')) = ''
      ORDER BY description ASC
      LIMIT 500
    `).all(userId);
  }

  getAuditHistory(userId: number, limit = 100) {
    return this.db.prepare(`
      SELECT a.*, p.description as product_name, p.sku as product_sku
      FROM inventory_pro_audit_logs a
      LEFT JOIN products p ON p.id = a.product_id
      WHERE a.user_id = ?
      ORDER BY a.created_at DESC
      LIMIT ?
    `).all(userId, limit);
  }
}
