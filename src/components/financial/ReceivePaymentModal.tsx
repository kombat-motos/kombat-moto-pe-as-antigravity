// src/components/financial/ReceivePaymentModal.tsx
// Modal Principal RECEBER PAGAMENTO — Único fluxo para Contas a Receber, Cobranças e Visão Geral
// Suporta: Pagamento de Nota Específica + Distribuição Automática por Vencimento (FIFO) + Prévia + Idempotência

import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  X, DollarSign, Search, CheckCircle, AlertCircle, Calendar,
  CreditCard, Banknote, QrCode, Layers, FileText, ArrowRight, Loader2
} from 'lucide-react';
import {
  CustomerFinancialGroup,
  PaymentMethodCanonical,
  PaymentMode,
  PaymentReceiptData,
  AllocationPreview,
  formatDateBRSafe,
  formatMoneyBRL,
  PAYMENT_STATUS_LABEL,
  DUE_STATUS_LABEL
} from './types';
import {
  CARD_BRANDS,
  CARD_CHANNELS,
  CardBrand,
  CardChannel,
  PublicFeeTableDTO,
  simulateLocallyFromTable
} from '../fees/types';

interface ReceivePaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  allGroups: CustomerFinancialGroup[];
  initialCustomerId?: number | null;
  initialCreditId?: number | null;
  currentUser?: any;
  onPaymentSuccess: (receipt: PaymentReceiptData) => void;
}

const PAYMENT_METHODS: Array<{ value: PaymentMethodCanonical; label: string; icon: React.ReactNode }> = [
  { value: 'Pix', label: 'Pix', icon: <QrCode size={16} /> },
  { value: 'Dinheiro', label: 'Dinheiro', icon: <Banknote size={16} /> },
  { value: 'Cartão de Débito', label: 'Cartão de Débito', icon: <CreditCard size={16} /> },
  { value: 'Cartão de Crédito', label: 'Cartão de Crédito', icon: <CreditCard size={16} /> }
];

