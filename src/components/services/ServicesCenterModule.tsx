// src/components/services/ServicesCenterModule.tsx
import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Search, Plus, LayoutList, LayoutGrid, Sliders, Download, Upload,
  FolderCog, Link2, Edit2, Copy, History, Power, Trash2, ArrowUpDown,
  Wrench, Cog, Zap, Disc, Droplets, ShieldCheck, Activity, Sparkles,
  Truck, Compass, Layers, CircleDot, Flame, Cpu, Wind, Shield,
  MoreHorizontal, DollarSign, Users, BarChart3, Columns, FileSpreadsheet,
  FileText, CheckCircle, AlertTriangle, Clock, RefreshCw
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import {
  ServiceRecord,
  ServiceCategory,
  ServiceKPIs,
  ServicePermissions,
  PAYOUT_MODE_LABELS,
  CommissionReleaseRule
} from './types';
import { ServiceFormModal } from './ServiceFormModal';
import {
  BatchAdjustModal,
  LegacyRepassesModal,
  CategoriesManagerModal,
  ImportServicesModal
} from './ServiceToolsModals';

interface ServicesCenterModuleProps {
  mechanics: { id: number; name: string; active?: number }[];
  formatBRL: (v: number) => string;
  onDataChanged?: () => void;
}

type MainSubTab = 'catalogo' | 'comissoes' | 'relatorios' | 'historico';
type SortKey = 'code' | 'name' | 'category' | 'application' | 'base_price' | 'payout' | 'company_revenue' | 'margin' | 'estimated_minutes' | 'active';

const CATEGORY_ICON_MAP: Record<string, any> = {
  Cog, Wrench, Cpu, Flame, Zap, Disc, ArrowUpDown, Sliders, Compass,
  Layers, CircleDot, Droplets, ShieldCheck, Wind, Shield, Activity,
  Sparkles, Truck, MoreHorizontal
};

const ALL_COLUMNS = [
  { key: 'code', label: 'Código' },
  { key: 'name', label: 'Serviço' },
  { key: 'category', label: 'Categoria' },
  { key: 'application', label: 'Aplicação' },
  { key: 'base_price', label: 'Preço Venda' },
  { key: 'payout', label: 'Repasse Mec.' },
  { key: 'company_revenue', label: 'Receita Empresa' },
  { key: 'margin', label: 'Margem Contrib.' },
  { key: 'estimated_minutes', label: 'Tempo Est.' },
  { key: 'active', label: 'Status' }
] as const;

