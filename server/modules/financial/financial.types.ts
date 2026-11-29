// server/modules/financial/financial.types.ts

export type DebtPaymentStatus = 'EM_ABERTO' | 'PARCIALMENTE_PAGO' | 'QUITADO' | 'CANCELADO';
export type DebtDueStatus = 'A_VENCER' | 'VENCIDO' | 'SEM_SALDO';
export type PaymentMethodCanonical = 'Pix' | 'Dinheiro' | 'Cartão de Débito' | 'Cartão de Crédito';
export type PaymentMode = 'NOTA_ESPECIFICA' | 'SALDO_GERAL' | 'LOTE';
export type PaymentRecordStatus = 'ATIVO' | 'PARCIALMENTE_ESTORNADO' | 'ESTORNADO';

export interface ReceivableNoteDTO {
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
  original_cents: number;
  additions_cents: number;
  discounts_cents: number;
  paid_cents: number;
  balance_cents: number;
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
  payments_history: NotePaymentAllocationDTO[];
}

export interface NotePaymentAllocationDTO {
  allocation_id: number;
  payment_id: number;
  receipt_number: string;
  payment_date: string;
  created_at: string;
  payment_method: string;
  received_by: string;
  amount_applied_cents: number;
  amount_applied: number;
  reversed_cents: number;
  reversed_amount: number;
  net_applied_cents: number;
  net_applied: number;
  note_balance_before: number;
  note_balance_after: number;
  status: string;
  observation: string;
}

export interface CustomerFinancialSummaryDTO {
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
  total_original_cents: number;
  total_additions_cents: number;
  total_discounts_cents: number;
  total_paid_cents: number;
  total_balance_cents: number;
  total_overdue_cents: number;
  total_upcoming_cents: number;
  total_due_today_cents: number;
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
  notes: ReceivableNoteDTO[];
}

export interface ReceivePaymentInput {
  customer_id: number;
  amount: number;
  payment_date?: string;
  payment_method: string;
  mode: PaymentMode;
  credit_id?: number;
  selected_credit_ids?: number[];
  additions?: number;
  discounts?: number;
  observation?: string;
  received_by?: string;
  idempotency_key?: string;
  operator_user_id: number;
  operator_username: string;
  operator_role: string;
}

export interface AllocationPreviewItem {
  credit_id: number;
  sale_id: string | null;
  identifier: string;
  due_date: string;
  original_value: number;
  paid_before: number;
  balance_before_cents: number;
  balance_before: number;
  additions_applied_cents: number;
  additions_applied: number;
  discounts_applied_cents: number;
  discounts_applied: number;
  amount_applied_cents: number;
  amount_applied: number;
  balance_after_cents: number;
  balance_after: number;
  status_after: DebtPaymentStatus;
  due_status_after: DebtDueStatus;
}

export interface ReceivePaymentPreviewDTO {
  customer_id: number;
  customer_name: string;
  mode: PaymentMode;
  amount_cents: number;
  amount: number;
  additions_cents: number;
  additions: number;
  discounts_cents: number;
  discounts: number;
  customer_balance_before_cents: number;
  customer_balance_before: number;
  customer_balance_after_cents: number;
  customer_balance_after: number;
  target_balance_before_cents: number;
  target_balance_before: number;
  target_balance_after_cents: number;
  target_balance_after: number;
  allocations: AllocationPreviewItem[];
}

export interface ReversePaymentInput {
  payment_id: number;
  reason: string;
  amount?: number; // Optional: if omitted, full reversal of remaining active amount
  operator_user_id: number;
  operator_username: string;
  operator_name?: string;
  operator_role: string;
}