const normalizeSearch = (s: string) =>
  (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();

const matchesInitials = (name: string, query: string) => {
  const q = normalizeSearch(query).replace(/\s+/g, '');
  if (!q || q.length > 8) return false;
  const words = normalizeSearch(name).split(/\s+/).filter(Boolean);
  if (words.length < 2) return false;
  return words.map(w => w[0]).join('').startsWith(q);
};

const makeIdempotencyKey = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `pay-${crypto.randomUUID()}`;
  }
  return `pay-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
};

export const ReceivePaymentModal: React.FC<ReceivePaymentModalProps> = ({
  isOpen,
  onClose,
  allGroups,
  initialCustomerId,
  initialCreditId,
  currentUser,
  onPaymentSuccess
}) => {
  const [customerSearch, setCustomerSearch] = useState('');
  const [selectedCustomerId, setSelectedCustomerId] = useState<number | null>(null);
  const [mode, setMode] = useState<PaymentMode>('SALDO_GERAL');
  const [selectedCreditId, setSelectedCreditId] = useState<number | null>(null);
  const [amountInput, setAmountInput] = useState('');
  const [paymentDate, setPaymentDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethodCanonical>('Pix');
  const [receivedBy, setReceivedBy] = useState('');
  const [observation, setObservation] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Stable idempotency key per payment attempt (prevents double-click duplication!)
  const idempotencyKeyRef = useRef<string>(makeIdempotencyKey());
  const submittingLockRef = useRef<boolean>(false);

  const customersWithDebt = useMemo(() => {
    return [...(allGroups || [])]
      .filter(g => g.total_balance > 0)
      .sort((a, b) => a.customer_name.localeCompare(b.customer_name, 'pt-BR', { sensitivity: 'base' }));
  }, [allGroups]);

  const filteredCustomers = useMemo(() => {
    if (!customerSearch.trim()) return customersWithDebt;
    const q = normalizeSearch(customerSearch);
    const digits = customerSearch.replace(/\D/g, '');
    return customersWithDebt.filter(c =>
      normalizeSearch(c.customer_name).includes(q) ||
      matchesInitials(c.customer_name, q) ||
      (c.nickname && normalizeSearch(c.nickname).includes(q)) ||
      (digits.length >= 2 && (c.whatsapp.replace(/\D/g, '').includes(digits) || c.phone.replace(/\D/g, '').includes(digits)))
    );
  }, [customersWithDebt, customerSearch]);

  const selectedCustomer = useMemo(() => {
    if (!selectedCustomerId) return null;
    return allGroups.find(g => g.customer_id === selectedCustomerId) || null;
  }, [allGroups, selectedCustomerId]);

  const openNotes = useMemo(() => {
    if (!selectedCustomer) return [];
    return [...selectedCustomer.notes]
      .filter(n => n.balance > 0 && n.payment_status !== 'QUITADO' && n.payment_status !== 'CANCELADO')
      .sort((a, b) => a.due_date.localeCompare(b.due_date) || a.id - b.id);
  }, [selectedCustomer]);

  // Reset modal when opened
  useEffect(() => {
    if (isOpen) {
      setCustomerSearch('');
      setErrorMsg(null);
      setIsSubmitting(false);
      submittingLockRef.current = false;
      idempotencyKeyRef.current = makeIdempotencyKey();
      setPaymentDate(new Date().toISOString().split('T')[0]);
      setPaymentMethod('Pix');
      setReceivedBy(currentUser?.name || currentUser?.username || 'Operador');
      setObservation('');

      if (initialCustomerId) {
        setSelectedCustomerId(initialCustomerId);
        const grp = allGroups.find(g => g.customer_id === initialCustomerId);
        const notes = (grp?.notes || []).filter(n => n.balance > 0 && n.payment_status !== 'QUITADO' && n.payment_status !== 'CANCELADO');
        if (initialCreditId && notes.some(n => n.id === initialCreditId)) {
          const note = notes.find(n => n.id === initialCreditId)!;
          setMode('NOTA_ESPECIFICA');
          setSelectedCreditId(initialCreditId);
          setAmountInput(note.balance.toFixed(2));
        } else {
          setMode('SALDO_GERAL');
          setSelectedCreditId(notes[0]?.id || null);
          setAmountInput(grp ? grp.total_balance.toFixed(2) : '');
        }
      } else {
        setSelectedCustomerId(null);
        setMode('SALDO_GERAL');
        setSelectedCreditId(null);
        setAmountInput('');
      }
    }
  }, [isOpen, initialCustomerId, initialCreditId, currentUser]);

  // Regenerate idempotency key only when operator intentionally changes amount/target/customer
  useEffect(() => {
    idempotencyKeyRef.current = makeIdempotencyKey();
  }, [selectedCustomerId, mode, selectedCreditId, amountInput, paymentMethod, paymentDate]);

  const handleSelectCustomer = (grp: CustomerFinancialGroup) => {
    setSelectedCustomerId(grp.customer_id);
    setErrorMsg(null);
    const notes = grp.notes.filter(n => n.balance > 0 && n.payment_status !== 'QUITADO' && n.payment_status !== 'CANCELADO');
    setMode('SALDO_GERAL');
    setSelectedCreditId(notes[0]?.id || null);
    setAmountInput(grp.total_balance.toFixed(2));
  };

  const handleSwitchMode = (nextMode: PaymentMode) => {
    setMode(nextMode);
    setErrorMsg(null);
    if (!selectedCustomer) return;
    if (nextMode === 'NOTA_ESPECIFICA') {
      const target = openNotes.find(n => n.id === selectedCreditId) || openNotes[0];
      if (target) {
        setSelectedCreditId(target.id);
        setAmountInput(target.balance.toFixed(2));
      }
    } else {
      setAmountInput(selectedCustomer.total_balance.toFixed(2));
    }
  };

  const handleSelectNote = (creditId: number) => {
    setSelectedCreditId(creditId);
    setErrorMsg(null);
    const note = openNotes.find(n => n.id === creditId);
    if (note && mode === 'NOTA_ESPECIFICA') {
      setAmountInput(note.balance.toFixed(2));
    }
  };

  const parsedAmount = useMemo(() => {
    const cleaned = amountInput.replace(/\s+/g, '').replace(',', '.');
    const n = parseFloat(cleaned);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
  }, [amountInput]);

  // InfinitePay Card Fee integration for debt receipts
  const [feeTable, setFeeTable] = useState<PublicFeeTableDTO | null>(null);
  const [cardChannel, setCardChannel] = useState<CardChannel>('POS');
  const [cardBrand, setCardBrand] = useState<CardBrand>('Visa');
  const [cardInstallments, setCardInstallments] = useState(1);
  const [cardPassThrough, setCardPassThrough] = useState(true);

  useEffect(() => {
    if (!isOpen || feeTable) return;
    fetch('/api/public/fees/table')
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (d) setFeeTable(d); })
      .catch(() => {});
  }, [isOpen, feeTable]);

  const isCardPayment = paymentMethod === 'Cartão de Débito' || paymentMethod === 'Cartão de Crédito';
  const cardSim = useMemo(() => {
    if (!isCardPayment || parsedAmount <= 0) return null;
    const modality = paymentMethod === 'Cartão de Débito' ? 'DEBITO' : 'CREDITO';
    return simulateLocallyFromTable(
      feeTable,
      parsedAmount,
      cardChannel,
      cardBrand,
      modality,
      modality === 'DEBITO' ? 1 : cardInstallments,
      cardPassThrough
    );
  }, [isCardPayment, feeTable, parsedAmount, paymentMethod, cardChannel, cardBrand, cardInstallments, cardPassThrough]);

  const maxAllowedAmount = useMemo(() => {
    if (!selectedCustomer) return 0;
    if (mode === 'NOTA_ESPECIFICA') {
      const note = openNotes.find(n => n.id === selectedCreditId);
      return note ? note.balance : 0;
    }
    return selectedCustomer.total_balance;
  }, [selectedCustomer, mode, openNotes, selectedCreditId]);

  // Exact real-time preview in integer cents (mirrors backend FIFO / single-note logic!)
  const livePreview = useMemo(() => {
    if (!selectedCustomer || openNotes.length === 0) return null;
    const amountCents = Math.round(parsedAmount * 100);
    const maxCents = Math.round(maxAllowedAmount * 100);
    const totalCustCents = Math.round(selectedCustomer.total_balance * 100);

    if (amountCents <= 0 || amountCents > maxCents) {
      return {
        valid: false,
        error: amountCents <= 0
          ? 'Informe um valor maior que R$ 0,00.'
          : `Valor informado (${formatMoneyBRL(parsedAmount)}) excede o saldo disponível (${formatMoneyBRL(maxAllowedAmount)}).`,
        allocations: [] as AllocationPreview[],
        customerBalanceBefore: selectedCustomer.total_balance,
        customerBalanceAfter: selectedCustomer.total_balance
      };
    }

    const targets = mode === 'NOTA_ESPECIFICA'
      ? openNotes.filter(n => n.id === selectedCreditId)
      : openNotes;

    let remCents = amountCents;
    const allocations: AllocationPreview[] = [];

    for (const n of targets) {
      const balCents = Math.round(n.balance * 100);
      if (balCents <= 0 || remCents <= 0) continue;
      const appliedCents = Math.min(remCents, balCents);
      remCents -= appliedCents;
      const afterCents = Math.max(0, balCents - appliedCents);
      const statusAfter = afterCents === 0 ? 'QUITADO' : 'PARCIALMENTE_PAGO';
      const dueAfter = afterCents === 0 ? 'SEM_SALDO' : n.due_status;

      allocations.push({
        credit_id: n.id,
        sale_id: n.sale_id,
        identifier: n.identifier,
        due_date: n.due_date,
        original_value: n.original_value,
        paid_before: n.paid_value,
        balance_before: n.balance,
        additions_applied: 0,
        discounts_applied: 0,
        amount_applied: Number((appliedCents / 100).toFixed(2)),
        balance_after: Number((afterCents / 100).toFixed(2)),
        status_after: statusAfter,
        due_status_after: dueAfter
      });
    }

    return {
      valid: allocations.length > 0,
      error: null,
      allocations,
      customerBalanceBefore: selectedCustomer.total_balance,
      customerBalanceAfter: Number((Math.max(0, totalCustCents - amountCents) / 100).toFixed(2))
    };
  }, [selectedCustomer, openNotes, mode, selectedCreditId, parsedAmount, maxAllowedAmount]);

  if (!isOpen) return null;

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingLockRef.current || isSubmitting) return;
    if (!selectedCustomer) {
      setErrorMsg('Selecione um cliente.');
      return;
    }
    if (!livePreview || !livePreview.valid) {
      setErrorMsg(livePreview?.error || 'Verifique o valor informado.');
      return;
    }
    if (isCardPayment && cardSim && !cardSim.available) {
      setErrorMsg(cardSim.unavailable_reason || 'Modalidade de cartão indisponível.');
      return;
    }

    submittingLockRef.current = true;
    setIsSubmitting(true);
    setErrorMsg(null);

    try {
      const token = localStorage.getItem('token');
      const res = await fetch('/api/financial/receive-payment', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
          'Idempotency-Key': idempotencyKeyRef.current
        },
        body: JSON.stringify({
          customer_id: selectedCustomer.customer_id,
          amount: parsedAmount,
          payment_date: paymentDate,
          payment_method: paymentMethod,
          mode,
          credit_id: mode === 'NOTA_ESPECIFICA' ? selectedCreditId : undefined,
          observation,
          received_by: receivedBy,
          idempotency_key: idempotencyKeyRef.current,
          card_fee: isCardPayment ? {
            channel: cardChannel,
            brand: cardBrand,
            modality: paymentMethod === 'Cartão de Débito' ? 'DEBITO' : 'CREDITO',
            installments: paymentMethod === 'Cartão de Débito' ? 1 : cardInstallments,
            pass_through: cardPassThrough
          } : undefined
        })
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Erro ao registrar recebimento.');
      }

      onPaymentSuccess(data.receipt);
      onClose();
    } catch (err: any) {
      setErrorMsg(err.message || 'Falha de comunicação ao registrar pagamento. Você pode tentar novamente com segurança.');
    } finally {
      setIsSubmitting(false);
      submittingLockRef.current = false;
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-sm">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 w-full max-w-3xl rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[94vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50 dark:bg-slate-950/60">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shadow-lg shadow-emerald-600/20">
              <DollarSign size={22} />
            </div>
            <div>
              <h3 className="font-black text-slate-900 dark:text-white text-base tracking-tight">RECEBER PAGAMENTO</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Baixa atômica em Contas a Receber, Cobranças, Cliente e Fluxo de Caixa
              </p>
            </div>
          </div>
          <button onClick={onClose} className="p-2 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-200 dark:hover:bg-slate-800">
            <X size={20} />
          </button>
        </div>

        <form onSubmit={handleConfirm} className="p-6 overflow-y-auto space-y-5 flex-1 text-sm">
          {/* Step 1: Customer selector if none selected (or allow switching) */}
          {!selectedCustomer ? (
            <div className="space-y-3">
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500">
                Selecione o Cliente com Saldo em Aberto (Ordem Alfabética)
              </label>
              <div className="relative">
                <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={customerSearch}
                  onChange={e => setCustomerSearch(e.target.value)}
                  placeholder="Buscar por nome, iniciais (ex: JS), apelido ou telefone..."
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                  autoFocus
                />
              </div>
              <div className="max-h-72 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl">
                {filteredCustomers.length === 0 ? (
                  <div className="p-8 text-center text-slate-500">Nenhum cliente com saldo devedor encontrado.</div>
                ) : (
                  filteredCustomers.map(c => (
                    <button
                      key={c.customer_id}
                      type="button"
                      onClick={() => handleSelectCustomer(c)}
                      className="w-full px-4 py-3 flex items-center justify-between hover:bg-emerald-50/70 dark:hover:bg-slate-800 text-left transition-colors"
                    >
                      <div>
                        <div className="font-bold text-slate-900 dark:text-white flex items-center gap-2">
                          {c.customer_name}
                          {c.has_overdue && (
                            <span className="text-[10px] px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300 font-bold">
                              Vencido ({c.max_overdue_days}d)
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500">
                          {c.whatsapp || c.phone || 'Sem telefone'} • {c.open_notes_count} nota(s) em aberto
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-[10px] uppercase text-slate-400 font-bold">Saldo Devedor</div>
                        <div className="font-black text-rose-600 dark:text-rose-400">{formatMoneyBRL(c.total_balance)}</div>
                      </div>
                    </button>
                  ))
                )}
              </div>
            </div>
          ) : (
            <>
              {/* Customer Financial Header Summary */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="font-black text-slate-900 dark:text-white text-base">{selectedCustomer.customer_name}</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      Tel: {selectedCustomer.whatsapp || selectedCustomer.phone || 'Não informado'} • {openNotes.length} nota(s)/OS em aberto
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedCustomerId(null)}
                    className="text-xs font-bold text-rose-600 dark:text-rose-400 hover:underline"
                  >
                    Trocar cliente
                  </button>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center">
                  <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700">
                    <div className="text-[10px] uppercase text-slate-500 font-bold">Total Original</div>
                    <div className="font-bold text-slate-800 dark:text-slate-200 text-xs mt-0.5">{formatMoneyBRL(selectedCustomer.total_original)}</div>
                  </div>
                  <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700">
                    <div className="text-[10px] uppercase text-emerald-600 font-bold">Já Recebido</div>
                    <div className="font-bold text-emerald-600 dark:text-emerald-400 text-xs mt-0.5">{formatMoneyBRL(selectedCustomer.total_paid)}</div>
                  </div>
                  <div className="p-2 rounded-lg bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800">
                    <div className="text-[10px] uppercase text-rose-600 font-bold">Total Vencido</div>
                    <div className="font-bold text-rose-600 dark:text-rose-400 text-xs mt-0.5">{formatMoneyBRL(selectedCustomer.total_overdue)}</div>
                  </div>
                  <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700">
                    <div className="text-[10px] uppercase text-blue-600 font-bold">Total a Vencer</div>
                    <div className="font-bold text-blue-600 dark:text-blue-400 text-xs mt-0.5">{formatMoneyBRL(selectedCustomer.total_upcoming)}</div>
                  </div>
                  <div className="p-2 rounded-lg bg-slate-900 dark:bg-rose-600 text-white col-span-2 sm:col-span-1">
                    <div className="text-[10px] uppercase opacity-80 font-bold">Saldo Devedor</div>
                    <div className="font-black text-xs mt-0.5">{formatMoneyBRL(selectedCustomer.total_balance)}</div>
                  </div>
                </div>
              </div>

              {/* Payment Mode Switcher */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => handleSwitchMode('SALDO_GERAL')}
                  className={`p-3 rounded-xl border text-left transition-all flex items-start gap-3 ${
                    mode === 'SALDO_GERAL'
                      ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/30 ring-1 ring-emerald-500'
                      : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  <Layers size={18} className={mode === 'SALDO_GERAL' ? 'text-emerald-600 mt-0.5' : 'text-slate-400 mt-0.5'} />
                  <div>
                    <div className="font-bold text-slate-900 dark:text-white text-xs">Pagar Saldo Geral (Automático)</div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">Distribui das notas mais antigas para as mais recentes</div>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => handleSwitchMode('NOTA_ESPECIFICA')}
                  className={`p-3 rounded-xl border text-left transition-all flex items-start gap-3 ${
                    mode === 'NOTA_ESPECIFICA'
                      ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/30 ring-1 ring-emerald-500'
                      : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  <FileText size={18} className={mode === 'NOTA_ESPECIFICA' ? 'text-emerald-600 mt-0.5' : 'text-slate-400 mt-0.5'} />
                  <div>
                    <div className="font-bold text-slate-900 dark:text-white text-xs">Pagar Nota Específica</div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">Abate integral ou parcialmente apenas a nota escolhida</div>
                  </div>
                </button>
              </div>

              {/* Open Notes List */}
              <div>
                <div className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">
                  Notas e Ordens de Serviço em Aberto ({openNotes.length})
                </div>
                <div className="max-h-44 overflow-y-auto border border-slate-200 dark:border-slate-700 rounded-xl divide-y divide-slate-200 dark:divide-slate-800">
                  {openNotes.map(n => {
                    const isPicked = mode === 'NOTA_ESPECIFICA' && selectedCreditId === n.id;
                    return (
                      <div
                        key={n.id}
                        onClick={() => {
                          if (mode === 'NOTA_ESPECIFICA') handleSelectNote(n.id);
                        }}
                        className={`px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs ${
                          mode === 'NOTA_ESPECIFICA' ? 'cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800' : ''
                        } ${isPicked ? 'bg-emerald-50/80 dark:bg-emerald-950/40' : 'bg-white dark:bg-slate-900'}`}
                      >
                        <div className="flex items-center gap-2.5">
                          {mode === 'NOTA_ESPECIFICA' && (
                            <input
                              type="radio"
                              checked={isPicked}
                              onChange={() => handleSelectNote(n.id)}
                              className="accent-emerald-600"
                            />
                          )}
                          <div>
                            <div className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5 flex-wrap">
                              <span>{n.identifier}</span>
                              <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                n.payment_status === 'PARCIALMENTE_PAGO'
                                  ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
                                  : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                              }`}>
                                {PAYMENT_STATUS_LABEL[n.payment_status]}
                              </span>
                              <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                n.due_status === 'VENCIDO'
                                  ? 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300'
                                  : 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300'
                              }`}>
                                {DUE_STATUS_LABEL[n.due_status]}{n.days_overdue > 0 ? ` (${n.days_overdue}d)` : ''}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500">
                              Emissão: {formatDateBRSafe(n.issue_date)} • Venc.: {formatDateBRSafe(n.due_date)} • Orig.: {formatMoneyBRL(n.original_value)} • Pago: {formatMoneyBRL(n.paid_value)}
                            </div>
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="text-[10px] text-slate-400">Saldo</div>
                          <div className="font-black text-rose-600 dark:text-rose-400">{formatMoneyBRL(n.balance)}</div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Payment Fields */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                    Valor Recebido (R$) *
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    max={maxAllowedAmount}
                    value={amountInput}
                    onChange={e => setAmountInput(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl border-2 border-emerald-500/60 bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-black text-base outline-none focus:border-emerald-500"
                    placeholder="0,00"
                    required
                  />
                  <div className="flex gap-1.5 mt-1.5">
                    <button
                      type="button"
                      onClick={() => setAmountInput((maxAllowedAmount * 0.5).toFixed(2))}
                      className="text-[11px] px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 font-semibold"
                    >
                      50%
                    </button>
                    <button
                      type="button"
                      onClick={() => setAmountInput(maxAllowedAmount.toFixed(2))}
                      className="text-[11px] px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/40 hover:bg-emerald-200 text-emerald-700 dark:text-emerald-300 font-bold"
                    >
                      Quitar ({formatMoneyBRL(maxAllowedAmount)})
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                    Data do Recebimento *
                  </label>
                  <div className="relative">
                    <Calendar size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input
                      type="date"
                      value={paymentDate}
                      onChange={e => setPaymentDate(e.target.value)}
                      className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-emerald-500"
                      required
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                    Responsável pelo Recebimento
                  </label>
                  <input
                    type="text"
                    value={receivedBy}
                    onChange={e => setReceivedBy(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-emerald-500"
                    required
                  />
                </div>
              </div>

              {/* Payment Methods */}
              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1.5">
                  Forma de Pagamento *
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {PAYMENT_METHODS.map(pm => (
                    <button
                      key={pm.value}
                      type="button"
                      onClick={() => setPaymentMethod(pm.value)}
                      className={`px-3 py-2.5 rounded-xl border font-bold text-xs flex items-center justify-center gap-2 transition-all ${
                        paymentMethod === pm.value
                          ? 'border-emerald-600 bg-emerald-600 text-white shadow-md shadow-emerald-600/20'
                          : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700'
                      }`}
                    >
                      {pm.icon}
                      <span>{pm.label}</span>
                    </button>
                  ))}
                </div>

                {isCardPayment && (
                  <div className="mt-3 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 space-y-2.5 text-xs">
                    <div className="font-bold text-slate-700 dark:text-slate-200 flex items-center justify-between">
                      <span>InfinitePay — Taxa aplicada somente sobre o valor no cartão</span>
                      {cardSim?.available && (
                        <span className="text-emerald-600 dark:text-emerald-400">
                          Taxa: {cardSim.rate_percent?.toFixed(2).replace('.', ',')}%
                        </span>
                      )}
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {CARD_CHANNELS.map(ch => (
                        <button
                          key={ch.id}
                          type="button"
                          onClick={() => setCardChannel(ch.id)}
                          className={`py-1.5 px-2 rounded-lg border font-bold ${cardChannel === ch.id ? 'bg-red-600 border-red-600 text-white' : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700'}`}
                        >
                          {ch.label}
                        </button>
                      ))}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {CARD_BRANDS.map(b => (
                        <button
                          key={b.id}
                          type="button"
                          onClick={() => setCardBrand(b.id)}
                          className={`py-1 px-2.5 rounded-lg border font-bold ${cardBrand === b.id ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 border-slate-900 dark:border-white' : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700'}`}
                        >
                          {b.label}
                        </button>
                      ))}
                    </div>
                    {paymentMethod === 'Cartão de Crédito' && (
                      <select
                        value={cardInstallments}
                        onChange={e => setCardInstallments(Number(e.target.value))}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                      >
                        {Array.from({ length: feeTable?.max_installments || 12 }, (_, i) => i + 1).map(n => (
                          <option key={n} value={n}>{n}x</option>
                        ))}
                      </select>
                    )}
                    {cardSim && (
                      cardSim.available ? (
                        <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-200 dark:border-slate-700">
                          <div>
                            <div className="text-[10px] text-slate-500">Abate da dívida</div>
                            <div className="font-black text-emerald-600 dark:text-emerald-400">{formatMoneyBRL(cardSim.net_target)}</div>
                          </div>
                          <div>
                            <div className="text-[10px] text-slate-500">Acréscimo cartão</div>
                            <div className="font-bold text-amber-600 dark:text-amber-400">+ {formatMoneyBRL(cardSim.surcharge_amount)}</div>
                          </div>
                          <div>
                            <div className="text-[10px] text-slate-500">Passar na máquina</div>
                            <div className="font-black text-slate-900 dark:text-white">{formatMoneyBRL(cardSim.gross_total)}</div>
                          </div>
                        </div>
                      ) : (
                        <div className="text-amber-600 dark:text-amber-400 font-bold">{cardSim.unavailable_reason}</div>
                      )
                    )}
                  </div>
                )}
              </div>

              {/* Observation */}
              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Observações (opcional)
                </label>
                <input
                  type="text"
                  value={observation}
                  onChange={e => setObservation(e.target.value)}
                  placeholder="Ex.: Cliente pagou metade em dinheiro no balcão..."
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              {/* Live Allocation Preview */}
              {livePreview && (
                <div className={`rounded-xl border p-4 space-y-3 ${
                  livePreview.valid
                    ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50/50 dark:bg-emerald-950/20'
                    : 'border-rose-200 dark:border-rose-800 bg-rose-50/60 dark:bg-rose-950/20'
                }`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                      {livePreview.valid ? <CheckCircle size={15} className="text-emerald-600" /> : <AlertCircle size={15} className="text-rose-600" />}
                      Prévia da Distribuição e Saldo Restante
                    </div>
                    {livePreview.valid && (
                      <div className="flex items-center gap-2 text-xs font-bold">
                        <span className="text-slate-500">Saldo do Cliente:</span>
                        <span className="text-slate-700 dark:text-slate-300">{formatMoneyBRL(livePreview.customerBalanceBefore)}</span>
                        <ArrowRight size={14} className="text-emerald-600" />
                        <span className={livePreview.customerBalanceAfter === 0 ? 'text-emerald-600 font-black' : 'text-amber-600 dark:text-amber-400 font-black'}>
                          {formatMoneyBRL(livePreview.customerBalanceAfter)}
                        </span>
                      </div>
                    )}
                  </div>

                  {!livePreview.valid ? (
                    <p className="text-xs text-rose-700 dark:text-rose-300 font-semibold">{livePreview.error}</p>
                  ) : (
                    <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
                      <table className="w-full text-xs">
                        <thead className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                          <tr>
                            <th className="px-2.5 py-1.5 text-left">Nota / Venc.</th>
                            <th className="px-2.5 py-1.5 text-right">Saldo Atual</th>
                            <th className="px-2.5 py-1.5 text-right">Abatimento</th>
                            <th className="px-2.5 py-1.5 text-right">Saldo Restante</th>
                            <th className="px-2.5 py-1.5 text-center">Resultado</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                          {livePreview.allocations.map(a => (
                            <tr key={a.credit_id}>
                              <td className="px-2.5 py-1.5 font-bold text-slate-800 dark:text-slate-200">
                                {a.identifier} <span className="font-normal text-slate-400">({formatDateBRSafe(a.due_date)})</span>
                              </td>
                              <td className="px-2.5 py-1.5 text-right">{formatMoneyBRL(a.balance_before)}</td>
                              <td className="px-2.5 py-1.5 text-right font-bold text-emerald-600">- {formatMoneyBRL(a.amount_applied)}</td>
                              <td className="px-2.5 py-1.5 text-right font-bold">{formatMoneyBRL(a.balance_after)}</td>
                              <td className="px-2.5 py-1.5 text-center">
                                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                  a.status_after === 'QUITADO'
                                    ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300'
                                    : 'bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-300'
                                }`}>
                                  {PAYMENT_STATUS_LABEL[a.status_after]}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {errorMsg && (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-semibold flex items-center gap-2">
                  <AlertCircle size={16} className="shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}
            </>
          )}

          {/* Footer */}
          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold text-sm"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={!selectedCustomer || !livePreview?.valid || isSubmitting}
              className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white font-black text-sm flex items-center gap-2 shadow-lg shadow-emerald-600/20"
            >
              {isSubmitting ? <Loader2 size={16} className="animate-spin" /> : <CheckCircle size={16} />}
              {isSubmitting ? 'Processando...' : 'Confirmar Recebimento'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
