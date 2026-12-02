// src/components/services/ServiceToolsModals.tsx
import React, { useState, useEffect } from 'react';
import {
  X, Sliders, Check, AlertTriangle, RefreshCw, Plus, Upload, Download,
  FolderCog, Link2, ArrowRight, CheckCircle
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { ServiceCategory, ServiceRecord } from './types';

// ============================================================================
// 1. REAJUSTE DE PREÇOS EM LOTE
// ============================================================================
export const BatchAdjustModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  selectedIds: number[];
  categories: ServiceCategory[];
  formatBRL: (v: number) => string;
  onApplied: () => void;
}> = ({ isOpen, onClose, selectedIds, categories, formatBRL, onApplied }) => {
  const [scope, setScope] = useState<'selected' | 'all' | 'category' | 'brand'>(
    selectedIds.length > 0 ? 'selected' : 'all'
  );
  const [category, setCategory] = useState(categories[0]?.name || '');
  const [brand, setBrand] = useState('');
  const [priceAction, setPriceAction] = useState<'none' | 'increase_pct' | 'decrease_pct' | 'increase_fixed' | 'decrease_fixed'>('increase_pct');
  const [priceValue, setPriceValue] = useState('10');
  const [rounding, setRounding] = useState<'none' | 'nearest_1' | 'nearest_5' | 'nearest_10' | 'end_90'>('none');
  const [payoutPercentNew, setPayoutPercentNew] = useState('');
  const [authorizeFixed, setAuthorizeFixed] = useState(false);
  const [payoutFixedAction, setPayoutFixedAction] = useState<'none' | 'increase_pct' | 'increase_fixed' | 'set_fixed'>('none');
  const [payoutFixedValue, setPayoutFixedValue] = useState('0');
  const [reason, setReason] = useState('Reajuste coletivo de tabela');
  const [preview, setPreview] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setScope(selectedIds.length > 0 ? 'selected' : 'all');
      setPreview([]);
    }
  }, [isOpen, selectedIds]);

  const buildPayload = () => ({
    scope,
    service_ids: selectedIds,
    category,
    brand,
    price_action: priceAction,
    price_value: parseFloat(priceValue.replace(',', '.')) || 0,
    rounding,
    payout_percent_new: payoutPercentNew !== '' ? parseFloat(payoutPercentNew.replace(',', '.')) : null,
    authorize_fixed_payout_change: authorizeFixed,
    payout_fixed_action: authorizeFixed ? payoutFixedAction : 'none',
    payout_fixed_value: parseFloat(payoutFixedValue.replace(',', '.')) || 0,
    reason
  });

  const handlePreview = async () => {
    setLoading(true);
    try {
      const token = localStorage.getItem('token');
      const res = await fetch('/api/services-center/batch-adjust/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(buildPayload())
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro ao gerar prévia');
      setPreview(Array.isArray(data) ? data : []);
    } catch (err: any) {
      alert(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleApply = async () => {
    if (preview.length === 0) {
      alert('Gere a prévia primeiro para conferir os novos valores.');
      return;
    }
    setApplying(true);
    try {
      const token = localStorage.getItem('token');
      const res = await fetch('/api/services-center/batch-adjust/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(buildPayload())
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro ao aplicar reajuste');
      alert(`Reajuste aplicado com sucesso em ${data.updatedCount} serviço(s)!`);
      onApplied();
      onClose();
    } catch (err: any) {
      alert(err.message);
    } finally {
      setApplying(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[270] flex items-center justify-center bg-black/80 backdrop-blur-sm p-3">
      <div className="w-full max-w-4xl max-h-[92dvh] flex flex-col bg-[#0b101b] border border-zinc-800 rounded-2xl shadow-2xl overflow-hidden text-zinc-100">
        <header className="flex items-center justify-between px-5 py-4 bg-zinc-950 border-b border-zinc-800">
          <div className="flex items-center gap-2.5">
            <Sliders size={18} className="text-red-500" />
            <div>
              <h3 className="text-sm font-black uppercase text-white">Reajuste de Preços e Repasses em Lote</h3>
              <p className="text-[11px] text-zinc-400">Confira a prévia antes/depois. Todas as alterações são registradas no histórico.</p>
            </div>
          </div>
          <button onClick={onClose} className="p-1.5 text-zinc-400 hover:text-white rounded-lg cursor-pointer"><X size={18} /></button>
        </header>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] font-bold text-zinc-400 mb-1">Escopo do Reajuste</label>
              <select value={scope} onChange={e => setScope(e.target.value as any)} className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-xs text-white">
                <option value="all">Todos os serviços</option>
                {selectedIds.length > 0 && <option value="selected">Selecionados ({selectedIds.length})</option>}
                <option value="category">Por categoria</option>
                <option value="brand">Por marca / aplicação</option>
              </select>
            </div>
            {scope === 'category' && (
              <div>
                <label className="block text-[11px] font-bold text-zinc-400 mb-1">Categoria</label>
                <select value={category} onChange={e => setCategory(e.target.value)} className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-xs text-white">
                  {categories.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
                </select>
              </div>
            )}
            {scope === 'brand' && (
              <div>
                <label className="block text-[11px] font-bold text-zinc-400 mb-1">Marca ou Modelo</label>
                <input type="text" placeholder="Ex: Honda, Titan, Biz" value={brand} onChange={e => setBrand(e.target.value)} className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-xs text-white" />
              </div>
            )}
            <div>
              <label className="block text-[11px] font-bold text-zinc-400 mb-1">Arredondamento</label>
              <select value={rounding} onChange={e => setRounding(e.target.value as any)} className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-xs text-white">
                <option value="none">Sem arredondamento (centavos exatos)</option>
                <option value="nearest_1">Arredondar para R$ 1,00</option>
                <option value="nearest_5">Arredondar para múltiplo de R$ 5,00</option>
                <option value="nearest_10">Arredondar para múltiplo de R$ 10,00</option>
                <option value="end_90">Terminar em ,90</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] font-bold text-zinc-400 mb-1">Ação no Preço</label>
              <select value={priceAction} onChange={e => setPriceAction(e.target.value as any)} className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-xs text-white">
                <option value="none">Não alterar preço</option>
                <option value="increase_pct">Aumentar por percentual (%)</option>
                <option value="decrease_pct">Reduzir por percentual (%)</option>
                <option value="increase_fixed">Aumentar valor fixo (R$)</option>
                <option value="decrease_fixed">Reduzir valor fixo (R$)</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-bold text-zinc-400 mb-1">Valor do Reajuste ({priceAction.includes('pct') ? '%' : 'R$'})</label>
              <input type="number" step="0.01" value={priceValue} onChange={e => setPriceValue(e.target.value)} className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-xs font-bold text-white" />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-zinc-400 mb-1">Novo % Comissão (opcional)</label>
              <input type="number" step="0.5" placeholder="Manter atual" value={payoutPercentNew} onChange={e => setPayoutPercentNew(e.target.value)} className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-xs text-white" />
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-zinc-900/70 border border-zinc-800 space-y-2.5">
            <label className="flex items-center gap-2 text-xs font-bold text-amber-400 cursor-pointer">
              <input type="checkbox" checked={authorizeFixed} onChange={e => setAuthorizeFixed(e.target.checked)} className="accent-red-600 w-4 h-4" />
              Autorizo alterar também os repasses fixos cadastrados (padrão: preservados sem alteração)
            </label>
            {authorizeFixed && (
              <div className="grid grid-cols-2 gap-3 pt-1">
                <select value={payoutFixedAction} onChange={e => setPayoutFixedAction(e.target.value as any)} className="px-3 py-2 bg-zinc-950 border border-zinc-700 rounded-lg text-xs text-white">
                  <option value="none">Não alterar</option>
                  <option value="increase_pct">Aumentar repasse fixo em %</option>
                  <option value="increase_fixed">Somar valor em R$</option>
                  <option value="set_fixed">Definir novo valor fixo R$</option>
                </select>
                <input type="number" step="0.01" value={payoutFixedValue} onChange={e => setPayoutFixedValue(e.target.value)} className="px-3 py-2 bg-zinc-950 border border-zinc-700 rounded-lg text-xs text-white" placeholder="Valor" />
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <div className="flex-1 min-w-[200px]">
              <label className="block text-[11px] font-bold text-zinc-400 mb-1">Motivo do Reajuste (Histórico)</label>
              <input type="text" value={reason} onChange={e => setReason(e.target.value)} className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-xs text-white" />
            </div>
            <button type="button" onClick={handlePreview} disabled={loading} className="px-4 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-600 text-xs font-bold text-white flex items-center gap-1.5 cursor-pointer">
              <RefreshCw size={13} className={loading ? 'animate-spin' : ''} /> Gerar Prévia
            </button>
          </div>

          {preview.length > 0 && (
            <div className="border border-zinc-800 rounded-xl overflow-hidden">
              <div className="px-3 py-2 bg-zinc-900 text-[11px] font-bold text-zinc-300">
                Prévia ({preview.length} serviço(s) afetados)
              </div>
              <div className="max-h-60 overflow-y-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-zinc-950 text-zinc-400 text-[10px] uppercase sticky top-0">
                    <tr>
                      <th className="p-2.5">Serviço</th>
                      <th className="p-2.5">Preço Atual</th>
                      <th className="p-2.5">Novo Preço</th>
                      <th className="p-2.5">Repasse Atual</th>
                      <th className="p-2.5">Novo Repasse</th>
                      <th className="p-2.5">Receita Empresa</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800">
                    {preview.map(p => (
                      <tr key={p.id}>
                        <td className="p-2.5 font-semibold text-white">{p.code} — {p.name}</td>
                        <td className="p-2.5 text-zinc-400">{formatBRL(p.previous_price)}</td>
                        <td className="p-2.5 font-black text-emerald-400">{formatBRL(p.new_price)}</td>
                        <td className="p-2.5 text-zinc-400">{formatBRL(p.previous_payout)}</td>
                        <td className="p-2.5 font-bold text-amber-400">{formatBRL(p.new_payout)}</td>
                        <td className="p-2.5 font-bold text-sky-400">{formatBRL(p.new_company_revenue)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        <footer className="flex justify-end gap-2.5 px-5 py-3.5 bg-zinc-950 border-t border-zinc-800">
          <button onClick={onClose} className="px-4 py-2 rounded-xl bg-zinc-800 text-xs font-bold text-zinc-200 cursor-pointer">Cancelar</button>
          <button onClick={handleApply} disabled={applying || preview.length === 0} className="px-5 py-2 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-40 text-xs font-black uppercase text-white flex items-center gap-1.5 cursor-pointer">
            <Check size={14} /> {applying ? 'Aplicando...' : 'Confirmar e Aplicar'}
          </button>
        </footer>
      </div>
    </div>
  );
};

// ============================================================================
// 2. CONFERÊNCIA DE MIGRAÇÃO DE REPASSES ANTIGOS
// ============================================================================
export const LegacyRepassesModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  services: ServiceRecord[];
  formatBRL: (v: number) => string;
  onUpdated: () => void;
}> = ({ isOpen, onClose, services, formatBRL, onUpdated }) => {
  const [items, setItems] = useState<any[]>([]);
  const [selectedTargets, setSelectedTargets] = useState<Record<number, string>>({});
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const token = localStorage.getItem('token');
      const res = await fetch('/api/services-center/legacy-repasses', {
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json();
      setItems(Array.isArray(data) ? data : []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) load();
  }, [isOpen]);

  const handleLink = async (fixedId: number) => {
    const targetId = selectedTargets[fixedId];
    if (!targetId) {
      alert('Selecione um serviço cadastrado para vincular.');
      return;
    }
    const token = localStorage.getItem('token');
    const res = await fetch(`/api/services-center/legacy-repasses/${fixedId}/link`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ target_service_id: Number(targetId) })
    });
    if (res.ok) {
      await load();
      onUpdated();
    } else {
      alert('Erro ao associar repasse.');
    }
  };

  const handleConvert = async (fixedId: number) => {
    const token = localStorage.getItem('token');
    const res = await fetch(`/api/services-center/legacy-repasses/${fixedId}/convert`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    });
    if (res.ok) {
      await load();
      onUpdated();
    } else {
      alert('Erro ao converter repasse em serviço.');
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[270] flex items-center justify-center bg-black/80 backdrop-blur-sm p-3">
      <div className="w-full max-w-4xl max-h-[90dvh] flex flex-col bg-[#0b101b] border border-zinc-800 rounded-2xl shadow-2xl overflow-hidden text-zinc-100">
        <header className="flex items-center justify-between px-5 py-4 bg-zinc-950 border-b border-zinc-800">
          <div className="flex items-center gap-2.5">
            <Link2 size={18} className="text-amber-400" />
            <div>
              <h3 className="text-sm font-black uppercase text-white">Conferência de Migração — Repasses Antigos</h3>
              <p className="text-[11px] text-zinc-400">Associe manualmente repasses da tabela antiga aos serviços unificados ou converta em novos serviços. Nenhum registro antigo é excluído.</p>
            </div>
          </div>
          <button onClick={onClose} className="p-1.5 text-zinc-400 hover:text-white rounded-lg cursor-pointer"><X size={18} /></button>
        </header>

        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {loading ? (
            <p className="text-xs text-zinc-400 text-center py-8">Carregando repasses...</p>
          ) : items.length === 0 ? (
            <p className="text-xs text-zinc-400 text-center py-8">Nenhum repasse antigo encontrado na tabela legada.</p>
          ) : (
            items.map(it => {
              const migrated = Boolean(it.migrated_to_service_id);
              return (
                <div key={it.id} className={`p-3.5 rounded-xl border ${migrated ? 'bg-emerald-950/20 border-emerald-800/40' : 'bg-zinc-900 border-zinc-800'} flex flex-wrap items-center justify-between gap-3`}>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-black text-white">{it.name}</span>
                      <span className={`px-2 py-0.5 rounded-full text-[9px] font-black uppercase ${migrated ? 'bg-emerald-500/20 text-emerald-400' : 'bg-amber-500/20 text-amber-400'}`}>
                        {migrated ? it.migration_status : 'Pendente Conferência'}
                      </span>
                    </div>
                    <p className="text-[11px] text-zinc-400 mt-0.5">
                      Repasse fixo legado: <strong className="text-amber-400">{formatBRL(it.payout)}</strong>
                      {it.price > 0 && <> · Preço legado: <strong>{formatBRL(it.price)}</strong></>}
                    </p>
                  </div>

                  {!migrated ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={selectedTargets[it.id] || ''}
                        onChange={e => setSelectedTargets(prev => ({ ...prev, [it.id]: e.target.value }))}
                        className="px-2.5 py-1.5 bg-zinc-950 border border-zinc-700 rounded-lg text-xs text-white max-w-[230px]"
                      >
                        <option value="">Associar a serviço existente...</option>
                        {it.suggestions?.length > 0 && (
                          <optgroup label="Sugestões aproximadas">
                            {it.suggestions.map((sg: any) => (
                              <option key={`sg-${sg.id}`} value={sg.id}>{sg.code} — {sg.name}</option>
                            ))}
                          </optgroup>
                        )}
                        <optgroup label="Todos os serviços">
                          {services.map(s => (
                            <option key={s.id} value={s.id}>{s.code} — {s.name}</option>
                          ))}
                        </optgroup>
                      </select>
                      <button type="button" onClick={() => handleLink(it.id)} className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer">
                        <ArrowRight size={12} /> Vincular
                      </button>
                      <button type="button" onClick={() => handleConvert(it.id)} className="px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 rounded-lg text-xs font-bold cursor-pointer">
                        Criar como Serviço
                      </button>
                    </div>
                  ) : (
                    <span className="text-xs text-emerald-400 font-bold flex items-center gap-1">
                      <CheckCircle size={14} /> Vinculado ao serviço #{it.migrated_to_service_id}
                    </span>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// 3. GERENCIADOR DE CATEGORIAS
// ============================================================================
export const CategoriesManagerModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  categories: ServiceCategory[];
  onUpdated: () => void;
}> = ({ isOpen, onClose, categories, onUpdated }) => {
  const [newName, setNewName] = useState('');
  const [newSubs, setNewSubs] = useState('');

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    const token = localStorage.getItem('token');
    const res = await fetch('/api/services-center/categories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        name: newName.trim(),
        subcategories: newSubs.split(',').map(s => s.trim()).filter(Boolean)
      })
    });
    if (res.ok) {
      setNewName('');
      setNewSubs('');
      onUpdated();
    }
  };

  const handleToggle = async (cat: ServiceCategory) => {
    const token = localStorage.getItem('token');
    await fetch(`/api/services-center/categories/${cat.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ active: cat.active === 1 ? 0 : 1 })
    });
    onUpdated();
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[270] flex items-center justify-center bg-black/80 backdrop-blur-sm p-3">
      <div className="w-full max-w-2xl max-h-[88dvh] flex flex-col bg-[#0b101b] border border-zinc-800 rounded-2xl shadow-2xl overflow-hidden text-zinc-100">
        <header className="flex items-center justify-between px-5 py-4 bg-zinc-950 border-b border-zinc-800">
          <div className="flex items-center gap-2">
            <FolderCog size={18} className="text-red-500" />
            <h3 className="text-sm font-black uppercase text-white">Categorias Profissionais de Serviços</h3>
          </div>
          <button onClick={onClose} className="p-1.5 text-zinc-400 hover:text-white rounded-lg cursor-pointer"><X size={18} /></button>
        </header>

        <div className="p-5 space-y-4 overflow-y-auto flex-1">
          <form onSubmit={handleCreate} className="grid grid-cols-1 sm:grid-cols-12 gap-2">
            <input type="text" placeholder="Nova categoria..." value={newName} onChange={e => setNewName(e.target.value)} className="sm:col-span-5 px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-xs text-white" />
            <input type="text" placeholder="Subcategorias separadas por vírgula..." value={newSubs} onChange={e => setNewSubs(e.target.value)} className="sm:col-span-5 px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-xs text-white" />
            <button type="submit" className="sm:col-span-2 px-3 py-2 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1 cursor-pointer">
              <Plus size={14} /> Criar
            </button>
          </form>

          <div className="divide-y divide-zinc-800 border border-zinc-800 rounded-xl overflow-hidden">
            {categories.map(cat => (
              <div key={cat.id} className="px-3.5 py-2.5 bg-zinc-900/50 flex items-center justify-between gap-2">
                <div>
                  <span className={`text-xs font-bold ${cat.active === 1 ? 'text-white' : 'text-zinc-500 line-through'}`}>{cat.name}</span>
                  {cat.subcategories?.length > 0 && (
                    <p className="text-[10px] text-zinc-400">{cat.subcategories.join(' · ')}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => handleToggle(cat)}
                  className={`px-2.5 py-1 rounded-lg text-[10px] font-bold cursor-pointer ${
                    cat.active === 1 ? 'bg-emerald-500/15 text-emerald-400 hover:bg-red-500/20 hover:text-red-400' : 'bg-zinc-800 text-zinc-400 hover:text-emerald-400'
                  }`}
                >
                  {cat.active === 1 ? 'Ativa' : 'Inativa'}
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// 4. IMPORTAÇÃO EXCEL / CSV
// ============================================================================
export const ImportServicesModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  onImported: () => void;
}> = ({ isOpen, onClose, onImported }) => {
  const [rawRows, setRawRows] = useState<any[]>([]);
  const [preview, setPreview] = useState<any[]>([]);
  const [strategy, setStrategy] = useState<'skip' | 'update'>('skip');
  const [importing, setImporting] = useState(false);

  const handleDownloadTemplate = () => {
    const template = [
      {
        'Código': 'SRV-0101',
        'Nome do serviço': 'Troca de óleo do motor',
        'Categoria': 'Lubrificação',
        'Aplicação': 'Universal / CG 160 / Biz 125',
        'Preço de venda': 25.00,
        'Tipo de repasse': 'PERCENTUAL',
        'Valor ou percentual de repasse': 50,
        'Tempo estimado': 20,
        'Status': 'Ativo'
      },
      {
        'Código': 'SRV-0102',
        'Nome do serviço': 'Limpeza de bico injetor',
        'Categoria': 'Injeção eletrônica',
        'Aplicação': 'Honda / Yamaha',
        'Preço de venda': 80.00,
        'Tipo de repasse': 'FIXO',
        'Valor ou percentual de repasse': 30,
        'Tempo estimado': 45,
        'Status': 'Ativo'
      }
    ];
    const ws = XLSX.utils.json_to_sheet(template);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Modelo_Servicos');
    XLSX.writeFile(wb, 'modelo_importacao_servicos_kombat.xlsx');
  };

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const data = await file.arrayBuffer();
    const wb = XLSX.read(data);
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(ws);
    setRawRows(rows);

    const token = localStorage.getItem('token');
    const res = await fetch('/api/services-center/import/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ rows })
    });
    const prev = await res.json();
    setPreview(Array.isArray(prev) ? prev : []);
  };

  const handleConfirm = async () => {
    setImporting(true);
    try {
      const token = localStorage.getItem('token');
      const res = await fetch('/api/services-center/import/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ rows: rawRows, duplicate_strategy: strategy })
      });
      const out = await res.json();
      if (!res.ok) throw new Error(out.error || 'Erro ao importar');
      alert(`Importação concluída: ${out.created} criado(s), ${out.updated} atualizado(s), ${out.skipped} ignorado(s).`);
      onImported();
      onClose();
    } catch (err: any) {
      alert(err.message);
    } finally {
      setImporting(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[270] flex items-center justify-center bg-black/80 backdrop-blur-sm p-3">
      <div className="w-full max-w-3xl max-h-[90dvh] flex flex-col bg-[#0b101b] border border-zinc-800 rounded-2xl shadow-2xl overflow-hidden text-zinc-100">
        <header className="flex items-center justify-between px-5 py-4 bg-zinc-950 border-b border-zinc-800">
          <div className="flex items-center gap-2">
            <Upload size={18} className="text-red-500" />
            <h3 className="text-sm font-black uppercase text-white">Importar Serviços (Excel / CSV)</h3>
          </div>
          <button onClick={onClose} className="p-1.5 text-zinc-400 hover:text-white rounded-lg cursor-pointer"><X size={18} /></button>
        </header>

        <div className="p-5 space-y-4 overflow-y-auto flex-1">
          <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-xl bg-zinc-900 border border-zinc-800">
            <button type="button" onClick={handleDownloadTemplate} className="px-3.5 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer">
              <Download size={14} className="text-red-400" /> Baixar Planilha Modelo (.xlsx)
            </button>
            <label className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer">
              <Upload size={14} /> Selecionar Excel / CSV
              <input type="file" accept=".xlsx,.xls,.csv" onChange={handleFile} className="hidden" />
            </label>
          </div>

          {preview.length > 0 && (
            <>
              <div className="flex items-center justify-between text-xs">
                <span className="text-zinc-300 font-bold">{preview.length} linha(s) analisada(s)</span>
                <select value={strategy} onChange={e => setStrategy(e.target.value as any)} className="px-3 py-1.5 bg-zinc-900 border border-zinc-700 rounded-lg text-xs text-white">
                  <option value="skip">Ignorar duplicados</option>
                  <option value="update">Atualizar serviços duplicados</option>
                </select>
              </div>
              <div className="max-h-60 overflow-y-auto border border-zinc-800 rounded-xl">
                <table className="w-full text-xs text-left">
                  <thead className="bg-zinc-950 text-zinc-400 text-[10px] uppercase sticky top-0">
                    <tr>
                      <th className="p-2">Linha</th>
                      <th className="p-2">Serviço</th>
                      <th className="p-2">Categoria</th>
                      <th className="p-2">Preço</th>
                      <th className="p-2">Status Validação</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800">
                    {preview.map(row => (
                      <tr key={row.row_index}>
                        <td className="p-2 text-zinc-500">#{row.row_index}</td>
                        <td className="p-2 font-bold text-white">{row.name || '---'}</td>
                        <td className="p-2 text-zinc-400">{row.category}</td>
                        <td className="p-2 text-zinc-200">R$ {Number(row.base_price).toFixed(2)}</td>
                        <td className="p-2">
                          {row.errors.length > 0 ? (
                            <span className="text-red-400 flex items-center gap-1"><AlertTriangle size={12} /> {row.errors.join(', ')}</span>
                          ) : row.is_duplicate ? (
                            <span className="text-amber-400 font-bold">Duplicado</span>
                          ) : (
                            <span className="text-emerald-400 font-bold">Pronto</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>

        <footer className="flex justify-end gap-2 px-5 py-3.5 bg-zinc-950 border-t border-zinc-800">
          <button onClick={onClose} className="px-4 py-2 rounded-xl bg-zinc-800 text-xs font-bold text-zinc-200 cursor-pointer">Cancelar</button>
          <button onClick={handleConfirm} disabled={importing || preview.length === 0} className="px-5 py-2 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-40 text-xs font-black uppercase text-white cursor-pointer">
            {importing ? 'Importando...' : 'Confirmar Importação'}
          </button>
        </footer>
      </div>
    </div>
  );
};
