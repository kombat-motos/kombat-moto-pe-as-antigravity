// src/components/fees/FeesAndPaymentsTab.tsx
// Aba "Taxas e Pagamentos" dentro do Módulo Financeiro Unificado — Kombat Moto Peças

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  CreditCard, Calculator, Table2, BarChart3, Copy, Check, MessageCircle,
  Printer, RefreshCw, Save, ShieldAlert, History, CheckCircle2, AlertTriangle,
  Sliders, ArrowRightLeft
} from 'lucide-react';
import {
  CARD_BRANDS,
  CARD_CHANNELS,
  CardBrand,
  CardChannel,
  CardFeeRuleDTO,
  CardFeeSettingsDTO,
  CardModality,
  PublicFeeTableDTO,
  fmtBRL,
  simulateLocallyFromTable
} from './types';

interface FeesAndPaymentsTabProps {
  currentUser?: any;
}

type SubView = 'simulador' | 'tabela' | 'dashboard';

export const FeesAndPaymentsTab: React.FC<FeesAndPaymentsTabProps> = ({ currentUser }) => {
  const [subView, setSubView] = useState<SubView>('simulador');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const [settings, setSettings] = useState<CardFeeSettingsDTO | null>(null);
  const [rules, setRules] = useState<CardFeeRuleDTO[]>([]);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [dashboard, setDashboard] = useState<any>(null);

  // Simulator state
  const [simAmountStr, setSimAmountStr] = useState('1000');
  const [simChannel, setSimChannel] = useState<CardChannel>('POS');
  const [simBrand, setSimBrand] = useState<CardBrand>('Visa');
  const [simModality, setSimModality] = useState<CardModality>('CREDITO');
  const [simInstallments, setSimInstallments] = useState(6);
  const [simPassThrough, setSimPassThrough] = useState(true);
  const [copied, setCopied] = useState(false);

  // Table editor state
  const [tableChannel, setTableChannel] = useState<CardChannel>('POS');
  const [editingCell, setEditingCell] = useState<number | null>(null);
  const [editValue, setEditValue] = useState('');
  const [copyFromBrand, setCopyFromBrand] = useState<CardBrand>('Visa');
  const [copyToBrand, setCopyToBrand] = useState<CardBrand>('Mastercard');

  // Reconcile state
  const [reconcilingId, setReconcilingId] = useState<number | null>(null);
  const [reconcileValue, setReconcileValue] = useState('');
  const [reconcileNote, setReconcileNote] = useState('');

  const isAdmin = useMemo(() => {
    const r = String(currentUser?.role || '').toUpperCase();
    return r === 'ADMIN' || r === 'ADMINISTRADOR' || r === 'GERENTE';
  }, [currentUser]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3500);
  };

  const getAuthHeaders = () => {
    const token = localStorage.getItem('kombat_token') || localStorage.getItem('token') || '';
    return {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    };
  };

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const headers = getAuthHeaders();
      const [rulesRes, logsRes, dashRes] = await Promise.all([
        fetch('/api/fees/rules', { headers }),
        fetch('/api/fees/audit-logs?limit=50', { headers }),
        fetch('/api/fees/dashboard', { headers })
      ]);
      if (rulesRes.ok) {
        const d = await rulesRes.json();
        setSettings(d.settings);
        setRules(d.rules || []);
      }
      if (logsRes.ok) {
        setAuditLogs(await logsRes.json());
      }
      if (dashRes.ok) {
        setDashboard(await dashRes.json());
      }
    } catch (e) {
      console.error('Erro ao carregar Central de Taxas:', e);
    } finally {
      setLoading(false);
    }
  }, []);

  const [statusFilter, setStatusFilter] = useState<'TODOS' | 'PENDENTE' | 'CONCILIADO' | 'DIVERGENTE' | 'CANCELADO'>('TODOS');

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const feeTableDTO: PublicFeeTableDTO | null = useMemo(() => {
    if (!settings) return null;
    return {
      operator_name: settings.operator_name,
      pass_through_default: settings.pass_through_default,
      max_installments: settings.max_installments,
      min_installment_cents: settings.min_installment_cents,
      active_version: settings.active_version,
      rules
    };
  }, [settings, rules]);

  const simAmount = useMemo(() => {
    const clean = simAmountStr.replace(/[^\d.,]/g, '').replace(',', '.');
    const n = parseFloat(clean);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  }, [simAmountStr]);

  const simResult = useMemo(() => {
    return simulateLocallyFromTable(
      feeTableDTO,
      simAmount,
      simChannel,
      simBrand,
      simModality,
      simModality === 'DEBITO' ? 1 : simInstallments,
      simPassThrough
    );
  }, [feeTableDTO, simAmount, simChannel, simBrand, simModality, simInstallments, simPassThrough]);

  const brandComparison = useMemo(() => {
    return CARD_BRANDS.map(b =>
      simulateLocallyFromTable(
        feeTableDTO,
        simAmount,
        simChannel,
        b.id,
        simModality,
        simModality === 'DEBITO' ? 1 : simInstallments,
        simPassThrough
      )
    );
  }, [feeTableDTO, simAmount, simChannel, simModality, simInstallments, simPassThrough]);

  const buildSimulationText = () => {
    if (!simResult.available) return '';
    return [
      `KOMBAT MOTO PEÇAS — Simulação InfinitePay`,
      `Canal: ${simResult.channel_label}`,
      `Bandeira: ${simResult.brand}`,
      `Modalidade: ${simResult.modality === 'DEBITO' ? 'Débito' : `Crédito ${simResult.installments}x`}`,
      `Valor à vista (Pix/Dinheiro): ${fmtBRL(simResult.net_target)}`,
      `Acréscimo do cartão: ${fmtBRL(simResult.surcharge_amount)}`,
      `Total a pagar no cartão: ${fmtBRL(simResult.gross_total)}`,
      `Parcelas: ${simResult.modality === 'DEBITO' ? `1x de ${fmtBRL(simResult.gross_total)}` : simResult.installment_summary}`
    ].join('\n');
  };

  const handleCopySim = () => {
    const text = buildSimulationText();
    if (!text) return;
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
    showToast('Simulação copiada para a área de transferência!');
  };

  const handleWhatsAppSim = () => {
    const text = buildSimulationText();
    if (!text) return;
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank');
  };

  const handleSaveRule = async (rule: CardFeeRuleDTO, newRateStr: string, newActive?: boolean) => {
    if (!isAdmin) return;
    setSaving(true);
    try {
      const trimmed = newRateStr.trim().replace(',', '.');
      const rateVal = trimmed === '' || trimmed === '-' ? null : Number(trimmed);
      const res = await fetch(`/api/fees/rules/${rule.id}`, {
        method: 'PUT',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          rate_percent: rateVal,
          active: newActive !== undefined ? newActive : rateVal !== null,
          reason: `Atualização via Central de Taxas (${rule.channel} ${rule.brand} ${rule.modality} ${rule.installments}x)`
        })
      });
      if (!res.ok) {
        const err = await res.json();
        showToast(err.error || 'Erro ao salvar taxa.');
      } else {
        setEditingCell(null);
        showToast('Taxa atualizada com sucesso!');
        await loadAll();
      }
    } finally {
      setSaving(false);
    }
  };

  const handleCopyBrandRates = async () => {
    if (!isAdmin || copyFromBrand === copyToBrand) return;
    setSaving(true);
    try {
      const res = await fetch('/api/fees/rules/copy-brand', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          channel: tableChannel,
          source_brand: copyFromBrand,
          target_brand: copyToBrand
        })
      });
      if (res.ok) {
        showToast(`Taxas copiadas de ${copyFromBrand} para ${copyToBrand}!`);
        await loadAll();
      } else {
        const err = await res.json();
        showToast(err.error || 'Erro ao copiar taxas.');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleSaveSettings = async (patch: Partial<CardFeeSettingsDTO>) => {
    if (!isAdmin) return;
    setSaving(true);
    try {
      const res = await fetch('/api/fees/settings', {
        method: 'PUT',
        headers: getAuthHeaders(),
        body: JSON.stringify(patch)
      });
      if (res.ok) {
        showToast('Configurações de taxas atualizadas!');
        await loadAll();
      }
    } finally {
      setSaving(false);
    }
  };

  const handleReconcile = async (txId: number) => {
    if (!isAdmin) return;
    const val = Number(reconcileValue.replace(',', '.'));
    if (!Number.isFinite(val) || val < 0) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/fees/transactions/${txId}/reconcile`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ actual_received_amount: val, note: reconcileNote })
      });
      if (res.ok) {
        setReconcilingId(null);
        setReconcileValue('');
        setReconcileNote('');
        showToast('Transação conciliada!');
        await loadAll();
      }
    } finally {
      setSaving(false);
    }
  };

  const channelRules = useMemo(() => {
    return rules.filter(r => r.channel === tableChannel);
  }, [rules, tableChannel]);

  const getRuleCell = (brand: CardBrand, modality: CardModality, inst: number) =>
    channelRules.find(r => r.brand === brand && r.modality === modality && r.installments === inst);

  return (
    <div className="space-y-5">
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 bg-emerald-600 text-white px-4 py-3 rounded-xl shadow-2xl text-sm font-semibold flex items-center gap-2">
          <CheckCircle2 size={18} /> {toast}
        </div>
      )}

      {/* Header & Sub-navigation */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-zinc-900/70 border border-zinc-800 rounded-2xl p-4">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl bg-red-600/20 border border-red-500/30 flex items-center justify-center text-red-500">
            <CreditCard size={22} />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-bold text-white">Central Unificada de Taxas e Pagamentos</h2>
              <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                InfinitePay • v{settings?.active_version || 1}
              </span>
            </div>
            <p className="text-xs text-zinc-400">
              Fonte única oficial de taxas para PDV, OS, Orçamentos, Contas a Receber, Cobranças e Catálogo Digital.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setSubView('simulador')}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all ${
              subView === 'simulador'
                ? 'bg-red-600 text-white shadow-lg shadow-red-600/20'
                : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
            }`}
          >
            <Calculator size={15} /> Simulador InfinitePay
          </button>
          <button
            onClick={() => setSubView('tabela')}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all ${
              subView === 'tabela'
                ? 'bg-red-600 text-white shadow-lg shadow-red-600/20'
                : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
            }`}
          >
            <Table2 size={15} /> Tabela de Taxas
          </button>
          <button
            onClick={() => setSubView('dashboard')}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all ${
              subView === 'dashboard'
                ? 'bg-red-600 text-white shadow-lg shadow-red-600/20'
                : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
            }`}
          >
            <BarChart3 size={15} /> Dashboard & Conciliação
          </button>
          <button
            onClick={loadAll}
            className="p-2 rounded-xl bg-zinc-800 text-zinc-300 hover:bg-zinc-700"
            title="Atualizar dados"
          >
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {/* SUB-VIEW 1: SIMULADOR INFINITEPAY */}
      {subView === 'simulador' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left Controls */}
          <div className="lg:col-span-7 bg-zinc-900/70 border border-zinc-800 rounded-2xl p-5 space-y-5">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-white flex items-center gap-2">
                <Calculator size={18} className="text-red-500" /> KOMBAT | Simulador de Cartões InfinitePay
              </h3>
              <span className="text-[11px] text-zinc-400">Não gera venda nem altera caixa</span>
            </div>

            <div>
              <label className="block text-xs font-semibold text-zinc-400 mb-1.5">
                Valor original da venda (R$) — Líquido desejado
              </label>
              <input
                type="text"
                value={simAmountStr}
                onChange={e => setSimAmountStr(e.target.value)}
                className="w-full px-4 py-3 rounded-xl bg-zinc-950 border border-zinc-700 text-white text-xl font-bold focus:outline-none focus:border-red-500"
                placeholder="1000,00"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-zinc-400 mb-1.5">Canal de pagamento</label>
              <div className="grid grid-cols-3 gap-2">
                {CARD_CHANNELS.map(ch => (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => setSimChannel(ch.id)}
                    className={`py-2.5 px-3 rounded-xl text-xs font-bold border transition-all ${
                      simChannel === ch.id
                        ? 'bg-red-600 text-white border-red-500'
                        : 'bg-zinc-950 text-zinc-300 border-zinc-800 hover:border-zinc-700'
                    }`}
                  >
                    {ch.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-zinc-400 mb-1.5">Bandeira do cartão</label>
              <div className="flex flex-wrap gap-2">
                {CARD_BRANDS.map(b => (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => setSimBrand(b.id)}
                    className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition-all ${
                      simBrand === b.id
                        ? 'bg-white text-zinc-950 border-white shadow'
                        : 'bg-zinc-950 text-zinc-300 border-zinc-800 hover:border-zinc-700'
                    }`}
                  >
                    {b.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-zinc-400 mb-1.5">Modalidade</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setSimModality('DEBITO')}
                    className={`py-2.5 rounded-xl text-xs font-bold border ${
                      simModality === 'DEBITO'
                        ? 'bg-red-600 text-white border-red-500'
                        : 'bg-zinc-950 text-zinc-300 border-zinc-800'
                    }`}
                  >
                    Débito
                  </button>
                  <button
                    type="button"
                    onClick={() => setSimModality('CREDITO')}
                    className={`py-2.5 rounded-xl text-xs font-bold border ${
                      simModality === 'CREDITO'
                        ? 'bg-red-600 text-white border-red-500'
                        : 'bg-zinc-950 text-zinc-300 border-zinc-800'
                    }`}
                  >
                    Crédito
                  </button>
                </div>
              </div>

              {simModality === 'CREDITO' && (
                <div>
                  <label className="block text-xs font-semibold text-zinc-400 mb-1.5">
                    Quantidade de parcelas: <strong className="text-white">{simInstallments}x</strong>
                  </label>
                  <input
                    type="range"
                    min={1}
                    max={settings?.max_installments || 12}
                    value={simInstallments}
                    onChange={e => setSimInstallments(Number(e.target.value))}
                    className="w-full accent-red-600 mt-2"
                  />
                  <div className="flex justify-between text-[10px] text-zinc-500 mt-1">
                    <span>1x</span>
                    <span>6x</span>
                    <span>{settings?.max_installments || 12}x</span>
                  </div>
                </div>
              )}
            </div>

            <label className="flex items-center justify-between p-3.5 rounded-xl bg-zinc-950 border border-zinc-800 cursor-pointer">
              <div>
                <span className="text-xs font-bold text-white block">Repassar integralmente a taxa ao cliente</span>
                <span className="text-[11px] text-zinc-400">
                  Política comercial padrão Kombat: garante que a loja receba o valor líquido original.
                </span>
              </div>
              <input
                type="checkbox"
                checked={simPassThrough}
                disabled={!isAdmin && settings?.allow_absorb_fee_admin_only}
                onChange={e => setSimPassThrough(e.target.checked)}
                className="w-5 h-5 accent-red-600"
              />
            </label>
          </div>

          {/* Right Result Card */}
          <div className="lg:col-span-5 bg-zinc-900/70 border border-zinc-800 rounded-2xl p-5 flex flex-col justify-between space-y-4">
            {simResult.available ? (
              <>
                <div className="space-y-3">
                  <div className="flex items-center justify-between text-xs text-zinc-400">
                    <span>Taxa da operadora ({simResult.brand})</span>
                    <strong className="text-white text-sm">
                      {simResult.rate_percent?.toFixed(2).replace('.', ',')}%
                    </strong>
                  </div>
                  <div className="flex items-center justify-between text-xs text-zinc-400">
                    <span>Valor da taxa estimada</span>
                    <strong className="text-amber-400 text-sm">{fmtBRL(simResult.fee_amount)}</strong>
                  </div>

                  <div className="p-4 rounded-2xl bg-gradient-to-br from-red-600/20 to-zinc-950 border border-red-500/30">
                    <div className="text-xs text-zinc-300">Total a cobrar do cliente</div>
                    <div className="text-3xl font-black text-white mt-1">{fmtBRL(simResult.gross_total)}</div>
                    <div className="text-sm font-semibold text-red-400 mt-1">
                      {simResult.modality === 'DEBITO'
                        ? `Débito à vista: ${fmtBRL(simResult.gross_total)}`
                        : simResult.installment_summary}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="p-3 rounded-xl bg-zinc-950 border border-zinc-800">
                      <div className="text-[11px] text-zinc-400">Valor líquido estimado da loja</div>
                      <div className="text-lg font-bold text-emerald-400 mt-0.5">
                        {fmtBRL(simResult.estimated_store_net)}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-zinc-950 border border-zinc-800">
                      <div className="text-[11px] text-zinc-400">Acréscimo ao cliente</div>
                      <div className="text-lg font-bold text-white mt-0.5">
                        {fmtBRL(simResult.surcharge_amount)}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2 pt-2 border-t border-zinc-800">
                  <button
                    type="button"
                    onClick={handleCopySim}
                    className="py-2.5 px-3 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-white text-xs font-bold flex items-center justify-center gap-1.5"
                  >
                    {copied ? <Check size={14} className="text-emerald-400" /> : <Copy size={14} />}
                    Copiar
                  </button>
                  <button
                    type="button"
                    onClick={handleWhatsAppSim}
                    className="py-2.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center justify-center gap-1.5"
                  >
                    <MessageCircle size={14} /> WhatsApp
                  </button>
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="py-2.5 px-3 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-white text-xs font-bold flex items-center justify-center gap-1.5"
                  >
                    <Printer size={14} /> Imprimir
                  </button>
                </div>
              </>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center text-center p-6 space-y-3">
                <ShieldAlert size={40} className="text-amber-500" />
                <div className="font-bold text-white">Modalidade Indisponível</div>
                <p className="text-xs text-zinc-400">{simResult.unavailable_reason}</p>
              </div>
            )}
          </div>

          {/* Brand Comparison Strip */}
          <div className="lg:col-span-12 bg-zinc-900/70 border border-zinc-800 rounded-2xl p-4">
            <h4 className="text-xs font-bold uppercase tracking-wider text-zinc-400 mb-3">
              Comparativo entre bandeiras ({simChannel} • {simModality === 'DEBITO' ? 'Débito' : `Crédito ${simInstallments}x`})
            </h4>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              {brandComparison.map(c => (
                <div
                  key={c.brand}
                  onClick={() => setSimBrand(c.brand)}
                  className={`p-3 rounded-xl border cursor-pointer transition-all ${
                    simBrand === c.brand
                      ? 'bg-red-600/15 border-red-500/50'
                      : 'bg-zinc-950 border-zinc-800 hover:border-zinc-700'
                  }`}
                >
                  <div className="text-xs font-bold text-white">{c.brand}</div>
                  {c.available ? (
                    <>
                      <div className="text-[11px] text-zinc-400 mt-1">
                        Taxa: {c.rate_percent?.toFixed(2).replace('.', ',')}%
                      </div>
                      <div className="text-sm font-black text-white mt-0.5">{fmtBRL(c.gross_total)}</div>
                      <div className="text-[11px] text-emerald-400">Líq: {fmtBRL(c.estimated_store_net)}</div>
                    </>
                  ) : (
                    <div className="text-xs text-amber-400 mt-2 font-semibold">Indisponível</div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* SUB-VIEW 2: TABELA DE TAXAS EDITÁVEL + CONFIGURAÇÕES + HISTÓRICO */}
      {subView === 'tabela' && (
        <div className="space-y-5">
          {/* Global settings bar */}
          <div className="bg-zinc-900/70 border border-zinc-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-xs font-bold text-zinc-400 flex items-center gap-1.5">
                <Sliders size={14} /> Canal:
              </span>
              {CARD_CHANNELS.map(ch => (
                <button
                  key={ch.id}
                  onClick={() => setTableChannel(ch.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold ${
                    tableChannel === ch.id
                      ? 'bg-red-600 text-white'
                      : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
                  }`}
                >
                  {ch.label}
                </button>
              ))}
            </div>

            {isAdmin && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <ArrowRightLeft size={14} className="text-zinc-400" />
                <span className="text-zinc-400">Copiar de</span>
                <select
                  value={copyFromBrand}
                  onChange={e => setCopyFromBrand(e.target.value as CardBrand)}
                  className="bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1 text-white"
                >
                  {CARD_BRANDS.map(b => <option key={b.id} value={b.id}>{b.label}</option>)}
                </select>
                <span className="text-zinc-400">para</span>
                <select
                  value={copyToBrand}
                  onChange={e => setCopyToBrand(e.target.value as CardBrand)}
                  className="bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1 text-white"
                >
                  {CARD_BRANDS.map(b => <option key={b.id} value={b.id}>{b.label}</option>)}
                </select>
                <button
                  onClick={handleCopyBrandRates}
                  disabled={saving || copyFromBrand === copyToBrand}
                  className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-white font-bold disabled:opacity-40"
                >
                  Copiar
                </button>
              </div>
            )}
          </div>

          {/* Editable Grid */}
          <div className="bg-zinc-900/70 border border-zinc-800 rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs sm:text-sm">
                <thead className="bg-zinc-950 text-zinc-400 text-[11px] uppercase">
                  <tr>
                    <th className="px-4 py-3">Parcelamento</th>
                    {CARD_BRANDS.map(b => (
                      <th key={b.id} className="px-4 py-3 text-right">{b.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800">
                  {[{ modality: 'DEBITO' as CardModality, inst: 1, label: 'Débito' }, ...Array.from({ length: 12 }, (_, i) => ({ modality: 'CREDITO' as CardModality, inst: i + 1, label: `${i + 1}x` }))].map(row => (
                    <tr key={`${row.modality}-${row.inst}`} className="hover:bg-zinc-800/40">
                      <td className="px-4 py-2.5 font-bold text-white">{row.label}</td>
                      {CARD_BRANDS.map(b => {
                        const cell = getRuleCell(b.id, row.modality, row.inst);
                        if (!cell) return <td key={b.id} className="px-4 py-2.5 text-right text-zinc-600">—</td>;
                        const isEditing = editingCell === cell.id;
                        return (
                          <td key={b.id} className="px-4 py-2.5 text-right">
                            {isEditing ? (
                              <div className="inline-flex items-center gap-1">
                                <input
                                  type="text"
                                  value={editValue}
                                  onChange={e => setEditValue(e.target.value)}
                                  className="w-16 px-2 py-1 rounded bg-zinc-950 border border-red-500 text-right text-white text-xs"
                                  autoFocus
                                  onKeyDown={e => {
                                    if (e.key === 'Enter') handleSaveRule(cell, editValue);
                                    if (e.key === 'Escape') setEditingCell(null);
                                  }}
                                />
                                <button
                                  onClick={() => handleSaveRule(cell, editValue)}
                                  className="p-1 rounded bg-emerald-600 text-white"
                                >
                                  <Save size={12} />
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={!isAdmin}
                                onClick={() => {
                                  setEditingCell(cell.id);
                                  setEditValue(cell.rate_percent !== null ? String(cell.rate_percent) : '');
                                }}
                                className={`px-2 py-1 rounded-lg transition-colors ${
                                  cell.active && cell.rate_percent !== null
                                    ? 'text-zinc-100 hover:bg-zinc-800 font-semibold'
                                    : 'text-zinc-500 hover:bg-zinc-800'
                                }`}
                                title={isAdmin ? 'Clique para editar taxa (vazio = indisponível)' : 'Somente administradores podem editar'}
                              >
                                {cell.active && cell.rate_percent !== null
                                  ? `${cell.rate_percent.toFixed(2).replace('.', ',')}%`
                                  : '—'}
                              </button>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Global Policy Controls + Audit Log */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {settings && (
              <div className="bg-zinc-900/70 border border-zinc-800 rounded-2xl p-5 space-y-4">
                <h4 className="font-bold text-white text-sm">Política Comercial & Limites</h4>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">Parcelamento máximo</label>
                    <select
                      disabled={!isAdmin || saving}
                      value={settings.max_installments}
                      onChange={e => handleSaveSettings({ max_installments: Number(e.target.value) })}
                      className="w-full bg-zinc-950 border border-zinc-700 rounded-xl px-3 py-2 text-white text-sm"
                    >
                      {Array.from({ length: 12 }, (_, i) => i + 1).map(n => (
                        <option key={n} value={n}>Até {n}x</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">Parcela mínima (R$)</label>
                    <input
                      type="number"
                      disabled={!isAdmin || saving}
                      defaultValue={(settings.min_installment_cents / 100).toFixed(2)}
                      onBlur={e => handleSaveSettings({ min_installment_cents: Math.round(Number(e.target.value || 0) * 100) })}
                      className="w-full bg-zinc-950 border border-zinc-700 rounded-xl px-3 py-2 text-white text-sm"
                    />
                  </div>
                </div>
                <p className="text-[11px] text-zinc-500">
                  Alterações nas taxas valem apenas para novas operações. Vendas, OS e recebimentos antigos permanecem preservados.
                </p>
              </div>
            )}

            <div className="bg-zinc-900/70 border border-zinc-800 rounded-2xl p-5">
              <h4 className="font-bold text-white text-sm flex items-center gap-2 mb-3">
                <History size={15} className="text-red-500" /> Histórico de Alterações (Auditoria)
              </h4>
              <div className="max-h-48 overflow-y-auto space-y-2 text-xs">
                {auditLogs.length === 0 ? (
                  <p className="text-zinc-500">Nenhuma alteração manual registrada ainda (tabela oficial inicial ativa).</p>
                ) : (
                  auditLogs.map((log: any) => (
                    <div key={log.id} className="p-2.5 rounded-xl bg-zinc-950 border border-zinc-800 flex justify-between gap-2">
                      <div>
                        <span className="font-bold text-white">{log.action}</span>
                        {log.channel && <span className="text-zinc-400"> • {log.channel} {log.brand} {log.modality} {log.installments ? `${log.installments}x` : ''}</span>}
                        {log.old_rate_percent !== null && log.new_rate_percent !== null && (
                          <span className="text-amber-400"> ({log.old_rate_percent}% → {log.new_rate_percent}%)</span>
                        )}
                        <div className="text-[11px] text-zinc-500">Por {log.changed_by} • v{log.version}</div>
                      </div>
                      <span className="text-[10px] text-zinc-500 whitespace-nowrap">
                        {new Date(log.changed_at).toLocaleString('pt-BR')}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SUB-VIEW 3: DASHBOARD & CONCILIAÇÃO */}
      {subView === 'dashboard' && dashboard && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-zinc-900/70 border border-zinc-800 rounded-2xl p-4">
              <div className="text-xs text-zinc-400">Total Bruto em Cartões</div>
              <div className="text-xl font-black text-white mt-1">{fmtBRL(dashboard.summary.total_gross)}</div>
              <div className="text-[11px] text-zinc-300">{dashboard.summary.total_count} transações ativas</div>
            </div>
            <div className="bg-zinc-900/80 border border-zinc-700 rounded-2xl p-4">
              <div className="text-xs font-semibold text-zinc-300">Taxas InfinitePay Previstas</div>
              <div className="text-xl font-black text-amber-400 mt-1">{fmtBRL(dashboard.summary.total_expected_fee)}</div>
              <div className="text-[11px] text-zinc-300">Absorvidas pela loja: {fmtBRL(dashboard.summary.total_absorbed_fee)}</div>
            </div>
            <div className="bg-zinc-900/80 border border-zinc-700 rounded-2xl p-4">
              <div className="text-xs font-semibold text-zinc-300">Líquido Previsto × Recebido</div>
              <div className="text-xl font-black text-emerald-400 mt-1">{fmtBRL(dashboard.summary.total_expected_net)}</div>
              <div className="text-[11px] text-sky-300 font-semibold mt-0.5">
                Efetivamente recebido: {fmtBRL(dashboard.summary.total_actual_received || 0)}
              </div>
              <div className="text-[11px] text-zinc-300">
                Diferença: {fmtBRL((dashboard.summary.total_actual_received || 0) - (dashboard.summary.total_expected_net || 0))}
              </div>
            </div>
            <div className="bg-zinc-900/80 border border-zinc-700 rounded-2xl p-4">
              <div className="text-xs font-semibold text-zinc-300">Conciliação</div>
              <div className="text-xs font-bold text-white mt-1.5 space-y-0.5">
                <div className="text-emerald-400">Conciliadas: {dashboard.summary.reconciled_count}</div>
                <div className="text-zinc-200">Pendentes: {dashboard.summary.pending_count}</div>
                <div className="text-red-400">Divergentes: {dashboard.summary.divergent_count}</div>
                <div className="text-zinc-400">Canceladas: {dashboard.summary.cancelled_count || 0}</div>
              </div>
            </div>
          </div>

          {/* Transactions table */}
          <div className="bg-zinc-900/80 border border-zinc-700 rounded-2xl overflow-hidden">
            <div className="px-4 py-3 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="font-bold text-white text-sm">Transações de Cartão & Conciliação InfinitePay</h4>
                <span className="text-[11px] text-zinc-300">Recebimentos no cartão nunca entram como dinheiro físico em caixa</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {(['TODOS', 'PENDENTE', 'CONCILIADO', 'DIVERGENTE', 'CANCELADO'] as const).map((st) => (
                  <button
                    key={st}
                    onClick={() => setStatusFilter(st)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                      statusFilter === st
                        ? 'bg-rose-600 text-white'
                        : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
                    }`}
                  >
                    {st === 'TODOS' ? 'Todas' : st === 'PENDENTE' ? 'Pendentes' : st === 'CONCILIADO' ? 'Conciliadas' : st === 'DIVERGENTE' ? 'Divergentes' : 'Canceladas'}
                  </button>
                ))}
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-zinc-950 text-zinc-300 uppercase text-[11px]">
                  <tr>
                    <th className="px-4 py-3">Data</th>
                    <th className="px-4 py-3">Origem / Cliente</th>
                    <th className="px-4 py-3">Canal / Bandeira</th>
                    <th className="px-4 py-3 text-right">Bruto</th>
                    <th className="px-4 py-3 text-right">Taxa</th>
                    <th className="px-4 py-3 text-right">Líq. Previsto</th>
                    <th className="px-4 py-3 text-center">Status</th>
                    <th className="px-4 py-3 text-right">Ação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800">
                  {dashboard.transactions.filter((tx: any) => statusFilter === 'TODOS' || tx.reconciliation_status === statusFilter).length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-zinc-300">
                        Nenhuma transação de cartão encontrada para o filtro selecionado.
                      </td>
                    </tr>
                  ) : (
                    dashboard.transactions
                      .filter((tx: any) => statusFilter === 'TODOS' || tx.reconciliation_status === statusFilter)
                      .map((tx: any) => (
                      <tr key={tx.id} className={`hover:bg-zinc-800/30 ${tx.reconciliation_status === 'CANCELADO' ? 'opacity-70' : ''}`}>
                        <td className="px-4 py-2.5 text-zinc-200 whitespace-nowrap">
                          {new Date(tx.created_at).toLocaleDateString('pt-BR')}
                        </td>
                        <td className="px-4 py-2.5">
                          <span className="font-bold text-white">{tx.origin_type}</span>
                          {tx.customer_name && <div className="text-zinc-300">{tx.customer_name}</div>}
                        </td>
                        <td className="px-4 py-2.5 text-zinc-200">
                          {tx.channel} • {tx.brand} • {tx.modality === 'DEBITO' ? 'Débito' : `${tx.installments}x`}
                        </td>
                        <td className="px-4 py-2.5 text-right font-bold text-white">
                          {fmtBRL(tx.gross_charged_cents / 100)}
                        </td>
                        <td className="px-4 py-2.5 text-right text-amber-300 font-semibold">
                          {fmtBRL(tx.expected_fee_cents / 100)} ({tx.rate_percent}%)
                        </td>
                        <td className="px-4 py-2.5 text-right font-bold text-emerald-400">
                          {fmtBRL(tx.expected_net_cents / 100)}
                        </td>
                        <td className="px-4 py-2.5 text-center">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            tx.reconciliation_status === 'CONCILIADO'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : tx.reconciliation_status === 'DIVERGENTE'
                                ? 'bg-red-500/20 text-red-300'
                                : tx.reconciliation_status === 'CANCELADO'
                                  ? 'bg-zinc-800 text-zinc-300 border border-zinc-600'
                                  : 'bg-amber-500/20 text-amber-300'
                          }`}>
                            {tx.reconciliation_status}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          {tx.reconciliation_status === 'CANCELADO' ? (
                            <span className="text-[11px] text-zinc-400 font-semibold">Cancelada</span>
                          ) : reconcilingId === tx.id ? (
                            <div className="inline-flex items-center gap-1">
                              <input
                                type="text"
                                placeholder="Valor recebido"
                                value={reconcileValue}
                                onChange={e => setReconcileValue(e.target.value)}
                                className="w-24 px-2 py-1 rounded bg-zinc-950 border border-zinc-700 text-white"
                              />
                              <button
                                onClick={() => handleReconcile(tx.id)}
                                className="px-2 py-1 rounded bg-emerald-600 text-white font-bold"
                              >
                                OK
                              </button>
                            </div>
                          ) : (
                            isAdmin && (
                              <button
                                onClick={() => {
                                  setReconcilingId(tx.id);
                                  setReconcileValue((tx.expected_net_cents / 100).toFixed(2));
                                }}
                                className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-white font-semibold"
                              >
                                Conciliar
                              </button>
                            )
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
