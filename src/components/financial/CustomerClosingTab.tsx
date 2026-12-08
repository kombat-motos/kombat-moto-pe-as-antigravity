// src/components/financial/CustomerClosingTab.tsx
// FECHAMENTO DE CLIENTES — KOMBAT MOTO PEÇAS
// Relatório de conferência somente leitura (não altera saldos, vencimentos, baixas ou estoque).

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  FileText, Search, Calendar, ChevronDown, ChevronUp, Printer, Download,
  MessageCircle, Copy, FileSpreadsheet, Eye, CheckCircle, AlertTriangle,
  Clock, Wrench, Package, Receipt, DollarSign, RefreshCw, X, ShieldCheck,
  Bike, Tag, CreditCard
} from 'lucide-react';
import * as XLSX from 'xlsx';
import {
  formatDateBRSafe,
  formatDateTimeBRSafe,
  formatMoneyBRL
} from './types';
import {
  CustomerClosingReport,
  ClosingNote,
  generateCustomerClosingPDF
} from './CustomerClosingPDFGenerator';
import Modal from '../Modal';

interface CustomerListItem {
  id: number;
  name: string;
  nickname: string;
  cpf: string;
  cnpj: string;
  whatsapp: string;
  phone: string;
  current_debt_balance: number;
  open_notes_count: number;
}

type StatusFilter = 'all' | 'open' | 'paid' | 'partial' | 'previous_debts';

interface CustomerClosingTabProps {
  companyData?: any;
  companyLogo?: string | null;
}

