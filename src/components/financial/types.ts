// src/components/financial/types.ts

export type DebtPaymentStatus = 'EM_ABERTO' | 'PARCIALMENTE_PAGO' | 'QUITADO' | 'CANCELADO';
export type DebtDueStatus = 'A_VENCER' | 'VENCIDO' | 'SEM_SALDO';
export type PaymentMethodCanonical = 'Pix' | 'Dinheiro' | 'Cartão de Débito' | 'Cartão de Crédito';
export type PaymentMode = 'NOTA_ESPECIFICA' | 'SALDO_GERAL' | 'LOTE';

export interface NotePaymentAllocation {
  allocation_id: number;
  payment_id: number;
  receipt_number: string;
  payment_date: string;
  created_at: string;
  payment_method: string;
  received_by: string;
  amount_applied: number;
  reversed_amount: number;
  net_applied: number;
  note_balance_before: number;
  note_balance_after: number;
  status: string;
  observation: string;
}

export interface ReceivableNote {
  id: number;
  customer_id: number;
  customer_name: string;
  sale_id: string | null;
  os_id: number | null;
  origin_type: 'VENDA' | 'OS' | 'MANUAL' | 'ACORDO';
  identifier: string;
  issue_date: string;
  due_date: string;
  parcel_number: number;
  total_parcels: number;
  original_value: number;
  additions_value: number;
  discounts_value: number;
  paid_value: number;
  balance: number;
  payment_status: DebtPaymentStatus;
  due_status: DebtDueStatus;
  legacy_status: string;
  days_overdue: number;
  is_overdue: boolean;
  is_due_today: boolean;
  moto_details: string;
  service_description: string;
  collection_status: string;
  last_collection_at: string | null;
  next_collection_at: string | null;
  promise_date: string | null;
  promise_amount: number | null;
  last_payment_at: string | null;
  payments_history: NotePaymentAllocation[];
}

export interface CustomerFinancialGroup {
  customer_id: number;
  customer_name: string;
  nickname: string;
  whatsapp: string;
  phone: string;
  cpf: string;
  cnpj: string;
  address: string;
  neighborhood: string;
  city: string;
  billing_day: number | null;
  credit_limit: number;
  remaining_credit_limit: number;
  credit_status: string;
  credit_block_reason: string;
  blocked_for_sales: boolean;
  total_original: number;
  total_additions: number;
  total_discounts: number;
  total_paid: number;
  total_balance: number;
  total_overdue: number;
  total_upcoming: number;
  total_due_today: number;
  open_notes_count: number;
  partial_notes_count: number;
  overdue_notes_count: number;
  paid_notes_count: number;
  max_overdue_days: number;
  has_overdue: boolean;
  has_due_today: boolean;
  last_payment_at: string | null;
  last_collection_at: string | null;
  notes: ReceivableNote[];
}

export interface AllocationPreview {
  credit_id: number;
  sale_id: string | null;
  identifier: string;
  due_date: string;
  original_value: number;
  paid_before: number;
  balance_before: number;
  additions_applied: number;
  discounts_applied: number;
  amount_applied: number;
  balance_after: number;
  status_after: DebtPaymentStatus;
  due_status_after: DebtDueStatus;
}

export interface ReceivePaymentPreview {
  customer_id: number;
  customer_name: string;
  mode: PaymentMode;
  amount: number;
  additions: number;
  discounts: number;
  customer_balance_before: number;
  customer_balance_after: number;
  target_balance_before: number;
  target_balance_after: number;
  allocations: AllocationPreview[];
}

export interface PaymentReceiptData {
  payment_id: number;
  receipt_number: string;
  customer_id: number;
  customer_name: string;
  customer_document: string;
  customer_whatsapp: string;
  payment_date: string;
  created_at: string;
  payment_method: string;
  mode: string;
  balance_before: number;
  amount_received: number;
  additions: number;
  discounts: number;
  balance_after: number;
  reversed_amount: number;
  status: string;
  received_by: string;
  observation: string;
  allocations: Array<{
    credit_id: number;
    sale_id: string | null;
    note_identifier: string;
    amount_applied: number;
    balance_before: number;
    balance_after: number;
    status_after: string;
    reversed_amount: number;
  }>;
  reversals: Array<{
    id: number;
    amount: number;
    reason: string;
    reversed_by_name: string;
    created_at: string;
  }>;
}

