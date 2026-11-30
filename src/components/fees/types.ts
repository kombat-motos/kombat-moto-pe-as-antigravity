// src/components/fees/types.ts
// Frontend types & pure integer-cent helper for Central Unificada de Taxas InfinitePay

export type CardChannel = 'POS' | 'INFINITETAP' | 'LINK';
export type CardBrand = 'Visa' | 'Mastercard' | 'Elo' | 'American Express' | 'Hipercard';
export type CardModality = 'DEBITO' | 'CREDITO';

export const CARD_CHANNELS: { id: CardChannel; label: string; short: string }[] = [
  { id: 'POS', label: 'Maquininha POS', short: 'POS' },
  { id: 'INFINITETAP', label: 'InfiniteTap', short: 'InfiniteTap' },
  { id: 'LINK', label: 'Link de Pagamento', short: 'Link' }
];

export const CARD_BRANDS: { id: CardBrand; label: string; short: string; color: string }[] = [
  { id: 'Visa', label: 'Visa', short: 'VISA', color: 'from-blue-600 to-blue-800' },
  { id: 'Mastercard', label: 'Mastercard', short: 'MASTER', color: 'from-red-600 to-amber-500' },
  { id: 'Elo', label: 'Elo', short: 'ELO', color: 'from-zinc-700 to-amber-500' },
  { id: 'American Express', label: 'American Express', short: 'AMEX', color: 'from-sky-500 to-sky-700' },
  { id: 'Hipercard', label: 'Hipercard', short: 'HIPER', color: 'from-red-700 to-rose-900' }
];

export interface CardFeeRuleDTO {
  id: number;
  operator_name: string;
  channel: CardChannel;
  brand: CardBrand;
  modality: CardModality;
  installments: number;
  rate_percent: number | null;
  active: boolean;
  version: number;
  effective_from: string;
  updated_at: string;
  updated_by?: string | null;
}

export interface CardFeeSettingsDTO {
  operator_name: string;
  pass_through_default: boolean;
  max_installments: number;
  min_installment_cents: number;
  allow_absorb_fee_admin_only?: boolean;
  active_version: number;
}

export interface PublicFeeTableDTO {
  operator_name: string;
  pass_through_default: boolean;
  max_installments: number;
  min_installment_cents: number;
  active_version: number;
  rules: CardFeeRuleDTO[];
}

export interface InstallmentSplitPart {
  count: number;
  value_cents: number;
  value: number;
}

export interface CardSimulationDTO {
  available: boolean;
  unavailable_reason?: string;
  operator_name: string;
  channel: CardChannel;
  channel_label: string;
  brand: CardBrand;
  modality: CardModality;
  installments: number;
  pass_through: boolean;
  rate_percent: number | null;
  rule_version: number;
  net_target_cents: number;
  net_target: number;
  gross_total_cents: number;
  gross_total: number;
  fee_cents: number;
  fee_amount: number;
  surcharge_cents: number;
  surcharge_amount: number;
  estimated_store_net_cents: number;
  estimated_store_net: number;
  installment_value_cents: number;
  installment_value: number;
  installment_parts: InstallmentSplitPart[];
  installment_summary: string;
}

export const fmtBRL = (val: number) =>
  Number(val || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export function simulateLocallyFromTable(
  table: PublicFeeTableDTO | null,
  netAmount: number,
  channel: CardChannel,
  brand: CardBrand,
  modality: CardModality,
  installments: number,
  passThrough = true
): CardSimulationDTO {
  const channelLabel = CARD_CHANNELS.find(c => c.id === channel)?.label || channel;
  const inst = modality === 'DEBITO' ? 1 : Math.max(1, Math.min(12, Math.floor(installments || 1)));
  const netTargetCents = Math.max(0, Math.round(Number(netAmount || 0) * 100));

  const unavailable = (reason: string): CardSimulationDTO => ({
    available: false,
    unavailable_reason: reason,
    operator_name: table?.operator_name || 'InfinitePay',
    channel,
    channel_label: channelLabel,
    brand,
    modality,
    installments: inst,
    pass_through: passThrough,
    rate_percent: null,
    rule_version: table?.active_version || 1,
    net_target_cents: netTargetCents,
    net_target: netTargetCents / 100,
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

  if (!table) return unavailable('Carregando tabela de taxas...');
  const rule = table.rules.find(
    r => r.channel === channel && r.brand === brand && r.modality === modality && r.installments === inst
  );

  if (!rule || !rule.active || rule.rate_percent === null) {
    return unavailable(`${modality === 'DEBITO' ? 'Débito' : `Crédito ${inst}x`} indisponível para ${brand} em ${channelLabel}.`);
  }

  if (modality === 'CREDITO' && inst > (table.max_installments || 12)) {
    return unavailable(`Máximo de ${table.max_installments}x permitido.`);
  }

  const rate = rule.rate_percent;
  let grossCents: number;
  let feeCents: number;
  let estNetCents: number;
  let surchargeCents: number;

  if (passThrough) {
    grossCents = Math.ceil(netTargetCents / (1 - rate / 100));
    feeCents = Math.round((grossCents * rate) / 100);
    while (grossCents - feeCents < netTargetCents) {
      grossCents += 1;
      feeCents = Math.round((grossCents * rate) / 100);
    }
    estNetCents = grossCents - feeCents;
    surchargeCents = grossCents - netTargetCents;
  } else {
    grossCents = netTargetCents;
    feeCents = Math.round((grossCents * rate) / 100);
    estNetCents = grossCents - feeCents;
    surchargeCents = 0;
  }

  if (modality === 'CREDITO' && inst > 1 && (table.min_installment_cents || 0) > 0) {
    if (Math.floor(grossCents / inst) < table.min_installment_cents) {
      return unavailable(`Parcela mínima de ${fmtBRL(table.min_installment_cents / 100)} não atingida.`);
    }
  }

  const base = Math.floor(grossCents / inst);
  const rem = grossCents - base * inst;
  const parts: InstallmentSplitPart[] = [];
  if (rem === 0) {
    parts.push({ count: inst, value_cents: base, value: base / 100 });
  } else {
    if (inst - rem > 0) parts.push({ count: inst - rem, value_cents: base, value: base / 100 });
    parts.push({ count: rem, value_cents: base + 1, value: (base + 1) / 100 });
  }
  const summary = parts.map(p => `${p.count}x de ${fmtBRL(p.value)}`).join(' + ');

  return {
    available: true,
    operator_name: rule.operator_name,
    channel,
    channel_label: channelLabel,
    brand,
    modality,
    installments: inst,
    pass_through: passThrough,
    rate_percent: rate,
    rule_version: rule.version,
    net_target_cents: netTargetCents,
    net_target: netTargetCents / 100,
    gross_total_cents: grossCents,
    gross_total: grossCents / 100,
    fee_cents: feeCents,
    fee_amount: feeCents / 100,
    surcharge_cents: surchargeCents,
    surcharge_amount: surchargeCents / 100,
    estimated_store_net_cents: estNetCents,
    estimated_store_net: estNetCents / 100,
    installment_value_cents: base,
    installment_value: base / 100,
    installment_parts: parts,
    installment_summary: summary
  };
}