const getMonthBounds = (year: number, month1Based: number) => {
  const start = `${year}-${String(month1Based).padStart(2, '0')}-01`;
  const lastDay = new Date(year, month1Based, 0).getDate();
  const end = `${year}-${String(month1Based).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  return { start, end };
};

const SITUATION_BADGE: Record<string, string> = {
  PAGO: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
  PENDENTE: 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300 border-blue-200 dark:border-blue-800',
  PARCIAL: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300 border-amber-200 dark:border-amber-800',
  VENCIDO: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300 border-rose-200 dark:border-rose-800'
};

export const CustomerClosingTab: React.FC<CustomerClosingTabProps> = ({
  companyData,
  companyLogo
}) => {
  const now = new Date();
  const initialBounds = getMonthBounds(now.getFullYear(), now.getMonth() + 1);

  const [customers, setCustomers] = useState<CustomerListItem[]>([]);
  const [customerSearch, setCustomerSearch] = useState('');
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('');
  const [refMonth, setRefMonth] = useState<string>(
    `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  );
  const [startDate, setStartDate] = useState<string>(initialBounds.start);
  const [endDate, setEndDate] = useState<string>(initialBounds.end);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  const [report, setReport] = useState<CustomerClosingReport | null>(null);
  const [loadingCustomers, setLoadingCustomers] = useState(false);
  const [loadingReport, setLoadingReport] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const [expandedNotes, setExpandedNotes] = useState<Record<string, boolean>>({});
  const [viewingNote, setViewingNote] = useState<ClosingNote | null>(null);
  const [showWhatsAppModal, setShowWhatsAppModal] = useState(false);
  const [whatsAppMessage, setWhatsAppMessage] = useState('');

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3500);
  };

  // Load alphabetical customer list
  const fetchCustomers = useCallback(async () => {
    setLoadingCustomers(true);
    try {
      const token = localStorage.getItem('token');
      const res = await fetch('/api/financial/customer-closing/customers', {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined
      });
      if (!res.ok) throw new Error('Falha ao carregar lista de clientes.');
      const data = await res.json();
      setCustomers(Array.isArray(data) ? data : []);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erro ao carregar clientes.');
    } finally {
      setLoadingCustomers(false);
    }
  }, []);

  useEffect(() => {
    fetchCustomers();
  }, [fetchCustomers]);

  // Client-side instant filter (A-Z preserved)
  const filteredCustomers = useMemo(() => {
    const q = customerSearch.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
    const qDigits = customerSearch.replace(/\D/g, '');
    if (!q) return customers;
    return customers.filter(c => {
      const nameNorm = (c.name || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const nickNorm = (c.nickname || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      if (nameNorm.includes(q) || nickNorm.includes(q)) return true;
      if (qDigits.length >= 2) {
        const docs = [c.cpf, c.cnpj, c.whatsapp, c.phone].map(v => (v || '').replace(/\D/g, ''));
        if (docs.some(d => d.includes(qDigits))) return true;
      }
      return false;
    });
  }, [customers, customerSearch]);

  // Fetch closing report
  const fetchClosingReport = useCallback(async (
    custId: string,
    sDate: string,
    eDate: string,
    sFilter: StatusFilter
  ) => {
    if (!custId) {
      setReport(null);
      return;
    }
    setLoadingReport(true);
    setErrorMsg(null);
    try {
      const token = localStorage.getItem('token');
      const params = new URLSearchParams({
        startDate: sDate,
        endDate: eDate,
        statusFilter: sFilter
      });
      const res = await fetch(`/api/financial/customer-closing/${custId}?${params.toString()}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Erro ao gerar fechamento do cliente.');
      }
      const data: CustomerClosingReport = await res.json();
      setReport(data);
      // Expand first 3 notes by default for quick inspection
      const initialExpand: Record<string, boolean> = {};
      data.notes.slice(0, 3).forEach(n => { initialExpand[n.key] = true; });
      setExpandedNotes(initialExpand);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erro ao carregar fechamento.');
      setReport(null);
    } finally {
      setLoadingReport(false);
    }
  }, []);

  useEffect(() => {
    if (selectedCustomerId) {
      fetchClosingReport(selectedCustomerId, startDate, endDate, statusFilter);
    }
  }, [selectedCustomerId, startDate, endDate, statusFilter, fetchClosingReport]);

  // Quick period shortcuts
  const handleSelectCurrentMonth = () => {
    const d = new Date();
    const m = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const b = getMonthBounds(d.getFullYear(), d.getMonth() + 1);
    setRefMonth(m);
    setStartDate(b.start);
    setEndDate(b.end);
  };

  const handleSelectPreviousMonth = () => {
    const d = new Date();
    d.setDate(1);
    d.setMonth(d.getMonth() - 1);
    const m = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const b = getMonthBounds(d.getFullYear(), d.getMonth() + 1);
    setRefMonth(m);
    setStartDate(b.start);
    setEndDate(b.end);
  };

  const handleMonthInputChange = (val: string) => {
    setRefMonth(val);
    if (/^\d{4}-\d{2}$/.test(val)) {
      const [y, m] = val.split('-').map(Number);
      const b = getMonthBounds(y, m);
      setStartDate(b.start);
      setEndDate(b.end);
    }
  };

  const toggleNote = (key: string) => {
    setExpandedNotes(prev => ({ ...prev, [key]: !prev[key] }));
  };

  const expandAllNotes = () => {
    if (!report) return;
    const all: Record<string, boolean> = {};
    report.notes.forEach(n => { all[n.key] = true; });
    setExpandedNotes(all);
  };

  const collapseAllNotes = () => {
    setExpandedNotes({});
  };

  // Build text summary for Copy & WhatsApp
  const buildTextSummary = useCallback((rep: CustomerClosingReport) => {
    const companyName = companyData?.name || companyData?.company_name || 'Kombat Moto Peças';
    const lines = [
      `*${companyName.toUpperCase()} — FECHAMENTO DE CONTA*`,
      `Cliente: *${rep.customer.name}*`,
      `Período: ${formatDateBRSafe(rep.period.startDate)} a ${formatDateBRSafe(rep.period.endDate)}`,
      ``,
      `• Saldo anterior ao período: ${formatMoneyBRL(rep.summary.previous_balance)}`,
      `• Compras no período (${rep.summary.notes_count} nota(s)): ${formatMoneyBRL(rep.summary.total_purchases)}`,
      `  - Peças: ${formatMoneyBRL(rep.summary.total_parts)}`,
      `  - Serviços: ${formatMoneyBRL(rep.summary.total_services)}`,
      `• Total de pagamentos efetuados: ${formatMoneyBRL(rep.summary.total_payments)}`,
      rep.summary.total_discounts > 0 ? `• Descontos concedidos: ${formatMoneyBRL(rep.summary.total_discounts)}` : null,
      ``,
      `*SALDO DEVEDOR ATUALIZADO: ${formatMoneyBRL(rep.summary.current_debt_balance)}*`,
      ``,
      `Qualquer dúvida sobre alguma nota, estamos à disposição!`
    ].filter((l): l is string => l !== null);
    return lines.join('\n');
  }, [companyData]);

  // Actions
  const handleGeneratePDF = () => {
    if (!report) return;
    generateCustomerClosingPDF(report, companyData, companyLogo, 'download');
    showToast('PDF de fechamento gerado com sucesso!');
  };

  const handlePrintClosing = () => {
    if (!report) return;
    generateCustomerClosingPDF(report, companyData, companyLogo, 'print');
  };

  const handleCopySummary = async () => {
    if (!report) return;
    const text = buildTextSummary(report);
    try {
      await navigator.clipboard.writeText(text);
      showToast('Resumo copiado para a área de transferência!');
    } catch {
      showToast('Não foi possível copiar automaticamente.');
    }
  };

  const handleOpenWhatsAppModal = () => {
    if (!report) return;
    setWhatsAppMessage(buildTextSummary(report));
    setShowWhatsAppModal(true);
  };

  const handleConfirmWhatsApp = (downloadPdfFirst: boolean) => {
    if (!report) return;
    if (downloadPdfFirst) {
      generateCustomerClosingPDF(report, companyData, companyLogo, 'download');
    }
    const rawPhone = (report.customer.whatsapp || report.customer.phone || '').replace(/\D/g, '');
    const phoneWithCountry = rawPhone
      ? (rawPhone.startsWith('55') ? rawPhone : `55${rawPhone}`)
      : '';
    const url = phoneWithCountry
      ? `https://wa.me/${phoneWithCountry}?text=${encodeURIComponent(whatsAppMessage)}`
      : `https://wa.me/?text=${encodeURIComponent(whatsAppMessage)}`;
    window.open(url, '_blank');
    setShowWhatsAppModal(false);
    showToast('WhatsApp aberto com o resumo do fechamento.');
  };

  const handleExportExcel = () => {
    if (!report) return;
    const wb = XLSX.utils.book_new();

    // Sheet 1: Resumo
    const resumoRows = [
      ['FECHAMENTO DE CLIENTE — KOMBAT MOTO PEÇAS'],
      ['Cliente', report.customer.name],
      ['CPF/CNPJ', report.customer.cpf || report.customer.cnpj || '—'],
      ['Telefone/WhatsApp', report.customer.whatsapp || report.customer.phone || '—'],
      ['Período', `${formatDateBRSafe(report.period.startDate)} a ${formatDateBRSafe(report.period.endDate)}`],
      ['Emissão', formatDateTimeBRSafe(report.period.generatedAt)],
      [],
      ['INDICADOR', 'VALOR (R$)'],
      ['Saldo devedor anterior ao período', report.summary.previous_balance],
      ['Total de compras realizadas no período', report.summary.total_purchases],
      ['Total de peças adquiridas', report.summary.total_parts],
      ['Total de serviços realizados', report.summary.total_services],
      ['Total de pagamentos efetuados', report.summary.total_payments],
      ['Total de descontos concedidos', report.summary.total_discounts],
      ['Quantidade de notas', report.summary.notes_count],
      ['Saldo devedor atualizado', report.summary.current_debt_balance]
    ];
    const wsResumo = XLSX.utils.aoa_to_sheet(resumoRows);
    XLSX.utils.book_append_sheet(wb, wsResumo, 'Resumo');

    // Sheet 2: Notas Detalhadas
    const notasRows: any[] = [];
    for (const n of report.notes) {
      const allItems = [...n.parts, ...n.services];
      if (allItems.length === 0) {
        notasRows.push({
          'Nota / O.S.': n.note_number,
          'Data': formatDateTimeBRSafe(n.date),
          'Veículo / Placa': n.moto_details || '—',
          'Forma Pgto': n.payment_method,
          'Situação': n.situation,
          'Tipo Item': '—',
          'Descrição': n.service_description || 'Lançamento financeiro',
          'Qtd': 1,
          'Valor Unit.': n.gross_total,
          'Valor Item': n.gross_total,
          'Total Nota': n.gross_total,
          'Desconto': n.discounts,
          'Pago': n.paid_total,
          'Saldo Restante': n.remaining_balance
        });
      } else {
        allItems.forEach((it, idx) => {
          notasRows.push({
            'Nota / O.S.': n.note_number,
            'Data': formatDateTimeBRSafe(n.date),
            'Veículo / Placa': n.moto_details || '—',
            'Forma Pgto': n.payment_method,
            'Situação': n.situation,
            'Tipo Item': it.type,
            'Descrição': it.variant_description ? `${it.description} (${it.variant_description})` : it.description,
            'Qtd': it.quantity,
            'Valor Unit.': it.unit_price,
            'Valor Item': it.total_price,
            'Total Nota': idx === 0 ? n.gross_total : '',
            'Desconto': idx === 0 ? n.discounts : '',
            'Pago': idx === 0 ? n.paid_total : '',
            'Saldo Restante': idx === 0 ? n.remaining_balance : ''
          });
        });
      }
    }
    const wsNotas = XLSX.utils.json_to_sheet(notasRows.length ? notasRows : [{ 'Aviso': 'Nenhuma nota no período' }]);
    XLSX.utils.book_append_sheet(wb, wsNotas, 'Notas Detalhadas');

    // Sheet 3: Histórico de Pagamentos
    const pagRows = report.payments_history.map(p => ({
      'Data Pagamento': formatDateBRSafe(p.payment_date),
      'Recibo': p.receipt_number,
      'Forma de Pagamento': p.payment_method,
      'Valor Recebido': p.amount,
      'Notas Vinculadas': p.linked_notes.map(l => l.identifier).join(', ') || '—',
      'Observações': p.observation || '—'
    }));
    const wsPag = XLSX.utils.json_to_sheet(pagRows.length ? pagRows : [{ 'Aviso': 'Nenhum pagamento no período' }]);
    XLSX.utils.book_append_sheet(wb, wsPag, 'Pagamentos');

    const safeName = report.customer.name.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 30);
    XLSX.writeFile(wb, `Fechamento_${safeName}_${report.period.startDate}_a_${report.period.endDate}.xlsx`);
    showToast('Planilha Excel exportada com sucesso!');
  };

  return (
    <div className="space-y-5">
      {/* Toast Feedback */}
      {toastMsg && (
        <div className="fixed bottom-5 right-5 z-50 bg-slate-900 dark:bg-emerald-600 text-white px-4 py-3 rounded-xl shadow-xl text-xs font-bold flex items-center gap-2 border border-slate-700 dark:border-emerald-500">
          <CheckCircle size={16} className="text-emerald-400 dark:text-white" />
          {toastMsg}
        </div>
      )}

      {/* Header & Read-Only Guarantee Banner */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-5">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-rose-600/10 text-rose-600 dark:text-rose-400 flex items-center justify-center border border-rose-200 dark:border-rose-900/50">
              <FileText size={20} />
            </div>
            <div>
              <h2 className="text-lg font-black text-slate-900 dark:text-white tracking-tight">
                FECHAMENTO DE CLIENTES
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <ShieldCheck size={14} className="text-emerald-600 dark:text-emerald-400" />
                Relatório de conferência em tempo real — somente leitura (não altera saldos, baixas ou vencimentos)
              </p>
            </div>
          </div>

          {report && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleGeneratePDF}
                className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black flex items-center gap-1.5 shadow-sm transition-all"
              >
                <Download size={14} /> GERAR FECHAMENTO PDF
              </button>
              <button
                type="button"
                onClick={handlePrintClosing}
                className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-bold flex items-center gap-1.5"
              >
                <Printer size={14} /> IMPRIMIR
              </button>
              <button
                type="button"
                onClick={handleOpenWhatsAppModal}
                className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 shadow-sm"
              >
                <MessageCircle size={14} /> WHATSAPP
              </button>
              <button
                type="button"
                onClick={handleCopySummary}
                className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-bold flex items-center gap-1.5"
              >
                <Copy size={14} /> COPIAR RESUMO
              </button>
              <button
                type="button"
                onClick={handleExportExcel}
                className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-bold flex items-center gap-1.5"
              >
                <FileSpreadsheet size={14} /> EXPORTAR EXCEL
              </button>
            </div>
          )}
        </div>

        {/* Filters Grid */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          {/* Customer Search */}
          <div className="md:col-span-3">
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
              Buscar Cliente (Nome, CPF, CNPJ, Tel)
            </label>
            <div className="relative">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={customerSearch}
                onChange={e => setCustomerSearch(e.target.value)}
                placeholder="Digite nome, CPF, CNPJ ou telefone..."
                className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white text-xs font-medium focus:outline-none focus:ring-2 focus:ring-rose-500"
              />
            </div>
          </div>

          {/* Alphabetical Customer Select */}
          <div className="md:col-span-4">
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
              Cliente (Ordem Alfabética A-Z) • {filteredCustomers.length} encontrado(s)
            </label>
            <select
              value={selectedCustomerId}
              onChange={e => setSelectedCustomerId(e.target.value)}
              disabled={loadingCustomers}
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white text-xs font-bold focus:outline-none focus:ring-2 focus:ring-rose-500"
            >
              <option value="">Selecione um cliente...</option>
              {filteredCustomers.map(c => (
                <option key={c.id} value={c.id}>
                  {c.name}
                  {c.nickname ? ` (${c.nickname})` : ''}
                  {c.current_debt_balance > 0 ? ` — Em aberto: ${formatMoneyBRL(c.current_debt_balance)}` : ''}
                </option>
              ))}
            </select>
          </div>

          {/* Reference Month/Year */}
          <div className="md:col-span-2">
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
              Mês / Ano
            </label>
            <input
              type="month"
              value={refMonth}
              onChange={e => handleMonthInputChange(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white text-xs font-bold focus:outline-none focus:ring-2 focus:ring-rose-500"
            />
          </div>

          {/* Custom Start Date */}
          <div className="md:col-span-3 grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
                Data Inicial
              </label>
              <input
                type="date"
                value={startDate}
                onChange={e => setStartDate(e.target.value)}
                className="w-full px-2.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white text-xs font-bold focus:outline-none focus:ring-2 focus:ring-rose-500"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
                Data Final
              </label>
              <input
                type="date"
                value={endDate}
                onChange={e => setEndDate(e.target.value)}
                className="w-full px-2.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white text-xs font-bold focus:outline-none focus:ring-2 focus:ring-rose-500"
              />
            </div>
          </div>
        </div>

        {/* Quick Period & Status Filter Pills */}
        <div className="flex flex-wrap items-center justify-between gap-3 mt-4 pt-4 border-t border-slate-100 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-bold text-slate-400 mr-1 flex items-center gap-1">
              <Calendar size={13} /> Atalhos:
            </span>
            <button
              type="button"
              onClick={handleSelectCurrentMonth}
              className="px-3 py-1.5 rounded-lg text-xs font-bold border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:border-rose-500 hover:text-rose-600 transition-all"
            >
              Mês atual
            </button>
            <button
              type="button"
              onClick={handleSelectPreviousMonth}
              className="px-3 py-1.5 rounded-lg text-xs font-bold border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:border-rose-500 hover:text-rose-600 transition-all"
            >
              Mês anterior
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {([
              { id: 'all', label: 'Todas as compras' },
              { id: 'open', label: 'Compras em aberto' },
              { id: 'paid', label: 'Compras quitadas' },
              { id: 'partial', label: 'Parcialmente pagas' },
              { id: 'previous_debts', label: 'Débitos anteriores' }
            ] as { id: StatusFilter; label: string }[]).map(f => (
              <button
                key={f.id}
                type="button"
                onClick={() => setStatusFilter(f.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all border ${
                  statusFilter === f.id
                    ? 'bg-rose-600 text-white border-rose-600 shadow-sm'
                    : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Error State */}
      {errorMsg && (
        <div className="bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 rounded-2xl p-4 text-rose-700 dark:text-rose-300 text-xs font-bold flex items-center gap-2">
          <AlertTriangle size={16} />
          {errorMsg}
        </div>
      )}

      {/* Empty State */}
      {!selectedCustomerId && !loadingReport && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-12 text-center">
          <div className="w-14 h-14 mx-auto mb-3 rounded-2xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-400">
            <FileText size={28} />
          </div>
          <h3 className="text-base font-black text-slate-900 dark:text-white">
            Selecione um cliente para gerar o fechamento
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-md mx-auto">
            Pesquise por nome, CPF, CNPJ ou telefone e escolha o período desejado para visualizar o extrato detalhado de compras, peças, serviços, pagamentos e saldo devedor.
          </p>
        </div>
      )}

      {/* Loading State */}
      {loadingReport && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-10 text-center">
          <RefreshCw size={24} className="animate-spin mx-auto text-rose-600 mb-2" />
          <p className="text-xs font-bold text-slate-500 dark:text-slate-400">
            Calculando fechamento detalhado do cliente...
          </p>
        </div>
      )}

      {/* Report Content */}
      {report && !loadingReport && (
        <>
          {/* 8 Financial Summary Cards */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {/* 1. Saldo anterior */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-sm">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Saldo Anterior ao Período
              </p>
              <p className="text-xl font-black text-slate-800 dark:text-slate-100 mt-1">
                {formatMoneyBRL(report.summary.previous_balance)}
              </p>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Ainda em aberto: {formatMoneyBRL(report.summary.previous_open_now)}
              </p>
            </div>

            {/* 2. Total de compras no período */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-sm">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Total Comprado no Período
              </p>
              <p className="text-xl font-black text-blue-600 dark:text-blue-400 mt-1">
                {formatMoneyBRL(report.summary.total_purchases)}
              </p>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Valor total das vendas válidas
              </p>
            </div>

            {/* 3. Total de peças */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-sm">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1">
                <Package size={12} /> Total de Peças
              </p>
              <p className="text-xl font-black text-slate-800 dark:text-slate-100 mt-1">
                {formatMoneyBRL(report.summary.total_parts)}
              </p>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Peças adquiridas no período
              </p>
            </div>

            {/* 4. Total de serviços */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-sm">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1">
                <Wrench size={12} /> Total de Serviços
              </p>
              <p className="text-xl font-black text-slate-800 dark:text-slate-100 mt-1">
                {formatMoneyBRL(report.summary.total_services)}
              </p>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Mão de obra e O.S. no período
              </p>
            </div>

            {/* 5. Total de pagamentos efetuados */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-sm">
              <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                Pagamentos Efetuados
              </p>
              <p className="text-xl font-black text-emerald-600 dark:text-emerald-400 mt-1">
                {formatMoneyBRL(report.summary.total_payments)}
              </p>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Crediário: {formatMoneyBRL(report.summary.total_credit_payments)} • À vista: {formatMoneyBRL(report.summary.total_cash_payments)}
              </p>
            </div>

            {/* 6. Total de descontos */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-sm">
              <p className="text-[11px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400 flex items-center gap-1">
                <Tag size={12} /> Descontos Concedidos
              </p>
              <p className="text-xl font-black text-amber-600 dark:text-amber-400 mt-1">
                {formatMoneyBRL(report.summary.total_discounts)}
              </p>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Descontos em vendas e baixas
              </p>
            </div>

            {/* 7. Quantidade de notas */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-sm">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Quantidade de Notas
              </p>
              <p className="text-xl font-black text-slate-800 dark:text-slate-100 mt-1">
                {report.summary.notes_count}
              </p>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Vendas e O.S. no filtro atual
              </p>
            </div>

            {/* 8. Saldo devedor atualizado (HIGHLIGHT) */}
            <div className={`rounded-2xl p-4 shadow-sm border-2 ${
              report.summary.current_debt_balance > 0
                ? 'bg-rose-50 dark:bg-rose-950/30 border-rose-500'
                : 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-500'
            }`}>
              <p className={`text-[11px] font-black uppercase tracking-wider ${
                report.summary.current_debt_balance > 0
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-emerald-600 dark:text-emerald-400'
              }`}>
                Saldo Devedor Atualizado
              </p>
              <p className={`text-2xl font-black mt-1 ${
                report.summary.current_debt_balance > 0
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-emerald-600 dark:text-emerald-400'
              }`}>
                {formatMoneyBRL(report.summary.current_debt_balance)}
              </p>
              <p className="text-[11px] font-bold text-slate-600 dark:text-slate-300 mt-0.5">
                {report.summary.current_debt_balance > 0
                  ? 'Valor real que o cliente ainda precisa pagar'
                  : 'Cliente sem pendências financeiras'}
              </p>
            </div>
          </div>

          {/* Detailed Notes Section */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-black text-slate-900 dark:text-white uppercase tracking-wide">
                  Detalhamento Individual por Nota ({report.notes.length})
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Valores históricos preservados da venda original • Clique para expandir ou recolher
                </p>
              </div>
              {report.notes.length > 0 && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={expandAllNotes}
                    className="px-2.5 py-1.5 rounded-lg text-xs font-bold border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    Expandir todas
                  </button>
                  <button
                    type="button"
                    onClick={collapseAllNotes}
                    className="px-2.5 py-1.5 rounded-lg text-xs font-bold border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    Recolher todas
                  </button>
                </div>
              )}
            </div>

            {report.notes.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
                Nenhuma nota encontrada para o cliente com os filtros selecionados.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {report.notes.map(note => {
                  const isOpen = !!expandedNotes[note.key];
                  return (
                    <div key={note.key} className="transition-colors">
                      {/* Note Summary Row */}
                      <div
                        onClick={() => toggleNote(note.key)}
                        className="px-5 py-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50"
                      >
                        <div className="flex items-start sm:items-center gap-3">
                          <button
                            type="button"
                            className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                          >
                            {isOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                          </button>
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-xs font-black text-slate-900 dark:text-white">
                                {note.note_number}
                              </span>
                              <span className={`px-2 py-0.5 rounded-full text-[10px] font-black border ${SITUATION_BADGE[note.situation]}`}>
                                {note.situation}
                              </span>
                              {note.is_previous_period && (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                  Período anterior
                                </span>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                              <span className="flex items-center gap-1">
                                <Clock size={12} /> {formatDateTimeBRSafe(note.date)}
                              </span>
                              <span className="flex items-center gap-1">
                                <CreditCard size={12} /> {note.payment_method}
                              </span>
                              {note.moto_details && (
                                <span className="flex items-center gap-1 font-semibold text-slate-600 dark:text-slate-300">
                                  <Bike size={12} /> {note.moto_details}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-4 pl-8 lg:pl-0">
                          <div className="text-right">
                            <p className="text-[10px] font-bold uppercase text-slate-400">Total Nota</p>
                            <p className="text-xs font-black text-slate-800 dark:text-slate-100">
                              {formatMoneyBRL(note.gross_total)}
                            </p>
                          </div>
                          <div className="text-right">
                            <p className="text-[10px] font-bold uppercase text-slate-400">Pago</p>
                            <p className="text-xs font-black text-emerald-600 dark:text-emerald-400">
                              {formatMoneyBRL(note.paid_total)}
                            </p>
                          </div>
                          <div className="text-right min-w-[90px]">
                            <p className="text-[10px] font-bold uppercase text-slate-400">Saldo Restante</p>
                            <p className={`text-sm font-black ${
                              note.remaining_balance > 0
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-emerald-600 dark:text-emerald-400'
                            }`}>
                              {formatMoneyBRL(note.remaining_balance)}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={e => {
                              e.stopPropagation();
                              setViewingNote(note);
                            }}
                            className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:border-rose-500 hover:text-rose-600 text-[11px] font-bold flex items-center gap-1"
                            title="Visualizar nota original"
                          >
                            <Eye size={13} /> Nota Original
                          </button>
                        </div>
                      </div>

                      {/* Expanded Note Details */}
                      {isOpen && (
                        <div className="px-5 pb-4 pt-2 bg-slate-50/70 dark:bg-slate-950/50 border-t border-slate-100 dark:border-slate-800 space-y-3">
                          {/* Parts Table */}
                          {note.parts.length > 0 && (
                            <div>
                              <h4 className="text-[11px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5 flex items-center gap-1">
                                <Package size={12} /> Peças ({note.parts.length})
                              </h4>
                              <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                                <table className="w-full text-xs">
                                  <thead className="bg-slate-50 dark:bg-slate-800/70 text-[10px] uppercase text-slate-500 dark:text-slate-400">
                                    <tr>
                                      <th className="text-left px-3 py-2 font-bold">Descrição</th>
                                      <th className="text-right px-3 py-2 font-bold">Qtd</th>
                                      <th className="text-right px-3 py-2 font-bold">Unitário</th>
                                      <th className="text-right px-3 py-2 font-bold">Total</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                    {note.parts.map((it, idx) => (
                                      <tr key={`${note.key}-p-${idx}`}>
                                        <td className="px-3 py-2 text-slate-800 dark:text-slate-200 font-medium">
                                          {it.description}
                                          {it.variant_description && (
                                            <span className="ml-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                                              ({it.variant_description})
                                            </span>
                                          )}
                                        </td>
                                        <td className="px-3 py-2 text-right text-slate-600 dark:text-slate-300">
                                          {it.quantity}
                                        </td>
                                        <td className="px-3 py-2 text-right text-slate-600 dark:text-slate-300">
                                          {formatMoneyBRL(it.unit_price)}
                                        </td>
                                        <td className="px-3 py-2 text-right font-bold text-slate-900 dark:text-white">
                                          {formatMoneyBRL(it.total_price)}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </div>
                          )}

                          {/* Services Table */}
                          {note.services.length > 0 && (
                            <div>
                              <h4 className="text-[11px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5 flex items-center gap-1">
                                <Wrench size={12} /> Serviços Executados ({note.services.length})
                              </h4>
                              <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                                <table className="w-full text-xs">
                                  <thead className="bg-slate-50 dark:bg-slate-800/70 text-[10px] uppercase text-slate-500 dark:text-slate-400">
                                    <tr>
                                      <th className="text-left px-3 py-2 font-bold">Serviço</th>
                                      <th className="text-right px-3 py-2 font-bold">Qtd</th>
                                      <th className="text-right px-3 py-2 font-bold">Unitário</th>
                                      <th className="text-right px-3 py-2 font-bold">Total</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                    {note.services.map((it, idx) => (
                                      <tr key={`${note.key}-s-${idx}`}>
                                        <td className="px-3 py-2 text-slate-800 dark:text-slate-200 font-medium">
                                          {it.description}
                                        </td>
                                        <td className="px-3 py-2 text-right text-slate-600 dark:text-slate-300">
                                          {it.quantity}
                                        </td>
                                        <td className="px-3 py-2 text-right text-slate-600 dark:text-slate-300">
                                          {formatMoneyBRL(it.unit_price)}
                                        </td>
                                        <td className="px-3 py-2 text-right font-bold text-slate-900 dark:text-white">
                                          {formatMoneyBRL(it.total_price)}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </div>
                          )}

                          {/* Linked Payments & Discounts */}
                          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                            <div className="flex flex-wrap items-center gap-3 text-slate-600 dark:text-slate-300">
                              {note.discounts > 0 && (
                                <span className="px-2.5 py-1 rounded-lg bg-amber-50 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300 font-bold">
                                  Desconto: -{formatMoneyBRL(note.discounts)}
                                </span>
                              )}
                              {note.payments.length > 0 && (
                                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                                  Pagamentos vinculados:{' '}
                                  {note.payments.map(p => (
                                    <span key={p.payment_id} className="inline-flex items-center gap-1 mr-2 font-bold text-emerald-600 dark:text-emerald-400">
                                      {p.receipt_number} ({formatDateBRSafe(p.payment_date)} • {formatMoneyBRL(p.amount_applied)})
                                    </span>
                                  ))}
                                </span>
                              )}
                            </div>
                            {note.due_date && (
                              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                                Vencimento: <strong>{formatDateBRSafe(note.due_date)}</strong>
                              </span>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Separate Payment History Section */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-black text-slate-900 dark:text-white uppercase tracking-wide flex items-center gap-2">
                  <Receipt size={16} className="text-emerald-600" />
                  Histórico de Pagamentos no Período ({report.payments_history.length})
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Cada recebimento contabilizado uma única vez com vínculo às notas abatidas
                </p>
              </div>
              <div className="text-right">
                <span className="text-[10px] font-bold uppercase text-slate-400 block">Total Recebido (Crediário)</span>
                <span className="text-sm font-black text-emerald-600 dark:text-emerald-400">
                  {formatMoneyBRL(report.summary.total_credit_payments)}
                </span>
              </div>
            </div>

            {report.payments_history.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                Nenhum pagamento de crediário registrado para este cliente no período selecionado.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/70 text-[10px] uppercase text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="text-left px-4 py-2.5 font-bold">Data</th>
                      <th className="text-left px-4 py-2.5 font-bold">Recibo</th>
                      <th className="text-left px-4 py-2.5 font-bold">Forma de Pagamento</th>
                      <th className="text-left px-4 py-2.5 font-bold">Notas Vinculadas</th>
                      <th className="text-left px-4 py-2.5 font-bold">Observações</th>
                      <th className="text-right px-4 py-2.5 font-bold">Valor Recebido</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {report.payments_history.map(p => (
                      <tr key={p.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-4 py-3 font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap">
                          {formatDateBRSafe(p.payment_date)}
                        </td>
                        <td className="px-4 py-3 font-mono text-[11px] font-bold text-slate-800 dark:text-slate-100 whitespace-nowrap">
                          {p.receipt_number}
                        </td>
                        <td className="px-4 py-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {p.payment_method}
                        </td>
                        <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                          {p.linked_notes.length > 0 ? (
                            <div className="flex flex-wrap gap-1">
                              {p.linked_notes.map((ln, idx) => (
                                <span
                                  key={`${p.id}-${ln.credit_id}-${idx}`}
                                  className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[10px] font-bold text-slate-700 dark:text-slate-300"
                                >
                                  {ln.identifier} ({formatMoneyBRL(ln.amount_applied)})
                                </span>
                              ))}
                            </div>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="px-4 py-3 text-slate-500 dark:text-slate-400 max-w-xs truncate">
                          {p.observation || '—'}
                        </td>
                        <td className="px-4 py-3 text-right font-black text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                          {formatMoneyBRL(p.amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {/* Modal: Visualizar Nota Original */}
      {viewingNote && (
        <Modal
          isOpen={!!viewingNote}
          onClose={() => setViewingNote(null)}
          title={`Visualização da Nota Original — ${viewingNote.note_number}`}
          maxWidth="max-w-2xl"
        >
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-50 dark:bg-slate-800/60 p-3.5 rounded-xl border border-slate-200 dark:border-slate-700">
              <div>
                <span className="text-[10px] font-bold uppercase text-slate-400 block">Data / Hora</span>
                <strong className="text-slate-900 dark:text-white">{formatDateTimeBRSafe(viewingNote.date)}</strong>
              </div>
              <div>
                <span className="text-[10px] font-bold uppercase text-slate-400 block">Forma Pgto</span>
                <strong className="text-slate-900 dark:text-white">{viewingNote.payment_method}</strong>
              </div>
              <div>
                <span className="text-[10px] font-bold uppercase text-slate-400 block">Situação</span>
                <span className={`inline-block mt-0.5 px-2 py-0.5 rounded-full text-[10px] font-black border ${SITUATION_BADGE[viewingNote.situation]}`}>
                  {viewingNote.situation}
                </span>
              </div>
              <div>
                <span className="text-[10px] font-bold uppercase text-slate-400 block">Vencimento</span>
                <strong className="text-slate-900 dark:text-white">
                  {viewingNote.due_date ? formatDateBRSafe(viewingNote.due_date) : 'À vista'}
                </strong>
              </div>
            </div>

            {viewingNote.moto_details && (
              <div className="px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex items-center gap-2">
                <Bike size={15} className="text-rose-600" />
                <span className="font-bold text-slate-700 dark:text-slate-200">
                  Motocicleta / Placa: {viewingNote.moto_details}
                </span>
              </div>
            )}

            <div className="space-y-2">
              <h4 className="font-black uppercase text-[11px] text-slate-500">Itens Registrados na Venda</h4>
              <div className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800 text-[10px] uppercase text-slate-500">
                    <tr>
                      <th className="text-left px-3 py-2">Tipo</th>
                      <th className="text-left px-3 py-2">Descrição</th>
                      <th className="text-right px-3 py-2">Qtd</th>
                      <th className="text-right px-3 py-2">Unit.</th>
                      <th className="text-right px-3 py-2">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {[...viewingNote.parts, ...viewingNote.services].map((it, idx) => (
                      <tr key={idx}>
                        <td className="px-3 py-2 font-bold text-slate-500">{it.type}</td>
                        <td className="px-3 py-2 font-medium text-slate-800 dark:text-slate-200">
                          {it.description} {it.variant_description ? `(${it.variant_description})` : ''}
                        </td>
                        <td className="px-3 py-2 text-right">{it.quantity}</td>
                        <td className="px-3 py-2 text-right">{formatMoneyBRL(it.unit_price)}</td>
                        <td className="px-3 py-2 text-right font-bold">{formatMoneyBRL(it.total_price)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-200 dark:border-slate-700">
              <div className="space-x-4">
                <span>Total: <strong>{formatMoneyBRL(viewingNote.gross_total)}</strong></span>
                {viewingNote.discounts > 0 && (
                  <span className="text-amber-600">Desconto: <strong>-{formatMoneyBRL(viewingNote.discounts)}</strong></span>
                )}
                <span className="text-emerald-600">Pago: <strong>{formatMoneyBRL(viewingNote.paid_total)}</strong></span>
              </div>
              <div className="text-sm font-black text-rose-600">
                Saldo Restante: {formatMoneyBRL(viewingNote.remaining_balance)}
              </div>
            </div>
          </div>
        </Modal>
      )}

      {/* Modal: Confirmação de Envio via WhatsApp */}
      {showWhatsAppModal && report && (
        <Modal
          isOpen={showWhatsAppModal}
          onClose={() => setShowWhatsAppModal(false)}
          title="Enviar Fechamento via WhatsApp"
          maxWidth="max-w-lg"
        >
          <div className="space-y-4 text-xs">
            <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300">
              Destinatário: <strong>{report.customer.name}</strong>{' '}
              ({report.customer.whatsapp || report.customer.phone || 'Sem telefone cadastrado — selecione o contato no WhatsApp'})
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase text-slate-500 mb-1.5">
                Mensagem Resumida (editável antes do envio)
              </label>
              <textarea
                rows={10}
                value={whatsAppMessage}
                onChange={e => setWhatsAppMessage(e.target.value)}
                className="w-full p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white font-mono text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowWhatsAppModal(false)}
                className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 font-bold"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => handleConfirmWhatsApp(false)}
                className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold flex items-center gap-1.5"
              >
                <MessageCircle size={14} /> Enviar Mensagem
              </button>
              <button
                type="button"
                onClick={() => handleConfirmWhatsApp(true)}
                className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-black flex items-center gap-1.5"
              >
                <Download size={14} /> Baixar PDF + Abrir WhatsApp
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};
