// src/components/services/ServiceFormModal.tsx
import React, { useState, useEffect, useMemo } from 'react';
import {
  X, Save, Wrench, DollarSign, Layers, History, Plus, Trash2, Users,
  Clock, ShieldCheck, AlertCircle, CheckCircle
} from 'lucide-react';
import {
  ServiceRecord,
  ServiceCategory,
  ServiceVariant,
  ServiceMechanicRule,
  PayoutMode,
  DifficultyLevel,
  computeClientEconomics,
  DIFFICULTY_LABELS
} from './types';

interface ServiceFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  serviceToEdit: ServiceRecord | null;
  categories: ServiceCategory[];
  mechanics: { id: number; name: string; active?: number }[];
  formatBRL: (v: number) => string;
  onSaved: () => void;
  canViewFinancials: boolean;
}

type FormTab = 'identificacao' | 'precificacao' | 'variacoes' | 'historico';

export const ServiceFormModal: React.FC<ServiceFormModalProps> = ({
  isOpen,
  onClose,
  serviceToEdit,
  categories,
  mechanics,
  formatBRL,
  onSaved,
  canViewFinancials
}) => {
  const [activeTab, setActiveTab] = useState<FormTab>('identificacao');
  const [isSaving, setIsSaving] = useState(false);
  const [historyRows, setHistoryRows] = useState<any[]>([]);
  const [changeReason, setChangeReason] = useState('');

  const [form, setForm] = useState({
    code: '',
    name: '',
    short_name: '',
    category: 'Outros serviços',
    subcategory: '',
    description: '',
    is_universal: true,
    brand: '',
    compatible_models: '',
    year_start: '',
    year_end: '',
    estimated_minutes: '30',
    difficulty: 'MEDIA' as DifficultyLevel,
    warranty_days: '90',
    internal_notes: '',
    active: true,
    base_price: '',
    min_price: '',
    promo_price: '',
    consumables_cost: '0',
    other_direct_costs: '0',
    max_discount_pct: '10',
    payout_mode: 'PERCENTUAL' as PayoutMode,
    payout_percent: '50',
    payout_fixed: '0',
    discount_affects_payout: true
  });

  const [variants, setVariants] = useState<ServiceVariant[]>([]);
  const [mechanicRules, setMechanicRules] = useState<ServiceMechanicRule[]>([]);

  useEffect(() => {
    if (!isOpen) return;
    setActiveTab('identificacao');
    setChangeReason('');

    if (serviceToEdit) {
      setForm({
        code: serviceToEdit.code || '',
        name: serviceToEdit.name || '',
        short_name: serviceToEdit.short_name || '',
        category: serviceToEdit.category || 'Outros serviços',
        subcategory: serviceToEdit.subcategory || '',
        description: serviceToEdit.description || '',
        is_universal: serviceToEdit.is_universal !== 0,
        brand: serviceToEdit.brand || '',
        compatible_models: serviceToEdit.compatible_models || '',
        year_start: serviceToEdit.year_start || '',
        year_end: serviceToEdit.year_end || '',
        estimated_minutes: String(serviceToEdit.estimated_minutes ?? 30),
        difficulty: serviceToEdit.difficulty || 'MEDIA',
        warranty_days: String(serviceToEdit.warranty_days ?? 90),
        internal_notes: serviceToEdit.internal_notes || '',
        active: serviceToEdit.active !== 0,
        base_price: String(serviceToEdit.base_price ?? 0),
        min_price: String(serviceToEdit.min_price ?? 0),
        promo_price: String(serviceToEdit.promo_price ?? 0),
        consumables_cost: String(serviceToEdit.consumables_cost ?? 0),
        other_direct_costs: String(serviceToEdit.other_direct_costs ?? 0),
        max_discount_pct: String(serviceToEdit.max_discount_pct ?? 10),
        payout_mode: serviceToEdit.payout_mode || 'PERCENTUAL',
        payout_percent: String(serviceToEdit.payout_percent ?? 50),
        payout_fixed: String(serviceToEdit.payout_fixed ?? 0),
        discount_affects_payout: serviceToEdit.discount_affects_payout !== 0
      });
      setVariants(serviceToEdit.variants || []);
      setMechanicRules(serviceToEdit.mechanic_rules || []);

      if (canViewFinancials) {
        const token = localStorage.getItem('token');
        fetch(`/api/services-center/history?serviceId=${serviceToEdit.id}`, {
          headers: { Authorization: `Bearer ${token}` }
        })
          .then(r => (r.ok ? r.json() : []))
          .then(data => setHistoryRows(Array.isArray(data) ? data : []))
          .catch(() => setHistoryRows([]));
      }
    } else {
      setForm({
        code: '',
        name: '',
        short_name: '',
        category: categories[0]?.name || 'Outros serviços',
        subcategory: '',
        description: '',
        is_universal: true,
        brand: '',
        compatible_models: '',
        year_start: '',
        year_end: '',
        estimated_minutes: '30',
        difficulty: 'MEDIA',
        warranty_days: '90',
        internal_notes: '',
        active: true,
        base_price: '',
        min_price: '0',
        promo_price: '0',
        consumables_cost: '0',
        other_direct_costs: '0',
        max_discount_pct: '10',
        payout_mode: 'PERCENTUAL',
        payout_percent: '50',
        payout_fixed: '0',
        discount_affects_payout: true
      });
      setVariants([]);
      setMechanicRules([]);
      setHistoryRows([]);
    }
  }, [isOpen, serviceToEdit, categories, canViewFinancials]);

  const selectedCatObj = useMemo(
    () => categories.find(c => c.name === form.category),
    [categories, form.category]
  );

  const economics = useMemo(
    () =>
      computeClientEconomics({
        base_price: parseFloat(form.base_price.replace(',', '.')) || 0,
        promo_price: parseFloat(form.promo_price.replace(',', '.')) || 0,
        consumables_cost: parseFloat(form.consumables_cost.replace(',', '.')) || 0,
        other_direct_costs: parseFloat(form.other_direct_costs.replace(',', '.')) || 0,
        payout_mode: form.payout_mode,
        payout_percent: parseFloat(form.payout_percent.replace(',', '.')) || 0,
        payout_fixed: parseFloat(form.payout_fixed.replace(',', '.')) || 0
      }),
    [form]
  );

  const handleAddVariant = () => {
    setVariants(prev => [
      ...prev,
      {
        code: '',
        brand: form.brand || '',
        model: '',
        application_label: '',
        sale_price: parseFloat(form.base_price.replace(',', '.')) || 0,
        payout_mode: form.payout_mode === 'PERSONALIZADO' ? 'PERCENTUAL' : form.payout_mode,
        payout_percent: parseFloat(form.payout_percent.replace(',', '.')) || 50,
        payout_fixed: parseFloat(form.payout_fixed.replace(',', '.')) || 0,
        estimated_minutes: parseInt(form.estimated_minutes, 10) || 30,
        active: 1
      }
    ]);
  };

  const handleUpsertMechanicRule = (mechanicId: number, patch: Partial<ServiceMechanicRule>) => {
    setMechanicRules(prev => {
      const exists = prev.find(r => r.mechanic_id === mechanicId);
      if (exists) {
        return prev.map(r => (r.mechanic_id === mechanicId ? { ...r, ...patch } : r));
      }
      const mech = mechanics.find(m => m.id === mechanicId);
      return [
        ...prev,
        {
          mechanic_id: mechanicId,
          mechanic_name: mech?.name,
          payout_mode: 'PERCENTUAL',
          payout_percent: 50,
          payout_fixed: 0,
          ...patch
        }
      ];
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) {
      setActiveTab('identificacao');
      alert('Informe o nome do serviço.');
      return;
    }

    setIsSaving(true);
    try {
      const token = localStorage.getItem('token');
      const payload = {
        ...form,
        category_id: selectedCatObj?.id || null,
        base_price: parseFloat(form.base_price.replace(',', '.')) || 0,
        min_price: parseFloat(form.min_price.replace(',', '.')) || 0,
        promo_price: parseFloat(form.promo_price.replace(',', '.')) || 0,
        consumables_cost: parseFloat(form.consumables_cost.replace(',', '.')) || 0,
        other_direct_costs: parseFloat(form.other_direct_costs.replace(',', '.')) || 0,
        max_discount_pct: parseFloat(form.max_discount_pct.replace(',', '.')) || 0,
        payout_percent: parseFloat(form.payout_percent.replace(',', '.')) || 0,
        payout_fixed: parseFloat(form.payout_fixed.replace(',', '.')) || 0,
        estimated_minutes: parseInt(form.estimated_minutes, 10) || 30,
        warranty_days: parseInt(form.warranty_days, 10) || 0,
        variants,
        mechanic_rules: form.payout_mode === 'PERSONALIZADO' ? mechanicRules : [],
        change_reason: changeReason.trim() || undefined
      };

      const url = serviceToEdit
        ? `/api/services-center/services/${serviceToEdit.id}`
        : '/api/services-center/services';
      const method = serviceToEdit ? 'PUT' : 'POST';

      const res = await fetch(url, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify(payload)
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro ao salvar serviço');

      onSaved();
      onClose();
    } catch (err: any) {
      alert(err.message || 'Erro ao salvar serviço');
    } finally {
      setIsSaving(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[260] flex items-center justify-center bg-black/80 backdrop-blur-sm p-2 sm:p-4">
      <div className="w-full max-w-5xl max-h-[94dvh] flex flex-col bg-[#0b101b] border border-zinc-800 rounded-2xl shadow-2xl overflow-hidden text-zinc-100">
        {/* Header */}
        <header className="flex items-center justify-between px-6 py-4 bg-zinc-950 border-b border-zinc-800">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-red-600/20 border border-red-500/30 flex items-center justify-center text-red-500">
              <Wrench size={20} />
            </div>
            <div>
              <h2 className="text-base font-black tracking-wide text-white uppercase">
                {serviceToEdit ? `Editar Serviço — ${serviceToEdit.code}` : 'Novo Serviço Profissional'}
              </h2>
              <p className="text-xs text-zinc-400">
                Precificação, repasse ao mecânico, custos diretos, variações e rentabilidade em um só lugar
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-zinc-400 hover:text-white hover:bg-zinc-800 rounded-xl transition cursor-pointer"
          >
            <X size={20} />
          </button>
        </header>

        {/* Tabs */}
        <div className="flex items-center gap-1 px-6 pt-3 bg-zinc-950/60 border-b border-zinc-800 overflow-x-auto">
          {[
            { id: 'identificacao', label: 'Identificação & Aplicação', icon: Wrench },
            { id: 'precificacao', label: 'Precificação & Repasse', icon: DollarSign },
            { id: 'variacoes', label: `Variações (${variants.length})`, icon: Layers },
            ...(serviceToEdit && canViewFinancials ? [{ id: 'historico', label: `Histórico (${historyRows.length})`, icon: History }] : [])
          ].map(t => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id as FormTab)}
                className={`flex items-center gap-2 px-4 py-2.5 text-xs font-bold border-b-2 transition whitespace-nowrap cursor-pointer ${
                  active
                    ? 'border-red-500 text-white bg-zinc-900/60 rounded-t-xl'
                    : 'border-transparent text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Icon size={14} className={active ? 'text-red-500' : ''} />
                {t.label}
              </button>
            );
          })}
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* ABA 1: IDENTIFICAÇÃO */}
          {activeTab === 'identificacao' && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
                <div className="md:col-span-3">
                  <label className="block text-xs font-bold text-zinc-400 mb-1">Código Interno</label>
                  <input
                    type="text"
                    placeholder="Automático (SRV-0001)"
                    value={form.code}
                    onChange={e => setForm({ ...form, code: e.target.value.toUpperCase() })}
                    className="w-full px-3 py-2.5 bg-zinc-900 border border-zinc-700 rounded-xl text-sm font-mono text-white focus:border-red-500 outline-none"
                  />
                </div>
                <div className="md:col-span-6">
                  <label className="block text-xs font-bold text-zinc-300 mb-1">Nome do Serviço *</label>
                  <input
                    type="text"
                    required
                    placeholder="Ex: Limpeza de Carburador"
                    value={form.name}
                    onChange={e => setForm({ ...form, name: e.target.value })}
                    className="w-full px-3.5 py-2.5 bg-zinc-900 border border-zinc-700 rounded-xl text-sm font-semibold text-white focus:border-red-500 outline-none"
                  />
                </div>
                <div className="md:col-span-3">
                  <label className="block text-xs font-bold text-zinc-400 mb-1">Nome Abreviado</label>
                  <input
                    type="text"
                    placeholder="Ex: LIMP CARB"
                    value={form.short_name}
                    onChange={e => setForm({ ...form, short_name: e.target.value })}
                    className="w-full px-3 py-2.5 bg-zinc-900 border border-zinc-700 rounded-xl text-sm text-white focus:border-red-500 outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-bold text-zinc-300 mb-1">Categoria</label>
                  <select
                    value={form.category}
                    onChange={e => setForm({ ...form, category: e.target.value, subcategory: '' })}
                    className="w-full px-3 py-2.5 bg-zinc-900 border border-zinc-700 rounded-xl text-sm text-white focus:border-red-500 outline-none"
                  >
                    {categories.filter(c => c.active !== 0).map(c => (
                      <option key={c.id} value={c.name}>{c.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-zinc-400 mb-1">Subcategoria</label>
                  {selectedCatObj && selectedCatObj.subcategories.length > 0 ? (
                    <select
                      value={form.subcategory}
                      onChange={e => setForm({ ...form, subcategory: e.target.value })}
                      className="w-full px-3 py-2.5 bg-zinc-900 border border-zinc-700 rounded-xl text-sm text-white focus:border-red-500 outline-none"
                    >
                      <option value="">Selecione...</option>
                      {selectedCatObj.subcategories.map(sub => (
                        <option key={sub} value={sub}>{sub}</option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      placeholder="Opcional"
                      value={form.subcategory}
                      onChange={e => setForm({ ...form, subcategory: e.target.value })}
                      className="w-full px-3 py-2.5 bg-zinc-900 border border-zinc-700 rounded-xl text-sm text-white focus:border-red-500 outline-none"
                    />
                  )}
                </div>
                <div className="flex items-end">
                  <label className="flex items-center gap-2.5 px-3.5 py-2.5 w-full rounded-xl bg-zinc-900 border border-zinc-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={form.active}
                      onChange={e => setForm({ ...form, active: e.target.checked })}
                      className="accent-red-600 w-4 h-4"
                    />
                    <span className="text-xs font-bold text-zinc-200">
                      Serviço Ativo no Catálogo e OS
                    </span>
                  </label>
                </div>
              </div>

              {/* Aplicação */}
              <div className="p-4 rounded-xl bg-zinc-900/60 border border-zinc-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-black uppercase tracking-wider text-red-400">
                    Aplicação em Motocicletas
                  </span>
                  <label className="flex items-center gap-2 text-xs font-semibold text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={form.is_universal}
                      onChange={e => setForm({ ...form, is_universal: e.target.checked })}
                      className="accent-red-600 w-4 h-4"
                    />
                    Serviço universal (sem vínculo obrigatório com marca/modelo)
                  </label>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-zinc-400 mb-1">Marca</label>
                    <input
                      type="text"
                      placeholder="Ex: Honda, Yamaha"
                      value={form.brand}
                      onChange={e => setForm({ ...form, brand: e.target.value })}
                      className="w-full px-3 py-2 bg-zinc-950 border border-zinc-700 rounded-lg text-xs text-white focus:border-red-500 outline-none"
                    />
                  </div>
                  <div className="md:col-span-1">
                    <label className="block text-[11px] font-bold text-zinc-400 mb-1">Modelos Compatíveis</label>
                    <input
                      type="text"
                      placeholder="Ex: CG 160, Titan, Fan"
                      value={form.compatible_models}
                      onChange={e => setForm({ ...form, compatible_models: e.target.value })}
                      className="w-full px-3 py-2 bg-zinc-950 border border-zinc-700 rounded-lg text-xs text-white focus:border-red-500 outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-zinc-400 mb-1">Ano Inicial</label>
                    <input
                      type="text"
                      maxLength={4}
                      placeholder="Ex: 2015"
                      value={form.year_start}
                      onChange={e => setForm({ ...form, year_start: e.target.value })}
                      className="w-full px-3 py-2 bg-zinc-950 border border-zinc-700 rounded-lg text-xs text-white focus:border-red-500 outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-zinc-400 mb-1">Ano Final</label>
                    <input
                      type="text"
                      maxLength={4}
                      placeholder="Ex: 2026"
                      value={form.year_end}
                      onChange={e => setForm({ ...form, year_end: e.target.value })}
                      className="w-full px-3 py-2 bg-zinc-950 border border-zinc-700 rounded-lg text-xs text-white focus:border-red-500 outline-none"
                    />
                  </div>
                </div>
              </div>

              {/* Tempo, Dificuldade, Garantia */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-bold text-zinc-400 mb-1 flex items-center gap-1">
                    <Clock size={12} className="text-red-500" /> Tempo Estimado (minutos)
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={form.estimated_minutes}
                    onChange={e => setForm({ ...form, estimated_minutes: e.target.value })}
                    className="w-full px-3 py-2.5 bg-zinc-900 border border-zinc-700 rounded-xl text-sm text-white focus:border-red-500 outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-zinc-400 mb-1">Nível de Dificuldade</label>
                  <select
                    value={form.difficulty}
                    onChange={e => setForm({ ...form, difficulty: e.target.value as DifficultyLevel })}
                    className="w-full px-3 py-2.5 bg-zinc-900 border border-zinc-700 rounded-xl text-sm text-white focus:border-red-500 outline-none"
                  >
                    {(Object.keys(DIFFICULTY_LABELS) as DifficultyLevel[]).map(k => (
                      <option key={k} value={k}>{DIFFICULTY_LABELS[k]}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-zinc-400 mb-1 flex items-center gap-1">
                    <ShieldCheck size={12} className="text-red-500" /> Garantia do Serviço (dias)
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={form.warranty_days}
                    onChange={e => setForm({ ...form, warranty_days: e.target.value })}
                    className="w-full px-3 py-2.5 bg-zinc-900 border border-zinc-700 rounded-xl text-sm text-white focus:border-red-500 outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-zinc-400 mb-1">Descrição Detalhada</label>
                  <textarea
                    rows={3}
                    placeholder="O que está incluído neste serviço..."
                    value={form.description}
                    onChange={e => setForm({ ...form, description: e.target.value })}
                    className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-xs text-white focus:border-red-500 outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-zinc-400 mb-1">Observações Internas (não sai para cliente)</label>
                  <textarea
                    rows={3}
                    placeholder="Notas técnicas, ferramentas, cuidados..."
                    value={form.internal_notes}
                    onChange={e => setForm({ ...form, internal_notes: e.target.value })}
                    className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-xs text-white focus:border-red-500 outline-none"
                  />
                </div>
              </div>
            </div>
          )}

          {/* ABA 2: PRECIFICAÇÃO & REPASSE */}
          {activeTab === 'precificacao' && (
            <div className="space-y-5">
              <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-bold text-zinc-300 mb-1">Preço Padrão Mão de Obra (R$) *</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={form.base_price}
                    onChange={e => setForm({ ...form, base_price: e.target.value })}
                    className="w-full px-3 py-2.5 bg-zinc-900 border border-zinc-700 rounded-xl text-sm font-black text-white focus:border-red-500 outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-zinc-400 mb-1">Preço Mínimo Autorizado (R$)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={form.min_price}
                    onChange={e => setForm({ ...form, min_price: e.target.value })}
                    className="w-full px-3 py-2.5 bg-zinc-900 border border-zinc-700 rounded-xl text-sm text-white focus:border-red-500 outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-zinc-400 mb-1">Preço Promocional (R$)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={form.promo_price}
                    onChange={e => setForm({ ...form, promo_price: e.target.value })}
                    className="w-full px-3 py-2.5 bg-zinc-900 border border-zinc-700 rounded-xl text-sm text-white focus:border-red-500 outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-zinc-400 mb-1">Custo Materiais Consumíveis (R$)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={form.consumables_cost}
                    onChange={e => setForm({ ...form, consumables_cost: e.target.value })}
                    className="w-full px-3 py-2.5 bg-zinc-900 border border-zinc-700 rounded-xl text-sm text-white focus:border-red-500 outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-zinc-400 mb-1">Outros Custos Diretos (R$)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={form.other_direct_costs}
                    onChange={e => setForm({ ...form, other_direct_costs: e.target.value })}
                    className="w-full px-3 py-2.5 bg-zinc-900 border border-zinc-700 rounded-xl text-sm text-white focus:border-red-500 outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-zinc-400 mb-1">Desconto Máximo Autorizado (%)</label>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    max="100"
                    value={form.max_discount_pct}
                    onChange={e => setForm({ ...form, max_discount_pct: e.target.value })}
                    className="w-full px-3 py-2.5 bg-zinc-900 border border-zinc-700 rounded-xl text-sm text-white focus:border-red-500 outline-none"
                  />
                </div>
              </div>

              {/* Modalidade de Repasse */}
              <div className="p-4 rounded-xl bg-zinc-900/70 border border-zinc-800 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-black uppercase tracking-wider text-red-400 flex items-center gap-1.5">
                    <Users size={14} /> Repasse ao Mecânico
                  </span>
                  <span className="text-[11px] text-zinc-400">
                    Padrão para novos serviços: 50% sobre a mão de obra. Repasse fixo nunca soma % adicional.
                  </span>
                </div>

                <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
                  {(
                    [
                      { id: 'PERCENTUAL', label: '% Mão de Obra', desc: 'Ex: 50% do serviço' },
                      { id: 'FIXO', label: 'Valor Fixo (R$)', desc: 'Sem % adicional' },
                      { id: 'SEM_REPASSE', label: 'Sem Repasse', desc: '100% empresa' },
                      { id: 'PERSONALIZADO', label: 'Por Mecânico', desc: 'Regra individual' }
                    ] as const
                  ).map(m => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setForm({ ...form, payout_mode: m.id })}
                      className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                        form.payout_mode === m.id
                          ? 'bg-red-600/20 border-red-500 text-white'
                          : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:border-zinc-700'
                      }`}
                    >
                      <div className="text-xs font-black">{m.label}</div>
                      <div className="text-[10px] opacity-75 mt-0.5">{m.desc}</div>
                    </button>
                  ))}
                </div>

                {form.payout_mode === 'PERCENTUAL' && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-center">
                    <div>
                      <label className="block text-xs font-bold text-zinc-300 mb-1">Percentual de Repasse (%)</label>
                      <input
                        type="number"
                        step="0.5"
                        min="0"
                        max="100"
                        value={form.payout_percent}
                        onChange={e => setForm({ ...form, payout_percent: e.target.value })}
                        className="w-full px-3 py-2.5 bg-zinc-950 border border-zinc-700 rounded-xl text-sm font-black text-white focus:border-red-500 outline-none"
                      />
                    </div>
                    <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer pt-5">
                      <input
                        type="checkbox"
                        checked={form.discount_affects_payout}
                        onChange={e => setForm({ ...form, discount_affects_payout: e.target.checked })}
                        className="accent-red-600 w-4 h-4"
                      />
                      Recalcular repasse percentual sobre o valor líquido após desconto na OS
                    </label>
                  </div>
                )}

                {form.payout_mode === 'FIXO' && (
                  <div className="max-w-xs">
                    <label className="block text-xs font-bold text-zinc-300 mb-1">Valor Fixo por Serviço (R$)</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={form.payout_fixed}
                      onChange={e => setForm({ ...form, payout_fixed: e.target.value })}
                      className="w-full px-3 py-2.5 bg-zinc-950 border border-zinc-700 rounded-xl text-sm font-black text-white focus:border-red-500 outline-none"
                    />
                  </div>
                )}

                {form.payout_mode === 'PERSONALIZADO' && (
                  <div className="space-y-2">
                    <p className="text-xs text-zinc-400">Defina a regra individual para cada mecânico cadastrado:</p>
                    <div className="divide-y divide-zinc-800 border border-zinc-800 rounded-xl overflow-hidden bg-zinc-950">
                      {mechanics.length === 0 ? (
                        <p className="p-3 text-xs text-zinc-500">Nenhum mecânico cadastrado.</p>
                      ) : (
                        mechanics.map(mech => {
                          const rule = mechanicRules.find(r => r.mechanic_id === mech.id) || {
                            mechanic_id: mech.id,
                            payout_mode: 'PERCENTUAL' as const,
                            payout_percent: 50,
                            payout_fixed: 0
                          };
                          return (
                            <div key={mech.id} className="p-2.5 flex flex-wrap items-center gap-3">
                              <span className="text-xs font-bold text-white min-w-[140px]">{mech.name}</span>
                              <select
                                value={rule.payout_mode}
                                onChange={e =>
                                  handleUpsertMechanicRule(mech.id, {
                                    payout_mode: e.target.value as any
                                  })
                                }
                                className="px-2.5 py-1.5 bg-zinc-900 border border-zinc-700 rounded-lg text-xs text-white"
                              >
                                <option value="PERCENTUAL">% Mão de obra</option>
                                <option value="FIXO">Fixo (R$)</option>
                                <option value="SEM_REPASSE">Sem repasse</option>
                              </select>
                              {rule.payout_mode === 'PERCENTUAL' && (
                                <input
                                  type="number"
                                  step="0.5"
                                  value={rule.payout_percent}
                                  onChange={e =>
                                    handleUpsertMechanicRule(mech.id, { payout_percent: Number(e.target.value) })
                                  }
                                  className="w-24 px-2.5 py-1.5 bg-zinc-900 border border-zinc-700 rounded-lg text-xs text-white"
                                  placeholder="%"
                                />
                              )}
                              {rule.payout_mode === 'FIXO' && (
                                <input
                                  type="number"
                                  step="0.01"
                                  value={rule.payout_fixed}
                                  onChange={e =>
                                    handleUpsertMechanicRule(mech.id, { payout_fixed: Number(e.target.value) })
                                  }
                                  className="w-28 px-2.5 py-1.5 bg-zinc-900 border border-zinc-700 rounded-lg text-xs text-white"
                                  placeholder="R$"
                                />
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Simulação Financeira Automática */}
              <div className="p-4 rounded-xl bg-zinc-950 border border-zinc-800 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-black uppercase tracking-wider text-zinc-300">
                    Resumo Econômico do Serviço (Cálculo Automático)
                  </span>
                  <span className="text-[10px] text-zinc-500">
                    Receita após repasse ≠ lucro líquido (ainda existem despesas operacionais fixas)
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2.5">
                  <div className="p-2.5 rounded-xl bg-zinc-900 border border-zinc-800">
                    <span className="text-[10px] text-zinc-400 block">Valor Final</span>
                    <strong className="text-sm font-black text-white">{formatBRL(economics.final_price)}</strong>
                  </div>
                  <div className="p-2.5 rounded-xl bg-zinc-900 border border-zinc-800">
                    <span className="text-[10px] text-zinc-400 block">Repasse Mecânico</span>
                    <strong className="text-sm font-black text-amber-400">{formatBRL(economics.mechanic_payout)}</strong>
                  </div>
                  <div className="p-2.5 rounded-xl bg-zinc-900 border border-zinc-800">
                    <span className="text-[10px] text-zinc-400 block">Receita Empresa</span>
                    <strong className="text-sm font-black text-sky-400">{formatBRL(economics.company_revenue_after_payout)}</strong>
                  </div>
                  <div className="p-2.5 rounded-xl bg-zinc-900 border border-zinc-800">
                    <span className="text-[10px] text-zinc-400 block">Custos Diretos</span>
                    <strong className="text-sm font-black text-rose-400">{formatBRL(economics.direct_costs)}</strong>
                  </div>
                  <div className="p-2.5 rounded-xl bg-zinc-900 border border-zinc-800">
                    <span className="text-[10px] text-zinc-400 block">Margem Contrib. (R$)</span>
                    <strong className={`text-sm font-black ${economics.contribution_margin_brl >= 0 ? 'text-emerald-400' : 'text-red-500'}`}>
                      {formatBRL(economics.contribution_margin_brl)}
                    </strong>
                  </div>
                  <div className="p-2.5 rounded-xl bg-zinc-900 border border-zinc-800">
                    <span className="text-[10px] text-zinc-400 block">Margem Contrib. (%)</span>
                    <strong className={`text-sm font-black ${economics.contribution_margin_pct >= 35 ? 'text-emerald-400' : 'text-amber-400'}`}>
                      {economics.contribution_margin_pct.toFixed(1)}%
                    </strong>
                  </div>
                </div>
              </div>

              {serviceToEdit && (
                <div>
                  <label className="block text-xs font-bold text-zinc-400 mb-1">
                    Motivo da alteração de preço/repasse (opcional — salvo no histórico)
                  </label>
                  <input
                    type="text"
                    placeholder="Ex: Reajuste anual de mão de obra"
                    value={changeReason}
                    onChange={e => setChangeReason(e.target.value)}
                    className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-xs text-white focus:border-red-500 outline-none"
                  />
                </div>
              )}
            </div>
          )}

          {/* ABA 3: VARIAÇÕES */}
          {activeTab === 'variacoes' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-black text-white">Variações por Modelo / Aplicação</h3>
                  <p className="text-xs text-zinc-400">
                    Ex: Limpeza de carburador → Biz 100/125, Titan 125/150, Fan 125, Twister 250, Tornado 250, YBR 125
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleAddVariant}
                  className="flex items-center gap-1.5 px-3.5 py-2 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-bold transition cursor-pointer"
                >
                  <Plus size={14} /> Adicionar Variação
                </button>
              </div>

              {variants.length === 0 ? (
                <div className="p-8 text-center rounded-xl border border-dashed border-zinc-700 text-zinc-500 text-xs">
                  Nenhuma variação cadastrada. Clique em <strong>+ Adicionar Variação</strong> para configurar preços e repasses por modelo de moto.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {variants.map((v, idx) => (
                    <div key={idx} className="p-3.5 rounded-xl bg-zinc-900 border border-zinc-800 grid grid-cols-2 md:grid-cols-12 gap-2.5 items-end">
                      <div className="md:col-span-2">
                        <label className="block text-[10px] font-bold text-zinc-400 mb-1">Marca</label>
                        <input
                          type="text"
                          placeholder="Honda"
                          value={v.brand || ''}
                          onChange={e =>
                            setVariants(prev => prev.map((it, i) => (i === idx ? { ...it, brand: e.target.value } : it)))
                          }
                          className="w-full px-2.5 py-1.5 bg-zinc-950 border border-zinc-700 rounded-lg text-xs text-white"
                        />
                      </div>
                      <div className="md:col-span-3">
                        <label className="block text-[10px] font-bold text-zinc-300 mb-1">Modelo / Aplicação *</label>
                        <input
                          type="text"
                          placeholder="Ex: Biz 100/125"
                          value={v.model}
                          onChange={e =>
                            setVariants(prev => prev.map((it, i) => (i === idx ? { ...it, model: e.target.value } : it)))
                          }
                          className="w-full px-2.5 py-1.5 bg-zinc-950 border border-zinc-700 rounded-lg text-xs font-bold text-white"
                        />
                      </div>
                      <div className="md:col-span-2">
                        <label className="block text-[10px] font-bold text-zinc-300 mb-1">Preço (R$)</label>
                        <input
                          type="number"
                          step="0.01"
                          value={v.sale_price}
                          onChange={e =>
                            setVariants(prev => prev.map((it, i) => (i === idx ? { ...it, sale_price: Number(e.target.value) } : it)))
                          }
                          className="w-full px-2.5 py-1.5 bg-zinc-950 border border-zinc-700 rounded-lg text-xs font-bold text-white"
                        />
                      </div>
                      <div className="md:col-span-2">
                        <label className="block text-[10px] font-bold text-zinc-400 mb-1">Repasse</label>
                        <select
                          value={v.payout_mode}
                          onChange={e =>
                            setVariants(prev => prev.map((it, i) => (i === idx ? { ...it, payout_mode: e.target.value as PayoutMode } : it)))
                          }
                          className="w-full px-2 py-1.5 bg-zinc-950 border border-zinc-700 rounded-lg text-xs text-white"
                        >
                          <option value="PERCENTUAL">%</option>
                          <option value="FIXO">Fixo R$</option>
                          <option value="SEM_REPASSE">Sem</option>
                        </select>
                      </div>
                      <div className="md:col-span-1">
                        <label className="block text-[10px] font-bold text-zinc-400 mb-1">
                          {v.payout_mode === 'FIXO' ? 'R$' : '%'}
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          disabled={v.payout_mode === 'SEM_REPASSE'}
                          value={v.payout_mode === 'FIXO' ? v.payout_fixed : v.payout_percent}
                          onChange={e =>
                            setVariants(prev =>
                              prev.map((it, i) =>
                                i === idx
                                  ? v.payout_mode === 'FIXO'
                                    ? { ...it, payout_fixed: Number(e.target.value) }
                                    : { ...it, payout_percent: Number(e.target.value) }
                                  : it
                              )
                            )
                          }
                          className="w-full px-2 py-1.5 bg-zinc-950 border border-zinc-700 rounded-lg text-xs text-white disabled:opacity-40"
                        />
                      </div>
                      <div className="md:col-span-1">
                        <label className="block text-[10px] font-bold text-zinc-400 mb-1">Min</label>
                        <input
                          type="number"
                          value={v.estimated_minutes}
                          onChange={e =>
                            setVariants(prev => prev.map((it, i) => (i === idx ? { ...it, estimated_minutes: Number(e.target.value) } : it)))
                          }
                          className="w-full px-2 py-1.5 bg-zinc-950 border border-zinc-700 rounded-lg text-xs text-white"
                        />
                      </div>
                      <div className="md:col-span-1 flex justify-end">
                        <button
                          type="button"
                          onClick={() => setVariants(prev => prev.filter((_, i) => i !== idx))}
                          className="p-2 text-zinc-400 hover:text-red-500 hover:bg-red-500/10 rounded-lg cursor-pointer"
                          title="Remover variação"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ABA 4: HISTÓRICO DE PREÇOS */}
          {activeTab === 'historico' && (
            <div className="space-y-3">
              {historyRows.length === 0 ? (
                <p className="text-xs text-zinc-500 text-center py-8">Nenhuma alteração registrada ainda.</p>
              ) : (
                <div className="overflow-x-auto border border-zinc-800 rounded-xl">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-zinc-900 text-zinc-400 uppercase text-[10px]">
                      <tr>
                        <th className="p-3">Data</th>
                        <th className="p-3">Preço Anterior</th>
                        <th className="p-3">Novo Preço</th>
                        <th className="p-3">Repasse Anterior</th>
                        <th className="p-3">Novo Repasse</th>
                        <th className="p-3">Responsável</th>
                        <th className="p-3">Motivo</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800">
                      {historyRows.map(h => (
                        <tr key={h.id} className="hover:bg-zinc-900/50">
                          <td className="p-3 text-zinc-400 whitespace-nowrap">{new Date(h.created_at).toLocaleString('pt-BR')}</td>
                          <td className="p-3 text-zinc-400">{formatBRL(h.previous_price)}</td>
                          <td className="p-3 font-bold text-white">{formatBRL(h.new_price)}</td>
                          <td className="p-3 text-zinc-400">{h.previous_payout_summary}</td>
                          <td className="p-3 font-semibold text-amber-400">{h.new_payout_summary}</td>
                          <td className="p-3 text-zinc-300">{h.changed_by}</td>
                          <td className="p-3 text-zinc-400">{h.reason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </form>

        {/* Footer */}
        <footer className="flex items-center justify-between px-6 py-4 bg-zinc-950 border-t border-zinc-800">
          <div className="text-xs text-zinc-400 flex items-center gap-2">
            {economics.contribution_margin_brl < 0 ? (
              <span className="text-red-400 flex items-center gap-1 font-bold">
                <AlertCircle size={14} /> Atenção: margem de contribuição negativa!
              </span>
            ) : (
              <span className="text-emerald-400 flex items-center gap-1 font-semibold">
                <CheckCircle size={14} /> Margem estimada: {formatBRL(economics.contribution_margin_brl)} ({economics.contribution_margin_pct.toFixed(1)}%)
              </span>
            )}
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-bold transition cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={handleSubmit}
              disabled={isSaving}
              className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-black uppercase tracking-wider shadow-lg shadow-red-950/50 transition cursor-pointer disabled:opacity-50"
            >
              <Save size={14} />
              {isSaving ? 'Salvando...' : serviceToEdit ? 'Salvar Alterações' : 'Cadastrar Serviço'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
};
