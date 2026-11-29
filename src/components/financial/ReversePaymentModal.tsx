// src/components/financial/ReversePaymentModal.tsx
// Estorno Integral ou Parcial de Pagamentos (Apenas Usuários Autorizados — ADMIN / GERENTE)

import React, { useState, useEffect } from 'react';
import { X, RotateCcw, AlertTriangle, Loader2 } from 'lucide-react';
import { PaymentHistoryItem, formatDateBRSafe, formatMoneyBRL } from './types';

interface ReversePaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  payment: PaymentHistoryItem | null;
  onReversed: () => void;
}

export const ReversePaymentModal: React.FC<ReversePaymentModalProps> = ({
  isOpen,
  onClose,
  payment,
  onReversed
}) => {
  const [reverseType, setReverseType] = useState<'integral' | 'parcial'>('integral');
  const [partialAmount, setPartialAmount] = useState('');
  const [reason, setReason] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const remainingToReverse = payment ? Math.max(0, Number((payment.amount - payment.reversed_amount).toFixed(2))) : 0;

  useEffect(() => {
    if (isOpen && payment) {
      setReverseType('integral');
      setPartialAmount(remainingToReverse.toFixed(2));
      setReason('');
      setErrorMsg(null);
      setIsSubmitting(false);
    }
  }, [isOpen, payment, remainingToReverse]);

  if (!isOpen || !payment) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    const cleanReason = reason.trim();
    if (cleanReason.length < 3) {
      setErrorMsg('Informe a justificativa do estorno (mínimo 3 caracteres).');
      return;
    }

    const amountVal = reverseType === 'integral'
      ? remainingToReverse
      : parseFloat(partialAmount.replace(',', '.'));

    if (!Number.isFinite(amountVal) || amountVal <= 0 || amountVal > remainingToReverse + 0.001) {
      setErrorMsg(`Informe um valor válido entre R$ 0,01 e ${formatMoneyBRL(remainingToReverse)}.`);
      return;
    }

    setIsSubmitting(true);
    setErrorMsg(null);

    try {
      const token = localStorage.getItem('token');
      const res = await fetch(`/api/financial/payments/${payment.id}/reverse`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          reason: cleanReason,
          amount: reverseType === 'parcial' ? amountVal : undefined
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro ao realizar estorno.');

      onReversed();
      onClose();
    } catch (err: any) {
      setErrorMsg(err.message || 'Erro ao processar estorno.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-sm">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 w-full max-w-lg rounded-2xl shadow-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-rose-50 dark:bg-rose-950/40">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-rose-600 text-white flex items-center justify-center">
              <RotateCcw size={20} />
            </div>
            <div>
              <h3 className="font-bold text-slate-900 dark:text-white text-base">Estornar Recebimento</h3>
              <p className="text-xs text-rose-700 dark:text-rose-300">Recibo #{payment.receipt_number} • {payment.customer_name}</p>
            </div>
          </div>
          <button onClick={onClose} className="p-2 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-white">
            <X size={20} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 text-sm">
          <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200 flex gap-2.5">
            <AlertTriangle size={18} className="shrink-0 mt-0.5" />
            <div>
              O histórico original será <strong>preservado permanentemente</strong>. O estorno recompõe automaticamente o saldo devedor das notas e gera uma movimentação inversa no Fluxo de Caixa.
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs">
            <div><span className="text-slate-500">Data:</span> <strong>{formatDateBRSafe(payment.payment_date)}</strong></div>
            <div><span className="text-slate-500">Forma:</span> <strong>{payment.payment_method}</strong></div>
            <div><span className="text-slate-500">Valor Original:</span> <strong>{formatMoneyBRL(payment.amount)}</strong></div>
            <div><span className="text-slate-500">Disponível p/ Estorno:</span> <strong className="text-rose-600">{formatMoneyBRL(remainingToReverse)}</strong></div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => { setReverseType('integral'); setPartialAmount(remainingToReverse.toFixed(2)); }}
              className={`py-2 px-3 rounded-xl border font-bold text-xs ${
                reverseType === 'integral'
                  ? 'border-rose-600 bg-rose-600 text-white'
                  : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300'
              }`}
            >
              Estorno Integral ({formatMoneyBRL(remainingToReverse)})
            </button>
            <button
              type="button"
              onClick={() => setReverseType('parcial')}
              className={`py-2 px-3 rounded-xl border font-bold text-xs ${
                reverseType === 'parcial'
                  ? 'border-rose-600 bg-rose-600 text-white'
                  : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300'
              }`}
            >
              Estorno Parcial
            </button>
          </div>

          {reverseType === 'parcial' && (
            <div>
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                Valor a Estornar (R$) *
              </label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                max={remainingToReverse}
                value={partialAmount}
                onChange={e => setPartialAmount(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-bold"
                required
              />
            </div>
          )}

          <div>
            <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
              Justificativa Obrigatória *
            </label>
            <textarea
              rows={3}
              value={reason}
              onChange={e => setReason(e.target.value)}
              placeholder="Descreva o motivo do estorno (ex.: lançamento em duplicidade, erro na forma de pagamento)..."
              className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-rose-500"
              required
            />
          </div>

          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-semibold">
              {errorMsg}
            </div>
          )}

          <div className="pt-2 flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-semibold text-sm"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white font-bold text-sm flex items-center gap-2"
            >
              {isSubmitting ? <Loader2 size={16} className="animate-spin" /> : <RotateCcw size={16} />}
              Confirmar Estorno
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
