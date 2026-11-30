// src/components/catalog/CatalogAdminPanel.tsx
// Painel Administrativo do Kombat Shop 3.0 dentro do ERP:
// Abas: Pedidos do Catálogo | Vitrine & Produtos (+ Gerar Anúncio) | Estatísticas | Configurações da Loja

import React, { useState, useEffect, useCallback } from 'react';
import {
  ShoppingBag, BarChart3, Settings, Package, ExternalLink, Sparkles,
  Copy, Check, Eye, EyeOff, Star, Tag, RefreshCw, FileText, ShoppingCart,
  Save, X, Search
} from 'lucide-react';
import { CatalogSettings, PublicProduct, formatBRL, getProductPublicUrl } from './types';
import { PromoAdGeneratorModal } from './PromoAdGeneratorModal';
import { ShareProductModal } from './ShareProductModal';

interface CatalogAdminPanelProps {
  isOpen: boolean;
  onClose: () => void;
  onRefreshErp?: () => void;
}

const ORDER_STATUSES = [
  'Aguardando atendimento',
  'Em negociação',
  'Confirmado',
  'Em separação',
  'Pronto para retirada',
  'Saiu para entrega',
  'Concluído',
  'Cancelado'
];

const authHeaders = () => ({
  'Content-Type': 'application/json',
  'Authorization': `Bearer ${localStorage.getItem('token') || ''}`
});

