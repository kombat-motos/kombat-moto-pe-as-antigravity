import React, { useEffect, useState } from 'react';
import {
  Calendar,
  MessageCircle,
  DollarSign,
  CheckCircle2,
  Clock,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  Search,
  Settings,
  Users,
  Send,
  X,
  RefreshCw
} from 'lucide-react';

export interface DueTodayCustomer {
  customer_id: number;
  customer_name: string;
  whatsapp: string;
  has_whatsapp: boolean;
  total_original: number;
  total_paid: number;
  total_pending: number;
  earliest_due_date: string;
  is_overdue: boolean;
  collection_status: string;
  already_collected_today: boolean;
  last_collection: {
    id: number;
    status: string;
    responsible_name: string;
    created_at: string;
  } | null;
  notes: Array<{
    credit_id: number;
    sale_id: number | null;
    due_date: string;
    original_value: number;
    paid_value: number;
    pending_value: number;
    status: string;
    is_overdue: boolean;
  }>;
}

interface DueTodayTabProps {
  formatBRL: (val: number) => string;
  onOpenReceivePayment: (customerId: number, creditId?: number) => void;
  onCountChange?: (todayPendingCustomersCount: number) => void;
  refreshTrigger?: number;
}

function formatDateBR(ymd: string): string {
  if (!ymd || !ymd.includes('-')) return ymd || '-';
  const [y, m, d] = ymd.split('-');
  return `${d}/${m}/${y}`;
}

function shiftDateYMD(ymd: string, delta: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + delta));
  return dt.toISOString().slice(0, 10);
}

