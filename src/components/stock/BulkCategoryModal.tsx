import React, { useState, useMemo, useEffect } from 'react';
import {
  X,
  FolderEdit,
  Search,
  Plus,
  Trash2,
  Check,
  Tag,
  Package,
  Sparkles,
  CheckCircle2,
  Layers
} from 'lucide-react';
import { Product } from './types';

interface BulkCategoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  products: Product[];
  initialSelectedIds: number[];
  availableCategories: string[];
  onSuccess: () => void;
}

const SUGGESTED_CATEGORIES = [
  'Motor',
  'Peças Elétricas',
  'Carenagens e Plásticos',
  'Kit Relação e Transmissão',
  'Freios',
  'Suspensão',
  'Pneus e Câmaras',
  'Rodas e Cubos',
  'Cabos e Comandos',
  'Rolamentos e Retentores',
  'Lubrificantes e Filtros',
  'Alimentação e Carburadores',
  'Revisão e Manutenção',
  'Capacetes',
  'Acessórios',
  'Ferramentas',
  'Escapamentos'
];

function normalizeSearch(text: string | null | undefined): string {
  if (!text) return '';
  return text
    .toString()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

export const BulkCategoryModal: React.FC<BulkCategoryModalProps> = ({
  isOpen,
  onClose,
  products,
  initialSelectedIds,
  availableCategories,
  onSuccess
}) => {
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [filterNoCategoryOnly, setFilterNoCategoryOnly] = useState(false);
  const [categoryMode, setCategoryMode] = useState<'existing' | 'new'>('existing');
  const [selectedCategory, setSelectedCategory] = useState('');
  const [customCategory, setCustomCategory] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Sincroniza os produtos selecionados na tabela quando o modal abre
  useEffect(() => {
    if (isOpen) {
      setSelectedIds(initialSelectedIds || []);
      setSearchTerm('');
      setFilterNoCategoryOnly(false);
      setFeedback(null);
      setCustomCategory('');
    }
  }, [isOpen, initialSelectedIds]);

  // Une categorias já cadastradas com sugestões padrão sem duplicatas (case-insensitive)
  const allCategoryOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of availableCategories) {
      const trimmed = c.trim();
      if (trimmed) map.set(trimmed.toLowerCase(), trimmed);
    }
    for (const s of SUGGESTED_CATEGORIES) {
      if (!map.has(s.toLowerCase())) {
        map.set(s.toLowerCase(), s);
      }
    }
    return Array.from(map.values()).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [availableCategories]);

  useEffect(() => {
    if (isOpen && !selectedCategory && allCategoryOptions.length > 0) {
      setSelectedCategory(allCategoryOptions[0]);
    }
  }, [isOpen, allCategoryOptions, selectedCategory]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const selectedProductsList = useMemo(() => {
    return products.filter(p => selectedSet.has(p.id));
  }, [products, selectedSet]);

  // Busca rápida de produtos para adicionar à fila de edição
  const searchResults = useMemo(() => {
    const tokens = normalizeSearch(searchTerm).split(/\s+/).filter(Boolean);
    const list: Product[] = [];

    for (let i = 0; i < products.length; i++) {
      const p = products[i];
      if (filterNoCategoryOnly && p.category && p.category.trim()) continue;

      if (tokens.length > 0) {
        const blob = normalizeSearch(`${p.description} ${p.sku} ${p.barcode} ${p.brand} ${p.category} ${p.application}`);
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
  }, [products, searchTerm, filterNoCategoryOnly]);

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

  const targetCategoryValue = categoryMode === 'new' ? customCategory.trim() : selectedCategory.trim();

  const handleSave = async () => {
    if (selectedIds.length === 0) {
      setFeedback({ type: 'error', message: 'Adicione pelo menos 1 produto na lista antes de salvar.' });
      return;
    }

    if (!targetCategoryValue) {
      setFeedback({ type: 'error', message: 'Escolha ou digite a categoria que deseja aplicar aos produtos.' });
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

      const res = await fetch('/api/products/mass-category-update', {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({
          productIds: selectedIds,
          category: targetCategoryValue
        })
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Erro ao atualizar categorias em massa.');
      }

      setFeedback({
        type: 'success',
        message: `Categoria "${targetCategoryValue}" aplicada com sucesso em ${selectedIds.length} produto${selectedIds.length > 1 ? 's' : ''}!`
      });

      onSuccess();
      setTimeout(() => {
        onClose();
      }, 900);
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err.message || 'Não foi possível salvar as categorias.'
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
      <div className="relative w-full max-w-5xl max-h-[92vh] bg-white dark:bg-slate-900 rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 flex flex-col overflow-hidden">
        {/* Cabeçalho */}
        <div className="flex items-center justify-between px-6 py-4 bg-gradient-to-r from-indigo-600 to-violet-600 text-white shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-white/15 flex items-center justify-center">
              <FolderEdit size={22} />
            </div>
            <div>
              <h3 className="text-base sm:text-lg font-black uppercase tracking-wide">
                Organizar e Editar Categorias em Massa
              </h3>
              <p className="text-xs text-indigo-100 font-medium">
                Adicione os produtos desejados, escolha a categoria e atualize todos de uma só vez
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

        {/* Corpo em 2 colunas: Esquerda (Buscar e Adicionar Produtos) | Direita (Lista Selecionada + Escolher Categoria) */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* COLUNA ESQUERDA: BUSCAR E ADICIONAR PRODUTOS */}
          <div className="lg:col-span-7 flex flex-col bg-slate-50 dark:bg-slate-800/50 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h4 className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                <Search size={15} className="text-indigo-600 dark:text-indigo-400" />
                1. Buscar e Adicionar Produtos
              </h4>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setFilterNoCategoryOnly(!filterNoCategoryOnly)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all cursor-pointer ${
                    filterNoCategoryOnly
                      ? 'bg-amber-500 border-amber-500 text-white'
                      : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100'
                  }`}
                >
                  Somente Sem Categoria
                </button>

                {searchResults.length > 0 && (
                  <button
                    type="button"
                    onClick={addAllFilteredResults}
                    className="px-2.5 py-1 rounded-lg text-[11px] font-black bg-indigo-100 hover:bg-indigo-200 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300 transition-all cursor-pointer flex items-center gap-1"
                    title="Adicionar todos os resultados exibidos abaixo"
                  >
                    <Plus size={13} />
                    Adicionar Todos ({searchResults.length})
                  </button>
                )}
              </div>
            </div>

            {/* Barra de pesquisa de produtos */}
            <div className="relative mb-3">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
              <input
                type="text"
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                placeholder="Digite nome da peça, moto, SKU, EAN ou categoria atual (ex: paralama titan)..."
                className="w-full h-10 pl-10 pr-9 text-xs sm:text-sm font-medium bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-indigo-500 text-slate-900 dark:text-slate-100"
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

            {/* Lista de produtos encontrados para clicar e adicionar */}
            <div className="flex-1 min-h-[260px] max-h-[380px] overflow-y-auto space-y-1.5 pr-1">
              {searchResults.length === 0 ? (
                <div className="h-48 flex flex-col items-center justify-center text-center text-slate-400 p-4">
                  <Package size={32} className="mb-2 opacity-50" />
                  <p className="text-xs font-bold">Nenhum produto encontrado para este filtro.</p>
                </div>
              ) : (
                searchResults.map(product => {
                  const isAdded = selectedSet.has(product.id);
                  return (
                    <div
                      key={product.id}
                      onClick={() => toggleProduct(product.id)}
                      className={`flex items-center justify-between gap-3 p-2.5 rounded-xl border transition-all cursor-pointer select-none ${
                        isAdded
                          ? 'bg-indigo-50/90 dark:bg-indigo-950/40 border-indigo-300 dark:border-indigo-800'
                          : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-indigo-300 dark:hover:border-indigo-700'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div
                          className={`w-5 h-5 rounded-md flex items-center justify-center border shrink-0 transition-colors ${
                            isAdded
                              ? 'bg-indigo-600 border-indigo-600 text-white'
                              : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800'
                          }`}
                        >
                          {isAdded && <Check size={13} strokeWidth={3} />}
                        </div>

                        <div className="min-w-0">
                          <p className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">
                            {product.description}
                          </p>
                          <div className="flex flex-wrap items-center gap-2 mt-0.5">
                            {product.sku && (
                              <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                                SKU: {product.sku}
                              </span>
                            )}
                            {product.brand && (
                              <span className="text-[10px] font-bold text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 rounded">
                                {product.brand}
                              </span>
                            )}
                            <span
                              className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                                product.category && product.category.trim()
                                  ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-900/50 dark:text-indigo-300'
                                  : 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300'
                              }`}
                            >
                              {product.category && product.category.trim() ? product.category : 'Sem categoria'}
                            </span>
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={e => {
                          e.stopPropagation();
                          toggleProduct(product.id);
                        }}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-black uppercase shrink-0 transition-all cursor-pointer ${
                          isAdded
                            ? 'bg-emerald-600 text-white'
                            : 'bg-slate-100 hover:bg-indigo-600 hover:text-white dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {isAdded ? 'Adicionado' : '+ Adicionar'}
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* COLUNA DIREITA: PRODUTOS ADICIONADOS + ESCOLHA DA CATEGORIA */}
          <div className="lg:col-span-5 flex flex-col gap-4">
            {/* Caixa de produtos selecionados */}
            <div className="flex-1 flex flex-col bg-slate-50 dark:bg-slate-800/50 rounded-2xl border border-slate-200 dark:border-slate-800 p-4">
              <div className="flex items-center justify-between mb-2.5">
                <h4 className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                  <Layers size={15} className="text-indigo-600 dark:text-indigo-400" />
                  Produtos na Fila ({selectedProductsList.length})
                </h4>

                {selectedProductsList.length > 0 && (
                  <button
                    type="button"
                    onClick={clearList}
                    className="text-[11px] font-bold text-rose-600 hover:text-rose-700 flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 size={12} />
                    Limpar Lista
                  </button>
                )}
              </div>

              <div className="flex-1 min-h-[140px] max-h-[210px] overflow-y-auto space-y-1.5 pr-1">
                {selectedProductsList.length === 0 ? (
                  <div className="h-36 flex flex-col items-center justify-center text-center text-slate-400 border border-dashed border-slate-300 dark:border-slate-700 rounded-xl p-3">
                    <Tag size={24} className="mb-1.5 opacity-50" />
                    <p className="text-xs font-bold text-slate-500 dark:text-slate-400">
                      Nenhum produto adicionado ainda
                    </p>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Clique nos produtos ao lado ou marque os checkboxes na tabela de estoque antes de abrir este botão.
                    </p>
                  </div>
                ) : (
                  selectedProductsList.map(item => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-2 px-3 py-2 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">
                          {item.description}
                        </p>
                        <p className="text-[10px] text-slate-500 dark:text-slate-400">
                          Atual: <span className="font-semibold">{item.category || 'Sem categoria'}</span>
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeProduct(item.id)}
                        className="p-1 text-slate-400 hover:text-rose-600 transition-colors shrink-0 cursor-pointer"
                        title="Remover da lista"
                      >
                        <X size={15} />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Caixa de Escolha da Nova Categoria */}
            <div className="bg-indigo-50/70 dark:bg-indigo-950/30 rounded-2xl border border-indigo-200 dark:border-indigo-900 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-black uppercase tracking-wider text-indigo-900 dark:text-indigo-200 flex items-center gap-1.5">
                  <Sparkles size={15} className="text-indigo-600 dark:text-indigo-400" />
                  2. Escolher Categoria de Destino
                </h4>
              </div>

              {/* Alternador entre escolher existente ou criar nova */}
              <div className="grid grid-cols-2 gap-2 bg-white dark:bg-slate-900 p-1 rounded-xl border border-indigo-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setCategoryMode('existing')}
                  className={`py-1.5 px-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    categoryMode === 'existing'
                      ? 'bg-indigo-600 text-white shadow-2xs'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  Selecionar Existente
                </button>
                <button
                  type="button"
                  onClick={() => setCategoryMode('new')}
                  className={`py-1.5 px-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    categoryMode === 'new'
                      ? 'bg-indigo-600 text-white shadow-2xs'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  + Criar Nova Categoria
                </button>
              </div>

              {categoryMode === 'existing' ? (
                <div>
                  <label className="block text-[11px] font-bold uppercase text-slate-600 dark:text-slate-300 mb-1">
                    Categoria para aplicar em todos:
                  </label>
                  <select
                    value={selectedCategory}
                    onChange={e => setSelectedCategory(e.target.value)}
                    className="w-full h-11 px-3 text-sm font-bold bg-white dark:bg-slate-900 border border-indigo-300 dark:border-slate-700 rounded-xl text-slate-900 dark:text-slate-100 focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                  >
                    {allCategoryOptions.map(cat => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div>
                  <label className="block text-[11px] font-bold uppercase text-slate-600 dark:text-slate-300 mb-1">
                    Digite o nome da nova categoria:
                  </label>
                  <input
                    type="text"
                    value={customCategory}
                    onChange={e => setCustomCategory(e.target.value)}
                    placeholder="Ex: Paralamas e Carenagens"
                    className="w-full h-11 px-3.5 text-sm font-bold bg-white dark:bg-slate-900 border border-indigo-300 dark:border-slate-700 rounded-xl text-slate-900 dark:text-slate-100 focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              )}

              {feedback && (
                <div
                  className={`p-3 rounded-xl text-xs font-bold flex items-center gap-2 ${
                    feedback.type === 'success'
                      ? 'bg-emerald-100 text-emerald-800 border border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800'
                      : 'bg-rose-100 text-rose-800 border border-rose-300 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800'
                  }`}
                >
                  {feedback.type === 'success' && <CheckCircle2 size={16} className="shrink-0" />}
                  <span>{feedback.message}</span>
                </div>
              )}

              <button
                type="button"
                disabled={isSaving || selectedIds.length === 0}
                onClick={handleSave}
                className="w-full h-12 bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 dark:disabled:bg-slate-800 disabled:text-slate-500 text-white rounded-xl font-black text-xs sm:text-sm uppercase tracking-wider transition-all shadow-md hover:shadow-lg flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed"
              >
                <FolderEdit size={18} />
                {isSaving
                  ? 'Salvando Categorias...'
                  : `Aplicar Categoria em ${selectedIds.length} Produto${selectedIds.length === 1 ? '' : 's'}`}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