export const CatalogAdminPanel: React.FC<CatalogAdminPanelProps> = ({ isOpen, onClose, onRefreshErp }) => {
  const [tab, setTab] = useState<'pedidos' | 'produtos' | 'estatisticas' | 'config'>('pedidos');
  const [orders, setOrders] = useState<any[]>([]);
  const [orderStatusFilter, setOrderStatusFilter] = useState('Todos');
  const [stats, setStats] = useState<any>(null);
  const [settings, setSettings] = useState<CatalogSettings | null>(null);
  const [products, setProducts] = useState<PublicProduct[]>([]);
  const [prodSearch, setProdSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [copiedPublicUrl, setCopiedPublicUrl] = useState(false);
  const [adProduct, setAdProduct] = useState<PublicProduct | null>(null);
  const [shareProduct, setShareProduct] = useState<PublicProduct | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const h = authHeaders();
      const [ordRes, stRes, setRes, prodRes] = await Promise.all([
        fetch(`/api/catalog/admin/orders?status=${encodeURIComponent(orderStatusFilter)}`, { headers: h }).then(r => r.ok ? r.json() : []),
        fetch('/api/catalog/admin/stats', { headers: h }).then(r => r.ok ? r.json() : null),
        fetch('/api/catalog/admin/settings', { headers: h }).then(r => r.ok ? r.json() : null),
        fetch(`/api/public/catalog/products?page=1&pageSize=40&q=${encodeURIComponent(prodSearch)}`).then(r => r.ok ? r.json() : { items: [] })
      ]);
      setOrders(Array.isArray(ordRes) ? ordRes : []);
      if (stRes) setStats(stRes);
      if (setRes) setSettings(setRes);
      setProducts(prodRes?.items || []);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  }, [orderStatusFilter, prodSearch]);

  useEffect(() => {
    if (isOpen) loadAll();
  }, [isOpen, loadAll]);

  if (!isOpen) return null;

  const publicUrl = `${window.location.origin}/catalogo`;

  const handleUpdateOrderStatus = async (orderId: number, status: string) => {
    await fetch(`/api/catalog/admin/orders/${orderId}/status`, {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify({ status })
    });
    loadAll();
  };

  const handleConvertToQuote = async (orderId: number) => {
    const res = await fetch(`/api/catalog/admin/orders/${orderId}/convert-quote`, { method: 'POST', headers: authHeaders() });
    const data = await res.json();
    if (!res.ok) return alert(data.error || 'Erro ao converter.');
    alert(`Convertido em Orçamento #${data.quote_id} com sucesso!`);
    loadAll();
    onRefreshErp?.();
  };

  const handleConvertToSale = async (orderId: number) => {
    if (!confirm('Converter este pedido do catálogo em Venda concluída no PDV (com baixa de estoque)?')) return;
    const res = await fetch(`/api/catalog/admin/orders/${orderId}/convert-sale`, { method: 'POST', headers: authHeaders() });
    const data = await res.json();
    if (!res.ok) return alert(data.error || 'Erro ao converter.');
    alert(`Convertido em Venda PDV #${data.sale_id} com baixa de estoque!`);
    loadAll();
    onRefreshErp?.();
  };

  const handleToggleProductFlag = async (p: PublicProduct, field: string, value: any) => {
    const res = await fetch(`/api/catalog/admin/products/${p.id}`, {
      method: 'PUT',
      headers: authHeaders(),
      body: JSON.stringify({ [field]: value })
    });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      return alert(d.error || 'Erro ao atualizar produto');
    }
    loadAll();
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setSavingSettings(true);
    try {
      const res = await fetch('/api/catalog/admin/settings', {
        method: 'PUT',
        headers: authHeaders(),
        body: JSON.stringify(settings)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro ao salvar configurações');
      setSettings(data);
      alert('Configurações do Kombat Shop 3.0 salvas com sucesso!');
    } catch (err: any) {
      alert(err.message);
    } finally {
      setSavingSettings(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 w-full max-w-6xl h-[92vh] rounded-2xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-slate-50 dark:bg-slate-950">
          <div>
            <h2 className="font-black text-base text-slate-900 dark:text-white flex items-center gap-2">
              <ShoppingBag size={20} className="text-rose-600" /> KOMBAT SHOP 3.0 — GESTÃO DO CATÁLOGO DIGITAL
            </h2>
            <p className="text-xs text-slate-500">Vitrine pública integrada ao ERP, Pedidos do Catálogo, Artes Promocionais e Estatísticas</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={async () => { await navigator.clipboard.writeText(publicUrl); setCopiedPublicUrl(true); setTimeout(() => setCopiedPublicUrl(false), 2000); }}
              className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold flex items-center gap-1.5"
            >
              {copiedPublicUrl ? <Check size={14} className="text-emerald-500" /> : <Copy size={14} />}
              {copiedPublicUrl ? 'Link Copiado!' : 'Copiar Link Público'}
            </button>
            <a
              href="/catalogo"
              target="_blank"
              rel="noreferrer"
              className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black flex items-center gap-1.5"
            >
              <ExternalLink size={14} /> Abrir Loja Pública
            </a>
            <button onClick={loadAll} className="p-2 rounded-xl border border-slate-300 dark:border-slate-700"><RefreshCw size={15} className={loading ? 'animate-spin' : ''} /></button>
            <button onClick={onClose} className="p-2 rounded-xl hover:bg-slate-200 dark:hover:bg-slate-800"><X size={18} /></button>
          </div>
        </div>

        {/* Tabs */}
        <div className="px-5 py-2.5 border-b border-slate-200 dark:border-slate-800 flex gap-2 overflow-x-auto bg-white dark:bg-slate-900">
          {[
            { id: 'pedidos', label: `Pedidos do Catálogo (${orders.length})`, icon: <ShoppingBag size={15} /> },
            { id: 'produtos', label: 'Vitrine, Promoções & Gerar Anúncio', icon: <Package size={15} /> },
            { id: 'estatisticas', label: 'Estatísticas & Conversão', icon: <BarChart3 size={15} /> },
            { id: 'config', label: 'Configurações da Loja', icon: <Settings size={15} /> }
          ].map(t => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id as any)}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 whitespace-nowrap ${
                tab === t.id ? 'bg-rose-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              {t.icon} {t.label}
            </button>
          ))}
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-5">
          {tab === 'pedidos' && (
            <div className="space-y-4">
              <div className="flex flex-wrap gap-1.5">
                {['Todos', ...ORDER_STATUSES].map(st => (
                  <button key={st} onClick={() => setOrderStatusFilter(st)} className={`px-3 py-1.5 rounded-lg text-xs font-bold ${orderStatusFilter === st ? 'bg-slate-900 dark:bg-rose-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}`}>
                    {st}
                  </button>
                ))}
              </div>

              {orders.length === 0 ? (
                <div className="p-12 text-center text-slate-500 text-sm">Nenhum pedido recebido pelo catálogo ainda.</div>
              ) : (
                <div className="space-y-3">
                  {orders.map(o => (
                    <div key={o.id} className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 space-y-3 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-black text-sm text-rose-600">{o.order_number}</span>
                          <span className="mx-2 font-bold text-slate-900 dark:text-white">{o.customer_name}</span>
                          <span className="text-slate-500">({o.customer_phone})</span>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {new Date(o.created_at).toLocaleString('pt-BR')} • {o.delivery_method} • {o.payment_method} • Total: <strong className="text-emerald-600">{formatBRL(o.total)}</strong>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            value={o.status}
                            onChange={e => handleUpdateOrderStatus(o.id, e.target.value)}
                            className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-bold text-xs"
                          >
                            {ORDER_STATUSES.map(st => <option key={st} value={st}>{st}</option>)}
                          </select>
                          {!o.converted_quote_id && !o.converted_sale_id && (
                            <button onClick={() => handleConvertToQuote(o.id)} className="px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-bold flex items-center gap-1">
                              <FileText size={13} /> Orçamento
                            </button>
                          )}
                          {!o.converted_sale_id ? (
                            <button onClick={() => handleConvertToSale(o.id)} className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold flex items-center gap-1">
                              <ShoppingCart size={13} /> Converter Venda PDV
                            </button>
                          ) : (
                            <span className="px-2.5 py-1.5 rounded-lg bg-emerald-100 text-emerald-700 font-black">Venda #{o.converted_sale_id}</span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {(o.items || []).map((it: any, i: number) => (
                          <span key={i} className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                            {it.quantity}x <strong>{it.description}</strong>{it.variant_name ? ` (${it.variant_name})` : ''} — {formatBRL(it.subtotal)}
                          </span>
                        ))}
                      </div>
                      {o.observation && <div className="text-slate-500"><strong>Obs.:</strong> {o.observation}</div>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'produtos' && (
            <div className="space-y-4">
              <div className="relative">
                <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  value={prodSearch}
                  onChange={e => setProdSearch(e.target.value)}
                  placeholder="Pesquisar produto para configurar destaque, promoção ou gerar anúncio..."
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm"
                />
              </div>

              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                <table className="w-full text-xs">
                  <thead className="bg-slate-100 dark:bg-slate-800 uppercase text-[10px]">
                    <tr>
                      <th className="px-3 py-2.5 text-left">Produto</th>
                      <th className="px-3 py-2.5 text-right">Preço</th>
                      <th className="px-3 py-2.5 text-center">Destaque</th>
                      <th className="px-3 py-2.5 text-center">Promoção</th>
                      <th className="px-3 py-2.5 text-center">Encomenda</th>
                      <th className="px-3 py-2.5 text-right">Ações Comerciais</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {products.map(p => (
                      <tr key={p.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-3 py-2.5">
                          <div className="font-bold text-slate-900 dark:text-white">{p.name}</div>
                          <div className="text-[10px] text-slate-500">{p.brand} • SKU: {p.sku || '-'} • {p.views} views</div>
                        </td>
                        <td className="px-3 py-2.5 text-right font-black text-emerald-600">{formatBRL(p.price)}</td>
                        <td className="px-3 py-2.5 text-center">
                          <button onClick={() => handleToggleProductFlag(p, 'catalog_featured', !p.is_featured)} className={`p-1.5 rounded-lg ${p.is_featured ? 'bg-amber-500 text-black' : 'bg-slate-100 dark:bg-slate-800 text-slate-400'}`}>
                            <Star size={14} />
                          </button>
                        </td>
                        <td className="px-3 py-2.5 text-center">
                          <button
                            onClick={() => {
                              if (p.is_promo) {
                                handleToggleProductFlag(p, 'catalog_promo', false);
                              } else {
                                const val = prompt(`Preço promocional para "${p.name}" (atual: ${formatBRL(p.price)}):`, (p.price * 0.9).toFixed(2));
                                if (val) {
                                  fetch(`/api/catalog/admin/products/${p.id}`, {
                                    method: 'PUT',
                                    headers: authHeaders(),
                                    body: JSON.stringify({ catalog_promo: true, catalog_promo_price: Number(val.replace(',', '.')) })
                                  }).then(loadAll);
                                }
                              }
                            }}
                            className={`p-1.5 rounded-lg ${p.is_promo ? 'bg-rose-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-400'}`}
                          >
                            <Tag size={14} />
                          </button>
                        </td>
                        <td className="px-3 py-2.5 text-center">
                          <button onClick={() => handleToggleProductFlag(p, 'catalog_accept_order', !p.accept_order)} className={`px-2 py-1 rounded text-[10px] font-bold ${p.accept_order ? 'bg-blue-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-500'}`}>
                            {p.accept_order ? 'Sim' : 'Não'}
                          </button>
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            <button onClick={() => setAdProduct(p)} className="px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold text-[11px] flex items-center gap-1">
                              <Sparkles size={12} /> Gerar Anúncio
                            </button>
                            <button onClick={() => setShareProduct(p)} className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px]">
                              Compartilhar
                            </button>
                            <button onClick={() => handleToggleProductFlag(p, 'catalog_visible', false)} title="Ocultar do Catálogo" className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-500 hover:text-rose-500">
                              <EyeOff size={13} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {tab === 'estatisticas' && stats && (
            <div className="space-y-5 text-xs">
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
                {[
                  { label: 'Visitas', val: stats.visits },
                  { label: 'Views Prod.', val: stats.product_views },
                  { label: 'Compart.', val: stats.shares },
                  { label: 'Cliques Zap', val: stats.whatsapp_clicks },
                  { label: 'Carrinhos', val: stats.carts_started },
                  { label: 'Pedidos', val: stats.orders_requested },
                  { label: 'Convertidos', val: stats.orders_converted }
                ].map(k => (
                  <div key={k.label} className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-center">
                    <div className="text-[10px] font-bold uppercase text-slate-500">{k.label}</div>
                    <div className="text-2xl font-black text-rose-600 mt-1">{k.val}</div>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-2">
                  <div className="font-black text-sm">Produtos Mais Visualizados</div>
                  {(stats.top_viewed || []).map((p: any) => (
                    <div key={p.id} className="flex justify-between py-1 border-b border-slate-100 dark:border-slate-800">
                      <span className="truncate">{p.description}</span>
                      <strong>{p.views} views</strong>
                    </div>
                  ))}
                </div>
                <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-2">
                  <div className="font-black text-sm">Pesquisas Sem Resultado (Oportunidades)</div>
                  {(stats.empty_searches || []).length === 0 ? (
                    <div className="text-slate-500">Nenhuma pesquisa sem resultado registrada.</div>
                  ) : (
                    stats.empty_searches.map((s: any, i: number) => (
                      <div key={i} className="flex justify-between py-1 border-b border-slate-100 dark:border-slate-800">
                        <span>"{s.query_text}"</span>
                        <strong className="text-amber-600">{s.count}x</strong>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {tab === 'config' && settings && (
            <form onSubmit={handleSaveSettings} className="space-y-4 max-w-3xl text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold mb-1">Nome Oficial da Loja</label>
                  <input value={settings.store_name} onChange={e => setSettings({ ...settings, store_name: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800" />
                </div>
                <div>
                  <label className="block font-bold mb-1">WhatsApp Business (com DDI 55)</label>
                  <input value={settings.whatsapp_number} onChange={e => setSettings({ ...settings, whatsapp_number: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800" />
                </div>
                <div>
                  <label className="block font-bold mb-1">Endereço</label>
                  <input value={settings.address} onChange={e => setSettings({ ...settings, address: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800" />
                </div>
                <div>
                  <label className="block font-bold mb-1">Horário de Funcionamento</label>
                  <input value={settings.business_hours} onChange={e => setSettings({ ...settings, business_hours: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800" />
                </div>
                <div>
                  <label className="block font-bold mb-1">Título do Banner Promocional</label>
                  <input value={settings.banner_title} onChange={e => setSettings({ ...settings, banner_title: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800" />
                </div>
                <div>
                  <label className="block font-bold mb-1">Subtítulo do Banner</label>
                  <input value={settings.banner_subtitle} onChange={e => setSettings({ ...settings, banner_subtitle: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800" />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-bold mb-1">Desconto no Pix (%)</label>
                  <input type="number" step="0.1" min="0" value={settings.pix_discount_percent} onChange={e => setSettings({ ...settings, pix_discount_percent: Number(e.target.value) })} className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800" />
                </div>
                <div>
                  <label className="block font-bold mb-1">Máx. Parcelas Cartão</label>
                  <input type="number" min="1" max="12" value={settings.max_installments} onChange={e => setSettings({ ...settings, max_installments: Number(e.target.value) })} className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800" />
                </div>
                <div>
                  <label className="block font-bold mb-1">Desativar Fiado a partir de</label>
                  <input type="date" value={settings.disable_fiado_after_date} onChange={e => setSettings({ ...settings, disable_fiado_after_date: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800" />
                </div>
              </div>

              <div className="flex flex-wrap gap-4 pt-1">
                <label className="flex items-center gap-2 font-bold cursor-pointer">
                  <input type="checkbox" checked={settings.hide_30_days_price} onChange={e => setSettings({ ...settings, hide_30_days_price: e.target.checked })} className="accent-rose-600" />
                  Ocultar preço 30 dias no catálogo público
                </label>
                <label className="flex items-center gap-2 font-bold cursor-pointer">
                  <input type="checkbox" checked={settings.show_exact_stock} onChange={e => setSettings({ ...settings, show_exact_stock: e.target.checked })} className="accent-rose-600" />
                  Exibir quantidade exata do estoque no catálogo público
                </label>
              </div>

              <button type="submit" disabled={savingSettings} className="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-black text-xs flex items-center gap-2">
                <Save size={15} /> {savingSettings ? 'Salvando...' : 'Salvar Configurações'}
              </button>
            </form>
          )}
        </div>
      </div>

      {settings && (
        <>
          <PromoAdGeneratorModal isOpen={!!adProduct} onClose={() => setAdProduct(null)} product={adProduct} settings={settings} />
          <ShareProductModal isOpen={!!shareProduct} onClose={() => setShareProduct(null)} product={shareProduct} settings={settings} onOpenAdGenerator={(p) => { setShareProduct(null); setAdProduct(p); }} />
        </>
      )}
    </div>
  );
};