function formatMoneyText(val: number): string {
  return Number(val || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export const DueTodayTab: React.FC<DueTodayTabProps> = ({
  formatBRL,
  onOpenReceivePayment,
  onCountChange,
  refreshTrigger = 0
}) => {
  const [preset, setPreset] = useState<'hoje' | 'amanha' | 'ontem' | 'proximos_7' | 'proximos_30' | 'vencidos' | 'personalizado'>('hoje');
  const [customStart, setCustomStart] = useState<string>('');
  const [customEnd, setCustomEnd] = useState<string>('');
  const [collectionFilter, setCollectionFilter] = useState<'todos' | 'nao_cobrados' | 'cobrados'>('todos');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);

  const [todayDate, setTodayDate] = useState('');
  const [kpis, setKpis] = useState({
    total_to_receive_today: 0,
    customers_due_today_count: 0,
    customers_collected_today_count: 0,
    total_received_from_today_dues: 0
  });
  const [customers, setCustomers] = useState<DueTodayCustomer[]>([]);
  const [template, setTemplate] = useState('');
  const [expandedIds, setExpandedIds] = useState<Record<number, boolean>>({});
  const [selectedIds, setSelectedIds] = useState<number[]>([]);

  // Modal de cobrança individual ou em lote (sequencial)
  const [chargeQueue, setChargeQueue] = useState<DueTodayCustomer[]>([]);
  const [chargeIndex, setChargeIndex] = useState(0);
  const [chargeMessage, setChargeMessage] = useState('');
  const [whatsappOpened, setWhatsappOpened] = useState(false);
  const [savingConfirm, setSavingConfirm] = useState(false);

  // Modal de edição do modelo de mensagem
  const [isTemplateModalOpen, setIsTemplateModalOpen] = useState(false);
  const [templateDraft, setTemplateDraft] = useState('');

  const getHeaders = (): Record<string, string> => {
    const token = localStorage.getItem('token');
    return token ? { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json' };
  };

  const fetchDueData = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      params.set('preset', preset);
      params.set('collectionFilter', collectionFilter);
      if (search.trim()) params.set('search', search.trim());
      if (preset === 'personalizado' && customStart) {
        params.set('startDate', customStart);
        params.set('endDate', customEnd || customStart);
      }
      const res = await fetch(`/api/financial/due-today?${params.toString()}`, { headers: getHeaders() });
      if (res.ok) {
        const data = await res.json();
        setTodayDate(data.today_date || '');
        if (!customStart && data.today_date) {
          setCustomStart(data.today_date);
          setCustomEnd(data.today_date);
        }
        setKpis(data.kpis || kpis);
        setCustomers(data.customers || []);
        setTemplate(data.template || '');
        if (onCountChange) onCountChange(Number(data.kpis?.customers_due_today_count || 0));
      }
    } catch {}
    setLoading(false);
  };

  useEffect(() => {
    fetchDueData();
  }, [preset, customStart, customEnd, collectionFilter, refreshTrigger]);

  const buildMessageForCustomer = (c: DueTodayCustomer, tpl: string): string => {
    return String(tpl || '')
      .replace(/\{nome_cliente\}/gi, c.customer_name)
      .replace(/\{data_vencimento\}/gi, formatDateBR(c.earliest_due_date))
      .replace(/\{saldo_pendente\}/gi, formatMoneyText(c.total_pending));
  };

  const openChargeModal = (list: DueTodayCustomer[]) => {
    if (!list.length) return;
    setChargeQueue(list);
    setChargeIndex(0);
    setChargeMessage(buildMessageForCustomer(list[0], template));
    setWhatsappOpened(false);
  };

  const currentChargeCustomer = chargeQueue[chargeIndex] || null;

  const handleOpenWhatsApp = () => {
    if (!currentChargeCustomer) return;
    const digits = currentChargeCustomer.whatsapp.replace(/\D/g, '');
    if (digits.length < 10) {
      alert('Este cliente não possui WhatsApp válido cadastrado.');
      return;
    }
    const phone = digits.startsWith('55') ? digits : `55${digits}`;
    const url = `https://wa.me/${phone}?text=${encodeURIComponent(chargeMessage)}`;
    window.open(url, '_blank', 'noopener,noreferrer');
    setWhatsappOpened(true);
  };

  const handleConfirmChargeSent = async (status: 'Cobrança realizada' | 'Aguardando pagamento') => {
    if (!currentChargeCustomer) return;
    setSavingConfirm(true);
    try {
      await fetch('/api/financial/due-today/confirm-collection', {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({
          customer_id: currentChargeCustomer.customer_id,
          due_date_ref: currentChargeCustomer.earliest_due_date,
          credit_ids: currentChargeCustomer.notes.map(n => n.credit_id),
          amount_charged: currentChargeCustomer.total_pending,
          status,
          message_text: chargeMessage,
          channel: 'whatsapp'
        })
      });
      await fetchDueData();

      if (chargeIndex + 1 < chargeQueue.length) {
        const nextIdx = chargeIndex + 1;
        setChargeIndex(nextIdx);
        setChargeMessage(buildMessageForCustomer(chargeQueue[nextIdx], template));
        setWhatsappOpened(false);
      } else {
        setChargeQueue([]);
        setSelectedIds([]);
      }
    } catch {}
    setSavingConfirm(false);
  };

  const handleSaveTemplate = async () => {
    try {
      const res = await fetch('/api/financial/due-today/template', {
        method: 'PUT',
        headers: getHeaders(),
        body: JSON.stringify({ template: templateDraft })
      });
      if (res.ok) {
        const data = await res.json();
        setTemplate(data.template);
        setIsTemplateModalOpen(false);
      }
    } catch {}
  };

  const toggleSelect = (id: number) => {
    setSelectedIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };

  const statusBadgeClass = (status: string, isOverdue: boolean) => {
    if (status === 'Pagamento recebido') return 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30';
    if (status === 'Cobrança realizada' || status === 'Aguardando pagamento') return 'bg-blue-500/15 text-blue-600 dark:text-blue-400 border-blue-500/30';
    if (status === 'Sem WhatsApp cadastrado' || isOverdue) return 'bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/30';
    return 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30';
  };

  const navigateDay = (delta: number) => {
    const base = preset === 'personalizado' && customStart ? customStart : todayDate || new Date().toISOString().slice(0, 10);
    const next = shiftDateYMD(base, delta);
    setPreset('personalizado');
    setCustomStart(next);
    setCustomEnd(next);
  };

  return (
    <div className="space-y-5">
      {/* 1. QUATRO INDICADORES DO DIA */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-900/50 rounded-2xl p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-bold text-slate-500 dark:text-slate-400 uppercase">
            <span>Total a receber hoje</span>
            <Clock className="w-4 h-4 text-amber-500" />
          </div>
          <div className="text-2xl font-black text-amber-600 dark:text-amber-400 mt-1.5">
            {formatBRL(kpis.total_to_receive_today)}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">Vencimentos em aberto ({formatDateBR(todayDate)})</div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-bold text-slate-500 dark:text-slate-400 uppercase">
            <span>Clientes com vencimento hoje</span>
            <Users className="w-4 h-4 text-rose-500" />
          </div>
          <div className="text-2xl font-black text-slate-900 dark:text-white mt-1.5">
            {kpis.customers_due_today_count}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">Agrupados por cliente em ordem A-Z</div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-900/50 rounded-2xl p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-bold text-slate-500 dark:text-slate-400 uppercase">
            <span>Clientes já cobrados hoje</span>
            <MessageCircle className="w-4 h-4 text-blue-500" />
          </div>
          <div className="text-2xl font-black text-blue-600 dark:text-blue-400 mt-1.5">
            {kpis.customers_collected_today_count}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">Com envio confirmado hoje</div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-900/50 rounded-2xl p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-bold text-slate-500 dark:text-slate-400 uppercase">
            <span>Total recebido dos venc. de hoje</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-500" />
          </div>
          <div className="text-2xl font-black text-emerald-600 dark:text-emerald-400 mt-1.5">
            {formatBRL(kpis.total_received_from_today_dues)}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">Baixas parciais e integrais</div>
        </div>
      </div>

      {/* 2. BARRA DE FILTROS + NAVEGAÇÃO CALENDÁRIO + CONFIGURAÇÃO */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {[
              { id: 'hoje', label: 'Hoje' },
              { id: 'amanha', label: 'Amanhã' },
              { id: 'ontem', label: 'Ontem' },
              { id: 'proximos_7', label: 'Próximos 7 dias' },
              { id: 'proximos_30', label: 'Próximos 30 dias' },
              { id: 'vencidos', label: 'Vencidos' },
              { id: 'personalizado', label: 'Personalizado' }
            ].map(f => (
              <button
                key={f.id}
                type="button"
                onClick={() => setPreset(f.id as any)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  preset === f.id
                    ? 'bg-rose-600 text-white shadow-sm'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => navigateDay(-1)}
              className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200"
              title="Dia anterior"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <input
              type="date"
              value={customStart}
              onChange={e => {
                setPreset('personalizado');
                setCustomStart(e.target.value);
                if (!customEnd || e.target.value > customEnd) setCustomEnd(e.target.value);
              }}
              className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-800 dark:text-white"
            />
            {preset === 'personalizado' && (
              <input
                type="date"
                value={customEnd}
                onChange={e => setCustomEnd(e.target.value)}
                className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-800 dark:text-white"
              />
            )}
            <button
              type="button"
              onClick={() => navigateDay(1)}
              className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200"
              title="Próximo dia"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                setTemplateDraft(template);
                setIsTemplateModalOpen(true);
              }}
              className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5"
            >
              <Settings className="w-3.5 h-3.5" /> Modelo WhatsApp
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[220px]">
            <div className="relative flex-1 max-w-xs">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={e => setSearch(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && fetchDueData()}
                placeholder="Buscar por nome do cliente..."
                className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-800 dark:text-white outline-none focus:border-rose-500"
              />
            </div>
            <select
              value={collectionFilter}
              onChange={e => setCollectionFilter(e.target.value as any)}
              className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200"
            >
              <option value="todos">Todos os clientes</option>
              <option value="nao_cobrados">Ainda não cobrados</option>
              <option value="cobrados">Já cobrados hoje</option>
            </select>
            <button
              type="button"
              onClick={fetchDueData}
              className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200"
              title="Atualizar lista"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {/* Ações em Lote */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSelectedIds(customers.filter(c => c.has_whatsapp).map(c => c.customer_id))}
              className="px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200"
            >
              Selecionar todos
            </button>
            <button
              type="button"
              onClick={() => setSelectedIds(customers.filter(c => c.has_whatsapp && !c.already_collected_today).map(c => c.customer_id))}
              className="px-2.5 py-1.5 rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-300 text-xs font-bold"
            >
              Somente não cobrados
            </button>
            {selectedIds.length > 0 && (
              <button
                type="button"
                onClick={() => openChargeModal(customers.filter(c => selectedIds.includes(c.customer_id)))}
                className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black flex items-center gap-1.5 shadow-sm"
              >
                <Send className="w-3.5 h-3.5" /> Cobrar selecionados ({selectedIds.length})
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 3. LISTA AGRUPADA DE CLIENTES EM ORDEM ALFABÉTICA */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm overflow-hidden">
        {customers.length === 0 ? (
          <div className="p-10 text-center text-slate-400 text-sm">
            <Calendar className="w-10 h-10 mx-auto mb-2 opacity-40" />
            Nenhum vencimento pendente encontrado para o filtro selecionado.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-500 dark:text-slate-400 uppercase text-[10px] font-bold">
                <tr>
                  <th className="p-3 w-8"></th>
                  <th className="p-3">Cliente / WhatsApp</th>
                  <th className="p-3">Notas</th>
                  <th className="p-3">Vencimento</th>
                  <th className="p-3 text-right">Original</th>
                  <th className="p-3 text-right">Já Pago</th>
                  <th className="p-3 text-right">Saldo Pendente</th>
                  <th className="p-3">Situação</th>
                  <th className="p-3 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {customers.map(c => {
                  const isExpanded = Boolean(expandedIds[c.customer_id]);
                  const isSelected = selectedIds.includes(c.customer_id);
                  return (
                    <React.Fragment key={c.customer_id}>
                      <tr className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="p-3">
                          <input
                            type="checkbox"
                            disabled={!c.has_whatsapp}
                            checked={isSelected}
                            onChange={() => toggleSelect(c.customer_id)}
                            className="rounded border-slate-300"
                          />
                        </td>
                        <td className="p-3">
                          <div className="font-bold text-slate-900 dark:text-white">{c.customer_name}</div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                            {c.has_whatsapp ? c.whatsapp : 'Sem WhatsApp cadastrado'}
                          </div>
                        </td>
                        <td className="p-3">
                          <button
                            type="button"
                            onClick={() => setExpandedIds(prev => ({ ...prev, [c.customer_id]: !isExpanded }))}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold"
                          >
                            {c.notes.length} nota(s)
                            {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                          </button>
                        </td>
                        <td className="p-3 font-mono font-bold text-slate-700 dark:text-slate-300">
                          {formatDateBR(c.earliest_due_date)}
                        </td>
                        <td className="p-3 text-right font-mono text-slate-600 dark:text-slate-300">{formatBRL(c.total_original)}</td>
                        <td className="p-3 text-right font-mono text-emerald-600 dark:text-emerald-400">{formatBRL(c.total_paid)}</td>
                        <td className="p-3 text-right font-mono font-black text-rose-600 dark:text-rose-400">{formatBRL(c.total_pending)}</td>
                        <td className="p-3">
                          <span className={`inline-flex px-2 py-1 rounded-full text-[10px] font-bold border ${statusBadgeClass(c.collection_status, c.is_overdue)}`}>
                            {c.collection_status}
                          </span>
                          {c.last_collection && (
                            <div className="text-[10px] text-slate-400 mt-0.5">
                              Por {c.last_collection.responsible_name} às {c.last_collection.created_at.slice(11, 16)}
                            </div>
                          )}
                        </td>
                        <td className="p-3">
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              disabled={!c.has_whatsapp}
                              onClick={() => openChargeModal([c])}
                              className="px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                            >
                              <MessageCircle className="w-3.5 h-3.5" /> Cobrar agora
                            </button>
                            <button
                              type="button"
                              onClick={() => onOpenReceivePayment(c.customer_id, c.notes.length === 1 ? c.notes[0].credit_id : undefined)}
                              className="px-2.5 py-1.5 rounded-xl bg-slate-900 dark:bg-rose-600 hover:opacity-90 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                            >
                              <DollarSign className="w-3.5 h-3.5" /> Receber pagamento
                            </button>
                          </div>
                        </td>
                      </tr>

                      {/* Notas individuais expandidas */}
                      {isExpanded && (
                        <tr className="bg-slate-50/90 dark:bg-slate-950/60">
                          <td colSpan={9} className="p-3 pl-12">
                            <div className="space-y-1.5">
                              {c.notes.map(n => (
                                <div
                                  key={n.credit_id}
                                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[11px]"
                                >
                                  <div className="font-bold text-slate-800 dark:text-slate-200">
                                    Nota #{n.credit_id} {n.sale_id ? `• Venda #${n.sale_id}` : ''}
                                  </div>
                                  <div className="text-slate-500">Venc.: {formatDateBR(n.due_date)}</div>
                                  <div className="font-mono">Orig: {formatBRL(n.original_value)}</div>
                                  <div className="font-mono text-emerald-600">Pago: {formatBRL(n.paid_value)}</div>
                                  <div className="font-mono font-bold text-rose-600">Saldo: {formatBRL(n.pending_value)}</div>
                                  <button
                                    type="button"
                                    onClick={() => onOpenReceivePayment(c.customer_id, n.credit_id)}
                                    className="px-2 py-1 rounded-lg bg-emerald-600 text-white font-bold"
                                  >
                                    Baixar nota
                                  </button>
                                </div>
                              ))}
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* MODAL DE COBRANÇA WHATSAPP (INDIVIDUAL OU EM LOTE SEQUENCIAL) */}
      {currentChargeCustomer && (
        <div className="fixed inset-0 z-[140] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-2xl overflow-hidden">
            <div className="px-5 py-4 bg-emerald-600 text-white flex items-center justify-between">
              <div>
                <div className="font-black text-sm flex items-center gap-2">
                  <MessageCircle className="w-4 h-4" />
                  Cobrança via WhatsApp {chargeQueue.length > 1 ? `(${chargeIndex + 1} de ${chargeQueue.length})` : ''}
                </div>
                <div className="text-xs opacity-90">{currentChargeCustomer.customer_name} • {currentChargeCustomer.whatsapp}</div>
              </div>
              <button type="button" onClick={() => setChargeQueue([])}><X className="w-5 h-5" /></button>
            </div>

            <div className="p-5 space-y-3">
              {currentChargeCustomer.already_collected_today && (
                <div className="p-3 rounded-xl bg-amber-500/15 border border-amber-500/40 text-amber-700 dark:text-amber-300 text-xs font-bold flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  Atenção: este cliente já foi cobrado hoje por {currentChargeCustomer.last_collection?.responsible_name}. Confirme se deseja enviar novamente.
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Mensagem (você pode editar antes de abrir o WhatsApp):
                </label>
                <textarea
                  rows={8}
                  value={chargeMessage}
                  onChange={e => setChargeMessage(e.target.value)}
                  className="w-full p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-800 dark:text-white outline-none focus:border-emerald-500"
                />
              </div>

              <button
                type="button"
                onClick={handleOpenWhatsApp}
                className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black flex items-center justify-center gap-2"
              >
                <MessageCircle className="w-4 h-4" /> 1. Abrir WhatsApp com mensagem pronta
              </button>

              <div className="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/80 space-y-2">
                <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                  2. Após enviar no WhatsApp, confirme abaixo para registrar no histórico:
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={savingConfirm}
                    onClick={() => handleConfirmChargeSent('Cobrança realizada')}
                    className={`py-2 rounded-xl text-xs font-bold text-white ${whatsappOpened ? 'bg-blue-600 hover:bg-blue-500' : 'bg-blue-600/60 hover:bg-blue-600'}`}
                  >
                    Confirmar envio realizado
                  </button>
                  <button
                    type="button"
                    disabled={savingConfirm}
                    onClick={() => handleConfirmChargeSent('Aguardando pagamento')}
                    className="py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold"
                  >
                    Aguardando pagamento
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL PERSONALIZAR MODELO DE MENSAGEM */}
      {isTemplateModalOpen && (
        <div className="fixed inset-0 z-[140] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-2xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-black text-sm text-slate-900 dark:text-white">Personalizar Modelo de Mensagem</h3>
              <button type="button" onClick={() => setIsTemplateModalOpen(false)}><X className="w-5 h-5" /></button>
            </div>
            <p className="text-[11px] text-slate-500">
              Variáveis disponíveis: <code>{'{nome_cliente}'}</code>, <code>{'{data_vencimento}'}</code>, <code>{'{saldo_pendente}'}</code>
            </p>
            <textarea
              rows={9}
              value={templateDraft}
              onChange={e => setTemplateDraft(e.target.value)}
              className="w-full p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-800 dark:text-white"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setIsTemplateModalOpen(false)} className="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 text-xs font-bold">Cancelar</button>
              <button type="button" onClick={handleSaveTemplate} className="px-4 py-2 rounded-xl bg-rose-600 text-white text-xs font-black">Salvar modelo</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
