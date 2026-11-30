// src/components/fees/CardInstallmentSimulatorModal.tsx
// Simulador de Parcelamento InfinitePay — reutilizável no Catálogo Público e no ERP

import React, { useState, useMemo } from 'react';
import { X, CreditCard, CheckCircle, AlertCircle, Smartphone, Link2, Monitor } from 'lucide-react';
import {
  CARD_BRANDS,
  CARD_CHANNELS,
  CardBrand,
  CardChannel,
  PublicFeeTableDTO,
  fmtBRL,
  simulateLocallyFromTable
} from './types';

interface CardInstallmentSimulatorModalProps {
  open: boolean;
  onClose: () => void;
  amount: number;
  productName?: string;
  feeTable: PublicFeeTableDTO | null;
  defaultChannel?: CardChannel;
  defaultBrand?: CardBrand;
  publicMode?: boolean; // true = oculta taxa interna/líquido da loja; false = mostra tudo
  onSelectOption?: (selection: {
    channel: CardChannel;
    brand: CardBrand;
    modality: 'DEBITO' | 'CREDITO';
    installments: number;
  }) => void;
}

export const CardInstallmentSimulatorModal: React.FC<CardInstallmentSimulatorModalProps> = ({
  open,
  onClose,
  amount,
  productName,
  feeTable,
  defaultChannel = 'POS',
  defaultBrand = 'Visa',
  publicMode = true,
  onSelectOption
}) => {
  const [channel, setChannel] = useState<CardChannel>(defaultChannel);
  const [brand, setBrand] = useState<CardBrand>(defaultBrand);

  const rows = useMemo(() => {
    if (!feeTable) return [];
    const list = [];
    list.push(simulateLocallyFromTable(feeTable, amount, channel, brand, 'DEBITO', 1, true));
    for (let i = 1; i <= (feeTable.max_installments || 12); i++) {
      list.push(simulateLocallyFromTable(feeTable, amount, channel, brand, 'CREDITO', i, true));
    }
    return list;
  }, [feeTable, amount, channel, brand]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-3 sm:p-4">
      <div className="bg-zinc-950 border border-zinc-800 rounded-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden shadow-2xl text-white">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-800 bg-zinc-900/70">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-red-600/20 border border-red-500/30 flex items-center justify-center text-red-500">
              <CreditCard size={20} />
            </div>
            <div>
              <h3 className="font-bold text-base sm:text-lg leading-tight">Simulador de Parcelamento</h3>
              <p className="text-xs text-zinc-400">
                {productName ? `${productName} • ` : ''}
                À vista no Pix ou dinheiro: <strong className="text-emerald-400">{fmtBRL(amount)}</strong>
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 transition-colors"
            aria-label="Fechar simulador"
          >
            <X size={20} />
          </button>
        </div>

        {/* Selectors */}
        <div className="p-4 sm:p-5 space-y-4 border-b border-zinc-800 bg-zinc-900/30">
          <div>
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-zinc-400 mb-2">
              Canal de Pagamento (InfinitePay)
            </label>
            <div className="grid grid-cols-3 gap-2">
              {CARD_CHANNELS.map(ch => {
                const active = channel === ch.id;
                const Icon = ch.id === 'POS' ? Monitor : ch.id === 'INFINITETAP' ? Smartphone : Link2;
                return (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => setChannel(ch.id)}
                    className={`flex items-center justify-center gap-1.5 px-2.5 py-2.5 rounded-xl text-xs font-semibold border transition-all ${
                      active
                        ? 'bg-red-600 text-white border-red-500 shadow-lg shadow-red-600/20'
                        : 'bg-zinc-900 text-zinc-300 border-zinc-800 hover:border-zinc-700'
                    }`}
                  >
                    <Icon size={14} />
                    <span className="truncate">{ch.label}</span>
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] text-zinc-500 mt-1.5">
              {channel === 'LINK'
                ? 'Link de pagamento remoto InfinitePay (ideal para entrega ou pagamento à distância).'
                : 'Pagamento presencial na loja (Maquininha POS ou InfiniteTap).'}
            </p>
          </div>

          <div>
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-zinc-400 mb-2">
              Bandeira do Cartão
            </label>
            <div className="flex flex-wrap gap-2">
              {CARD_BRANDS.map(b => {
                const active = brand === b.id;
                return (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => setBrand(b.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-all ${
                      active
                        ? 'bg-white text-zinc-950 border-white shadow'
                        : 'bg-zinc-900 text-zinc-300 border-zinc-800 hover:border-zinc-600'
                    }`}
                  >
                    {b.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Table */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5">
          <div className="rounded-xl border border-zinc-800 overflow-hidden">
            <table className="w-full text-left text-xs sm:text-sm">
              <thead className="bg-zinc-900 text-zinc-400 text-[11px] uppercase">
                <tr>
                  <th className="px-3 py-2.5">Modalidade</th>
                  <th className="px-3 py-2.5">Parcelamento</th>
                  <th className="px-3 py-2.5 text-right">Acréscimo</th>
                  <th className="px-3 py-2.5 text-right">Total a pagar</th>
                  {!publicMode && <th className="px-3 py-2.5 text-right">Taxa</th>}
                  {onSelectOption && <th className="px-3 py-2.5 text-center">Usar</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/80">
                {rows.map((r, idx) => (
                  <tr
                    key={`${r.modality}-${r.installments}-${idx}`}
                    className={r.available ? 'hover:bg-zinc-900/60 transition-colors' : 'opacity-45 bg-zinc-950'}
                  >
                    <td className="px-3 py-2.5 font-semibold whitespace-nowrap">
                      {r.modality === 'DEBITO' ? 'Débito' : `Crédito ${r.installments}x`}
                    </td>
                    <td className="px-3 py-2.5">
                      {r.available ? (
                        <span className="font-medium text-zinc-100">
                          {r.modality === 'DEBITO' ? `1x de ${fmtBRL(r.gross_total)}` : r.installment_summary}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-amber-400 text-xs">
                          <AlertCircle size={13} /> Indisponível
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right text-zinc-400 whitespace-nowrap">
                      {r.available ? `+ ${fmtBRL(r.surcharge_amount)}` : '—'}
                    </td>
                    <td className="px-3 py-2.5 text-right font-bold text-white whitespace-nowrap">
                      {r.available ? fmtBRL(r.gross_total) : '—'}
                    </td>
                    {!publicMode && (
                      <td className="px-3 py-2.5 text-right text-zinc-400 whitespace-nowrap">
                        {r.available && r.rate_percent !== null ? `${r.rate_percent.toFixed(2).replace('.', ',')}%` : '—'}
                      </td>
                    )}
                    {onSelectOption && (
                      <td className="px-3 py-2.5 text-center">
                        {r.available && (
                          <button
                            type="button"
                            onClick={() => {
                              onSelectOption({
                                channel,
                                brand,
                                modality: r.modality,
                                installments: r.installments
                              });
                              onClose();
                            }}
                            className="px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-semibold transition-colors"
                          >
                            Escolher
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-[11px] text-zinc-500 mt-3 flex items-center gap-1.5">
            <CheckCircle size={13} className="text-emerald-500 shrink-0" />
            Pagamentos no cartão possuem acréscimo referente à taxa da operadora InfinitePay. À vista no Pix ou dinheiro não há acréscimo.
          </p>
        </div>
      </div>
    </div>
  );
};
