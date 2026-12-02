// src/components/services/types.ts

export type PayoutMode = 'PERCENTUAL' | 'FIXO' | 'SEM_REPASSE' | 'PERSONALIZADO';
export type DifficultyLevel = 'BAIXA' | 'MEDIA' | 'ALTA' | 'ESPECIALIZADA';
export type CommissionReleaseRule = 'OS_CRIADA' | 'OS_FINALIZADA' | 'OS_PAGA';

export interface ServiceCategory {
  id: number;
  name: string;
  icon: string;
  subcategories: string[];
  sort_order: number;
  active: number;
}

export interface ServiceVariant {
  id?: number;
  service_id?: number;
  code?: string;
  brand?: string;
  model: string;
  application_label?: string;
  sale_price: number;
  payout_mode: PayoutMode;
  payout_percent: number;
  payout_fixed: number;
  estimated_minutes: number;
  active: number;
}

export interface ServiceMechanicRule {
  id?: number;
  mechanic_id: number;
  mechanic_name?: string;
  payout_mode: 'PERCENTUAL' | 'FIXO' | 'SEM_REPASSE';
  payout_percent: number;
  payout_fixed: number;
}

export interface ServiceEconomics {
  final_price: number;
  mechanic_payout: number;
  company_revenue_after_payout: number;
  direct_costs: number;
  contribution_margin_brl: number;
  contribution_margin_pct: number;
}

export interface ServiceRecord {
  id: number;
  code: string;
  name: string;
  short_name?: string;
  description?: string;
  category?: string;
  category_id?: number | null;
  subcategory?: string;
  brand?: string;
  compatible_models?: string;
  year_start?: string;
  year_end?: string;
  is_universal: number;
  estimated_minutes: number;
  difficulty: DifficultyLevel;
  warranty_days: number;
  internal_notes?: string;
  active: number;
  base_price: number;
  price: number;
  min_price: number;
  promo_price: number;
  consumables_cost: number;
  other_direct_costs: number;
  max_discount_pct: number;
  payout_mode: PayoutMode;
  payout_percent: number;
  payout_fixed: number;
  discount_affects_payout: number;
  legacy_fixed_service_id?: number | null;
  variants?: ServiceVariant[];
  mechanic_rules?: ServiceMechanicRule[];
  economics?: ServiceEconomics;
  os_usage_count?: number;
}

export interface ServiceKPIs {
  period: { startDate: string; endDate: string };
  total_services: number;
  active_services: number;
  inactive_services: number;
  executed_in_period: number;
  labor_revenue: number | null;
  total_payouts: number | null;
  company_revenue_after_payout: number | null;
  average_ticket: number | null;
  most_performed_service: { name: string; count: number } | null;
  restricted?: boolean;
}

export interface ServicePermissions {
  role: string;
  can_view_financials: boolean;
  can_manage_services: boolean;
  can_edit_prices: boolean;
  can_edit_commissions: boolean;
  can_batch_adjust: boolean;
  can_inactivate: boolean;
  can_export_financials: boolean;
}

export function roundCents(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

export function computeClientEconomics(params: {
  base_price: number;
  promo_price?: number;
  consumables_cost?: number;
  other_direct_costs?: number;
  payout_mode: PayoutMode;
  payout_percent: number;
  payout_fixed: number;
}): ServiceEconomics {
  const final_price = roundCents(
    params.promo_price && params.promo_price > 0 ? params.promo_price : (Number(params.base_price) || 0)
  );
  let mechanic_payout = 0;
  if (params.payout_mode === 'SEM_REPASSE') mechanic_payout = 0;
  else if (params.payout_mode === 'FIXO') mechanic_payout = roundCents(Math.max(0, Number(params.payout_fixed) || 0));
  else mechanic_payout = roundCents(final_price * ((Number(params.payout_percent) || 0) / 100));

  const company_revenue_after_payout = roundCents(final_price - mechanic_payout);
  const direct_costs = roundCents((Number(params.consumables_cost) || 0) + (Number(params.other_direct_costs) || 0));
  const contribution_margin_brl = roundCents(company_revenue_after_payout - direct_costs);
  const contribution_margin_pct = final_price > 0 ? roundCents((contribution_margin_brl / final_price) * 100) : 0;

  return {
    final_price,
    mechanic_payout,
    company_revenue_after_payout,
    direct_costs,
    contribution_margin_brl,
    contribution_margin_pct
  };
}

export const PAYOUT_MODE_LABELS: Record<PayoutMode, string> = {
  PERCENTUAL: '% sobre mão de obra',
  FIXO: 'Valor fixo',
  SEM_REPASSE: 'Sem repasse',
  PERSONALIZADO: 'Personalizado por mecânico'
};

export const DIFFICULTY_LABELS: Record<DifficultyLevel, string> = {
  BAIXA: 'Baixa',
  MEDIA: 'Média',
  ALTA: 'Alta',
  ESPECIALIZADA: 'Especializada'
};
