// server/modules/services/services.types.ts

export type PayoutMode = 'PERCENTUAL' | 'FIXO' | 'SEM_REPASSE' | 'PERSONALIZADO';
export type DifficultyLevel = 'BAIXA' | 'MEDIA' | 'ALTA' | 'ESPECIALIZADA';
export type CommissionReleaseRule = 'OS_CRIADA' | 'OS_FINALIZADA' | 'OS_PAGA';

export interface ServiceCategory {
  id: number;
  user_id: number;
  name: string;
  icon: string;
  subcategories: string[];
  sort_order: number;
  active: number;
  created_at?: string;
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
  service_id?: number;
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
  user_id: number;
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
  created_at?: string;
  updated_at?: string;
  variants?: ServiceVariant[];
  mechanic_rules?: ServiceMechanicRule[];
  economics?: ServiceEconomics;
  os_usage_count?: number;
}

export interface MechanicSplitEntry {
  mechanic_id: number;
  mechanic_name?: string;
  share_percent: number;
  payout_amount: number;
}

export function roundCents(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function normalizeSearchText(text?: string | null): string {
  if (!text) return '';
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function calculateServiceEconomics(params: {
  base_price: number;
  promo_price?: number;
  discount_value?: number;
  consumables_cost?: number;
  other_direct_costs?: number;
  payout_mode: PayoutMode;
  payout_percent?: number;
  payout_fixed?: number;
  discount_affects_payout?: number | boolean;
  mechanic_rule?: ServiceMechanicRule | null;
}): ServiceEconomics {
  const grossPrice = params.promo_price && params.promo_price > 0 ? params.promo_price : params.base_price;
  const discount = Math.max(0, Number(params.discount_value) || 0);
  const final_price = roundCents(Math.max(0, (Number(grossPrice) || 0) - discount));
  const baseForPercent = params.discount_affects_payout === false || params.discount_affects_payout === 0
    ? roundCents(Math.max(0, Number(grossPrice) || 0))
    : final_price;

  let effectiveMode: PayoutMode = params.payout_mode || 'PERCENTUAL';
  let effectivePercent = Number(params.payout_percent ?? 50);
  let effectiveFixed = Number(params.payout_fixed ?? 0);

  if (effectiveMode === 'PERSONALIZADO' && params.mechanic_rule) {
    effectiveMode = params.mechanic_rule.payout_mode;
    effectivePercent = Number(params.mechanic_rule.payout_percent ?? 50);
    effectiveFixed = Number(params.mechanic_rule.payout_fixed ?? 0);
  }

  let mechanic_payout = 0;
  if (effectiveMode === 'SEM_REPASSE') {
    mechanic_payout = 0;
  } else if (effectiveMode === 'FIXO') {
    // Repasse fixo nunca soma percentual adicional
    mechanic_payout = roundCents(Math.max(0, effectiveFixed));
  } else {
    // PERCENTUAL (ou PERSONALIZADO sem regra especifica -> fallback percentual)
    mechanic_payout = roundCents(baseForPercent * (Math.max(0, effectivePercent) / 100));
  }

  const company_revenue_after_payout = roundCents(final_price - mechanic_payout);
  const direct_costs = roundCents(
    Math.max(0, Number(params.consumables_cost) || 0) +
    Math.max(0, Number(params.other_direct_costs) || 0)
  );
  const contribution_margin_brl = roundCents(company_revenue_after_payout - direct_costs);
  const contribution_margin_pct = final_price > 0
    ? roundCents((contribution_margin_brl / final_price) * 100)
    : 0;

  return {
    final_price,
    mechanic_payout,
    company_revenue_after_payout,
    direct_costs,
    contribution_margin_brl,
    contribution_margin_pct
  };
}

/**
 * Distribui o repasse total entre multiplos mecanicos sem duplicar o valor total.
 */
export function distributeMechanicPayout(
  totalPayout: number,
  mechanics: { mechanic_id: number; mechanic_name?: string; share_percent?: number }[]
): MechanicSplitEntry[] {
  if (!mechanics || mechanics.length === 0) return [];
  const cleanTotal = roundCents(Math.max(0, totalPayout));
  if (mechanics.length === 1) {
    return [{
      mechanic_id: mechanics[0].mechanic_id,
      mechanic_name: mechanics[0].mechanic_name,
      share_percent: 100,
      payout_amount: cleanTotal
    }];
  }

  const totalShareInput = mechanics.reduce((acc, m) => acc + (Number(m.share_percent) || 0), 0);
  const normalizedShares = mechanics.map(m =>
    totalShareInput > 0
      ? (Number(m.share_percent) || 0) / totalShareInput
      : 1 / mechanics.length
  );

  let allocatedCents = 0;
  const totalCents = Math.round(cleanTotal * 100);

  return mechanics.map((m, idx) => {
    const isLast = idx === mechanics.length - 1;
    const shareCents = isLast
      ? totalCents - allocatedCents
      : Math.round(totalCents * normalizedShares[idx]);
    allocatedCents += shareCents;
    return {
      mechanic_id: m.mechanic_id,
      mechanic_name: m.mechanic_name,
      share_percent: roundCents(normalizedShares[idx] * 100),
      payout_amount: roundCents(shareCents / 100)
    };
  });
}

export const DEFAULT_SERVICE_CATEGORIES: { name: string; icon: string; subcategories: string[] }[] = [
  { name: 'Motor', icon: 'Cog', subcategories: ['Parte de Cima', 'Parte de Baixo', 'Válvulas', 'Juntas e Retentores'] },
  { name: 'Retífica', icon: 'Wrench', subcategories: ['Cilindro e Pistão', 'Cabeçote', 'Virabrequim'] },
  { name: 'Injeção eletrônica', icon: 'Cpu', subcategories: ['Limpeza de Bico', 'TBI / Corpo de Borboleta', 'Sensores', 'Bomba de Combustível'] },
  { name: 'Carburador', icon: 'Flame', subcategories: ['Limpeza Completa', 'Regulagem', 'Reparo / Boia'] },
  { name: 'Sistema elétrico', icon: 'Zap', subcategories: ['Chicote', 'Bateria e Carga', 'Estator / Retificador', 'Iluminação', 'Partida'] },
  { name: 'Freios', icon: 'Disc', subcategories: ['Pastilhas', 'Lonas', 'Sangria / Fluido', 'Disco e Pinça'] },
  { name: 'Suspensão dianteira', icon: 'ArrowUpDown', subcategories: ['Retentores de Bengala', 'Óleo de Bengala', 'Alinhamento'] },
  { name: 'Suspensão traseira', icon: 'Sliders', subcategories: ['Amortecedor', 'Balança / Buchas', 'Pro-Link'] },
  { name: 'Caixa de direção', icon: 'Compass', subcategories: ['Troca Completa', 'Lubrificação e Reaperto'] },
  { name: 'Embreagem', icon: 'Layers', subcategories: ['Discos e Separadores', 'Cabo', 'Platô e Campana'] },
  { name: 'Transmissão', icon: 'Settings', subcategories: ['Câmbio', 'Eixo Pinhão', 'Trambulador'] },
  { name: 'Kit relação', icon: 'Link', subcategories: ['Troca Completa', 'Esticamento e Lubrificação', 'Corrente'] },
  { name: 'Pneus e câmaras', icon: 'CircleDot', subcategories: ['Troca de Pneu', 'Remendo / Câmara', 'Vulcanização'] },
  { name: 'Rodas e rolamentos', icon: 'Circle', subcategories: ['Rolamentos', 'Alinhamento / Raiação', 'Cubo e Raios'] },
  { name: 'Lubrificação', icon: 'Droplets', subcategories: ['Troca de Óleo', 'Filtro de Óleo', 'Lubrificação Geral'] },
  { name: 'Revisão preventiva', icon: 'ShieldCheck', subcategories: ['Revisão Básica', 'Checklist 20 Itens'] },
  { name: 'Revisão completa', icon: 'ClipboardCheck', subcategories: ['Revisão Geral', 'Revisão de Viagem'] },
  { name: 'Escapamento', icon: 'Wind', subcategories: ['Troca', 'Vedação / Junta', 'Solda'] },
  { name: 'Carenagens e acessórios', icon: 'Shield', subcategories: ['Instalação de Acessórios', 'Carenagens', 'Bauleto / Protetor'] },
  { name: 'Diagnóstico', icon: 'Activity', subcategories: ['Scanner Eletrônico', 'Avaliação Mecânica', 'Orçamento Técnico'] },
  { name: 'Limpeza', icon: 'Sparkles', subcategories: ['Lavagem Técnica', 'Descarbonização'] },
  { name: 'Socorro e assistência', icon: 'Truck', subcategories: ['Socorro Externo', 'Resgate / Guincho'] },
  { name: 'Outros serviços', icon: 'MoreHorizontal', subcategories: ['Serviços Diversos'] }
];
