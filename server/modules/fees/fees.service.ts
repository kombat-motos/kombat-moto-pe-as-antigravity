// server/modules/fees/fees.service.ts
// Single Source of Truth for Card Fees, Pass-Through Calculation & Reconciliation — Kombat Moto Peças

import Database from "better-sqlite3";
import {
  CARD_BRANDS,
  CARD_CHANNELS,
  CardBrand,
  CardChannel,
  CardFeeRule,
  CardFeeSettings,
  CardModality,
  CardSimulationInput,
  CardSimulationResult,
  CardTransactionInput,
  InstallmentSplitPart
} from "./fees.types.js";

export class FeesValidationError extends Error {
  statusCode: number;
  code: string;
  constructor(message: string, statusCode = 400, code = 'FEES_VALIDATION_ERROR') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function toCents(amount: number): number {
  const n = Number(amount);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
}

export function fromCents(cents: number): number {
  return Math.round(cents) / 100;
}

export function splitInstallmentsExact(totalCents: number, installments: number): {
  parts: InstallmentSplitPart[];
  summary: string;
  baseValueCents: number;
} {
  const n = Math.max(1, Math.floor(installments));
  const base = Math.floor(totalCents / n);
  const remainder = totalCents - base * n;
  const parts: InstallmentSplitPart[] = [];

  if (remainder === 0) {
    parts.push({ count: n, value_cents: base, value: fromCents(base) });
  } else {
    const lowCount = n - remainder;
    if (lowCount > 0) {
      parts.push({ count: lowCount, value_cents: base, value: fromCents(base) });
    }
    parts.push({ count: remainder, value_cents: base + 1, value: fromCents(base + 1) });
  }

  const fmt = (c: number) =>
    `R$ ${(c / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  const summary =
    parts.length === 1
      ? `${parts[0].count}x de ${fmt(parts[0].value_cents)}`
      : parts.map(p => `${p.count}x de ${fmt(p.value_cents)}`).join(' + ');

  return { parts, summary, baseValueCents: base };
}

export class FeesService {
  private db: Database.Database;

  constructor(db: Database.Database) {
    this.db = db;
  }

  getSettings(): CardFeeSettings {
    const row = this.db.prepare(`SELECT * FROM card_fee_settings WHERE id = 1`).get() as any;
    if (!row) {
      return {
        id: 1,
        operator_name: 'InfinitePay',
        pass_through_default: true,
        max_installments: 12,
        min_installment_cents: 1000,
        allow_absorb_fee_admin_only: true,
        active_version: 1,
        updated_at: new Date().toISOString(),
        updated_by: null
      };
    }
    return {
      id: row.id,
      operator_name: row.operator_name,
      pass_through_default: Boolean(row.pass_through_default),
      max_installments: Number(row.max_installments || 12),
      min_installment_cents: Number(row.min_installment_cents || 0),
      allow_absorb_fee_admin_only: Boolean(row.allow_absorb_fee_admin_only),
      active_version: Number(row.active_version || 1),
      updated_at: row.updated_at,
      updated_by: row.updated_by
    };
  }

  updateSettings(
    patch: Partial<{
      pass_through_default: boolean;
      max_installments: number;
      min_installment_cents: number;
      allow_absorb_fee_admin_only: boolean;
    }>,
    changedBy: string,
    reason?: string
  ): CardFeeSettings {
    const current = this.getSettings();
    const maxInst = patch.max_installments !== undefined
      ? Math.min(12, Math.max(1, Math.floor(Number(patch.max_installments))))
      : current.max_installments;
    const minInstCents = patch.min_installment_cents !== undefined
      ? Math.max(0, Math.floor(Number(patch.min_installment_cents)))
      : current.min_installment_cents;
    const passThrough = patch.pass_through_default !== undefined
      ? (patch.pass_through_default ? 1 : 0)
      : (current.pass_through_default ? 1 : 0);
    const allowAbsorbAdmin = patch.allow_absorb_fee_admin_only !== undefined
      ? (patch.allow_absorb_fee_admin_only ? 1 : 0)
      : (current.allow_absorb_fee_admin_only ? 1 : 0);

    const now = new Date().toISOString();
    const nextVersion = current.active_version + 1;

    this.db.prepare(`
      UPDATE card_fee_settings
      SET pass_through_default = ?, max_installments = ?, min_installment_cents = ?,
          allow_absorb_fee_admin_only = ?, active_version = ?, updated_at = ?, updated_by = ?
      WHERE id = 1
    `).run(passThrough, maxInst, minInstCents, allowAbsorbAdmin, nextVersion, now, changedBy);

    this.db.prepare(`
      INSERT INTO card_fee_audit_logs (
        action, operator_name, version, reason, changed_by, changed_at
      ) VALUES ('UPDATE_SETTINGS', ?, ?, ?, ?, ?)
    `).run(
      current.operator_name,
      nextVersion,
      reason || `Configurações atualizadas (max=${maxInst}x, min_parcela=R$${fromCents(minInstCents).toFixed(2)}, repasse=${Boolean(passThrough)})`,
      changedBy,
      now
    );

    return this.getSettings();
  }

  listRules(filters?: { channel?: CardChannel; brand?: CardBrand; modality?: CardModality }): CardFeeRule[] {
    let sql = `SELECT * FROM card_fee_rules WHERE 1=1`;
    const params: any[] = [];
    if (filters?.channel) {
      sql += ` AND channel = ?`;
      params.push(filters.channel);
    }
    if (filters?.brand) {
      sql += ` AND brand = ?`;
      params.push(filters.brand);
    }
    if (filters?.modality) {
      sql += ` AND modality = ?`;
      params.push(filters.modality);
    }
    sql += ` ORDER BY channel, brand, CASE modality WHEN 'DEBITO' THEN 0 ELSE 1 END, installments ASC`;
    const rows = this.db.prepare(sql).all(...params) as any[];
    return rows.map(r => ({
      id: r.id,
      operator_name: r.operator_name,
      channel: r.channel as CardChannel,
      brand: r.brand as CardBrand,
      modality: r.modality as CardModality,
      installments: Number(r.installments),
      rate_percent: r.rate_percent === null || r.rate_percent === undefined ? null : Number(r.rate_percent),
      active: Boolean(r.active) && r.rate_percent !== null && r.rate_percent !== undefined,
      version: Number(r.version || 1),
      effective_from: r.effective_from,
      updated_at: r.updated_at,
      updated_by: r.updated_by
    }));
  }

  getRule(channel: CardChannel, brand: CardBrand, modality: CardModality, installments: number): CardFeeRule | null {
    const inst = modality === 'DEBITO' ? 1 : installments;
    const row = this.db.prepare(`
      SELECT * FROM card_fee_rules
      WHERE operator_name = 'InfinitePay' AND channel = ? AND brand = ? AND modality = ? AND installments = ?
    `).get(channel, brand, modality, inst) as any;
    if (!row) return null;
    return {
      id: row.id,
      operator_name: row.operator_name,
      channel: row.channel as CardChannel,
      brand: row.brand as CardBrand,
      modality: row.modality as CardModality,
      installments: Number(row.installments),
      rate_percent: row.rate_percent === null || row.rate_percent === undefined ? null : Number(row.rate_percent),
      active: Boolean(row.active) && row.rate_percent !== null && row.rate_percent !== undefined,
      version: Number(row.version || 1),
      effective_from: row.effective_from,
      updated_at: row.updated_at,
      updated_by: row.updated_by
    };
  }

  /**
   * Core pass-through calculation in integer cents.
   * Formula: GROSS = NET / (1 - rate / 100)
   * Conservative rounding guarantees estimated_store_net_cents >= net_target_cents.
   */
  simulate(input: CardSimulationInput): CardSimulationResult {
    const settings = this.getSettings();
    const channel: CardChannel = input.channel || 'POS';
    const brand: CardBrand = input.brand || 'Visa';
    const modality: CardModality = input.modality || 'CREDITO';
    const installments = modality === 'DEBITO' ? 1 : Math.max(1, Math.min(12, Math.floor(Number(input.installments || 1))));
    const passThrough = input.pass_through !== undefined ? Boolean(input.pass_through) : settings.pass_through_default;
    const netTargetCents = Math.max(0, toCents(input.net_amount));
    const channelLabel = CARD_CHANNELS.find(c => c.id === channel)?.label || channel;

    const rule = this.getRule(channel, brand, modality, installments);

    const makeUnavailable = (reason: string): CardSimulationResult => ({
      available: false,
      unavailable_reason: reason,
      operator_name: settings.operator_name,
      channel,
      channel_label: channelLabel,
      brand,
      modality,
      installments,
      pass_through: passThrough,
      rate_percent: null,
      rule_version: settings.active_version,
      net_target_cents: netTargetCents,
      net_target: fromCents(netTargetCents),
      gross_total_cents: 0,
      gross_total: 0,
      fee_cents: 0,
      fee_amount: 0,
      surcharge_cents: 0,
      surcharge_amount: 0,
      estimated_store_net_cents: 0,
      estimated_store_net: 0,
      installment_value_cents: 0,
      installment_value: 0,
      installment_parts: [],
      installment_summary: 'Indisponível'
    });

    if (!rule || !rule.active || rule.rate_percent === null) {
      return makeUnavailable(`Modalidade ${modality === 'DEBITO' ? 'Débito' : `Crédito ${installments}x`} indisponível para ${brand} em ${channelLabel}.`);
    }

    if (modality === 'CREDITO' && installments > settings.max_installments) {
      return makeUnavailable(`Parcelamento máximo permitido é ${settings.max_installments}x.`);
    }

    const rate = rule.rate_percent;
    if (rate < 0 || rate >= 100) {
      return makeUnavailable('Taxa configurada inválida.');
    }

    if (netTargetCents === 0) {
      return {
        available: true,
        operator_name: rule.operator_name,
        channel,
        channel_label: channelLabel,
        brand,
        modality,
        installments,
        pass_through: passThrough,
        rate_percent: rate,
        rule_version: rule.version,
        net_target_cents: 0,
        net_target: 0,
        gross_total_cents: 0,
        gross_total: 0,
        fee_cents: 0,
        fee_amount: 0,
        surcharge_cents: 0,
        surcharge_amount: 0,
        estimated_store_net_cents: 0,
        estimated_store_net: 0,
        installment_value_cents: 0,
        installment_value: 0,
        installment_parts: [{ count: installments, value_cents: 0, value: 0 }],
        installment_summary: `${installments}x de R$ 0,00`
      };
    }

    let grossCents: number;
    let feeCents: number;
    let estimatedNetCents: number;
    let surchargeCents: number;

    if (passThrough) {
      // Conservative ceiling so store never receives less than netTargetCents
      grossCents = Math.ceil(netTargetCents / (1 - rate / 100));
      feeCents = Math.round((grossCents * rate) / 100);
      while (grossCents - feeCents < netTargetCents) {
        grossCents += 1;
        feeCents = Math.round((grossCents * rate) / 100);
      }
      estimatedNetCents = grossCents - feeCents;
      surchargeCents = grossCents - netTargetCents;
    } else {
      // Store absorbs fee (admin-only exception)
      grossCents = netTargetCents;
      feeCents = Math.round((grossCents * rate) / 100);
      estimatedNetCents = grossCents - feeCents;
      surchargeCents = 0;
    }

    // Check minimum installment value (only for credit > 1x)
    if (modality === 'CREDITO' && installments > 1 && settings.min_installment_cents > 0) {
      const baseInst = Math.floor(grossCents / installments);
      if (baseInst < settings.min_installment_cents) {
        return makeUnavailable(
          `Parcela mínima de R$ ${fromCents(settings.min_installment_cents).toFixed(2).replace('.', ',')} não atingida para ${installments}x.`
        );
      }
    }

    const split = splitInstallmentsExact(grossCents, installments);

    return {
      available: true,
      operator_name: rule.operator_name,
      channel,
      channel_label: channelLabel,
      brand,
      modality,
      installments,
      pass_through: passThrough,
      rate_percent: rate,
      rule_version: rule.version,
      net_target_cents: netTargetCents,
      net_target: fromCents(netTargetCents),
      gross_total_cents: grossCents,
      gross_total: fromCents(grossCents),
      fee_cents: feeCents,
      fee_amount: fromCents(feeCents),
      surcharge_cents: surchargeCents,
      surcharge_amount: fromCents(surchargeCents),
      estimated_store_net_cents: estimatedNetCents,
      estimated_store_net: fromCents(estimatedNetCents),
      installment_value_cents: split.baseValueCents,
      installment_value: fromCents(split.baseValueCents),
      installment_parts: split.parts,
      installment_summary: split.summary
    };
  }

  /**
   * Returns Debit + 1x..12x simulation table for a given net amount, channel, and brand.
   */
  simulateInstallmentTable(netAmount: number, channel: CardChannel, brand: CardBrand, passThrough?: boolean): CardSimulationResult[] {
    const results: CardSimulationResult[] = [];
    results.push(this.simulate({ net_amount: netAmount, channel, brand, modality: 'DEBITO', installments: 1, pass_through: passThrough }));
    for (let i = 1; i <= 12; i++) {
      results.push(this.simulate({ net_amount: netAmount, channel, brand, modality: 'CREDITO', installments: i, pass_through: passThrough }));
    }
    return results;
  }

  /**
   * Compare all brands for a given net amount, channel, modality and installments.
   */
  compareBrands(netAmount: number, channel: CardChannel, modality: CardModality, installments: number, passThrough?: boolean): CardSimulationResult[] {
    return CARD_BRANDS.map(brand =>
      this.simulate({ net_amount: netAmount, channel, brand, modality, installments, pass_through: passThrough })
    );
  }

  /**
   * Admin: update a single rule with version bump & audit log.
   */
  updateRule(
    ruleId: number,
    patch: { rate_percent?: number | null; active?: boolean; effective_from?: string },
    changedBy: string,
    reason?: string
  ): CardFeeRule {
    const existing = this.db.prepare(`SELECT * FROM card_fee_rules WHERE id = ?`).get(ruleId) as any;
    if (!existing) throw new FeesValidationError('Regra de taxa não encontrada.', 404, 'RULE_NOT_FOUND');

    const newRate = patch.rate_percent === undefined
      ? existing.rate_percent
      : (patch.rate_percent === null || patch.rate_percent === ('' as any) ? null : Number(patch.rate_percent));

    if (newRate !== null && (!Number.isFinite(newRate) || newRate < 0 || newRate >= 100)) {
      throw new FeesValidationError('A taxa percentual deve estar entre 0% e 99,99%.', 400, 'INVALID_RATE');
    }

    const newActive = newRate === null ? 0 : (patch.active !== undefined ? (patch.active ? 1 : 0) : existing.active);
    const now = new Date().toISOString();
    const effectiveFrom = patch.effective_from || now;
    const settings = this.getSettings();
    const nextVersion = settings.active_version + 1;

    const tx = this.db.transaction(() => {
      this.db.prepare(`
        UPDATE card_fee_rules
        SET rate_percent = ?, active = ?, version = ?, effective_from = ?, updated_at = ?, updated_by = ?
        WHERE id = ?
      `).run(newRate, newActive, nextVersion, effectiveFrom, now, changedBy, ruleId);

      this.db.prepare(`
        UPDATE card_fee_settings SET active_version = ?, updated_at = ?, updated_by = ? WHERE id = 1
      `).run(nextVersion, now, changedBy);

      this.db.prepare(`
        INSERT INTO card_fee_audit_logs (
          rule_id, action, operator_name, channel, brand, modality, installments,
          old_rate_percent, new_rate_percent, old_active, new_active,
          version, reason, changed_by, changed_at
        ) VALUES (?, 'UPDATE_RULE', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        ruleId,
        existing.operator_name,
        existing.channel,
        existing.brand,
        existing.modality,
        existing.installments,
        existing.rate_percent,
        newRate,
        existing.active,
        newActive,
        nextVersion,
        reason || null,
        changedBy,
        now
      );
    });
    tx();

    return this.getRule(existing.channel, existing.brand, existing.modality, existing.installments)!;
  }

  /**
   * Admin: copy all rates from one brand to another within a channel.
   */
  copyBrandRates(channel: CardChannel, sourceBrand: CardBrand, targetBrand: CardBrand, changedBy: string): number {
    if (sourceBrand === targetBrand) {
      throw new FeesValidationError('Selecione bandeiras diferentes para copiar.', 400, 'SAME_BRAND');
    }
    const sourceRules = this.listRules({ channel, brand: sourceBrand });
    if (sourceRules.length === 0) {
      throw new FeesValidationError('Nenhuma taxa encontrada na bandeira de origem.', 404, 'NO_SOURCE_RULES');
    }

    const now = new Date().toISOString();
    const settings = this.getSettings();
    const nextVersion = settings.active_version + 1;
    let updated = 0;

    const tx = this.db.transaction(() => {
      const updateStmt = this.db.prepare(`
        UPDATE card_fee_rules
        SET rate_percent = ?, active = ?, version = ?, effective_from = ?, updated_at = ?, updated_by = ?
        WHERE operator_name = 'InfinitePay' AND channel = ? AND brand = ? AND modality = ? AND installments = ?
      `);

      for (const r of sourceRules) {
        const res = updateStmt.run(
          r.rate_percent,
          r.active ? 1 : 0,
          nextVersion,
          now,
          now,
          changedBy,
          channel,
          targetBrand,
          r.modality,
          r.installments
        );
        if (res.changes > 0) updated++;
      }

      this.db.prepare(`
        UPDATE card_fee_settings SET active_version = ?, updated_at = ?, updated_by = ? WHERE id = 1
      `).run(nextVersion, now, changedBy);

      this.db.prepare(`
        INSERT INTO card_fee_audit_logs (
          action, operator_name, channel, brand, version, reason, changed_by, changed_at
        ) VALUES ('COPY_BRAND_RATES', 'InfinitePay', ?, ?, ?, ?, ?, ?)
      `).run(channel, targetBrand, nextVersion, `Taxas copiadas de ${sourceBrand} para ${targetBrand} (${channel})`, changedBy, now);
    });
    tx();

    return updated;
  }

  getAuditLogs(limit = 100): any[] {
    return this.db.prepare(`
      SELECT * FROM card_fee_audit_logs ORDER BY id DESC LIMIT ?
    `).all(Math.min(500, Math.max(1, limit)));
  }

  /**
   * Record a card transaction in the reconciliation ledger.
   * Never alters historical transactions when fees change later.
   */
  recordCardTransaction(input: CardTransactionInput): number {
    const now = new Date().toISOString();
    const res = this.db.prepare(`
      INSERT INTO card_transactions (
        origin_type, origin_id, sale_id, os_id, payment_id,
        customer_id, customer_name, operator_name, channel, brand,
        modality, installments, pass_through, rate_percent, rule_version,
        original_amount_cents, gross_charged_cents, surcharge_cents,
        expected_fee_cents, expected_net_cents,
        reconciliation_status, absorb_reason, nsu_code, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDENTE', ?, ?, ?, ?)
    `).run(
      input.origin_type,
      input.origin_id ?? null,
      input.sale_id ?? null,
      input.os_id ?? null,
      input.payment_id ?? null,
      input.customer_id ?? null,
      input.customer_name ?? null,
      input.operator_name || 'InfinitePay',
      input.channel,
      input.brand,
      input.modality,
      input.installments || 1,
      input.pass_through ? 1 : 0,
      input.rate_percent,
      input.rule_version || 1,
      input.original_amount_cents,
      input.gross_charged_cents,
      input.surcharge_cents,
      input.expected_fee_cents,
      input.expected_net_cents,
      input.absorb_reason ?? null,
      input.nsu_code ?? null,
      input.created_by ?? null,
      now
    );
    return Number(res.lastInsertRowid);
  }

  /**
   * Integração atômica PDV / O.S. -> card_transactions (cálculo oficial no backend em centavos, idempotente).
   */
  recordSaleCardTransactionIfNeeded(params: {
    saleId: string | number;
    osId?: number | null;
    saleType?: string | null;
    paymentMethod?: string | null;
    paymentStatus?: string | null;
    customerId?: number | null;
    customerName?: string | null;
    totalReais: number;
    originalAmountReais?: number | null;
    channel?: string | null;
    brand?: string | null;
    modality?: string | null;
    installments?: number | null;
    passThrough?: boolean | null;
    absorbReason?: string | null;
    nsuCode?: string | null;
    createdBy?: string | null;
  }): number | null {
    if (params.paymentStatus !== 'Pago') return null;
    const pm = String(params.paymentMethod || '').trim().toLowerCase();
    const isExplicitCredit = pm.includes('crédito') || pm.includes('credito');
    const isExplicitDebit = pm.includes('débito') || pm.includes('debito');
    const isGenericCard = pm.includes('cartão') || pm.includes('cartao');
    if (!isExplicitCredit && !isExplicitDebit && !isGenericCard) return null;
    if (!Number.isFinite(params.totalReais) || params.totalReais <= 0) return null;

    // Prioriza modalidade explicitamente informada; nunca assume crédito para 'Cartão' genérico sem modalidade
    const rawMod = String(params.modality || '').trim().toUpperCase();
    let modality: 'CREDITO' | 'DEBITO';
    if (rawMod === 'DEBITO' || rawMod === 'DÉBITO') {
      modality = 'DEBITO';
    } else if (rawMod === 'CREDITO' || rawMod === 'CRÉDITO') {
      modality = 'CREDITO';
    } else if (isExplicitDebit) {
      modality = 'DEBITO';
    } else if (isExplicitCredit) {
      modality = 'CREDITO';
    } else {
      throw new FeesValidationError(
        'Modalidade do cartão (CREDITO ou DEBITO) obrigatória para pagamentos em cartão.',
        400,
        'CARD_MODALITY_REQUIRED'
      );
    }

    // Idempotência: evita duplicidade para a mesma venda ativa
    const existing = this.db.prepare(
      `SELECT id FROM card_transactions WHERE sale_id = ? AND reconciliation_status != 'CANCELADO'`
    ).get(params.saleId as any) as any;
    if (existing) return Number(existing.id);

    const channel = (params.channel || 'POS') as any;
    const brand = (params.brand || 'Mastercard') as any;
    const installments = modality === 'DEBITO' ? 1 : Math.max(1, Math.min(12, Number(params.installments) || 1));
    const passThrough = params.passThrough !== undefined && params.passThrough !== null ? Boolean(params.passThrough) : true;
    const grossCents = toCents(params.totalReais);
    const hasOriginal = Boolean(params.originalAmountReais && params.originalAmountReais > 0);
    const baseReais = hasOriginal ? Number(params.originalAmountReais) : params.totalReais;
    const baseCents = toCents(baseReais);

    const sim = this.simulate({
      net_amount: baseReais,
      channel,
      brand,
      modality,
      installments,
      pass_through: passThrough,
    });

    const ratePercent = Number(sim.rate_percent ?? 0);
    const ruleVersion = Number(sim.rule_version ?? 1);
    const finalGrossCents = hasOriginal && sim.available && sim.gross_total_cents > 0 ? sim.gross_total_cents : grossCents;
    const finalFeeCents = hasOriginal && sim.available && sim.fee_cents > 0 ? sim.fee_cents : Math.round((finalGrossCents * ratePercent) / 100);
    const finalNetCents = Math.max(0, finalGrossCents - finalFeeCents);
    const finalOriginalCents = hasOriginal ? baseCents : (passThrough ? finalNetCents : finalGrossCents);
    const finalSurchargeCents = Math.max(0, finalGrossCents - finalOriginalCents);

    const originType = params.osId || String(params.saleType || '').toUpperCase().includes('OS') || String(params.saleType || '').toUpperCase().includes('OFICINA')
      ? 'OS'
      : 'PDV';

    return this.recordCardTransaction({
      origin_type: originType as any,
      origin_id: params.osId || null,
      sale_id: params.saleId as any,
      os_id: params.osId || null,
      customer_id: params.customerId || null,
      customer_name: params.customerName || 'Consumidor',
      operator_name: 'InfinitePay',
      channel,
      brand,
      modality: modality as any,
      installments,
      pass_through: passThrough,
      rate_percent: ratePercent,
      rule_version: ruleVersion,
      original_amount_cents: finalOriginalCents,
      gross_charged_cents: finalGrossCents,
      surcharge_cents: finalSurchargeCents,
      expected_fee_cents: finalFeeCents,
      expected_net_cents: finalNetCents,
      absorb_reason: params.absorbReason || null,
      nsu_code: params.nsuCode || null,
      created_by: params.createdBy || 'Sistema',
    });
  }

  /**
   * Cancela atomicamente transações de cartão vinculadas a uma venda cancelada (preservando auditoria).
   */
  cancelCardTransactionsBySaleId(saleId: string | number, actor: string, reason: string): number {
    const info = this.db.prepare(`
      UPDATE card_transactions
      SET reconciliation_status = 'CANCELADO',
          reconciled_at = ?,
          reconciled_by = ?,
          reconciliation_note = ?
      WHERE sale_id = ?
        AND reconciliation_status != 'CANCELADO'
    `).run(new Date().toISOString(), actor, reason || 'Cancelamento de venda', saleId as any);
    return Number(info.changes || 0);
  }

  /**
   * Cancela atomicamente transações de cartão vinculadas a uma Ordem de Serviço cancelada.
   */
  cancelCardTransactionsByOsId(osId: number, actor: string, reason: string): number {
    const info = this.db.prepare(`
      UPDATE card_transactions
      SET reconciliation_status = 'CANCELADO',
          reconciled_at = ?,
          reconciled_by = ?,
          reconciliation_note = ?
      WHERE os_id = ?
        AND reconciliation_status != 'CANCELADO'
    `).run(new Date().toISOString(), actor, reason || 'Cancelamento de Ordem de Serviço', osId);
    return Number(info.changes || 0);
  }

  /**
   * Cancela atomicamente transações de cartão vinculadas a um recebimento estornado.
   */
  cancelCardTransactionsByPaymentId(paymentId: number, actor: string, reason: string): number {
    const info = this.db.prepare(`
      UPDATE card_transactions
      SET reconciliation_status = 'CANCELADO',
          reconciled_at = ?,
          reconciled_by = ?,
          reconciliation_note = ?
      WHERE payment_id = ?
        AND reconciliation_status != 'CANCELADO'
    `).run(new Date().toISOString(), actor, reason || 'Estorno de recebimento', paymentId);
    return Number(info.changes || 0);
  }

  /**
   * Reconcile a card transaction against actual InfinitePay deposit.
   */
  reconcileTransaction(
    txId: number,
    actualReceivedAmount: number,
    reconciledBy: string,
    note?: string
  ): any {
    const existing = this.db.prepare(`SELECT * FROM card_transactions WHERE id = ?`).get(txId) as any;
    if (!existing) throw new FeesValidationError('Transação de cartão não encontrada.', 404, 'TX_NOT_FOUND');
    if (String(existing.reconciliation_status || '').toUpperCase() === 'CANCELADO') {
      throw new FeesValidationError('Não é permitido conciliar uma transação CANCELADA.', 409, 'TX_CANCELLED');
    }

    const actualCents = toCents(actualReceivedAmount);
    const diff = Math.abs(actualCents - Number(existing.expected_net_cents));
    const status = diff <= 1 ? 'CONCILIADO' : 'DIVERGENTE';
    const now = new Date().toISOString();

    this.db.prepare(`
      UPDATE card_transactions
      SET actual_received_cents = ?, reconciliation_status = ?, reconciled_at = ?, reconciled_by = ?, reconciliation_note = ?
      WHERE id = ?
    `).run(actualCents, status, now, reconciledBy, note || null, txId);

    return this.db.prepare(`SELECT * FROM card_transactions WHERE id = ?`).get(txId);
  }

  getDashboard(filters?: { startDate?: string; endDate?: string; status?: string }): any {
    let where = `WHERE 1=1`;
    const params: any[] = [];
    if (filters?.startDate) {
      where += ` AND substr(created_at, 1, 10) >= ?`;
      params.push(filters.startDate);
    }
    if (filters?.endDate) {
      where += ` AND substr(created_at, 1, 10) <= ?`;
      params.push(filters.endDate);
    }
    if (filters?.status && filters.status !== 'TODOS') {
      where += ` AND reconciliation_status = ?`;
      params.push(filters.status);
    }

    const activeFilter = `AND reconciliation_status != 'CANCELADO'`;
    const summary = this.db.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN reconciliation_status != 'CANCELADO' THEN 1 ELSE 0 END), 0) as total_count,
        COALESCE(SUM(CASE WHEN reconciliation_status != 'CANCELADO' THEN original_amount_cents ELSE 0 END), 0) as total_original_cents,
        COALESCE(SUM(CASE WHEN reconciliation_status != 'CANCELADO' THEN gross_charged_cents ELSE 0 END), 0) as total_gross_cents,
        COALESCE(SUM(CASE WHEN reconciliation_status != 'CANCELADO' THEN surcharge_cents ELSE 0 END), 0) as total_surcharge_cents,
        COALESCE(SUM(CASE WHEN reconciliation_status != 'CANCELADO' THEN expected_fee_cents ELSE 0 END), 0) as total_expected_fee_cents,
        COALESCE(SUM(CASE WHEN reconciliation_status != 'CANCELADO' THEN expected_net_cents ELSE 0 END), 0) as total_expected_net_cents,
        COALESCE(SUM(CASE WHEN reconciliation_status IN ('CONCILIADO', 'DIVERGENTE') AND actual_received_cents IS NOT NULL THEN actual_received_cents ELSE 0 END), 0) as total_actual_received_cents,
        COALESCE(SUM(CASE WHEN reconciliation_status != 'CANCELADO' AND pass_through = 0 THEN expected_fee_cents ELSE 0 END), 0) as total_absorbed_fee_cents,
        COALESCE(SUM(CASE WHEN reconciliation_status = 'PENDENTE' THEN 1 ELSE 0 END), 0) as pending_count,
        COALESCE(SUM(CASE WHEN reconciliation_status = 'CONCILIADO' THEN 1 ELSE 0 END), 0) as reconciled_count,
        COALESCE(SUM(CASE WHEN reconciliation_status = 'DIVERGENTE' THEN 1 ELSE 0 END), 0) as divergent_count,
        COALESCE(SUM(CASE WHEN reconciliation_status = 'CANCELADO' THEN 1 ELSE 0 END), 0) as cancelled_count
      FROM card_transactions ${where}
    `).get(...params) as any;

    const byChannel = this.db.prepare(`
      SELECT channel, COUNT(*) as count,
        COALESCE(SUM(gross_charged_cents), 0) as gross_cents,
        COALESCE(SUM(expected_fee_cents), 0) as fee_cents,
        COALESCE(SUM(expected_net_cents), 0) as net_cents
      FROM card_transactions ${where} ${activeFilter}
      GROUP BY channel
    `).all(...params);

    const byBrand = this.db.prepare(`
      SELECT brand, COUNT(*) as count,
        COALESCE(SUM(gross_charged_cents), 0) as gross_cents,
        COALESCE(SUM(expected_fee_cents), 0) as fee_cents,
        COALESCE(SUM(expected_net_cents), 0) as net_cents
      FROM card_transactions ${where} ${activeFilter}
      GROUP BY brand
    `).all(...params);

    const transactions = this.db.prepare(`
      SELECT * FROM card_transactions ${where} ORDER BY id DESC LIMIT 200
    `).all(...params);

    return {
      summary: {
        total_count: Number(summary?.total_count || 0),
        total_original: fromCents(Number(summary?.total_original_cents || 0)),
        total_gross: fromCents(Number(summary?.total_gross_cents || 0)),
        total_surcharge: fromCents(Number(summary?.total_surcharge_cents || 0)),
        total_expected_fee: fromCents(Number(summary?.total_expected_fee_cents || 0)),
        total_expected_net: fromCents(Number(summary?.total_expected_net_cents || 0)),
        total_actual_received: fromCents(Number(summary?.total_actual_received_cents || 0)),
        total_absorbed_fee: fromCents(Number(summary?.total_absorbed_fee_cents || 0)),
        pending_count: Number(summary?.pending_count || 0),
        reconciled_count: Number(summary?.reconciled_count || 0),
        divergent_count: Number(summary?.divergent_count || 0),
        cancelled_count: Number(summary?.cancelled_count || 0)
      },
      by_channel: byChannel,
      by_brand: byBrand,
      transactions
    };
  }
}
