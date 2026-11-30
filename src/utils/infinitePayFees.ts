/**
 * Fonte Única Frontend de Taxas Oficiais InfinitePay (Maquininha POS)
 * Alinhada centavo a centavo com server/modules/fees/fees.service.ts (FeesService.simulate)
 */

export const INFINITEPAY_POS_CREDIT_FEES: Record<number, number> = {
  1: 3.15,
  2: 5.39,
  3: 6.12,
  4: 6.85,
  5: 7.57,
  6: 8.28,
  7: 8.99,
  8: 9.69,
  9: 10.38,
  10: 11.06,
  11: 11.74,
  12: 12.40,
};

export const INFINITEPAY_POS_DEBIT_FEE = 1.37;

export interface CardFeeCalculationResult {
  netTarget: number;
  grossTotal: number;
  feePercent: number;
  feeAmount: number;
  surchargeAmount: number;
  estimatedStoreNet: number;
  installments: number;
  installmentValue: number;
  installmentSummary: string;
}

function toCents(amount: number): number {
  const n = Number(amount);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
}

function fromCents(cents: number): number {
  return Math.round(cents) / 100;
}

export function splitInstallmentsExactClient(totalCents: number, installments: number): {
  summary: string;
  baseValue: number;
} {
  const n = Math.max(1, Math.floor(installments));
  const base = Math.floor(totalCents / n);
  const remainder = totalCents - base * n;
  const parts: Array<{ count: number; valueCents: number }> = [];

  if (remainder === 0) {
    parts.push({ count: n, valueCents: base });
  } else {
    const lowCount = n - remainder;
    if (lowCount > 0) {
      parts.push({ count: lowCount, valueCents: base });
    }
    parts.push({ count: remainder, valueCents: base + 1 });
  }

  const fmt = (c: number) =>
    `R$ ${(c / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  const summary =
    parts.length === 1
      ? `${parts[0].count}x de ${fmt(parts[0].valueCents)}`
      : parts.map(p => `${p.count}x de ${fmt(p.valueCents)}`).join(' + ');

  return { summary, baseValue: fromCents(base) };
}

/**
 * Calcula o repasse integral da taxa InfinitePay ao cliente com precisão de centavos,
 * garantindo que o valor líquido estimado da loja seja sempre >= valor original.
 * Fórmula idêntica ao FeesService.simulate do backend.
 */
export function calculateInfinitePayPassThrough(
  netAmount: number,
  ratePercent: number,
  installments: number = 1
): CardFeeCalculationResult {
  const n = Math.max(1, Math.floor(installments || 1));
  const netTargetCents = Math.max(0, toCents(netAmount));
  const rate = Number(ratePercent) || 0;

  if (netTargetCents === 0 || rate <= 0 || rate >= 100) {
    const split = splitInstallmentsExactClient(netTargetCents, n);
    return {
      netTarget: fromCents(netTargetCents),
      grossTotal: fromCents(netTargetCents),
      feePercent: rate,
      feeAmount: 0,
      surchargeAmount: 0,
      estimatedStoreNet: fromCents(netTargetCents),
      installments: n,
      installmentValue: fromCents(Math.round(netTargetCents / n)),
      installmentSummary: split.summary,
    };
  }

  let grossCents = Math.ceil(netTargetCents / (1 - rate / 100));
  let feeCents = Math.round((grossCents * rate) / 100);
  while (grossCents - feeCents < netTargetCents) {
    grossCents += 1;
    feeCents = Math.round((grossCents * rate) / 100);
  }
  const estimatedNetCents = grossCents - feeCents;
  const surchargeCents = grossCents - netTargetCents;
  const split = splitInstallmentsExactClient(grossCents, n);

  return {
    netTarget: fromCents(netTargetCents),
    grossTotal: fromCents(grossCents),
    feePercent: rate,
    feeAmount: fromCents(feeCents),
    surchargeAmount: fromCents(surchargeCents),
    estimatedStoreNet: fromCents(estimatedNetCents),
    installments: n,
    installmentValue: fromCents(Math.ceil(grossCents / n)),
    installmentSummary: split.summary,
  };
}

/**
 * Migra automaticamente tabelas antigas salvas no localStorage (ex: 6x = 8.01% ou 7.5%)
 * para a tabela oficial InfinitePay (6x = 8.28%).
 */
export function getInitialInfinitePayFees(): Record<number, number> {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    return { ...INFINITEPAY_POS_CREDIT_FEES };
  }
  try {
    const raw = localStorage.getItem('cardFeesSettings');
    if (!raw) {
      localStorage.setItem('cardFeesSettings', JSON.stringify(INFINITEPAY_POS_CREDIT_FEES));
      return { ...INFINITEPAY_POS_CREDIT_FEES };
    }
    const parsed = JSON.parse(raw);
    if (!parsed || parsed[6] === 8.01 || parsed[6] === 7.5 || parsed[1] === 3.05 || parsed[2] === 4.3) {
      localStorage.setItem('cardFeesSettings', JSON.stringify(INFINITEPAY_POS_CREDIT_FEES));
      return { ...INFINITEPAY_POS_CREDIT_FEES };
    }
    return { ...INFINITEPAY_POS_CREDIT_FEES, ...parsed };
  } catch {
    return { ...INFINITEPAY_POS_CREDIT_FEES };
  }
}