export const ServicesCenterModule: React.FC<ServicesCenterModuleProps> = ({
  mechanics,
  formatBRL,
  onDataChanged
}) => {
  const now = new Date();
  const defaultStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
  const defaultEnd = now.toISOString().slice(0, 10);

  const [subTab, setSubTab] = useState<MainSubTab>('catalogo');
  const [services, setServices] = useState<ServiceRecord[]>([]);
  const [categories, setCategories] = useState<ServiceCategory[]>([]);
  const [kpis, setKpis] = useState<ServiceKPIs | null>(null);
  const [permissions, setPermissions] = useState<ServicePermissions>({
    role: 'ADMIN',
    can_view_financials: true,
    can_manage_services: true,
    can_edit_prices: true,
    can_edit_commissions: true,
    can_batch_adjust: true,
    can_inactivate: true,
    can_export_financials: true
  });
  const [pendingLegacyCount, setPendingLegacyCount] = useState(0);
  const [loading, setLoading] = useState(true);

  // Filtros globais de KPI / Comissões / Relatórios
  const [startDate, setStartDate] = useState(defaultStart);
  const [endDate, setEndDate] = useState(defaultEnd);
  const [filterMechanicId, setFilterMechanicId] = useState<string>('');

  // Filtros do catálogo
  const [search, setSearch] = useState('');
  const [filterCategory, setFilterCategory] = useState('all');
  const [filterStatus, setFilterStatus] = useState<'all' | 'active' | 'inactive'>('all');
  const [filterPayoutMode, setFilterPayoutMode] = useState('all');
  const [viewMode, setViewMode] = useState<'table' | 'cards'>('table');
  const [sortKey, setSortKey] = useState<SortKey>('name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [visibleCols, setVisibleCols] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(ALL_COLUMNS.map(c => [c.key, true]))
  );
  const [showColMenu, setShowColMenu] = useState(false);

  // Modais
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingService, setEditingService] = useState<ServiceRecord | null>(null);
  const [isBatchOpen, setIsBatchOpen] = useState(false);
  const [isLegacyOpen, setIsLegacyOpen] = useState(false);
  const [isCatsOpen, setIsCatsOpen] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);

  // Dados das sub-abas secundárias
  const [commissionsData, setCommissionsData] = useState<any>(null);
  const [reportsData, setReportsData] = useState<any>(null);
  const [historyData, setHistoryData] = useState<any[]>([]);
  const [paymentForm, setPaymentForm] = useState({
    mechanic_id: '',
    amount: '',
    type: 'PAGAMENTO' as 'PAGAMENTO' | 'AJUSTE' | 'ESTORNO',
    notes: ''
  });

  const authHeaders = () => ({
    'Content-Type': 'application/json',
    Authorization: `Bearer ${localStorage.getItem('token')}`
  });

  const loadCoreData = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      if (filterCategory !== 'all') params.set('category', filterCategory);
      if (filterStatus !== 'all') params.set('status', filterStatus);
      if (filterPayoutMode !== 'all') params.set('payout_mode', filterPayoutMode);

      const kpiParams = new URLSearchParams({ startDate, endDate });
      if (filterMechanicId) kpiParams.set('mechanicId', filterMechanicId);

      const [permRes, catRes, srvRes, kpiRes] = await Promise.all([
        fetch('/api/services-center/permissions', { headers: authHeaders() }),
        fetch('/api/services-center/categories', { headers: authHeaders() }),
        fetch(`/api/services-center/services?${params.toString()}`, { headers: authHeaders() }),
        fetch(`/api/services-center/kpis?${kpiParams.toString()}`, { headers: authHeaders() })
      ]);

      if (permRes.ok) {
        const perm = await permRes.json();
        setPermissions(perm);
        if (perm.can_view_financials) {
          fetch('/api/services-center/legacy-repasses', { headers: authHeaders() })
            .then(r => (r.ok ? r.json() : []))
            .then(list => {
              const pending = Array.isArray(list) ? list.filter(x => !x.migrated_to_service_id).length : 0;
              setPendingLegacyCount(pending);
            })
            .catch(() => {});
        }
      }
      if (catRes.ok) setCategories(await catRes.json());
      if (srvRes.ok) setServices(await srvRes.json());
      if (kpiRes.ok) setKpis(await kpiRes.json());
    } finally {
      setLoading(false);
    }
  }, [search, filterCategory, filterStatus, filterPayoutMode, startDate, endDate, filterMechanicId]);

  useEffect(() => {
    const t = setTimeout(loadCoreData, search ? 200 : 0);
    return () => clearTimeout(t);
  }, [loadCoreData, search]);

  const loadSubTabData = useCallback(async () => {
    const qp = new URLSearchParams({ startDate, endDate });
    if (filterMechanicId) qp.set('mechanicId', filterMechanicId);
    if (filterCategory !== 'all') qp.set('category', filterCategory);

    if (subTab === 'comissoes' && permissions.can_view_financials) {
      const res = await fetch(`/api/services-center/commissions?${qp.toString()}`, { headers: authHeaders() });
      if (res.ok) setCommissionsData(await res.json());
    } else if (subTab === 'relatorios' && permissions.can_view_financials) {
      const res = await fetch(`/api/services-center/reports?${qp.toString()}`, { headers: authHeaders() });
      if (res.ok) setReportsData(await res.json());
    } else if (subTab === 'historico' && permissions.can_view_financials) {
      const res = await fetch('/api/services-center/history', { headers: authHeaders() });
      if (res.ok) setHistoryData(await res.json());
    }
  }, [subTab, startDate, endDate, filterMechanicId, filterCategory, permissions.can_view_financials]);

  useEffect(() => {
    loadSubTabData();
  }, [loadSubTabData]);

  const sortedServices = useMemo(() => {
    const list = [...services];
    list.sort((a, b) => {
      let va: any = '';
      let vb: any = '';
      switch (sortKey) {
        case 'code': va = a.code; vb = b.code; break;
        case 'name': va = a.name; vb = b.name; break;
        case 'category': va = a.category || ''; vb = b.category || ''; break;
        case 'application': va = a.compatible_models || a.brand || 'Universal'; vb = b.compatible_models || b.brand || 'Universal'; break;
        case 'base_price': va = a.base_price; vb = b.base_price; break;
        case 'payout': va = a.economics?.mechanic_payout ?? 0; vb = b.economics?.mechanic_payout ?? 0; break;
        case 'company_revenue': va = a.economics?.company_revenue_after_payout ?? 0; vb = b.economics?.company_revenue_after_payout ?? 0; break;
        case 'margin': va = a.economics?.contribution_margin_pct ?? 0; vb = b.economics?.contribution_margin_pct ?? 0; break;
        case 'estimated_minutes': va = a.estimated_minutes; vb = b.estimated_minutes; break;
        case 'active': va = a.active; vb = b.active; break;
      }
      if (typeof va === 'number' && typeof vb === 'number') {
        return sortDir === 'asc' ? va - vb : vb - va;
      }
      return sortDir === 'asc'
        ? String(va).localeCompare(String(vb), 'pt-BR')
        : String(vb).localeCompare(String(va), 'pt-BR');
    });
    return list;
  }, [services, sortKey, sortDir]);

  const handleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir(d => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortKey(key);
      setSortDir('asc');
    }
  };

  const handleQuickDuplicate = async (srv: ServiceRecord) => {
    const res = await fetch(`/api/services-center/services/${srv.id}/duplicate`, {
      method: 'POST',
      headers: authHeaders()
    });
    if (res.ok) {
      loadCoreData();
      onDataChanged?.();
    }
  };

  const handleQuickToggleStatus = async (srv: ServiceRecord) => {
    const res = await fetch(`/api/services-center/services/${srv.id}/toggle-status`, {
      method: 'PATCH',
      headers: authHeaders()
    });
    if (res.ok) {
      loadCoreData();
      onDataChanged?.();
    }
  };

  const handleQuickDelete = async (srv: ServiceRecord) => {
    if (!confirm(`Deseja excluir o serviço "${srv.name}"?`)) return;
    const res = await fetch(`/api/services-center/services/${srv.id}`, {
      method: 'DELETE',
      headers: authHeaders()
    });
    const data = await res.json();
    if (!res.ok) {
      alert(data.error || 'Não foi possível excluir este serviço.');
      return;
    }
    loadCoreData();
    onDataChanged?.();
  };

  const handleQuickPriceEdit = async (srv: ServiceRecord) => {
    const val = prompt(`Novo preço de venda para "${srv.name}" (Atual: R$ ${srv.base_price.toFixed(2)}):`, String(srv.base_price));
    if (val === null) return;
    const parsed = parseFloat(val.replace(',', '.'));
    if (!Number.isFinite(parsed) || parsed < 0) return;
    const res = await fetch(`/api/services-center/services/${srv.id}`, {
      method: 'PUT',
      headers: authHeaders(),
      body: JSON.stringify({ base_price: parsed, change_reason: 'Ajuste rápido de preço na tabela' })
    });
    if (res.ok) {
      loadCoreData();
      onDataChanged?.();
    }
  };

  const handleExportExcel = () => {
    const rows = sortedServices.map(s => ({
      'Código': s.code,
      'Nome do serviço': s.name,
      'Categoria': s.category || '',
      'Aplicação': s.is_universal && !s.compatible_models ? 'Universal' : `${s.brand || ''} ${s.compatible_models || ''}`.trim(),
      'Preço de venda': s.base_price,
      ...(permissions.can_view_financials ? {
        'Tipo de repasse': s.payout_mode,
        'Valor ou percentual de repasse': s.payout_mode === 'FIXO' ? s.payout_fixed : s.payout_mode === 'SEM_REPASSE' ? 0 : s.payout_percent,
        'Repasse (R$)': s.economics?.mechanic_payout ?? 0,
        'Receita empresa após repasse (R$)': s.economics?.company_revenue_after_payout ?? 0,
        'Custos diretos (R$)': s.economics?.direct_costs ?? 0,
        'Margem contribuição (%)': s.economics?.contribution_margin_pct ?? 0
      } : {}),
      'Tempo estimado': s.estimated_minutes,
      'Status': s.active === 1 ? 'Ativo' : 'Inativo'
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Servicos_Kombat');
    XLSX.writeFile(wb, `servicos_kombat_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  const handleExportReportPDF = () => {
    if (!reportsData) return;
    const doc = new jsPDF();
    doc.setFontSize(14);
    doc.text('KOMBAT MOTO PECAS - RELATORIO DE SERVICOS E MAO DE OBRA', 14, 16);
    doc.setFontSize(9);
    doc.text(`Periodo: ${startDate} a ${endDate}`, 14, 23);
    doc.text(`Receita Mao de Obra: ${formatBRL(reportsData.totals.labor_revenue)} | Repasses: ${formatBRL(reportsData.totals.total_payouts)} | Receita Empresa: ${formatBRL(reportsData.totals.company_revenue)}`, 14, 30);

    let y = 40;
    doc.setFontSize(11);
    doc.text('Servicos Mais Realizados:', 14, y);
    y += 7;
    doc.setFontSize(9);
    (reportsData.most_performed || []).slice(0, 15).forEach((s: any, i: number) => {
      doc.text(`${i + 1}. ${s.name} (${s.count}x) - Fat: ${formatBRL(s.revenue)} | Margem: ${formatBRL(s.contribution_margin)}`, 14, y);
      y += 6;
      if (y > 275) { doc.addPage(); y = 20; }
    });
    doc.save(`relatorio_servicos_kombat_${startDate}_${endDate}.pdf`);
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paymentForm.mechanic_id || !paymentForm.amount) return;
    const res = await fetch('/api/services-center/commissions/payments', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        mechanic_id: Number(paymentForm.mechanic_id),
        amount: parseFloat(paymentForm.amount.replace(',', '.')) || 0,
        type: paymentForm.type,
        notes: paymentForm.notes,
        reference_period: `${startDate} a ${endDate}`
      })
    });
    if (res.ok) {
      setPaymentForm({ mechanic_id: '', amount: '', type: 'PAGAMENTO', notes: '' });
      loadSubTabData();
    }
  };

  const handleUpdateReleaseRule = async (rule: CommissionReleaseRule) => {
    await fetch('/api/services-center/settings', {
      method: 'PUT',
      headers: authHeaders(),
      body: JSON.stringify({ commission_release_trigger: rule })
    });
    loadSubTabData();
  };

  const getCategoryIcon = (catName?: string) => {
    const cat = categories.find(c => c.name.toLowerCase() === (catName || '').toLowerCase());
    const IconComp = CATEGORY_ICON_MAP[cat?.icon || 'Wrench'] || Wrench;
    return <IconComp size={13} className="text-red-400 shrink-0" />;
  };

  return (
    <div className="w-full space-y-5 text-zinc-100">
      {/* BARRA SUPERIOR: FILTROS DE PERÍODO/MECÂNICO + AÇÕES PRINCIPAIS (SEM TÍTULO DUPLICADO) */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-2xl bg-zinc-950/90 border border-zinc-800">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1.5 bg-zinc-900 border border-zinc-800 rounded-xl px-2.5 py-1.5">
            <span className="text-[10px] font-bold uppercase text-zinc-400">De</span>
            <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} className="bg-transparent text-xs font-bold text-white outline-none" />
            <span className="text-[10px] font-bold uppercase text-zinc-400">Até</span>
            <input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} className="bg-transparent text-xs font-bold text-white outline-none" />
          </div>
          <select
            value={filterMechanicId}
            onChange={e => setFilterMechanicId(e.target.value)}
            className="px-3 py-2 bg-zinc-900 border border-zinc-800 rounded-xl text-xs font-bold text-white outline-none focus:border-red-500"
          >
            <option value="">Todos os mecânicos</option>
            {mechanics.map(m => (
              <option key={m.id} value={m.id}>{m.name}</option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {permissions.can_manage_services && pendingLegacyCount > 0 && (
            <button
              type="button"
              onClick={() => setIsLegacyOpen(true)}
              className="px-3 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <Link2 size={14} /> Conferir Repasses ({pendingLegacyCount})
            </button>
          )}
          {permissions.can_batch_adjust && (
            <button
              type="button"
              onClick={() => setIsBatchOpen(true)}
              className="px-3 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <Sliders size={14} className="text-red-400" /> Reajuste em Lote
            </button>
          )}
          {permissions.can_manage_services && (
            <button
              type="button"
              onClick={() => setIsCatsOpen(true)}
              className="px-3 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <FolderCog size={14} className="text-red-400" /> Categorias
            </button>
          )}
          {permissions.can_manage_services && (
            <button
              type="button"
              onClick={() => setIsImportOpen(true)}
              className="px-3 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <Upload size={14} /> Importar
            </button>
          )}
          <button
            type="button"
            onClick={handleExportExcel}
            className="px-3 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <Download size={14} /> Exportar
          </button>
          {permissions.can_manage_services && (
            <button
              type="button"
              onClick={() => { setEditingService(null); setIsFormOpen(true); }}
              className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-black uppercase tracking-wider flex items-center gap-1.5 shadow-lg shadow-red-950/50 cursor-pointer"
            >
              <Plus size={15} /> Novo Serviço
            </button>
          )}
        </div>
      </div>

      {/* PAINEL DE INDICADORES REAIS (KPIs) */}
      {kpis && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-9 gap-2.5">
          {[
            { label: 'Total Cadastrados', value: String(kpis.total_services), color: 'text-white' },
            { label: 'Ativos', value: String(kpis.active_services), color: 'text-emerald-400' },
            { label: 'Inativos', value: String(kpis.inactive_services), color: 'text-zinc-400' },
            { label: 'Executados Período', value: String(kpis.executed_in_period), color: 'text-sky-400' },
            ...(permissions.can_view_financials ? [
              { label: 'Faturamento M.O.', value: formatBRL(kpis.labor_revenue || 0), color: 'text-white' },
              { label: 'Repasses Mecânicos', value: formatBRL(kpis.total_payouts || 0), color: 'text-amber-400' },
              { label: 'Receita Pós-Repasse', value: formatBRL(kpis.company_revenue_after_payout || 0), color: 'text-emerald-400' },
              { label: 'Ticket Médio', value: formatBRL(kpis.average_ticket || 0), color: 'text-rose-400' }
            ] : []),
            {
              label: 'Mais Realizado',
              value: kpis.most_performed_service ? `${kpis.most_performed_service.name} (${kpis.most_performed_service.count}x)` : 'Sem registro',
              color: 'text-red-400',
              small: true
            }
          ].map((card, i) => (
            <div key={i} className="p-3 rounded-xl bg-zinc-950 border border-zinc-800/90 flex flex-col justify-between">
              <span className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">{card.label}</span>
              <strong className={`${card.small ? 'text-xs truncate' : 'text-base'} font-black mt-1 ${card.color}`} title={card.value}>
                {card.value}
              </strong>
            </div>
          ))}
        </div>
      )}

      {/* SUB-ABAS DA CENTRAL */}
      <div className="flex items-center gap-2 border-b border-zinc-800 overflow-x-auto">
        {[
          { id: 'catalogo', label: 'Catálogo & Repasses', icon: Wrench },
          ...(permissions.can_view_financials ? [
            { id: 'comissoes', label: 'Comissões & Mecânicos', icon: Users },
            { id: 'relatorios', label: 'Relatórios de Desempenho', icon: BarChart3 },
            { id: 'historico', label: 'Histórico de Preços', icon: History }
          ] : [])
        ].map(t => {
          const Icon = t.icon;
          const active = subTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id as MainSubTab)}
              className={`flex items-center gap-2 px-4 py-2.5 text-xs font-black uppercase tracking-wider border-b-2 transition whitespace-nowrap cursor-pointer ${
                active ? 'border-red-500 text-white' : 'border-transparent text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Icon size={14} className={active ? 'text-red-500' : ''} />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* ================================================================= */}
      {/* SUB-ABA 1: CATÁLOGO & REPASSES                                    */}
      {/* ================================================================= */}
      {subTab === 'catalogo' && (
        <div className="space-y-4">
          {/* Busca inteligente + filtros rápidos */}
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 min-w-[240px]">
              <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-400" />
              <input
                type="text"
                placeholder="Busca inteligente: LIMP CARB BIZ, TRO CX DIR TITAN, REM PNEU, código..."
                value={search}
                onChange={e => setSearch(e.target.value)}
                className="w-full pl-10 pr-4 py-2.5 bg-zinc-950 border border-zinc-800 rounded-xl text-xs text-white placeholder:text-zinc-500 focus:border-red-500 outline-none"
              />
            </div>

            <select value={filterCategory} onChange={e => setFilterCategory(e.target.value)} className="px-3 py-2.5 bg-zinc-950 border border-zinc-800 rounded-xl text-xs text-white">
              <option value="all">Todas Categorias</option>
              {categories.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
            </select>

            <select value={filterPayoutMode} onChange={e => setFilterPayoutMode(e.target.value)} className="px-3 py-2.5 bg-zinc-950 border border-zinc-800 rounded-xl text-xs text-white">
              <option value="all">Todos Repasses</option>
              <option value="PERCENTUAL">% Mão de Obra</option>
              <option value="FIXO">Valor Fixo</option>
              <option value="SEM_REPASSE">Sem Repasse</option>
              <option value="PERSONALIZADO">Personalizado</option>
            </select>

            <select value={filterStatus} onChange={e => setFilterStatus(e.target.value as any)} className="px-3 py-2.5 bg-zinc-950 border border-zinc-800 rounded-xl text-xs text-white">
              <option value="all">Todos Status</option>
              <option value="active">Somente Ativos</option>
              <option value="inactive">Somente Inativos</option>
            </select>

            {/* Seletor de colunas */}
            <div className="relative">
              <button type="button" onClick={() => setShowColMenu(s => !s)} className="px-3 py-2.5 bg-zinc-950 border border-zinc-800 hover:border-zinc-600 rounded-xl text-xs font-bold text-zinc-300 flex items-center gap-1.5 cursor-pointer">
                <Columns size={14} /> Colunas
              </button>
              {showColMenu && (
                <div className="absolute right-0 mt-1 w-48 p-2 rounded-xl bg-zinc-950 border border-zinc-700 shadow-2xl z-30 space-y-1">
                  {ALL_COLUMNS.map(col => (
                    <label key={col.key} className="flex items-center gap-2 px-2 py-1 rounded hover:bg-zinc-900 text-xs text-zinc-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={visibleCols[col.key] !== false}
                        onChange={e => setVisibleCols(prev => ({ ...prev, [col.key]: e.target.checked }))}
                        className="accent-red-600"
                      />
                      {col.label}
                    </label>
                  ))}
                </div>
              )}
            </div>

            {/* Lista / Cards */}
            <div className="flex bg-zinc-950 border border-zinc-800 rounded-xl p-1">
              <button type="button" onClick={() => setViewMode('table')} className={`p-1.5 rounded-lg cursor-pointer ${viewMode === 'table' ? 'bg-red-600 text-white' : 'text-zinc-400'}`} title="Visualização em Tabela">
                <LayoutList size={15} />
              </button>
              <button type="button" onClick={() => setViewMode('cards')} className={`p-1.5 rounded-lg cursor-pointer ${viewMode === 'cards' ? 'bg-red-600 text-white' : 'text-zinc-400'}`} title="Visualização em Cards">
                <LayoutGrid size={15} />
              </button>
            </div>
          </div>

          {/* Barra de seleção em lote */}
          {selectedIds.length > 0 && permissions.can_batch_adjust && (
            <div className="flex items-center justify-between px-4 py-2.5 rounded-xl bg-red-600/15 border border-red-500/30 text-xs">
              <span className="font-bold text-red-300">{selectedIds.length} serviço(s) selecionado(s)</span>
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => setIsBatchOpen(true)} className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-lg font-bold cursor-pointer">
                  Reajustar Selecionados
                </button>
                <button type="button" onClick={() => setSelectedIds([])} className="px-2.5 py-1.5 bg-zinc-800 text-zinc-300 rounded-lg cursor-pointer">
                  Limpar
                </button>
              </div>
            </div>
          )}

          {/* TABELA PRINCIPAL COM CABEÇALHO FIXO */}
          {viewMode === 'table' ? (
            <div className="border border-zinc-800 rounded-2xl bg-zinc-950 overflow-hidden">
              <div className="overflow-x-auto max-h-[62dvh]">
                <table className="w-full text-xs text-left border-collapse">
                  <thead className="bg-zinc-900 text-zinc-400 uppercase text-[10px] sticky top-0 z-10 border-b border-zinc-800">
                    <tr>
                      <th className="p-3 w-8">
                        <input
                          type="checkbox"
                          checked={sortedServices.length > 0 && selectedIds.length === sortedServices.length}
                          onChange={e => setSelectedIds(e.target.checked ? sortedServices.map(s => s.id) : [])}
                          className="accent-red-600"
                        />
                      </th>
                      {ALL_COLUMNS.filter(c => visibleCols[c.key] !== false).map(col => {
                        if (!permissions.can_view_financials && ['payout', 'company_revenue', 'margin'].includes(col.key)) return null;
                        return (
                          <th
                            key={col.key}
                            onClick={() => handleSort(col.key as SortKey)}
                            className="p-3 font-black tracking-wider cursor-pointer hover:text-white whitespace-nowrap select-none"
                          >
                            <span className="inline-flex items-center gap-1">
                              {col.label}
                              <ArrowUpDown size={10} className={sortKey === col.key ? 'text-red-500' : 'opacity-40'} />
                            </span>
                          </th>
                        );
                      })}
                      <th className="p-3 text-right font-black">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/70">
                    {loading ? (
                      <tr><td colSpan={12} className="p-10 text-center text-zinc-500">Carregando serviços...</td></tr>
                    ) : sortedServices.length === 0 ? (
                      <tr><td colSpan={12} className="p-10 text-center text-zinc-500">Nenhum serviço encontrado com os filtros atuais.</td></tr>
                    ) : (
                      sortedServices.map(s => {
                        const econ = s.economics;
                        const appText = s.variants && s.variants.length > 0
                          ? `${s.variants.length} variação(ões)`
                          : s.compatible_models || s.brand || 'Universal';
                        return (
                          <tr key={s.id} className={`hover:bg-zinc-900/60 transition ${s.active === 0 ? 'opacity-55' : ''}`}>
                            <td className="p-3">
                              <input
                                type="checkbox"
                                checked={selectedIds.includes(s.id)}
                                onChange={e =>
                                  setSelectedIds(prev => e.target.checked ? [...prev, s.id] : prev.filter(id => id !== s.id))
                                }
                                className="accent-red-600"
                              />
                            </td>
                            {visibleCols.code !== false && (
                              <td className="p-3 font-mono text-[11px] text-zinc-400 whitespace-nowrap">{s.code}</td>
                            )}
                            {visibleCols.name !== false && (
                              <td className="p-3">
                                <div className="font-bold text-white">{s.name}</div>
                                {s.short_name && <span className="text-[10px] text-zinc-500">{s.short_name}</span>}
                              </td>
                            )}
                            {visibleCols.category !== false && (
                              <td className="p-3 whitespace-nowrap">
                                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-zinc-900 border border-zinc-800 text-[11px] text-zinc-300">
                                  {getCategoryIcon(s.category)}
                                  {s.category || 'Outros'}
                                </span>
                              </td>
                            )}
                            {visibleCols.application !== false && (
                              <td className="p-3 text-zinc-400 max-w-[180px] truncate" title={appText}>{appText}</td>
                            )}
                            {visibleCols.base_price !== false && (
                              <td className="p-3 font-black text-white whitespace-nowrap">{formatBRL(s.base_price)}</td>
                            )}
                            {permissions.can_view_financials && visibleCols.payout !== false && (
                              <td className="p-3 whitespace-nowrap">
                                <div className="font-bold text-amber-400">{formatBRL(econ?.mechanic_payout ?? 0)}</div>
                                <div className="text-[10px] text-zinc-500">
                                  {s.payout_mode === 'FIXO' ? 'Fixo' : s.payout_mode === 'SEM_REPASSE' ? 'Sem repasse' : s.payout_mode === 'PERSONALIZADO' ? 'Por mecânico' : `${s.payout_percent}%`}
                                </div>
                              </td>
                            )}
                            {permissions.can_view_financials && visibleCols.company_revenue !== false && (
                              <td className="p-3 font-bold text-sky-400 whitespace-nowrap">{formatBRL(econ?.company_revenue_after_payout ?? 0)}</td>
                            )}
                            {permissions.can_view_financials && visibleCols.margin !== false && (
                              <td className="p-3 whitespace-nowrap">
                                <span className={`font-black ${(econ?.contribution_margin_pct ?? 0) >= 35 ? 'text-emerald-400' : 'text-amber-400'}`}>
                                  {formatBRL(econ?.contribution_margin_brl ?? 0)}
                                </span>
                                <span className="text-[10px] text-zinc-500 ml-1">({(econ?.contribution_margin_pct ?? 0).toFixed(0)}%)</span>
                              </td>
                            )}
                            {visibleCols.estimated_minutes !== false && (
                              <td className="p-3 text-zinc-400 whitespace-nowrap">
                                <span className="inline-flex items-center gap-1"><Clock size={11} /> {s.estimated_minutes}m</span>
                              </td>
                            )}
                            {visibleCols.active !== false && (
                              <td className="p-3 whitespace-nowrap">
                                <span className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${s.active === 1 ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30' : 'bg-zinc-800 text-zinc-400'}`}>
                                  {s.active === 1 ? 'Ativo' : 'Inativo'}
                                </span>
                              </td>
                            )}
                            <td className="p-3 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                {permissions.can_manage_services && (
                                  <>
                                    <button type="button" onClick={() => { setEditingService(s); setIsFormOpen(true); }} className="p-1.5 text-zinc-400 hover:text-white hover:bg-zinc-800 rounded-lg cursor-pointer" title="Editar"><Edit2 size={13} /></button>
                                    <button type="button" onClick={() => handleQuickPriceEdit(s)} className="p-1.5 text-zinc-400 hover:text-emerald-400 hover:bg-zinc-800 rounded-lg cursor-pointer" title="Ajustar preço rápido"><DollarSign size={13} /></button>
                                    <button type="button" onClick={() => handleQuickDuplicate(s)} className="p-1.5 text-zinc-400 hover:text-sky-400 hover:bg-zinc-800 rounded-lg cursor-pointer" title="Duplicar"><Copy size={13} /></button>
                                    <button type="button" onClick={() => handleQuickToggleStatus(s)} className="p-1.5 text-zinc-400 hover:text-amber-400 hover:bg-zinc-800 rounded-lg cursor-pointer" title={s.active === 1 ? 'Inativar' : 'Ativar'}><Power size={13} /></button>
                                    <button type="button" onClick={() => handleQuickDelete(s)} className="p-1.5 text-zinc-400 hover:text-red-500 hover:bg-zinc-800 rounded-lg cursor-pointer" title="Excluir"><Trash2 size={13} /></button>
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            /* VISUALIZAÇÃO EM CARDS */
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5">
              {sortedServices.map(s => (
                <div key={s.id} className={`p-4 rounded-2xl bg-zinc-950 border border-zinc-800 hover:border-red-500/40 transition flex flex-col justify-between gap-3 ${s.active === 0 ? 'opacity-60' : ''}`}>
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <span className="text-[10px] font-mono text-zinc-500">{s.code}</span>
                      <span className={`px-2 py-0.5 rounded-full text-[9px] font-black uppercase ${s.active === 1 ? 'bg-emerald-500/15 text-emerald-400' : 'bg-zinc-800 text-zinc-400'}`}>
                        {s.active === 1 ? 'Ativo' : 'Inativo'}
                      </span>
                    </div>
                    <h4 className="text-sm font-black text-white">{s.name}</h4>
                    <div className="flex items-center gap-1.5 mt-1 text-[11px] text-zinc-400">
                      {getCategoryIcon(s.category)}
                      <span>{s.category || 'Outros'}</span>
                      <span>·</span>
                      <span>{s.estimated_minutes} min</span>
                    </div>
                    {s.variants && s.variants.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1">
                        {s.variants.slice(0, 3).map((v, i) => (
                          <span key={i} className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-[10px] text-zinc-300">
                            {v.model}: {formatBRL(v.sale_price)}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="pt-3 border-t border-zinc-800/80 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] uppercase text-zinc-400 font-bold">Preço</span>
                      <strong className="text-base font-black text-white">{formatBRL(s.base_price)}</strong>
                    </div>
                    {permissions.can_view_financials && (
                      <div className="grid grid-cols-3 gap-1.5 text-[10px]">
                        <div className="p-1.5 rounded-lg bg-zinc-900">
                          <span className="text-zinc-500 block">Repasse</span>
                          <strong className="text-amber-400">{formatBRL(s.economics?.mechanic_payout ?? 0)}</strong>
                        </div>
                        <div className="p-1.5 rounded-lg bg-zinc-900">
                          <span className="text-zinc-500 block">Empresa</span>
                          <strong className="text-sky-400">{formatBRL(s.economics?.company_revenue_after_payout ?? 0)}</strong>
                        </div>
                        <div className="p-1.5 rounded-lg bg-zinc-900">
                          <span className="text-zinc-500 block">Margem</span>
                          <strong className="text-emerald-400">{(s.economics?.contribution_margin_pct ?? 0).toFixed(0)}%</strong>
                        </div>
                      </div>
                    )}
                    {permissions.can_manage_services && (
                      <div className="flex justify-end gap-1 pt-1">
                        <button type="button" onClick={() => { setEditingService(s); setIsFormOpen(true); }} className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-[11px] font-bold text-white cursor-pointer">Editar</button>
                        <button type="button" onClick={() => handleQuickDuplicate(s)} className="px-2.5 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-[11px] text-zinc-300 cursor-pointer">Duplicar</button>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* SUB-ABA 2: COMISSÕES & MECÂNICOS                                  */}
      {/* ================================================================= */}
      {subTab === 'comissoes' && permissions.can_view_financials && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-2xl bg-zinc-950 border border-zinc-800">
            <div>
              <h3 className="text-sm font-black text-white">Momento de Liberação do Repasse ao Mecânico</h3>
              <p className="text-xs text-zinc-400">Define quando a comissão da OS entra como saldo a pagar (sem duplicidade com PDV).</p>
            </div>
            <select
              value={commissionsData?.settings?.commission_release_trigger || 'OS_PAGA'}
              onChange={e => handleUpdateReleaseRule(e.target.value as CommissionReleaseRule)}
              className="px-3.5 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-xs font-bold text-white"
            >
              <option value="OS_PAGA">Somente quando a OS for Paga (Padrão)</option>
              <option value="OS_FINALIZADA">Quando a OS for Finalizada / Entregue</option>
              <option value="OS_CRIADA">Na abertura da OS</option>
            </select>
          </div>

          <div className="border border-zinc-800 rounded-2xl bg-zinc-950 overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-zinc-900 text-zinc-400 uppercase text-[10px]">
                <tr>
                  <th className="p-3">Mecânico</th>
                  <th className="p-3">Serviços</th>
                  <th className="p-3">Mão de Obra Produzida</th>
                  <th className="p-3">Comissões (%)</th>
                  <th className="p-3">Repasses Fixos</th>
                  <th className="p-3">Ajustes / Estornos</th>
                  <th className="p-3">Já Pago</th>
                  <th className="p-3">Pendente a Pagar</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800">
                {(commissionsData?.mechanics || []).map((m: any) => (
                  <tr key={m.mechanic_id} className="hover:bg-zinc-900/50">
                    <td className="p-3 font-black text-white">{m.mechanic_name}</td>
                    <td className="p-3 text-zinc-300">{m.services_count}</td>
                    <td className="p-3 font-bold text-white">{formatBRL(m.labor_produced)}</td>
                    <td className="p-3 text-amber-400">{formatBRL(m.percent_commissions)}</td>
                    <td className="p-3 text-amber-300">{formatBRL(m.fixed_payouts)}</td>
                    <td className="p-3 text-zinc-400">{formatBRL(m.adjustments)}</td>
                    <td className="p-3 text-emerald-400 font-bold">{formatBRL(m.paid_amount)}</td>
                    <td className="p-3 text-red-400 font-black">{formatBRL(m.pending_amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {permissions.can_manage_services && (
            <form onSubmit={handleRecordPayment} className="p-4 rounded-2xl bg-zinc-950 border border-zinc-800 grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
              <div className="md:col-span-3">
                <label className="block text-[10px] font-bold text-zinc-400 uppercase mb-1">Mecânico</label>
                <select required value={paymentForm.mechanic_id} onChange={e => setPaymentForm({ ...paymentForm, mechanic_id: e.target.value })} className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-xs text-white">
                  <option value="">Selecione...</option>
                  {mechanics.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
                </select>
              </div>
              <div className="md:col-span-2">
                <label className="block text-[10px] font-bold text-zinc-400 uppercase mb-1">Tipo</label>
                <select value={paymentForm.type} onChange={e => setPaymentForm({ ...paymentForm, type: e.target.value as any })} className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-xs text-white">
                  <option value="PAGAMENTO">Pagamento</option>
                  <option value="AJUSTE">Ajuste (+)</option>
                  <option value="ESTORNO">Estorno (-)</option>
                </select>
              </div>
              <div className="md:col-span-2">
                <label className="block text-[10px] font-bold text-zinc-400 uppercase mb-1">Valor (R$)</label>
                <input type="number" step="0.01" required value={paymentForm.amount} onChange={e => setPaymentForm({ ...paymentForm, amount: e.target.value })} className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-xs font-bold text-white" />
              </div>
              <div className="md:col-span-3">
                <label className="block text-[10px] font-bold text-zinc-400 uppercase mb-1">Observação</label>
                <input type="text" placeholder="Ex: Acerto semanal Pix" value={paymentForm.notes} onChange={e => setPaymentForm({ ...paymentForm, notes: e.target.value })} className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-xs text-white" />
              </div>
              <button type="submit" className="md:col-span-2 px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-black uppercase cursor-pointer">
                Registrar
              </button>
            </form>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* SUB-ABA 3: RELATÓRIOS DE DESEMPENHO                               */}
      {/* ================================================================= */}
      {subTab === 'relatorios' && permissions.can_view_financials && reportsData && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 flex-1">
              <div className="p-3 rounded-xl bg-zinc-950 border border-zinc-800"><span className="text-[10px] text-zinc-400 block">Receita M.O.</span><strong className="text-sm font-black text-white">{formatBRL(reportsData.totals.labor_revenue)}</strong></div>
              <div className="p-3 rounded-xl bg-zinc-950 border border-zinc-800"><span className="text-[10px] text-zinc-400 block">Total Repasses</span><strong className="text-sm font-black text-amber-400">{formatBRL(reportsData.totals.total_payouts)}</strong></div>
              <div className="p-3 rounded-xl bg-zinc-950 border border-zinc-800"><span className="text-[10px] text-zinc-400 block">Custos Diretos</span><strong className="text-sm font-black text-rose-400">{formatBRL(reportsData.totals.direct_costs)}</strong></div>
              <div className="p-3 rounded-xl bg-zinc-950 border border-zinc-800"><span className="text-[10px] text-zinc-400 block">Receita Pós-Repasse</span><strong className="text-sm font-black text-sky-400">{formatBRL(reportsData.totals.company_revenue)}</strong></div>
              <div className="p-3 rounded-xl bg-zinc-950 border border-zinc-800"><span className="text-[10px] text-zinc-400 block">Margem Contrib.</span><strong className="text-sm font-black text-emerald-400">{formatBRL(reportsData.totals.contribution_margin)}</strong></div>
            </div>
            <div className="flex gap-2">
              <button type="button" onClick={handleExportExcel} className="px-3 py-2 rounded-xl bg-emerald-600/20 border border-emerald-500/40 text-emerald-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer">
                <FileSpreadsheet size={14} /> Excel
              </button>
              <button type="button" onClick={handleExportReportPDF} className="px-3 py-2 rounded-xl bg-red-600/20 border border-red-500/40 text-red-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer">
                <FileText size={14} /> PDF
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="p-4 rounded-2xl bg-zinc-950 border border-zinc-800 space-y-2">
              <h4 className="text-xs font-black uppercase text-red-400">Serviços Mais Realizados</h4>
              {(reportsData.most_performed || []).length === 0 ? (
                <p className="text-xs text-zinc-500 py-4">Nenhuma execução registrada no período.</p>
              ) : (
                reportsData.most_performed.slice(0, 8).map((s: any, i: number) => (
                  <div key={i} className="flex items-center justify-between text-xs py-1.5 border-b border-zinc-900">
                    <span className="font-bold text-white">{i + 1}. {s.name}</span>
                    <span className="text-zinc-400">{s.count}x · <strong className="text-emerald-400">{formatBRL(s.revenue)}</strong></span>
                  </div>
                ))
              )}
            </div>

            <div className="p-4 rounded-2xl bg-zinc-950 border border-zinc-800 space-y-2">
              <h4 className="text-xs font-black uppercase text-amber-400">Serviços com Baixa Margem (&lt; 35%)</h4>
              {(reportsData.low_margin || []).length === 0 ? (
                <p className="text-xs text-zinc-500 py-4">Todos os serviços ativos estão com margem saudável.</p>
              ) : (
                reportsData.low_margin.slice(0, 8).map((s: any) => (
                  <div key={s.id} className="flex items-center justify-between text-xs py-1.5 border-b border-zinc-900">
                    <span className="font-bold text-white">{s.code} — {s.name}</span>
                    <span className="text-amber-400 font-black">{s.margin_pct.toFixed(1)}% ({formatBRL(s.margin_brl)})</span>
                  </div>
                ))
              )}
            </div>

            <div className="p-4 rounded-2xl bg-zinc-950 border border-zinc-800 space-y-2">
              <h4 className="text-xs font-black uppercase text-zinc-400">Serviços Sem Movimentação ({reportsData.zero_movement?.length || 0})</h4>
              <div className="max-h-48 overflow-y-auto space-y-1">
                {(reportsData.zero_movement || []).slice(0, 20).map((s: any) => (
                  <div key={s.id} className="flex items-center justify-between text-xs py-1 border-b border-zinc-900">
                    <span className="text-zinc-300">{s.code} — {s.name}</span>
                    <span className="text-zinc-500">{formatBRL(s.base_price)}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-zinc-950 border border-zinc-800 space-y-2">
              <h4 className="text-xs font-black uppercase text-sky-400">Comparativo Mensal</h4>
              {(reportsData.monthly_comparison || []).length === 0 ? (
                <p className="text-xs text-zinc-500 py-4">Sem movimentação mensal no período.</p>
              ) : (
                reportsData.monthly_comparison.map((m: any) => (
                  <div key={m.month} className="flex items-center justify-between text-xs py-1.5 border-b border-zinc-900">
                    <span className="font-mono font-bold text-white">{m.month}</span>
                    <span className="text-zinc-400">{m.count} serv. · Fat: <strong className="text-white">{formatBRL(m.revenue)}</strong> · Empresa: <strong className="text-emerald-400">{formatBRL(m.company_revenue)}</strong></span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* SUB-ABA 4: HISTÓRICO DE PREÇOS                                    */}
      {/* ================================================================= */}
      {subTab === 'historico' && permissions.can_view_financials && (
        <div className="border border-zinc-800 rounded-2xl bg-zinc-950 overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-zinc-900 text-zinc-400 uppercase text-[10px]">
              <tr>
                <th className="p-3">Data / Hora</th>
                <th className="p-3">Serviço</th>
                <th className="p-3">Valor Anterior</th>
                <th className="p-3">Valor Atualizado</th>
                <th className="p-3">Repasse Anterior</th>
                <th className="p-3">Novo Repasse</th>
                <th className="p-3">Responsável</th>
                <th className="p-3">Motivo</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800">
              {historyData.length === 0 ? (
                <tr><td colSpan={8} className="p-8 text-center text-zinc-500">Nenhuma alteração registrada.</td></tr>
              ) : (
                historyData.map(h => (
                  <tr key={h.id} className="hover:bg-zinc-900/50">
                    <td className="p-3 text-zinc-400 whitespace-nowrap">{new Date(h.created_at).toLocaleString('pt-BR')}</td>
                    <td className="p-3 font-bold text-white">{h.service_code} — {h.service_name}</td>
                    <td className="p-3 text-zinc-400">{formatBRL(h.previous_price)}</td>
                    <td className="p-3 font-black text-emerald-400">{formatBRL(h.new_price)}</td>
                    <td className="p-3 text-zinc-400">{h.previous_payout_summary}</td>
                    <td className="p-3 font-semibold text-amber-400">{h.new_payout_summary}</td>
                    <td className="p-3 text-zinc-300">{h.changed_by}</td>
                    <td className="p-3 text-zinc-400">{h.reason}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* MODAIS */}
      <ServiceFormModal
        isOpen={isFormOpen}
        onClose={() => { setIsFormOpen(false); setEditingService(null); }}
        serviceToEdit={editingService}
        categories={categories}
        mechanics={mechanics}
        formatBRL={formatBRL}
        onSaved={() => { loadCoreData(); onDataChanged?.(); }}
        canViewFinancials={permissions.can_view_financials}
      />

      <BatchAdjustModal
        isOpen={isBatchOpen}
        onClose={() => setIsBatchOpen(false)}
        selectedIds={selectedIds}
        categories={categories}
        formatBRL={formatBRL}
        onApplied={() => { setSelectedIds([]); loadCoreData(); onDataChanged?.(); }}
      />

      <LegacyRepassesModal
        isOpen={isLegacyOpen}
        onClose={() => setIsLegacyOpen(false)}
        services={services}
        formatBRL={formatBRL}
        onUpdated={() => { loadCoreData(); onDataChanged?.(); }}
      />

      <CategoriesManagerModal
        isOpen={isCatsOpen}
        onClose={() => setIsCatsOpen(false)}
        categories={categories}
        onUpdated={loadCoreData}
      />

      <ImportServicesModal
        isOpen={isImportOpen}
        onClose={() => setIsImportOpen(false)}
        onImported={() => { loadCoreData(); onDataChanged?.(); }}
      />
    </div>
  );
};

export default ServicesCenterModule;
