// server/modules/fees/fees.types.ts
// Central Unificada de Taxas, Cartões e Parcelamentos — Kombat Moto Peças

export type CardChannel = 'POS' | 'INFINITETAP' | 'LINK';
export type CardBrand = 'Visa' | 'Mastercard' | 'Elo' | 'American Express' | 'Hipercard';
export type CardModality = 'DEBITO' | 'CREDITO';

export const CARD_CHANNELS: { id: CardChannel; label: string; description: string }[] = [
  { id: 'POS', label: 'Maquininha POS', description: 'Pagamento presencial na maquininha InfinitePay' },
  { id: 'INFINITETAP', label: 'InfiniteTap', description: 'Pagamento por aproximação no celular InfiniteTap' },
  { id: 'LINK', label: 'Link de Pagamento', description: 'Pagamento remoto via link InfinitePay' }
];

export const CARD_BRANDS: CardBrand[] = [
  'Visa',
  'Mastercard',
  'Elo',
  'American Express',
  'Hipercard'
];

export interface CardFeeRule {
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

export interface CardFeeSettings {
  id: number;
  operator_name: string;
  pass_through_default: boolean;
  max_installments: number;
  min_installment_cents: number;
  allow_absorb_fee_admin_only: boolean;
  active_version: number;
  updated_at: string;
  updated_by?: string | null;
}

export interface CardSimulationInput {
  net_amount: number; // Valor original / líquido desejado em R$
  channel: CardChannel;
  brand: CardBrand;
  modality: CardModality;
  installments: number;
  pass_through?: boolean; // default true (política comercial Kombat)
  operator_name?: string;
}

export interface InstallmentSplitPart {
  count: number;
  value_cents: number;
  value: number;
}

export interface CardSimulationResult {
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

export interface CardTransactionInput {
  origin_type: 'PDV' | 'OS' | 'RECEBIMENTO' | 'CATALOGO' | 'OUTRO';
  origin_id?: number | null;
  sale_id?: number | null;
  os_id?: number | null;
  payment_id?: number | null;
  customer_id?: number | null;
  customer_name?: string | null;
  operator_name?: string;
  channel: CardChannel;
  brand: CardBrand;
  modality: CardModality;
  installments: number;
  pass_through: boolean;
  rate_percent: number;
  rule_version?: number;
  original_amount_cents: number;
  gross_charged_cents: number;
  surcharge_cents: number;
  expected_fee_cents: number;
  expected_net_cents: number;
  absorb_reason?: string | null;
  nsu_code?: string | null;
  created_by?: string | null;
}