export interface PaymentHistoryItem {
  id: number;
  receipt_number: string;
  customer_id: number;
  customer_name: string;
  payment_date: string;
  created_at: string;
  payment_method: string;
  mode: string;
  amount: number;
  additions: number;
  discounts: number;
  reversed_amount: number;
  net_amount: number;
  balance_before: number;
  balance_after: number;
  received_by: string;
  observation: string;
  status: 'ATIVO' | 'PARCIALMENTE_ESTORNADO' | 'ESTORNADO';
  reversed_at: string | null;
  reversed_by_name: string | null;
  reversal_reason: string | null;
  cash_transaction_id: number | null;
  allocations: Array<{
    id: number;
    credit_id: number;
    sale_id: string | null;
    note_identifier: string;
    amount_applied: number;
    reversed_amount: number;
    net_applied: number;
    note_balance_before: number;
    note_balance_after: number;
    note_status_after: string;
    is_reversed: boolean;
  }>;
  reversals: Array<{
    id: number;
    amount: number;
    reason: string;
    reversed_by_name: string;
    created_at: string;
    cash_transaction_id: number | null;
  }>;
}

export interface FinancialOverviewData {
  total_receivable: number;
  total_overdue: number;
  total_upcoming: number;
  total_due_today: number;
  received_today: number;
  received_today_debts: number;
  received_today_count: number;
  received_month: number;
  received_month_debts: number;
  received_month_count: number;
  total_payable_pending: number;
  total_payable_overdue: number;
  total_payable_paid_month: number;
  cash_balance_total: number;
  cash_physical_balance: number;
  cash_by_method: Record<string, { inflow: number; outflow: number; net: number; count: number }>;
  is_cash_open: boolean;
  overdue_customers_count: number;
  total_customers_with_debt: number;
  blocked_customers_count: number;
  partial_notes_count: number;
  open_notes_count: number;
  aging: { d1_15: number; d16_30: number; d31_60: number; d60_plus: number };
  unresolved_migration_audits: number;
}

export interface CashFlowData {
  active_session: {
    id: number;
    opened_at: string;
    opening_balance: number;
    status: string;
    notes: string;
  } | null;
  sessions: any[];
  totals: {
    opening_balance: number;
    inflow: number;
    outflow: number;
    net_balance: number;
  };
  by_method: Record<string, { inflow: number; outflow: number; net: number; count: number }>;
  transactions: Array<{
    id: number;
    session_id: number | null;
    type: 'Entrada' | 'Saída';
    original_type: string;
    amount: number;
    payment_method: string;
    category: string;
    description: string;
    payment_id: number | null;
    sale_id: string | null;
    payable_id: number | null;
    reversed_from_id: number | null;
    is_reversed: boolean;
    operator_name: string;
    created_at: string;
  }>;
}

export const formatDateBRSafe = (dateStr?: string | null): string => {
  if (!dateStr) return '-';
  const clean = String(dateStr).split('T')[0].split(' ')[0].trim();
  const parts = clean.split('-');
  if (parts.length === 3) return `${parts[2]}/${parts[1]}/${parts[0]}`;
  return dateStr;
};

export const formatDateTimeBRSafe = (dateStr?: string | null): string => {
  if (!dateStr) return '-';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return formatDateBRSafe(dateStr);
  return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

export const formatMoneyBRL = (val: number): string => {
  return Number(val || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
};

export const PAYMENT_STATUS_LABEL: Record<DebtPaymentStatus, string> = {
  EM_ABERTO: 'Em aberto',
  PARCIALMENTE_PAGO: 'Parcialmente pago',
  QUITADO: 'Quitado',
  CANCELADO: 'Cancelado'
};

export const DUE_STATUS_LABEL: Record<DebtDueStatus, string> = {
  A_VENCER: 'A vencer',
  VENCIDO: 'Vencido',
  SEM_SALDO: 'Sem saldo pendente'
};
