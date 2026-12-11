import React, { useState, useMemo, useEffect } from 'react';
import {
  X,
  MapPin,
  Search,
  Plus,
  Trash2,
  Check,
  Package,
  Sparkles,
  CheckCircle2,
  Layers
} from 'lucide-react';
import { Product } from './types';

interface BulkLocationModalProps {
  isOpen: boolean;
  onClose: () => void;
  products: Product[];
  initialSelectedIds: number[];
  availableLocations: string[];
  onSuccess: () => void;
}

function normalizeSearch(text: string | null | undefined): string {
  if (!text) return '';
  return text
    .toString()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

export const BulkLocationModal: React.FC<BulkLocationModalProps> = ({
  isOpen,
  onClose,
  products,
  initialSelectedIds,
  availableLocations,
  onSuccess
}) => {
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [filterNoLocationOnly, setFilterNoLocationOnly] = useState(false);
  const [locationMode, setLocationMode] = useState<'new' | 'existing'>('new');
  const [selectedLocation, setSelectedLocation] = useState('');
  const [customLocation, setCustomLocation] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const sortedLocations = useMemo(() => {
    const map = new Map<string, string>();
    for (const loc of availableLocations) {
      const trimmed = loc.trim();
      if (trimmed) map.set(trimmed.toLowerCase(), trimmed);
    }
    return Array.from(map.values()).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [availableLocations]);

  useEffect(() => {
    if (isOpen) {
      setSelectedIds(initialSelectedIds || []);
      setSearchTerm('');
      setFilterNoLocationOnly(false);
      setFeedback(null);
      setCustomLocation('');
      if (sortedLocations.length > 0 && !selectedLocation) {
        setSelectedLocation(sortedLocations[0]);
      }
      setLocationMode('new');
    }
  }, [isOpen, initialSelectedIds, sortedLocations]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const selectedProductsList = useMemo(() => {
    return products.filter(p => selectedSet.has(p.id));
  }, [products, selectedSet]);

  const searchResults = useMemo(() => {
    const tokens = normalizeSearch(searchTerm).split(/\s+/).filter(Boolean);
    const list: Product[] = [];

    for (let i = 0; i < products.length; i++) {
      const p = products[i];
      if (filterNoLocationOnly && p.location && p.location.trim()) continue;

      if (tokens.length > 0) {
        const blob = normalizeSearch(`${p.description} ${p.sku} ${p.barcode} ${p.brand} ${p.category} ${p.location} ${p.application}`);
        let allMatch = true;
        for (let t = 0; t < tokens.length; t++) {
          if (!blob.includes(tokens[t])) {
            allMatch = false;
            break;
          }
        }
        if (!allMatch) continue;
      }

      list.push(p);
      if (list.length >= 80) break;
    }

    return list;
  }, [products, searchTerm, filterNoLocationOnly]);

  if (!isOpen) return null;

  const toggleProduct = (id: number) => {
    setSelectedIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };

  const addAllFilteredResults = () => {
    const idsToAdd = searchResults.map(p => p.id);
    setSelectedIds(prev => Array.from(new Set([...prev, ...idsToAdd])));
  };

  const removeProduct = (id: number) => {
    setSelectedIds(prev => prev.filter(x => x !== id));
  };

  const clearList = () => {
    setSelectedIds([]);
  };

  const targetLocationValue = locationMode === 'new' ? customLocation.trim() : selectedLocation.trim();

  const handleSave = async () => {
    if (selectedIds.length === 0) {
      setFeedback({ type: 'error', message: 'Adicione pelo menos 1 produto na lista antes de salvar.' });
      return;
    }

    if (!targetLocationValue) {
      setFeedback({ type: 'error', message: 'Digite ou escolha a localização que deseja aplicar aos produtos.' });
      return;
    }

    try {
      setIsSaving(true);
      setFeedback(null);

      const token = typeof localStorage !== 'undefined' ? localStorage.getItem('token') : null;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token && token !== 'undefined' && token !== 'null') {
        headers['Authorization'] = `Bearer ${token}`;
      }

      const res = await fetch('/api/products/mass-location-update', {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({
          productIds: selectedIds,
          location: targetLocationValue
        })
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Erro ao atualizar localização em massa.');
      }

      setFeedback({
        type: 'success',
        message: `Localização "${targetLocationValue}" aplicada com sucesso em ${selectedIds.length} produto${selectedIds.length > 1 ? 's' : ''}!`
      });

      onSuccess();
      setTimeout(() => {
        onClose();
      }, 900);
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err.message || 'Não foi possível salvar a localização.'
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
      <div className="relative w-full max-w-5xl max-h-[92vh] bg-white dark:bg-slate-900 rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 flex flex-col overflow-hidden">
        {/* Cabeçalho */}
        <div className="flex items-center justify-between px-6 py-4 bg-gradient-to-r from-sky-600 to-cyan-600 text-white shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-white/15 flex items-center justify-center">
              <MapPin size={22} />
            </div>
            <div>
              <h3 className="text-base sm:text-lg font-black uppercase tracking-wide">
                Localização em Massa
              </h3>
              <p className="text-xs text-sky-100 font-medium">
                Defina a prateleira, corredor ou gaveta para vários produtos de uma só vez
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
            title="Fechar"
          >
            <X size={20} />
          </button>
        </div>

        {/* Corpo em 2 colunas */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* COLUNA ESQUERDA: BUSCAR E ADICIONAR PRODUTOS */}
          <div className="lg:col-span-7 flex flex-col bg-slate-50 dark:bg-slate-800/50 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h4 className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                <Search size={15} className="text-sky-600 dark:text-sky-400" />
                1. Buscar e Adicionar Produtos
              </h4>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setFilterNoLocationOnly(!filterNoLocationOnly)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all cursor-pointer ${
                    filterNoLocationOnly
                      ? 'bg-amber-500 border-amber-500 text-white'
                      : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100'
                  }`}
                >
                  Somente Sem Localização
                </button>

                {searchResults.length > 0 && (
                  <button
                    type="button"
                    onClick={addAllFilteredResults}
                    className="px-2.5 py-1 rounded-lg text-[11px] font-black bg-sky-100 hover:bg-sky-200 text-sky-700 dark:bg-sky-950 dark:text-sky-300 transition-all cursor-pointer flex items-center gap-1"
                    title="Adicionar todos os resultados exibidos abaixo"
                  >
                    <Plus size={13} />
                    Adicionar Todos ({searchResults.length})
                  </button>
                )}
              </div>
            </div>

            {/* Barra de pesquisa */}
            <div className="relative mb-3">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
              <input
                type="text"
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                placeholder="Digite nome da peça, moto, SKU, EAN ou localização atual..."
                className="w-full h-10 pl-10 pr-9 text-xs sm:text-sm font-medium bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-sky-500 text-slate-900 dark:text-slate-100"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => setSearchTerm('')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  <X size={15} />
                </button>
              )}
            </div>

            {/* Lista de resultados */}
            <div className="flex-1 min-h-[260px] max-h-[380px] overflow-y-auto space-y-1.5 pr-1">
              {searchResults.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-12 text-center text-slate-400">
                  <Package size={32} className="mb-2 opacity-50" />
                  <p className="text-xs font-bold">Nenhum produto encontrado</p>
                  <p className="text-[11px] mt-0.5">Tente outro termo de busca ou desative o filtro</p>
                </div>
              ) : (
                searchResults.map(product => {
                  const isAdded = selectedSet.has(product.id);
                  return (
                    <button
                      key={product.id}
                      type="button"
                      onClick={() => toggleProduct(product.id)}
                      className={`w-full text-left flex items-center justify-between gap-3 p-2.5 rounded-xl border transition-all cursor-pointer ${
                        isAdded
                          ? 'bg-sky-50 dark:bg-sky-950/50 border-sky-300 dark:border-sky-700'
                          : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-sky-300 dark:hover:border-sky-700'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">
                          {product.description}
                        </p>
                        <div className="flex flex-wrap items-center gap-2 mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                          {product.sku && <span className="font-mono">SKU: {product.sku}</span>}
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-semibold">
                            <MapPin size={10} />
                            {product.location?.trim() || 'Sem localização'}
                          </span>
                        </div>
                      </div>

                      <div
                        className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 transition-all ${
                          isAdded
                            ? 'bg-sky-600 text-white'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                        }`}
                      >
                        {isAdded ? <Check size={15} /> : <Plus size={15} />}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* COLUNA DIREITA: DESTINO + LISTA SELECIONADA */}
          <div className="lg:col-span-5 flex flex-col gap-4">
            {/* Definir Localização */}
            <div className="bg-sky-50/70 dark:bg-sky-950/30 rounded-2xl border border-sky-200 dark:border-sky-900 p-4">
              <h4 className="text-xs font-black uppercase tracking-wider text-sky-800 dark:text-sky-300 flex items-center gap-1.5 mb-3">
                <MapPin size={15} />
                2. Definir Nova Localização
              </h4>

              <div className="grid grid-cols-2 gap-1.5 p-1 bg-white dark:bg-slate-900 rounded-xl border border-sky-200 dark:border-sky-800 mb-3">
                <button
                  type="button"
                  onClick={() => setLocationMode('new')}
                  className={`py-1.5 px-2 rounded-lg text-xs font-black uppercase transition-all cursor-pointer ${
                    locationMode === 'new'
                      ? 'bg-sky-600 text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  Digitar Nova
                </button>
                <button
                  type="button"
                  onClick={() => setLocationMode('existing')}
                  disabled={sortedLocations.length === 0}
                  className={`py-1.5 px-2 rounded-lg text-xs font-black uppercase transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    locationMode === 'existing'
                      ? 'bg-sky-600 text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  Existente ({sortedLocations.length})
                </button>
              </div>

              {locationMode === 'new' ? (
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 uppercase mb-1">
                    Prateleira / Corredor / Gaveta
                  </label>
                  <input
                    type="text"
                    value={customLocation}
                    onChange={e => setCustomLocation(e.target.value)}
                    placeholder="Ex: PRATELEIRA A2, GAVETA 05, CORREDOR B..."
                    autoFocus
                    className="w-full h-11 px-3.5 text-sm font-bold bg-white dark:bg-slate-900 border border-sky-300 dark:border-sky-700 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-sky-500 text-slate-900 dark:text-slate-100"
                  />
                </div>
              ) : (
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 uppercase mb-1">
                    Selecione uma localização já cadastrada
                  </label>
                  <select
                    value={selectedLocation}
                    onChange={e => setSelectedLocation(e.target.value)}
                    className="w-full h-11 px-3 text-sm font-bold bg-white dark:bg-slate-900 border border-sky-300 dark:border-sky-700 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-sky-500 text-slate-900 dark:text-slate-100"
                  >
                    {sortedLocations.map(loc => (
                      <option key={loc} value={loc}>
                        {loc}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {/* Produtos Selecionados */}
            <div className="flex-1 flex flex-col bg-slate-50 dark:bg-slate-800/50 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
              <div className="flex items-center justify-between mb-2.5">
                <h4 className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                  <Layers size={15} className="text-sky-600 dark:text-sky-400" />
                  Produtos Selecionados ({selectedProductsList.length})
                </h4>
                {selectedProductsList.length > 0 && (
                  <button
                    type="button"
                    onClick={clearList}
                    className="text-[11px] font-bold text-rose-600 hover:text-rose-700 uppercase cursor-pointer"
                  >
                    Limpar lista
                  </button>
                )}
              </div>

              <div className="flex-1 min-h-[140px] max-h-[220px] overflow-y-auto space-y-1.5 pr-1">
                {selectedProductsList.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-8 text-center text-slate-400">
                    <Sparkles size={24} className="mb-1.5 opacity-50" />
                    <p className="text-xs font-bold">Nenhum produto selecionado</p>
                    <p className="text-[11px] mt-0.5">Clique nos produtos ao lado para adicionar</p>
                  </div>
                ) : (
                  selectedProductsList.map(p => (
                    <div
                      key={p.id}
                      className="flex items-center justify-between gap-2 px-3 py-2 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">
                          {p.description}
                        </p>
                        <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                          Atual: {p.location?.trim() || 'Sem localização'}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeProduct(p.id)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer"
                        title="Remover da lista"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Rodapé */}
        <div className="px-6 py-4 bg-slate-50 dark:bg-slate-900/90 border-t border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row items-center justify-between gap-3 shrink-0">
          <div className="flex-1 min-w-0">
            {feedback ? (
              <div
                className={`flex items-center gap-2 text-xs font-bold px-3 py-2 rounded-xl ${
                  feedback.type === 'success'
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                    : 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300'
                }`}
              >
                {feedback.type === 'success' && <CheckCircle2 size={16} className="shrink-0" />}
                <span>{feedback.message}</span>
              </div>
            ) : (
              <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">
                {selectedIds.length > 0 && targetLocationValue
                  ? `Aplicar "${targetLocationValue}" em ${selectedIds.length} produto${selectedIds.length > 1 ? 's' : ''}.`
                  : 'Selecione os produtos e informe a localização desejada.'}
              </p>
            )}
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={onClose}
              disabled={isSaving}
              className="px-4 py-2.5 rounded-xl text-xs font-black uppercase text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={isSaving || selectedIds.length === 0 || !targetLocationValue}
              className="px-5 py-2.5 rounded-xl text-xs font-black uppercase bg-sky-600 hover:bg-sky-700 disabled:opacity-50 disabled:cursor-not-allowed text-white shadow-sm flex items-center gap-2 transition-all cursor-pointer"
            >
              <MapPin size={15} />
              {isSaving ? 'Salvando...' : `Aplicar Localização (${selectedIds.length})`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
