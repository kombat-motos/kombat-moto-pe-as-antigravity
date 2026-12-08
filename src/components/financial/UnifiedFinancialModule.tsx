// src/components/financial/UnifiedFinancialModule.tsx
// MÓDULO FINANCEIRO UNIFICADO — KOMBAT MOTO PEÇAS
// 7 Abas: Visão geral | Contas a receber | Contas a pagar | Central de cobranças | Histórico de recebimentos | Fluxo de caixa | Relatórios financeiros

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Wallet, DollarSign, AlertTriangle, CheckCircle, Clock, TrendingUp,
  Search, ChevronDown, ChevronUp, MessageCircle, Printer, Receipt,
  RotateCcw, Plus, Edit2, Trash2, Lock, Unlock, Send, Settings,
  BarChart3, Layers, ArrowDownCircle, ArrowUpCircle, RefreshCw,
  FileSpreadsheet, FileText, Calendar, Handshake, ShieldCheck, ShieldAlert,
  Banknote, QrCode, CreditCard, Eye, Upload, Copy, X
} from 'lucide-react';
import * as XLSX from 'xlsx';
import {
  CustomerFinancialGroup,
  ReceivableNote,
  FinancialOverviewData,
  PaymentHistoryItem,
  PaymentReceiptData,
  CashFlowData,
  formatDateBRSafe,
  formatDateTimeBRSafe,
  formatMoneyBRL,
  PAYMENT_STATUS_LABEL,
  DUE_STATUS_LABEL
} from './types';
import { ReceivePaymentModal } from './ReceivePaymentModal';
import { PaymentReceiptModal } from './PaymentReceiptModal';
import { ReversePaymentModal } from './ReversePaymentModal';
import { WhatsAppModal } from '../cobranca/WhatsAppModal';
import { CobrancaLoteModal } from '../cobranca/CobrancaLoteModal';
import { NegociarDividaModal } from '../cobranca/NegociarDividaModal';
import { HistoricoCobrancaModal } from '../cobranca/HistoricoCobrancaModal';
import { ConfiguracoesCobrancaModal } from '../cobranca/ConfiguracoesCobrancaModal';
import { generateConsolidatedPDF } from '../cobranca/CobrancaPDFGenerator';
import { CustomerDebtGroup as LegacyDebtGroup, CollectionSettingsV4 } from '../cobranca/types';
import { FeesAndPaymentsTab } from '../fees/FeesAndPaymentsTab';
import { DueTodayTab } from './DueTodayTab';
import { CustomerClosingTab } from './CustomerClosingTab';
import Modal from '../Modal';

export type FinancialSubTab =
  | 'visao_geral'
  | 'receber'
  | 'pagar'
  | 'cobrancas'
  | 'historico'
  | 'caixa'
  | 'relatorios'
  | 'taxas'
  | 'vencimentos_dia'
  | 'fechamento_clientes';

export interface UnifiedFinancialModuleProps {
  sales?: any[];
  allSales?: any[];
  products?: any[];
  customers?: any[];
  companyData?: any;
  companyLogo?: string | null;
  localApi?: any;
  fetchData: () => void;
  formatBRL?: (val: number) => string;
  currentUser?: any;
  initialSubTab?: FinancialSubTab;
}

const normalizeSearch = (s: string) =>
  (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();

const matchesInitials = (fullName: string, query: string) => {
  const q = normalizeSearch(query).replace(/\s+/g, '');
  if (!q || q.length > 8) return false;
  const words = normalizeSearch(fullName).split(/\s+/).filter(Boolean);
  if (words.length < 2) return false;
  return words.map(w => w[0]).join('').startsWith(q);
};

// Adapter so legacy Cobrança modals (WhatsApp, Lote, Negociação, PDF) receive the EXACT unified balance!
const toLegacyDebtGroup = (g: CustomerFinancialGroup): LegacyDebtGroup => ({
  customer_id: g.customer_id,
  customer_name: g.customer_name,
  nickname: g.nickname,
  whatsapp: g.whatsapp,
  phone: g.phone,
  cpf: g.cpf || g.cnpj,
  address: g.address,
  neighborhood: g.neighborhood,
  city: g.city,
  credit_status: g.credit_status,
  credit_limit: g.credit_limit,
  credit_block_reason: g.credit_block_reason,
  billing_day: g.billing_day,
  total_original: g.total_original,
  total_paid: g.total_paid,
  total_balance: g.total_balance,
  total_overdue: g.total_overdue,
  total_upcoming: g.total_upcoming,
  max_overdue_days: g.max_overdue_days,
  has_overdue: g.has_overdue,
  open_notes_count: g.open_notes_count,
  notes: g.notes.map(n => ({
    id: n.id,
    sale_id: n.sale_id || undefined,
    identifier: n.identifier,
    original_value: n.original_value,
    paid_value: n.paid_value,
    balance: n.balance,
    due_date: n.due_date,
    sale_date: n.issue_date,
    status: n.payment_status === 'QUITADO' ? 'Pago' : n.payment_status === 'CANCELADO' ? 'Cancelado' : n.due_status === 'VENCIDO' ? 'Atrasado' : 'Pendente',
    collection_status: n.collection_status,
    last_collection_at: n.last_collection_at || undefined,
    next_collection_at: n.next_collection_at || undefined,
    promise_date: n.promise_date || undefined,
    promise_amount: n.promise_amount || undefined,
    parcel_number: n.parcel_number,
    total_parcels: n.total_parcels,
    moto_details: n.moto_details,
    days_overdue: n.days_overdue,
    is_overdue: n.is_overdue,
    is_due_today: n.is_due_today
  }))
});

const authHeaders = () => ({
  'Content-Type': 'application/json',
  'Authorization': `Bearer ${localStorage.getItem('token') || ''}`
});

export const UnifiedFinancialModule: React.FC<UnifiedFinancialModuleProps> = ({
  companyData = {},
  companyLogo = null,
  localApi,
  fetchData,
  currentUser,
  initialSubTab = 'visao_geral'
}) => {
  const [activeTab, setActiveTab] = useState<FinancialSubTab>(initialSubTab);

  useEffect(() => {
    if (initialSubTab) setActiveTab(initialSubTab);
  }, [initialSubTab]);

  // User permissions
  const userRole = String(currentUser?.role || '').toUpperCase();
  const canManageFinancial =
    userRole === 'ADMIN' || userRole === 'ADMINISTRADOR' || userRole === 'GERENTE' || userRole === 'FINANCEIRO';
  const canCollect = canManageFinancial || userRole === 'VENDEDOR' || userRole === 'ATENDENTE' || userRole === 'BALCAO';

  // Core unified state (SINGLE SOURCE OF TRUTH from /api/financial/*)
  const [overview, setOverview] = useState<FinancialOverviewData | null>(null);
  const [receivables, setReceivables] = useState<CustomerFinancialGroup[]>([]);
  const [payments, setPayments] = useState<PaymentHistoryItem[]>([]);
  const [cashflow, setCashflow] = useState<CashFlowData | null>(null);
  const [reportsData, setReportsData] = useState<any>(null);
  const [accountsPayable, setAccountsPayable] = useState<any[]>([]);
  const [collectionSettings, setCollectionSettings] = useState<CollectionSettingsV4 | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [dueTodayCount, setDueTodayCount] = useState<number>(0);
  const [dueTodayRefreshTick, setDueTodayRefreshTick] = useState<number>(0);

  useEffect(() => {
    fetch('/api/financial/due-today?preset=hoje', { headers: authHeaders() })
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (data?.kpis) setDueTodayCount(Number(data.kpis.customers_due_today_count || 0));
      })
      .catch(() => {});
  }, [dueTodayRefreshTick]);

  // Filters: Contas a Receber
  const [recSearch, setRecSearch] = useState('');
  const [recStatusFilter, setRecStatusFilter] = useState<'todos' | 'em_aberto' | 'parcial' | 'vencidos' | 'a_vencer' | 'quitados'>('todos');
  const [recSort, setRecSort] = useState<'az' | 'za' | 'maior_divida' | 'maior_atraso'>('az');
  const [expandedCustomers, setExpandedCustomers] = useState<Record<number, boolean>>({});

  // Filters: Central de Cobranças
  const [cobSearch, setCobSearch] = useState('');
  const [cobFilter, setCobFilter] = useState<'todos' | 'vencidos' | 'parcial' | 'a_vencer' | 'bloqueados'>('todos');

  // Filters: Histórico de Recebimentos
  const [histSearch, setHistSearch] = useState('');
  const [histMethod, setHistMethod] = useState('todos');
  const [histStatus, setHistStatus] = useState('todos');
  const [histStart, setHistStart] = useState('');
  const [histEnd, setHistEnd] = useState('');

  // Filters: Fluxo de Caixa
  const [cashMethodFilter, setCashMethodFilter] = useState('todos');
  const [cashCategoryFilter, setCashCategoryFilter] = useState('todos');
  const [cashStart, setCashStart] = useState('');
  const [cashEnd, setCashEnd] = useState('');

  // Filters: Relatórios
  const [repStart, setRepStart] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
  });
  const [repEnd, setRepEnd] = useState(() => new Date().toISOString().split('T')[0]);

  // Unified Modals
  const [receiveModalState, setReceiveModalState] = useState<{
    isOpen: boolean;
    customerId: number | null;
    creditId: number | null;
  }>({ isOpen: false, customerId: null, creditId: null });
  const [receiptModalData, setReceiptModalData] = useState<PaymentReceiptData | null>(null);
  const [reverseTarget, setReverseTarget] = useState<PaymentHistoryItem | null>(null);

  // Cobrança Modals
  const [waCustomer, setWaCustomer] = useState<LegacyDebtGroup | null>(null);
  const [waNotes, setWaNotes] = useState<any[]>([]);
  const [isBatchWaOpen, setIsBatchWaOpen] = useState(false);
  const [negotiateCustomer, setNegotiateCustomer] = useState<LegacyDebtGroup | null>(null);
  const [historyCustomer, setHistoryCustomer] = useState<LegacyDebtGroup | null>(null);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  // Contas a Pagar State
  const [payableSearch, setPayableSearch] = useState('');
  const [payableFilter, setPayableFilter] = useState<'todos' | 'pendentes' | 'vencidos' | 'pagos'>('todos');
  const [isPayableModalOpen, setIsPayableModalOpen] = useState(false);
  const [editingPayableId, setEditingPayableId] = useState<number | null>(null);
  const [isParsingBoleto, setIsParsingBoleto] = useState(false);
  const [payableForm, setPayableForm] = useState({
    fornecedor: '',
    valor: '',
    due_date: new Date().toISOString().split('T')[0],
    linha_digitavel: '',
    codigo_pix: ''
  });

  // Fluxo de Caixa Modals
  const [isCashSessionModalOpen, setIsCashSessionModalOpen] = useState(false);
  const [openingBalanceInput, setOpeningBalanceInput] = useState('');
  const [cashSessionNotes, setCashSessionNotes] = useState('');
  const [isCashTxModalOpen, setIsCashTxModalOpen] = useState(false);
  const [cashTxForm, setCashTxForm] = useState({
    type: 'Entrada' as 'Entrada' | 'Saída',
    payment_method: 'Dinheiro',
    amount: '',
    description: ''
  });

  const todayYMD = useMemo(() => new Date().toISOString().split('T')[0], []);

  const loadAllFinancialData = useCallback(async () => {
    setIsLoading(true);
    try {
      const headers = authHeaders();
      const [ovRes, recRes, payRes, cfRes, apRes, setRes] = await Promise.all([
        fetch('/api/financial/overview', { headers }).then(r => r.ok ? r.json() : null).catch(() => null),
        fetch('/api/financial/receivables?includePaid=true&sort=az', { headers }).then(r => r.ok ? r.json() : []).catch(() => []),
        fetch('/api/financial/payments?limit=250', { headers }).then(r => r.ok ? r.json() : []).catch(() => []),
        fetch('/api/financial/cashflow', { headers }).then(r => r.ok ? r.json() : null).catch(() => null),
        fetch('/api/accounts_payable', { headers }).then(r => r.ok ? r.json() : []).catch(() => []),
        fetch('/api/collections/settings-v4', { headers }).then(r => r.ok ? r.json() : null).catch(() => null)
      ]);

      if (ovRes) setOverview(ovRes);
      if (Array.isArray(recRes)) setReceivables(recRes);
      if (Array.isArray(payRes)) setPayments(payRes);
      if (cfRes) setCashflow(cfRes);
      if (Array.isArray(apRes)) setAccountsPayable(apRes);
      if (setRes) setCollectionSettings(setRes);
    } catch (err) {
      console.error('[UnifiedFinancialModule] Erro ao carregar dados:', err);
    } finally {
      setIsLoading(false);
    }
  }, []);

  const loadReports = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (repStart) params.set('startDate', repStart);
      if (repEnd) params.set('endDate', repEnd);
      const res = await fetch(`/api/financial/reports?${params.toString()}`, { headers: authHeaders() });
      if (res.ok) setReportsData(await res.json());
    } catch (e) {}
  }, [repStart, repEnd]);

  useEffect(() => {
    loadAllFinancialData();
  }, [loadAllFinancialData]);

  useEffect(() => {
    if (activeTab === 'relatorios') {
      loadReports();
    }
  }, [activeTab, loadReports]);

  // Synchronized global refresh after any financial mutation
  const handleRefreshAll = useCallback(async () => {
    await loadAllFinancialData();
    if (activeTab === 'relatorios') await loadReports();
    fetchData(); // Refreshes sales, customers, credit in parent app simultaneously!
  }, [loadAllFinancialData, loadReports, activeTab, fetchData]);

  const openReceivePayment = (customerId: number | null = null, creditId: number | null = null) => {
    setReceiveModalState({ isOpen: true, customerId, creditId });
  };

  const handleOpenReceiptByPaymentId = async (paymentId: number) => {
    try {
      const res = await fetch(`/api/financial/payments/${paymentId}/receipt`, { headers: authHeaders() });
      if (!res.ok) throw new Error('Erro ao carregar comprovante');
      const data = await res.json();
      setReceiptModalData(data);
    } catch (e: any) {
      alert(e.message || 'Erro ao abrir comprovante.');
    }
  };

  // Filtered Contas a Receber (A-Z default)
  const filteredReceivables = useMemo(() => {
    let list = [...receivables];
    if (recStatusFilter === 'quitados') {
      list = list.filter(g => g.open_notes_count === 0 && g.paid_notes_count > 0);
    } else if (recStatusFilter === 'em_aberto') {
      list = list.filter(g => g.total_balance > 0);
    } else if (recStatusFilter === 'parcial') {
      list = list.filter(g => g.partial_notes_count > 0);
    } else if (recStatusFilter === 'vencidos') {
      list = list.filter(g => g.has_overdue && g.total_balance > 0);
    } else if (recStatusFilter === 'a_vencer') {
      list = list.filter(g => !g.has_overdue && g.total_balance > 0);
    } else {
      // 'todos': show open debts + paid if searching
      if (!recSearch.trim()) {
        list = list.filter(g => g.total_balance > 0 || g.paid_notes_count > 0);
      }
    }

    if (recSearch.trim()) {
      const q = normalizeSearch(recSearch);
      const digits = recSearch.replace(/\D/g, '');
      list = list.filter(g =>
        normalizeSearch(g.customer_name).includes(q) ||
        matchesInitials(g.customer_name, q) ||
        (g.nickname && normalizeSearch(g.nickname).includes(q)) ||
        (digits.length >= 2 && (g.whatsapp.replace(/\D/g, '').includes(digits) || g.phone.replace(/\D/g, '').includes(digits) || g.cpf.replace(/\D/g, '').includes(digits))) ||
        g.notes.some(n => normalizeSearch(n.identifier).includes(q) || normalizeSearch(n.sale_id || '').includes(q))
      );
    }

    list.sort((a, b) => {
      if (recSort === 'za') return b.customer_name.localeCompare(a.customer_name, 'pt-BR', { sensitivity: 'base' });
      if (recSort === 'maior_divida') return b.total_balance - a.total_balance || a.customer_name.localeCompare(b.customer_name, 'pt-BR');
      if (recSort === 'maior_atraso') return b.max_overdue_days - a.max_overdue_days || b.total_overdue - a.total_overdue;
      return a.customer_name.localeCompare(b.customer_name, 'pt-BR', { sensitivity: 'base' });
    });

    return list;
  }, [receivables, recStatusFilter, recSearch, recSort]);

  // Filtered Central de Cobranças (strictly reading from unified `receivables`!)
  const filteredCobrancas = useMemo(() => {
    let list = receivables.filter(g => g.total_balance > 0);
    if (cobFilter === 'vencidos') list = list.filter(g => g.has_overdue);
    else if (cobFilter === 'parcial') list = list.filter(g => g.partial_notes_count > 0);
    else if (cobFilter === 'a_vencer') list = list.filter(g => !g.has_overdue);
    else if (cobFilter === 'bloqueados') list = list.filter(g => g.blocked_for_sales);

    if (cobSearch.trim()) {
      const q = normalizeSearch(cobSearch);
      const digits = cobSearch.replace(/\D/g, '');
      list = list.filter(g =>
        normalizeSearch(g.customer_name).includes(q) ||
        matchesInitials(g.customer_name, q) ||
        (g.nickname && normalizeSearch(g.nickname).includes(q)) ||
        (digits.length >= 2 && (g.whatsapp.replace(/\D/g, '').includes(digits) || g.phone.replace(/\D/g, '').includes(digits)))
      );
    }

    return list.sort((a, b) => a.customer_name.localeCompare(b.customer_name, 'pt-BR', { sensitivity: 'base' }));
  }, [receivables, cobFilter, cobSearch]);

  // Filtered Payment History
  const filteredPayments = useMemo(() => {
    return payments.filter(p => {
      if (histMethod !== 'todos' && p.payment_method !== histMethod) return false;
      if (histStatus !== 'todos' && p.status !== histStatus) return false;
      if (histStart && p.payment_date < histStart) return false;
      if (histEnd && p.payment_date > histEnd) return false;
      if (histSearch.trim()) {
        const q = normalizeSearch(histSearch);
        const match =
          normalizeSearch(p.customer_name).includes(q) ||
          normalizeSearch(p.receipt_number).includes(q) ||
          normalizeSearch(p.received_by).includes(q) ||
          normalizeSearch(p.observation).includes(q) ||
          p.allocations.some(a => normalizeSearch(a.note_identifier).includes(q));
        if (!match) return false;
      }
      return true;
    });
  }, [payments, histMethod, histStatus, histStart, histEnd, histSearch]);

  // Filtered Cash Flow Transactions
  const filteredCashTxs = useMemo(() => {
    const list = cashflow?.transactions || [];
    return list.filter(t => {
      if (cashMethodFilter !== 'todos' && t.payment_method !== cashMethodFilter) return false;
      if (cashCategoryFilter !== 'todos' && t.category !== cashCategoryFilter) return false;
      const d = (t.created_at || '').slice(0, 10);
      if (cashStart && d < cashStart) return false;
      if (cashEnd && d > cashEnd) return false;
      return true;
    });
  }, [cashflow, cashMethodFilter, cashCategoryFilter, cashStart, cashEnd]);

  // Filtered Accounts Payable (A-Z supplier default)
  const filteredPayables = useMemo(() => {
    return [...accountsPayable]
      .filter(item => {
        if (payableFilter === 'pendentes') return item.status !== 'Pago';
        if (payableFilter === 'pagos') return item.status === 'Pago';
        if (payableFilter === 'vencidos') return item.status !== 'Pago' && item.due_date < todayYMD;
        return true;
      })
      .filter(item => {
        if (!payableSearch.trim()) return true;
        const q = normalizeSearch(payableSearch);
        return normalizeSearch(item.fornecedor).includes(q) || normalizeSearch(item.linha_digitavel).includes(q);
      })
      .sort((a, b) => (a.fornecedor || '').localeCompare(b.fornecedor || '', 'pt-BR', { sensitivity: 'base' }));
  }, [accountsPayable, payableFilter, payableSearch, todayYMD]);

  // Toggle Credit Block in Central de Cobranças
  const handleToggleBlockCustomer = async (group: CustomerFinancialGroup) => {
    const actionLabel = group.blocked_for_sales ? 'DESBLOQUEAR' : 'BLOQUEAR';
    if (!confirm(`Deseja ${actionLabel} o crédito de ${group.customer_name}?`)) return;
    try {
      const res = await fetch(`/api/customers/${group.customer_id}/toggle-block`, {
        method: 'PUT',
        headers: authHeaders(),
        body: JSON.stringify({
          reason: group.blocked_for_sales ? null : 'Bloqueio manual pela Central de Cobranças'
        })
      });
      if (!res.ok) throw new Error('Erro ao alterar bloqueio');
      await handleRefreshAll();
    } catch (e: any) {
      alert(e.message);
    }
  };

  // Print Nota Promissória using REMAINING balance (NEVER original amount when partially paid!)
  const handlePrintPromissory = (note: ReceivableNote) => {
    const win = window.open('', '_blank');
    if (!win) return;
    const storeName = companyData?.razaoSocial || companyData?.nomeFantasia || 'KOMBAT MOTO PEÇAS';
    const val = note.balance > 0 ? note.balance : note.original_value;
    win.document.write(`
      <html><head><title>Promissória - ${note.customer_name}</title></head>
      <body onload="window.print()" style="font-family:serif;max-width:840px;margin:40px auto;padding:32px;border:3px solid #000;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:24px;">
          <div>${companyLogo ? `<img src="${companyLogo}" style="max-height:60px;" />` : `<strong>${storeName}</strong>`}</div>
          <div style="font-size:20px;font-weight:bold;">Nº ${note.identifier}</div>
        </div>
        <h1 style="text-align:center;margin:0 0 8px 0;">NOTA PROMISSÓRIA</h1>
        <p style="text-align:center;margin:0 0 28px 0;">Vencimento: <strong>${formatDateBRSafe(note.due_date)}</strong> • Valor Restante: <strong>${formatMoneyBRL(val)}</strong></p>
        <p style="font-size:18px;line-height:1.9;text-align:justify;">
          Aos <strong>${formatDateBRSafe(note.due_date)}</strong> pagarei por esta via única de NOTA PROMISSÓRIA a
          <strong>${storeName}</strong>, CNPJ <strong>${companyData?.cnpj || '12.802.931/0001-92'}</strong>, ou à sua ordem, a quantia de
          <strong>${formatMoneyBRL(val)}</strong> (valor original ${formatMoneyBRL(note.original_value)}, já recebido ${formatMoneyBRL(note.paid_value)}), pagável em <strong>Andirá - PR</strong>.
        </p>
        <div style="margin-top:60px;display:flex;justify-content:space-between;">
          <div>Emitente: <strong>${note.customer_name}</strong></div>
          <div style="border-top:1px solid #000;width:280px;text-align:center;padding-top:6px;">Assinatura do Emitente</div>
        </div>
      </body></html>
    `);
    win.document.close();
  };

  // Contas a Pagar CRUD
  const handleSavePayable = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = parseFloat(payableForm.valor.replace(',', '.'));
    if (!payableForm.fornecedor.trim() || !Number.isFinite(val) || val <= 0) {
      alert('Informe fornecedor e valor válido.');
      return;
    }
    try {
      const payload = {
        fornecedor: payableForm.fornecedor.trim(),
        valor: val,
        due_date: payableForm.due_date,
        linha_digitavel: payableForm.linha_digitavel.trim(),
        codigo_pix: payableForm.codigo_pix.trim(),
        status: 'Pendente'
      };
      if (editingPayableId) {
        await fetch(`/api/accounts_payable/${editingPayableId}`, {
          method: 'PUT',
          headers: authHeaders(),
          body: JSON.stringify(payload)
        });
      } else {
        await fetch('/api/accounts_payable', {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify(payload)
        });
      }
      setIsPayableModalOpen(false);
      setEditingPayableId(null);
      setPayableForm({ fornecedor: '', valor: '', due_date: todayYMD, linha_digitavel: '', codigo_pix: '' });
      await handleRefreshAll();
    } catch (err: any) {
      alert('Erro ao salvar conta a pagar: ' + err.message);
    }
  };

  const handleMarkPayablePaid = async (item: any) => {
    const method = prompt(
      `Confirmar pagamento de ${formatMoneyBRL(item.valor)} para ${item.fornecedor}?\n\nInforme a forma de pagamento (Pix, Dinheiro, Cartão de Débito ou Cartão de Crédito):`,
      item.codigo_pix ? 'Pix' : 'Dinheiro'
    );
    if (!method) return;
    try {
      await fetch(`/api/accounts_payable/${item.id}`, {
        method: 'PUT',
        headers: authHeaders(),
        body: JSON.stringify({
          ...item,
          status: 'Pago',
          paid_date: new Date().toISOString(),
          payment_method: method
        })
      });
      await handleRefreshAll();
    } catch (e: any) {
      alert(e.message);
    }
  };

  const handleCancelPayable = async (item: any) => {
    const reason = prompt(`Justificativa para cancelar a conta de ${item.fornecedor} (${formatMoneyBRL(item.valor)}):`);
    if (!reason || reason.trim().length < 3) return;
    try {
      const res = await fetch(`/api/accounts_payable/${item.id}/cancel`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ reason: reason.trim() })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro ao cancelar');
      await handleRefreshAll();
    } catch (e: any) {
      alert(e.message);
    }
  };

  const handleUploadBoleto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsParsingBoleto(true);
    try {
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const base64 = String(reader.result || '').split(',')[1];
          const res = await fetch('/api/public/parse-boleto', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ image: base64, mimeType: file.type, apiKey: localStorage.getItem('gemini_api_key') || undefined })
          });
          const data = await res.json();
          if (res.ok && data) {
            setPayableForm(prev => ({
              ...prev,
              fornecedor: data.fornecedor || prev.fornecedor,
              valor: data.valor ? String(data.valor) : prev.valor,
              due_date: data.due_date || prev.due_date,
              linha_digitavel: data.linha_digitavel || prev.linha_digitavel,
              codigo_pix: data.codigo_pix || prev.codigo_pix
            }));
          }
        } catch (err) {
          console.error(err);
        } finally {
          setIsParsingBoleto(false);
        }
      };
      reader.readAsDataURL(file);
    } catch (err) {
      setIsParsingBoleto(false);
    }
  };

  // Cash Session Open / Close & Manual Transaction
  const handleOpenCashSession = async (e: React.FormEvent) => {
    e.preventDefault();
    const opening = parseFloat(openingBalanceInput.replace(',', '.')) || 0;
    try {
      await fetch('/api/cash_sessions', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          opening_balance: opening,
          notes: cashSessionNotes,
          status: 'Aberto',
          opened_at: new Date().toISOString()
        })
      });
      setIsCashSessionModalOpen(false);
      setOpeningBalanceInput('');
      setCashSessionNotes('');
      await handleRefreshAll();
    } catch (err: any) {
      alert(err.message);
    }
  };

  const handleCloseCashSession = async () => {
    if (!cashflow?.active_session) return;
    if (!confirm(`Confirmar fechamento do caixa atual com saldo físico esperado de ${formatMoneyBRL(cashflow.by_method['Dinheiro']?.net || 0)}?`)) return;
    try {
      await fetch(`/api/cash_sessions/${cashflow.active_session.id}`, {
        method: 'PUT',
        headers: authHeaders(),
        body: JSON.stringify({
          closed_at: new Date().toISOString(),
          closing_balance: cashflow.by_method['Dinheiro']?.net || 0,
          expected_balance: cashflow.by_method['Dinheiro']?.net || 0,
          status: 'Fechado'
        })
      });
      await handleRefreshAll();
    } catch (err: any) {
      alert(err.message);
    }
  };

  const handleCreateCashTx = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = parseFloat(cashTxForm.amount.replace(',', '.'));
    if (!Number.isFinite(amt) || amt <= 0) {
      alert('Informe um valor válido.');
      return;
    }
    try {
      await fetch('/api/cash_transactions', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          session_id: cashflow?.active_session?.id || null,
          type: cashTxForm.type,
          payment_method: cashTxForm.payment_method,
          category: cashTxForm.type === 'Entrada' ? 'SUPRIMENTO' : 'SANGRIA',
          amount: amt,
          description: cashTxForm.description.trim() || (cashTxForm.type === 'Entrada' ? 'Suprimento de Caixa' : 'Sangria de Caixa'),
          date: new Date().toISOString()
        })
      });
      setIsCashTxModalOpen(false);
      setCashTxForm({ type: 'Entrada', payment_method: 'Dinheiro', amount: '', description: '' });
      await handleRefreshAll();
    } catch (err: any) {
      alert(err.message);
    }
  };

  // Export Financial Report to Excel
  const handleExportReportExcel = () => {
    const wb = XLSX.utils.book_new();
    const debtorsSheet = XLSX.utils.json_to_sheet(
      receivables.filter(g => g.total_balance > 0).map(g => ({
        Cliente: g.customer_name,
        Telefone: g.whatsapp || g.phone,
        'Notas em Aberto': g.open_notes_count,
        'Valor Original (R$)': g.total_original,
        'Já Recebido (R$)': g.total_paid,
        'Saldo Restante (R$)': g.total_balance,
        'Vencido (R$)': g.total_overdue,
        'Dias Atraso': g.max_overdue_days,
        'Status Crédito': g.credit_status
      }))
    );
    XLSX.utils.book_append_sheet(wb, debtorsSheet, 'Contas a Receber');

    const paymentsSheet = XLSX.utils.json_to_sheet(
      payments.map(p => ({
        Comprovante: p.receipt_number,
        Data: formatDateBRSafe(p.payment_date),
        Cliente: p.customer_name,
        'Valor Recebido (R$)': p.amount,
        'Valor Estornado (R$)': p.reversed_amount,
        'Forma Pagamento': p.payment_method,
        'Saldo Anterior (R$)': p.balance_before,
        'Saldo Posterior (R$)': p.balance_after,
        Responsável: p.received_by,
        Status: p.status,
        Observações: p.observation
      }))
    );
    XLSX.utils.book_append_sheet(wb, paymentsSheet, 'Histórico Recebimentos');

    XLSX.writeFile(wb, `Relatorio_Financeiro_Kombat_${todayYMD}.xlsx`);
  };

  const TABS: Array<{ id: FinancialSubTab; label: string; icon: React.ReactNode; badge?: number }> = [
    { id: 'visao_geral', label: 'Visão geral', icon: <BarChart3 size={16} /> },
    { id: 'receber', label: 'Contas a receber', icon: <ArrowDownCircle size={16} />, badge: overview?.open_notes_count || 0 },
    { id: 'pagar', label: 'Contas a pagar', icon: <ArrowUpCircle size={16} />, badge: accountsPayable.filter(a => a.status !== 'Pago').length },
    { id: 'cobrancas', label: 'Central de cobranças', icon: <MessageCircle size={16} />, badge: overview?.overdue_customers_count || 0 },
    { id: 'historico', label: 'Histórico de recebimentos', icon: <Receipt size={16} /> },
    { id: 'caixa', label: 'Fluxo de caixa', icon: <Wallet size={16} /> },
    { id: 'relatorios', label: 'Relatórios financeiros', icon: <FileSpreadsheet size={16} /> },
    { id: 'taxas', label: 'Taxas e pagamentos', icon: <CreditCard size={16} /> },
    { id: 'vencimentos_dia', label: 'Vencimentos do Dia', icon: <Calendar size={16} />, badge: dueTodayCount },
    { id: 'fechamento_clientes', label: 'Fechamento de Clientes', icon: <FileText size={16} /> }
  ];

  const pixKey = collectionSettings?.pix_key || companyData?.cnpj || companyData?.telefone || '12.802.931/0001-92';

  return (
    <div className="space-y-6 pb-10">
      {/* Top Unified Header + Primary RECEBER PAGAMENTO CTA */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-rose-600 text-white flex items-center justify-center shadow-lg shadow-rose-600/20">
              <Wallet size={22} />
            </div>
            <div>
              <h1 className="text-xl font-black text-slate-900 dark:text-white tracking-tight">FINANCEIRO</h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Módulo unificado — Contas a Receber, Cobranças, Fluxo de Caixa, Histórico e Relatórios em fonte única
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleRefreshAll}
            disabled={isLoading}
            className="px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-bold flex items-center gap-1.5"
          >
            <RefreshCw size={15} className={isLoading ? 'animate-spin' : ''} /> Atualizar
          </button>
          {canCollect && (
            <button
              type="button"
              onClick={() => openReceivePayment(null, null)}
              className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-sm flex items-center gap-2 shadow-lg shadow-emerald-600/25 transition-all"
            >
              <DollarSign size={18} /> RECEBER PAGAMENTO
            </button>
          )}
        </div>
      </div>

      {/* 7 Unified Navigation Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-thin">
        {TABS.map(tab => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`px-4 py-2.5 rounded-xl font-bold text-xs whitespace-nowrap flex items-center gap-2 transition-all border ${
                active
                  ? 'bg-rose-600 text-white border-rose-600 shadow-md shadow-rose-600/20'
                  : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
              {tab.badge !== undefined && tab.badge > 0 && (
                <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${
                  active ? 'bg-white/20 text-white' : 'bg-rose-100 text-rose-700 dark:bg-rose-900/50 dark:text-rose-300'
                }`}>
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* ================================================================= */}
      {/* ABA 1: VISÃO GERAL                                                */}
      {/* ================================================================= */}
      {activeTab === 'visao_geral' && (
        <div className="space-y-6">
          {/* 6 Mandatory Financial KPIs (Section 12) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm">
              <div className="flex items-center justify-between text-xs font-bold uppercase text-slate-500">
                <span>Total a Receber</span>
                <DollarSign size={18} className="text-blue-500" />
              </div>
              <div className="text-2xl font-black text-slate-900 dark:text-white mt-2">
                {formatMoneyBRL(overview?.total_receivable || 0)}
              </div>
              <div className="text-xs text-slate-500 mt-1">
                {overview?.total_customers_with_debt || 0} cliente(s) • {overview?.open_notes_count || 0} nota(s) em aberto
                {(overview?.partial_notes_count || 0) > 0 && (
                  <span className="ml-1.5 text-amber-600 font-bold">({overview?.partial_notes_count} parcial)</span>
                )}
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-900/60 rounded-2xl p-5 shadow-sm">
              <div className="flex items-center justify-between text-xs font-bold uppercase text-rose-600 dark:text-rose-400">
                <span>Total Vencido</span>
                <AlertTriangle size={18} className="text-rose-500" />
              </div>
              <div className="text-2xl font-black text-rose-600 dark:text-rose-400 mt-2">
                {formatMoneyBRL(overview?.total_overdue || 0)}
              </div>
              <div className="text-xs text-slate-500 mt-1">
                {overview?.overdue_customers_count || 0} cliente(s) inadimplente(s) • {overview?.blocked_customers_count || 0} bloqueado(s)
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm">
              <div className="flex items-center justify-between text-xs font-bold uppercase text-blue-600 dark:text-blue-400">
                <span>Total a Vencer</span>
                <Clock size={18} className="text-blue-500" />
              </div>
              <div className="text-2xl font-black text-blue-600 dark:text-blue-400 mt-2">
                {formatMoneyBRL(overview?.total_upcoming || 0)}
              </div>
              <div className="text-xs text-slate-500 mt-1">
                Vence hoje: <strong className="text-amber-600">{formatMoneyBRL(overview?.total_due_today || 0)}</strong>
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-900/60 rounded-2xl p-5 shadow-sm">
              <div className="flex items-center justify-between text-xs font-bold uppercase text-emerald-600 dark:text-emerald-400">
                <span>Recebimentos de Hoje</span>
                <CheckCircle size={18} className="text-emerald-500" />
              </div>
              <div className="text-2xl font-black text-emerald-600 dark:text-emerald-400 mt-2">
                {formatMoneyBRL(overview?.received_today || 0)}
              </div>
              <div className="text-xs text-slate-500 mt-1">
                Baixas de crediário hoje: <strong>{formatMoneyBRL(overview?.received_today_debts || 0)}</strong> ({overview?.received_today_count || 0} recibo(s))
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-900/60 rounded-2xl p-5 shadow-sm">
              <div className="flex items-center justify-between text-xs font-bold uppercase text-emerald-700 dark:text-emerald-400">
                <span>Recebimentos do Mês</span>
                <TrendingUp size={18} className="text-emerald-500" />
              </div>
              <div className="text-2xl font-black text-emerald-600 dark:text-emerald-400 mt-2">
                {formatMoneyBRL(overview?.received_month || 0)}
              </div>
              <div className="text-xs text-slate-500 mt-1">
                Baixas de crediário no mês: <strong>{formatMoneyBRL(overview?.received_month_debts || 0)}</strong> ({overview?.received_month_count || 0} recibo(s))
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-900/60 rounded-2xl p-5 shadow-sm">
              <div className="flex items-center justify-between text-xs font-bold uppercase text-amber-700 dark:text-amber-400">
                <span>Contas a Pagar</span>
                <ArrowUpCircle size={18} className="text-amber-500" />
              </div>
              <div className="text-2xl font-black text-amber-600 dark:text-amber-400 mt-2">
                {formatMoneyBRL(overview?.total_payable_pending || 0)}
              </div>
              <div className="text-xs text-slate-500 mt-1">
                Vencidas: <strong className="text-rose-600">{formatMoneyBRL(overview?.total_payable_overdue || 0)}</strong>
              </div>
            </div>
          </div>

          {/* Cash Breakdown by Payment Method + Aging */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
              <h3 className="text-sm font-black text-slate-900 dark:text-white mb-4 flex items-center gap-2">
                <Wallet size={17} className="text-emerald-600" /> Disponibilidades por Forma de Pagamento
              </h3>
              <div className="grid grid-cols-2 gap-3">
                {(['Dinheiro', 'Pix', 'Cartão de Débito', 'Cartão de Crédito'] as const).map(method => {
                  const data = overview?.cash_by_method?.[method] || { inflow: 0, outflow: 0, net: 0, count: 0 };
                  return (
                    <div key={method} className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                      <div className="text-xs font-bold text-slate-500 flex items-center gap-1.5">
                        {method === 'Dinheiro' ? <Banknote size={14} className="text-emerald-600" /> : method === 'Pix' ? <QrCode size={14} className="text-teal-500" /> : <CreditCard size={14} className="text-indigo-500" />}
                        <span>{method}</span>
                      </div>
                      <div className="text-lg font-black text-slate-900 dark:text-white mt-1">{formatMoneyBRL(data.net)}</div>
                      <div className="text-[11px] text-slate-500">
                        Entr.: {formatMoneyBRL(data.inflow)} • Saíd.: {formatMoneyBRL(data.outflow)}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
              <h3 className="text-sm font-black text-slate-900 dark:text-white mb-4 flex items-center gap-2">
                <AlertTriangle size={17} className="text-rose-600" /> Faixas de Atraso (Aging de Inadimplência)
              </h3>
              <div className="grid grid-cols-2 gap-3">
                {[
                  { label: '1 a 15 dias', value: overview?.aging?.d1_15 || 0, cls: 'text-amber-600' },
                  { label: '16 a 30 dias', value: overview?.aging?.d16_30 || 0, cls: 'text-orange-600' },
                  { label: '31 a 60 dias', value: overview?.aging?.d31_60 || 0, cls: 'text-rose-600' },
                  { label: 'Acima de 60 dias', value: overview?.aging?.d60_plus || 0, cls: 'text-rose-700' }
                ].map(b => (
                  <div key={b.label} className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                    <div className="text-xs font-bold text-slate-500">{b.label}</div>
                    <div className={`text-lg font-black mt-1 ${b.cls}`}>{formatMoneyBRL(b.value)}</div>
                  </div>
                ))}
              </div>
              <div className="mt-4 flex flex-wrap gap-2">
                <button type="button" onClick={() => setActiveTab('cobrancas')} className="text-xs font-bold text-rose-600 hover:underline">
                  Ir para Central de Cobranças →
                </button>
                <span className="text-slate-300">|</span>
                <button type="button" onClick={() => setActiveTab('historico')} className="text-xs font-bold text-emerald-600 hover:underline">
                  Ver Histórico de Recebimentos →
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* ABA 2: CONTAS A RECEBER (CONTA CORRENTE INDIVIDUAL POR CLIENTE)   */}
      {/* ================================================================= */}
      {activeTab === 'receber' && (
        <div className="space-y-4">
          {/* Search & Filters */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 flex flex-col lg:flex-row gap-3 items-stretch lg:items-center justify-between">
            <div className="relative flex-1">
              <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={recSearch}
                onChange={e => setRecSearch(e.target.value)}
                placeholder="Pesquisar cliente por nome, iniciais (ex: JS), apelido, telefone ou nº da nota..."
                className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-rose-500"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {([
                { id: 'todos', label: 'Todos' },
                { id: 'em_aberto', label: 'Em aberto' },
                { id: 'parcial', label: 'Parciais' },
                { id: 'vencidos', label: 'Vencidos' },
                { id: 'a_vencer', label: 'A vencer' },
                { id: 'quitados', label: 'Quitados' }
              ] as const).map(f => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setRecStatusFilter(f.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                    recStatusFilter === f.id
                      ? 'bg-slate-900 dark:bg-rose-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  {f.label}
                </button>
              ))}

              <select
                value={recSort}
                onChange={e => setRecSort(e.target.value as any)}
                className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200"
              >
                <option value="az">Ordem Alfabética (A–Z)</option>
                <option value="za">Ordem Alfabética (Z–A)</option>
                <option value="maior_divida">Maior Saldo Devedor</option>
                <option value="maior_atraso">Maior Atraso</option>
              </select>
            </div>
          </div>

          {/* Customer List (Alphabetical A-Z default) */}
          <div className="space-y-3">
            {filteredReceivables.length === 0 ? (
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-12 text-center text-slate-500">
                Nenhum cliente encontrado com os filtros selecionados.
              </div>
            ) : (
              filteredReceivables.map(group => {
                const isExpanded = !!expandedCustomers[group.customer_id];
                const isAllPaid = group.total_balance <= 0;
                const borderAccent = isAllPaid
                  ? 'border-l-4 border-l-emerald-500'
                  : group.has_overdue
                    ? 'border-l-4 border-l-rose-500'
                    : group.partial_notes_count > 0
                      ? 'border-l-4 border-l-amber-500'
                      : 'border-l-4 border-l-blue-500';

                return (
                  <div
                    key={group.customer_id}
                    className={`bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 ${borderAccent} rounded-2xl shadow-sm overflow-hidden`}
                  >
                    {/* Customer Summary Row */}
                    <div className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                      <div
                        className="flex items-start gap-3 cursor-pointer flex-1"
                        onClick={() => setExpandedCustomers(prev => ({ ...prev, [group.customer_id]: !prev[group.customer_id] }))}
                      >
                        <button type="button" className="mt-0.5 p-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                          {isExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                        </button>
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-black text-slate-900 dark:text-white text-base">{group.customer_name}</span>
                            {group.nickname && <span className="text-xs text-slate-400">({group.nickname})</span>}
                            {isAllPaid && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300">
                                Quitado
                              </span>
                            )}
                            {group.partial_notes_count > 0 && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
                                Pagamento Parcial
                              </span>
                            )}
                            {group.has_overdue && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300">
                                Vencido ({group.max_overdue_days}d)
                              </span>
                            )}
                            {group.blocked_for_sales && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-600 text-white flex items-center gap-1">
                                <Lock size={10} /> Crédito Bloqueado
                              </span>
                            )}
                            {group.billing_day && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                Dia fixo: {String(group.billing_day).padStart(2, '0')}
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-slate-500 mt-0.5">
                            Tel: {group.whatsapp || group.phone || 'Não informado'} • {group.open_notes_count} em aberto / {group.notes.length} total
                            {group.last_payment_at && ` • Último pag.: ${formatDateBRSafe(group.last_payment_at)}`}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-4">
                        <div className="grid grid-cols-3 gap-3 text-right text-xs">
                          <div>
                            <div className="text-[10px] uppercase text-slate-400 font-bold">Original</div>
                            <div className="font-bold text-slate-700 dark:text-slate-300">{formatMoneyBRL(group.total_original)}</div>
                          </div>
                          <div>
                            <div className="text-[10px] uppercase text-emerald-600 font-bold">Recebido</div>
                            <div className="font-bold text-emerald-600 dark:text-emerald-400">{formatMoneyBRL(group.total_paid)}</div>
                          </div>
                          <div>
                            <div className="text-[10px] uppercase text-rose-600 font-bold">Saldo Devedor</div>
                            <div className={`font-black text-sm ${group.total_balance > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600'}`}>
                              {formatMoneyBRL(group.total_balance)}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5">
                          {canCollect && group.total_balance > 0 && (
                            <button
                              type="button"
                              onClick={() => openReceivePayment(group.customer_id, null)}
                              className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center gap-1.5 shadow-sm"
                            >
                              <DollarSign size={14} /> Receber
                            </button>
                          )}
                          {group.total_balance > 0 && (
                            <button
                              type="button"
                              onClick={() => generateConsolidatedPDF(toLegacyDebtGroup(group), companyData)}
                              title="Imprimir Extrato Consolidado"
                              className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                            >
                              <Printer size={15} />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Expanded Individual Customer Conta Corrente (Notes & Payment History) */}
                    {isExpanded && (
                      <div className="border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-4">
                        <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                          <table className="w-full text-xs">
                            <thead className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 uppercase text-[10px]">
                              <tr>
                                <th className="px-3 py-2 text-left">Nota / Origem</th>
                                <th className="px-3 py-2 text-left">Emissão</th>
                                <th className="px-3 py-2 text-left">Vencimento</th>
                                <th className="px-3 py-2 text-right">Valor Original</th>
                                <th className="px-3 py-2 text-right">Recebido</th>
                                <th className="px-3 py-2 text-right">Saldo Devedor</th>
                                <th className="px-3 py-2 text-center">Situação Pag.</th>
                                <th className="px-3 py-2 text-center">Vencimento</th>
                                <th className="px-3 py-2 text-right">Ações</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                              {group.notes.map(note => (
                                <React.Fragment key={note.id}>
                                  <tr className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                                    <td className="px-3 py-2.5">
                                      <div className="font-bold text-slate-900 dark:text-white">{note.identifier}</div>
                                      <div className="text-[10px] text-slate-400">
                                        {note.origin_type}{note.total_parcels > 1 ? ` • Parcela ${note.parcel_number}/${note.total_parcels}` : ''}
                                        {note.moto_details ? ` • ${note.moto_details}` : ''}
                                      </div>
                                    </td>
                                    <td className="px-3 py-2.5 text-slate-600 dark:text-slate-300">{formatDateBRSafe(note.issue_date)}</td>
                                    <td className={`px-3 py-2.5 font-semibold ${note.is_overdue ? 'text-rose-600 dark:text-rose-400' : 'text-slate-700 dark:text-slate-300'}`}>
                                      {formatDateBRSafe(note.due_date)}
                                      {note.days_overdue > 0 && <span className="block text-[10px] text-rose-500">{note.days_overdue}d atraso</span>}
                                    </td>
                                    <td className="px-3 py-2.5 text-right font-semibold text-slate-700 dark:text-slate-300">
                                      {formatMoneyBRL(note.original_value)}
                                    </td>
                                    <td className="px-3 py-2.5 text-right font-bold text-emerald-600 dark:text-emerald-400">
                                      {formatMoneyBRL(note.paid_value)}
                                    </td>
                                    <td className={`px-3 py-2.5 text-right font-black ${note.balance > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600'}`}>
                                      {formatMoneyBRL(note.balance)}
                                    </td>
                                    <td className="px-3 py-2.5 text-center">
                                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                        note.payment_status === 'QUITADO'
                                          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300'
                                          : note.payment_status === 'PARCIALMENTE_PAGO'
                                            ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-300'
                                            : note.payment_status === 'CANCELADO'
                                              ? 'bg-slate-200 text-slate-500'
                                              : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                                      }`}>
                                        {PAYMENT_STATUS_LABEL[note.payment_status]}
                                      </span>
                                    </td>
                                    <td className="px-3 py-2.5 text-center">
                                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                        note.due_status === 'VENCIDO'
                                          ? 'bg-rose-100 text-rose-700 dark:bg-rose-900/50 dark:text-rose-300'
                                          : note.due_status === 'SEM_SALDO'
                                            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300'
                                            : 'bg-blue-100 text-blue-700 dark:bg-blue-900/50 dark:text-blue-300'
                                      }`}>
                                        {DUE_STATUS_LABEL[note.due_status]}
                                      </span>
                                    </td>
                                    <td className="px-3 py-2.5 text-right">
                                      <div className="flex items-center justify-end gap-1">
                                        {canCollect && note.balance > 0 && (
                                          <button
                                            type="button"
                                            onClick={() => openReceivePayment(group.customer_id, note.id)}
                                            className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px]"
                                          >
                                            Receber
                                          </button>
                                        )}
                                        {note.balance > 0 && (
                                          <button
                                            type="button"
                                            onClick={() => handlePrintPromissory(note)}
                                            title="Nota Promissória (Saldo Restante)"
                                            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-white"
                                          >
                                            <Printer size={13} />
                                          </button>
                                        )}
                                      </div>
                                    </td>
                                  </tr>
                                  {/* Per-note payment history */}
                                  {note.payments_history && note.payments_history.length > 0 && (
                                    <tr className="bg-slate-50/90 dark:bg-slate-950/60">
                                      <td colSpan={9} className="px-4 py-2">
                                        <div className="text-[11px] font-bold text-slate-500 mb-1">Histórico de pagamentos desta nota:</div>
                                        <div className="flex flex-wrap gap-2">
                                          {note.payments_history.map(ph => (
                                            <button
                                              key={ph.allocation_id}
                                              type="button"
                                              onClick={() => handleOpenReceiptByPaymentId(ph.payment_id)}
                                              className={`px-2.5 py-1 rounded-lg border text-[11px] flex items-center gap-1.5 transition-colors ${
                                                ph.status === 'ESTORNADO'
                                                  ? 'border-rose-200 bg-rose-50 dark:bg-rose-950/30 text-rose-600 line-through'
                                                  : 'border-emerald-200 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100'
                                              }`}
                                            >
                                              <Receipt size={12} />
                                              <span>{formatDateBRSafe(ph.payment_date)}</span>
                                              <strong>{formatMoneyBRL(ph.amount_applied)}</strong>
                                              <span>({ph.payment_method})</span>
                                              <span className="opacity-70">#{ph.receipt_number}</span>
                                            </button>
                                          ))}
                                        </div>
                                      </td>
                                    </tr>
                                  )}
                                </React.Fragment>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* ABA 3: CONTAS A PAGAR                                             */}
      {/* ================================================================= */}
      {activeTab === 'pagar' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 flex flex-col md:flex-row gap-3 items-stretch md:items-center justify-between">
            <div className="relative flex-1">
              <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={payableSearch}
                onChange={e => setPayableSearch(e.target.value)}
                placeholder="Buscar fornecedor ou linha digitável..."
                className="w-full pl-10 pr-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm text-slate-900 dark:text-white"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {(['todos', 'pendentes', 'vencidos', 'pagos'] as const).map(f => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setPayableFilter(f)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold capitalize ${
                    payableFilter === f
                      ? 'bg-slate-900 dark:bg-rose-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {f}
                </button>
              ))}
              <button
                type="button"
                onClick={() => {
                  setEditingPayableId(null);
                  setPayableForm({ fornecedor: '', valor: '', due_date: todayYMD, linha_digitavel: '', codigo_pix: '' });
                  setIsPayableModalOpen(true);
                }}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs flex items-center gap-1.5"
              >
                <Plus size={15} /> Nova Conta a Pagar
              </button>
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 uppercase text-[10px]">
                  <tr>
                    <th className="px-4 py-3 text-left">Fornecedor (A–Z)</th>
                    <th className="px-4 py-3 text-left">Vencimento</th>
                    <th className="px-4 py-3 text-right">Valor</th>
                    <th className="px-4 py-3 text-center">Status</th>
                    <th className="px-4 py-3 text-left">Boleto / PIX</th>
                    <th className="px-4 py-3 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {filteredPayables.length === 0 ? (
                    <tr><td colSpan={6} className="px-4 py-10 text-center text-slate-500">Nenhuma conta a pagar registrada.</td></tr>
                  ) : (
                    filteredPayables.map(item => {
                      const isOverdue = item.status !== 'Pago' && item.due_date < todayYMD;
                      return (
                        <tr key={item.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="px-4 py-3 font-bold text-slate-900 dark:text-white">{item.fornecedor}</td>
                          <td className={`px-4 py-3 font-semibold ${isOverdue ? 'text-rose-600' : 'text-slate-600 dark:text-slate-300'}`}>
                            {formatDateBRSafe(item.due_date)}
                          </td>
                          <td className="px-4 py-3 text-right font-black text-slate-900 dark:text-white">{formatMoneyBRL(item.valor)}</td>
                          <td className="px-4 py-3 text-center">
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              item.status === 'Pago'
                                ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300'
                                : isOverdue
                                  ? 'bg-rose-100 text-rose-700 dark:bg-rose-900/50 dark:text-rose-300'
                                  : 'bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-300'
                            }`}>
                              {item.status === 'Pago' ? 'Pago' : isOverdue ? 'Vencido' : 'Pendente'}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-slate-500 max-w-[200px] truncate">
                            {item.linha_digitavel || item.codigo_pix || '-'}
                            {(item.linha_digitavel || item.codigo_pix) && (
                              <button
                                type="button"
                                onClick={() => { navigator.clipboard.writeText(item.linha_digitavel || item.codigo_pix); alert('Copiado!'); }}
                                className="ml-1.5 text-blue-600 hover:underline"
                                title="Copiar código"
                              >
                                <Copy size={12} className="inline" />
                              </button>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <div className="flex items-center justify-end gap-1.5">
                              {item.status !== 'Pago' && (
                                <button
                                  type="button"
                                  onClick={() => handleMarkPayablePaid(item)}
                                  className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px]"
                                >
                                  Pagar
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingPayableId(item.id);
                                  setPayableForm({
                                    fornecedor: item.fornecedor || '',
                                    valor: String(item.valor || ''),
                                    due_date: (item.due_date || todayYMD).slice(0, 10),
                                    linha_digitavel: item.linha_digitavel || '',
                                    codigo_pix: item.codigo_pix || ''
                                  });
                                  setIsPayableModalOpen(true);
                                }}
                                className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-white"
                              >
                                <Edit2 size={13} />
                              </button>
                              {canManageFinancial && (
                                <button
                                  type="button"
                                  onClick={() => handleCancelPayable(item)}
                                  className="p-1.5 rounded-lg border border-rose-200 dark:border-rose-800 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                                  title="Cancelar Conta"
                                >
                                  <Trash2 size={13} />
                                </button>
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
        </div>
      )}

      {/* ================================================================= */}
      {/* ABA 4: CENTRAL DE COBRANÇAS (LEITURA DIRETA DE CONTAS A RECEBER)  */}
      {/* ================================================================= */}
      {activeTab === 'cobrancas' && (
        <div className="space-y-4">
          {/* Toolbar: Search + Filters + Cobrança em Lote + Configurações */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 flex flex-col lg:flex-row gap-3 items-stretch lg:items-center justify-between">
            <div className="relative flex-1">
              <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={cobSearch}
                onChange={e => setCobSearch(e.target.value)}
                placeholder="Pesquisar cliente para cobrança por nome, iniciais, apelido ou WhatsApp..."
                className="w-full pl-10 pr-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm text-slate-900 dark:text-white"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {([
                { id: 'todos', label: 'Todos em Aberto' },
                { id: 'vencidos', label: 'Vencidos' },
                { id: 'parcial', label: 'Parciais' },
                { id: 'a_vencer', label: 'A Vencer' },
                { id: 'bloqueados', label: 'Bloqueados' }
              ] as const).map(f => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setCobFilter(f.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold ${
                    cobFilter === f.id
                      ? 'bg-slate-900 dark:bg-rose-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {f.label}
                </button>
              ))}

              <button
                type="button"
                onClick={() => setIsBatchWaOpen(true)}
                className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center gap-1.5"
              >
                <Send size={14} /> Cobrança em Lote
              </button>
              {canManageFinancial && (
                <button
                  type="button"
                  onClick={() => setIsSettingsOpen(true)}
                  className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                  title="Configurações de Cobrança e Modelos WhatsApp"
                >
                  <Settings size={16} />
                </button>
              )}
            </div>
          </div>

          {/* Unified Collection Table (Section 9) */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 uppercase text-[10px]">
                  <tr>
                    <th className="px-3.5 py-3 text-left">Cliente (A–Z)</th>
                    <th className="px-3.5 py-3 text-left">Telefone</th>
                    <th className="px-3.5 py-3 text-center">Notas</th>
                    <th className="px-3.5 py-3 text-right">Original</th>
                    <th className="px-3.5 py-3 text-right">Já Recebido</th>
                    <th className="px-3.5 py-3 text-right">Saldo Restante</th>
                    <th className="px-3.5 py-3 text-center">Atraso</th>
                    <th className="px-3.5 py-3 text-left">Último Pag.</th>
                    <th className="px-3.5 py-3 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {filteredCobrancas.length === 0 ? (
                    <tr><td colSpan={9} className="px-4 py-12 text-center text-slate-500">Nenhum cliente pendente de cobrança.</td></tr>
                  ) : (
                    filteredCobrancas.map(group => {
                      const legacyGrp = toLegacyDebtGroup(group);
                      const openLegacyNotes = legacyGrp.notes.filter(n => n.balance > 0 && n.status !== 'Pago' && n.status !== 'Cancelado');
                      return (
                        <tr key={group.customer_id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="px-3.5 py-3">
                            <div className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5 flex-wrap">
                              <span>{group.customer_name}</span>
                              {group.blocked_for_sales && (
                                <span className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[9px] font-bold">BLOQUEADO</span>
                              )}
                              {group.partial_notes_count > 0 && (
                                <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-300 text-[9px] font-bold">PARCIAL</span>
                              )}
                            </div>
                            <div className="text-[10px] text-slate-400">
                              {group.billing_day ? `Dia fixo: todo dia ${String(group.billing_day).padStart(2, '0')}` : 'Sem dia fixo'}
                            </div>
                          </td>
                          <td className="px-3.5 py-3 text-slate-600 dark:text-slate-300">{group.whatsapp || group.phone || '-'}</td>
                          <td className="px-3.5 py-3 text-center font-bold">{group.open_notes_count}</td>
                          <td className="px-3.5 py-3 text-right text-slate-600 dark:text-slate-300">{formatMoneyBRL(group.total_original)}</td>
                          <td className="px-3.5 py-3 text-right font-bold text-emerald-600 dark:text-emerald-400">{formatMoneyBRL(group.total_paid)}</td>
                          <td className="px-3.5 py-3 text-right font-black text-rose-600 dark:text-rose-400 text-sm">{formatMoneyBRL(group.total_balance)}</td>
                          <td className="px-3.5 py-3 text-center">
                            {group.max_overdue_days > 0 ? (
                              <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 dark:bg-rose-900/50 dark:text-rose-300 font-bold text-[10px]">
                                {group.max_overdue_days} dia(s)
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-full bg-blue-100 text-blue-700 dark:bg-blue-900/50 dark:text-blue-300 font-bold text-[10px]">
                                Em dia
                              </span>
                            )}
                          </td>
                          <td className="px-3.5 py-3 text-slate-500">
                            {group.last_payment_at ? formatDateBRSafe(group.last_payment_at) : 'Sem registro'}
                          </td>
                          <td className="px-3.5 py-3 text-right">
                            <div className="flex items-center justify-end gap-1 flex-wrap">
                              <button
                                type="button"
                                onClick={() => { setWaCustomer(legacyGrp); setWaNotes(openLegacyNotes); }}
                                className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] flex items-center gap-1"
                                title="Cobrar Saldo Atualizado via WhatsApp"
                              >
                                <MessageCircle size={13} /> WhatsApp
                              </button>
                              {canCollect && (
                                <button
                                  type="button"
                                  onClick={() => openReceivePayment(group.customer_id, null)}
                                  className="px-2.5 py-1.5 rounded-lg bg-slate-900 dark:bg-rose-600 hover:opacity-90 text-white font-bold text-[11px] flex items-center gap-1"
                                >
                                  <DollarSign size={13} /> RECEBER
                                </button>
                              )}
                              {canManageFinancial && (
                                <button
                                  type="button"
                                  onClick={() => setNegotiateCustomer(legacyGrp)}
                                  title="Negociar / Parcelar Dívida"
                                  className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-indigo-600 dark:text-indigo-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                                >
                                  <Handshake size={14} />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setHistoryCustomer(legacyGrp)}
                                title="Histórico de Cobranças"
                                className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-white"
                              >
                                <Eye size={14} />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleToggleBlockCustomer(group)}
                                title={group.blocked_for_sales ? 'Desbloquear Crédito' : 'Bloquear Crédito'}
                                className={`p-1.5 rounded-lg border ${
                                  group.blocked_for_sales
                                    ? 'border-emerald-300 text-emerald-600 hover:bg-emerald-50'
                                    : 'border-rose-300 text-rose-600 hover:bg-rose-50'
                                }`}
                              >
                                {group.blocked_for_sales ? <Unlock size={14} /> : <Lock size={14} />}
                              </button>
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
        </div>
      )}

      {/* ================================================================= */}
      {/* ABA 5: HISTÓRICO DE RECEBIMENTOS (PERMANENTE + ESTORNO AUTORIZADO)*/}
      {/* ================================================================= */}
      {activeTab === 'historico' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 flex flex-wrap gap-2.5 items-center">
            <div className="relative flex-1 min-w-[220px]">
              <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={histSearch}
                onChange={e => setHistSearch(e.target.value)}
                placeholder="Buscar por cliente, nº comprovante, nota ou operador..."
                className="w-full pl-10 pr-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm text-slate-900 dark:text-white"
              />
            </div>
            <select value={histMethod} onChange={e => setHistMethod(e.target.value)} className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold">
              <option value="todos">Todas Formas</option>
              <option value="Pix">Pix</option>
              <option value="Dinheiro">Dinheiro</option>
              <option value="Cartão de Débito">Cartão de Débito</option>
              <option value="Cartão de Crédito">Cartão de Crédito</option>
            </select>
            <select value={histStatus} onChange={e => setHistStatus(e.target.value)} className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold">
              <option value="todos">Todos Status</option>
              <option value="ATIVO">Ativo</option>
              <option value="PARCIALMENTE_ESTORNADO">Parcialmente Estornado</option>
              <option value="ESTORNADO">Estornado</option>
            </select>
            <input type="date" value={histStart} onChange={e => setHistStart(e.target.value)} className="px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs" />
            <input type="date" value={histEnd} onChange={e => setHistEnd(e.target.value)} className="px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs" />
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 uppercase text-[10px]">
                  <tr>
                    <th className="px-3.5 py-3 text-left">Data / Horário</th>
                    <th className="px-3.5 py-3 text-left">Comprovante / Cliente</th>
                    <th className="px-3.5 py-3 text-right">Recebido</th>
                    <th className="px-3.5 py-3 text-center">Forma</th>
                    <th className="px-3.5 py-3 text-left">Notas Abatidas</th>
                    <th className="px-3.5 py-3 text-right">Saldo Ant. → Pós</th>
                    <th className="px-3.5 py-3 text-left">Responsável / Obs.</th>
                    <th className="px-3.5 py-3 text-center">Status</th>
                    <th className="px-3.5 py-3 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {filteredPayments.length === 0 ? (
                    <tr><td colSpan={9} className="px-4 py-12 text-center text-slate-500">Nenhum recebimento registrado ainda.</td></tr>
                  ) : (
                    filteredPayments.map(p => (
                      <tr key={p.id} className={`hover:bg-slate-50 dark:hover:bg-slate-800/40 ${p.status === 'ESTORNADO' ? 'opacity-65' : ''}`}>
                        <td className="px-3.5 py-3 whitespace-nowrap text-slate-600 dark:text-slate-300">
                          <div className="font-bold">{formatDateBRSafe(p.payment_date)}</div>
                          <div className="text-[10px] text-slate-400">{formatDateTimeBRSafe(p.created_at)}</div>
                        </td>
                        <td className="px-3.5 py-3">
                          <div className="font-bold text-slate-900 dark:text-white">{p.customer_name}</div>
                          <div className="text-[10px] font-mono text-slate-500">#{p.receipt_number}</div>
                        </td>
                        <td className="px-3.5 py-3 text-right">
                          <div className="font-black text-emerald-600 dark:text-emerald-400">{formatMoneyBRL(p.amount)}</div>
                          {p.reversed_amount > 0 && (
                            <div className="text-[10px] text-rose-600 font-bold">Estornado: {formatMoneyBRL(p.reversed_amount)}</div>
                          )}
                        </td>
                        <td className="px-3.5 py-3 text-center">
                          <span className="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 font-bold text-[11px]">{p.payment_method}</span>
                        </td>
                        <td className="px-3.5 py-3 max-w-[220px]">
                          <div className="flex flex-wrap gap-1">
                            {p.allocations.map(a => (
                              <span key={a.id} className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-semibold">
                                {a.note_identifier}: {formatMoneyBRL(a.amount_applied)}
                              </span>
                            ))}
                          </div>
                        </td>
                        <td className="px-3.5 py-3 text-right whitespace-nowrap">
                          <span className="text-slate-500">{formatMoneyBRL(p.balance_before)}</span>
                          <span className="mx-1 text-slate-400">→</span>
                          <strong className={p.balance_after === 0 ? 'text-emerald-600' : 'text-amber-600'}>{formatMoneyBRL(p.balance_after)}</strong>
                        </td>
                        <td className="px-3.5 py-3 max-w-[180px]">
                          <div className="font-semibold text-slate-700 dark:text-slate-200">{p.received_by}</div>
                          {p.observation && <div className="text-[10px] text-slate-500 truncate" title={p.observation}>{p.observation}</div>}
                          {p.reversal_reason && <div className="text-[10px] text-rose-600 truncate" title={p.reversal_reason}>Estorno: {p.reversal_reason}</div>}
                        </td>
                        <td className="px-3.5 py-3 text-center">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            p.status === 'ATIVO'
                              ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300'
                              : p.status === 'PARCIALMENTE_ESTORNADO'
                                ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-300'
                                : 'bg-rose-100 text-rose-700 dark:bg-rose-900/50 dark:text-rose-300'
                          }`}>
                            {p.status === 'ATIVO' ? 'Ativo' : p.status === 'PARCIALMENTE_ESTORNADO' ? 'Parcial Est.' : 'Estornado'}
                          </span>
                        </td>
                        <td className="px-3.5 py-3 text-right whitespace-nowrap">
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleOpenReceiptByPaymentId(p.id)}
                              className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 font-bold text-[11px] flex items-center gap-1"
                            >
                              <Receipt size={12} /> Comprovante
                            </button>
                            {canManageFinancial && p.status !== 'ESTORNADO' && (
                              <button
                                type="button"
                                onClick={() => setReverseTarget(p)}
                                className="px-2.5 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-300 hover:bg-rose-100 font-bold text-[11px] flex items-center gap-1"
                              >
                                <RotateCcw size={12} /> Estornar
                              </button>
                            )}
                          </div>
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

      {/* ================================================================= */}
      {/* ABA 6: FLUXO DE CAIXA (SEPARADO POR FORMA DE PAGAMENTO)           */}
      {/* ================================================================= */}
      {activeTab === 'caixa' && (
        <div className="space-y-4">
          {/* Session Control + Breakdown Cards */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div>
              <div className="flex items-center gap-2">
                <span className={`w-2.5 h-2.5 rounded-full ${cashflow?.active_session ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'}`} />
                <h3 className="font-black text-slate-900 dark:text-white text-sm">
                  {cashflow?.active_session
                    ? `Caixa Aberto desde ${formatDateTimeBRSafe(cashflow.active_session.opened_at)} (Abertura: ${formatMoneyBRL(cashflow.active_session.opening_balance)})`
                    : 'Caixa Físico Fechado'}
                </h3>
              </div>
              <p className="text-xs text-slate-500 mt-1">
                Entradas totais: <strong className="text-emerald-600">{formatMoneyBRL(cashflow?.totals?.inflow || 0)}</strong> • Saídas totais: <strong className="text-rose-600">{formatMoneyBRL(cashflow?.totals?.outflow || 0)}</strong> • Saldo Líquido Geral: <strong className="text-slate-900 dark:text-white">{formatMoneyBRL(cashflow?.totals?.net_balance || 0)}</strong>
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {!cashflow?.active_session ? (
                <button
                  type="button"
                  onClick={() => setIsCashSessionModalOpen(true)}
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs"
                >
                  Abrir Caixa
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleCloseCashSession}
                  className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs"
                >
                  Fechar Caixa
                </button>
              )}
              <button
                type="button"
                onClick={() => setIsCashTxModalOpen(true)}
                className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 font-bold text-xs flex items-center gap-1.5"
              >
                <Plus size={14} /> Suprimento / Sangria
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {(['Dinheiro', 'Pix', 'Cartão de Débito', 'Cartão de Crédito'] as const).map(method => {
              const info = cashflow?.by_method?.[method] || { inflow: 0, outflow: 0, net: 0, count: 0 };
              return (
                <div key={method} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4">
                  <div className="text-xs font-bold text-slate-500 flex items-center justify-between">
                    <span>{method}{method === 'Dinheiro' ? ' (Físico)' : ''}</span>
                    <span className="text-[10px] bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded-full">{info.count} mov.</span>
                  </div>
                  <div className="text-xl font-black text-slate-900 dark:text-white mt-1.5">{formatMoneyBRL(info.net)}</div>
                  <div className="text-[11px] text-slate-500 mt-1 flex justify-between">
                    <span className="text-emerald-600">+ {formatMoneyBRL(info.inflow)}</span>
                    <span className="text-rose-600">- {formatMoneyBRL(info.outflow)}</span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Filters */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 flex flex-wrap gap-2.5 items-center">
            <select value={cashMethodFilter} onChange={e => setCashMethodFilter(e.target.value)} className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold">
              <option value="todos">Todas Formas</option>
              <option value="Dinheiro">Dinheiro (Físico)</option>
              <option value="Pix">Pix</option>
              <option value="Cartão de Débito">Cartão de Débito</option>
              <option value="Cartão de Crédito">Cartão de Crédito</option>
            </select>
            <select value={cashCategoryFilter} onChange={e => setCashCategoryFilter(e.target.value)} className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold">
              <option value="todos">Todas Categorias</option>
              <option value="RECEBIMENTO_DIVIDA">Recebimento de Dívida</option>
              <option value="ESTORNO_RECEBIMENTO">Estorno de Recebimento</option>
              <option value="VENDA_A_VISTA">Venda à Vista</option>
              <option value="CONTA_A_PAGAR">Conta a Pagar</option>
              <option value="SUPRIMENTO">Suprimento</option>
              <option value="SANGRIA">Sangria</option>
            </select>
            <input type="date" value={cashStart} onChange={e => setCashStart(e.target.value)} className="px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs" />
            <input type="date" value={cashEnd} onChange={e => setCashEnd(e.target.value)} className="px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs" />
          </div>

          {/* Ledger Table */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 uppercase text-[10px]">
                  <tr>
                    <th className="px-4 py-3 text-left">Data / Hora</th>
                    <th className="px-4 py-3 text-center">Tipo</th>
                    <th className="px-4 py-3 text-center">Forma</th>
                    <th className="px-4 py-3 text-left">Categoria</th>
                    <th className="px-4 py-3 text-left">Descrição</th>
                    <th className="px-4 py-3 text-left">Operador</th>
                    <th className="px-4 py-3 text-right">Valor</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {filteredCashTxs.length === 0 ? (
                    <tr><td colSpan={7} className="px-4 py-12 text-center text-slate-500">Nenhuma movimentação registrada.</td></tr>
                  ) : (
                    filteredCashTxs.map(tx => (
                      <tr key={tx.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-4 py-3 whitespace-nowrap text-slate-500">{formatDateTimeBRSafe(tx.created_at)}</td>
                        <td className="px-4 py-3 text-center">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            tx.type === 'Entrada'
                              ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300'
                              : 'bg-rose-100 text-rose-700 dark:bg-rose-900/50 dark:text-rose-300'
                          }`}>
                            {tx.type}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-center font-bold">{tx.payment_method}</td>
                        <td className="px-4 py-3 text-[11px] font-semibold text-slate-500">{tx.category}</td>
                        <td className="px-4 py-3 text-slate-800 dark:text-slate-200">
                          {tx.description}
                          {tx.payment_id && (
                            <button
                              type="button"
                              onClick={() => handleOpenReceiptByPaymentId(tx.payment_id!)}
                              className="ml-2 text-emerald-600 hover:underline font-bold"
                            >
                              [Ver Comprovante]
                            </button>
                          )}
                        </td>
                        <td className="px-4 py-3 text-slate-500">{tx.operator_name || '-'}</td>
                        <td className={`px-4 py-3 text-right font-black ${tx.type === 'Entrada' ? 'text-emerald-600' : 'text-rose-600'}`}>
                          {tx.type === 'Entrada' ? '+' : '-'} {formatMoneyBRL(tx.amount)}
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

      {/* ================================================================= */}
      {/* ABA 7: RELATÓRIOS FINANCEIROS + AUDITORIA DE CONSISTÊNCIA         */}
      {/* ================================================================= */}
      {activeTab === 'relatorios' && (
        <div className="space-y-5">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold text-slate-500">Período:</span>
              <input type="date" value={repStart} onChange={e => setRepStart(e.target.value)} className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs" />
              <span className="text-xs text-slate-400">até</span>
              <input type="date" value={repEnd} onChange={e => setRepEnd(e.target.value)} className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs" />
              <button type="button" onClick={loadReports} className="px-3.5 py-1.5 rounded-xl bg-slate-900 dark:bg-rose-600 text-white font-bold text-xs">
                Atualizar Relatório
              </button>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleExportReportExcel}
                className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center gap-1.5"
              >
                <FileSpreadsheet size={15} /> Exportar Excel (.xlsx)
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-bold text-xs flex items-center gap-1.5"
              >
                <Printer size={15} /> Imprimir
              </button>
            </div>
          </div>

          {/* Consistency Audit Banner */}
          {reportsData?.consistency && (
            <div className={`rounded-2xl border p-4 flex items-center justify-between gap-3 ${
              reportsData.consistency.is_consistent
                ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
                : 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200'
            }`}>
              <div className="flex items-center gap-3 text-xs">
                {reportsData.consistency.is_consistent ? <ShieldCheck size={22} /> : <ShieldAlert size={22} />}
                <div>
                  <div className="font-black text-sm">
                    {reportsData.consistency.is_consistent
                      ? 'Auditoria Financeira Íntegra — Fonte Única 100% Sincronizada'
                      : 'Atenção: Divergências Detectadas na Auditoria'}
                  </div>
                  <div>
                    Divergências Vendas × Recebíveis: <strong>{reportsData.consistency.sales_vs_credit_mismatches.length}</strong> • Saldos negativos: <strong>{reportsData.consistency.negative_balances.length}</strong> • Duplicidades no caixa: <strong>{reportsData.consistency.duplicate_cash_entries.length}</strong> • Registros históricos de migração: <strong>{reportsData.consistency.migration_audits.length}</strong>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Receipts by payment method */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
              <h3 className="font-black text-sm text-slate-900 dark:text-white mb-3">
                Recebimentos de Dívidas no Período por Forma de Pagamento
              </h3>
              <div className="space-y-2.5 text-xs">
                {(reportsData?.period_summary?.receipts_by_method || []).map((row: any) => (
                  <div key={row.method} className="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60">
                    <span className="font-bold text-slate-700 dark:text-slate-200">{row.method}</span>
                    <span className="font-black text-emerald-600">{formatMoneyBRL(row.total)}</span>
                  </div>
                ))}
                <div className="pt-2 border-t border-slate-200 dark:border-slate-700 flex justify-between font-black text-sm">
                  <span>Total Líquido Recebido ({reportsData?.period_summary?.payments_count || 0} recibos)</span>
                  <span className="text-emerald-600">{formatMoneyBRL(reportsData?.period_summary?.total_received || 0)}</span>
                </div>
                {(reportsData?.period_summary?.total_reversed || 0) > 0 && (
                  <div className="flex justify-between text-xs text-rose-600 font-bold">
                    <span>Total Estornado no Período</span>
                    <span>- {formatMoneyBRL(reportsData.period_summary.total_reversed)}</span>
                  </div>
                )}
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
              <h3 className="font-black text-sm text-slate-900 dark:text-white mb-3">
                Maiores Saldos Devedores (Fonte Única)
              </h3>
              <div className="space-y-2 max-h-64 overflow-y-auto text-xs">
                {(reportsData?.top_debtors || []).length === 0 ? (
                  <p className="text-slate-500">Nenhum saldo devedor em aberto.</p>
                ) : (
                  reportsData.top_debtors.map((d: any) => (
                    <div key={d.customer_id} className="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60">
                      <div>
                        <div className="font-bold text-slate-900 dark:text-white">{d.customer_name}</div>
                        <div className="text-[10px] text-slate-500">
                          {d.open_notes_count} nota(s) • Orig: {formatMoneyBRL(d.total_original)} • Pago: {formatMoneyBRL(d.total_paid)}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="font-black text-rose-600">{formatMoneyBRL(d.total_balance)}</div>
                        {d.max_overdue_days > 0 && <div className="text-[10px] text-rose-500">{d.max_overdue_days}d atraso</div>}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'taxas' && (
        <FeesAndPaymentsTab currentUser={currentUser} />
      )}

      {activeTab === 'vencimentos_dia' && (
        <DueTodayTab
          formatBRL={formatMoneyBRL}
          onOpenReceivePayment={(customerId, creditId) =>
            setReceiveModalState({ isOpen: true, customerId, creditId: creditId || null })
          }
          onCountChange={setDueTodayCount}
          refreshTrigger={dueTodayRefreshTick}
        />
      )}

      {activeTab === 'fechamento_clientes' && (
        <CustomerClosingTab
          companyData={companyData}
          companyLogo={companyLogo}
        />
      )}

      {/* ================================================================= */}
      {/* MODALS UNIFICADOS                                                 */}
      {/* ================================================================= */}
      <ReceivePaymentModal
        isOpen={receiveModalState.isOpen}
        onClose={() => setReceiveModalState({ isOpen: false, customerId: null, creditId: null })}
        allGroups={receivables}
        initialCustomerId={receiveModalState.customerId}
        initialCreditId={receiveModalState.creditId}
        currentUser={currentUser}
        onPaymentSuccess={(receipt) => {
          setReceiptModalData(receipt);
          setDueTodayRefreshTick(t => t + 1);
          handleRefreshAll();
        }}
      />

      <PaymentReceiptModal
        isOpen={!!receiptModalData}
        onClose={() => setReceiptModalData(null)}
        receipt={receiptModalData}
        companyData={companyData}
        companyLogo={companyLogo}
      />

      <ReversePaymentModal
        isOpen={!!reverseTarget}
        onClose={() => setReverseTarget(null)}
        payment={reverseTarget}
        onReversed={handleRefreshAll}
      />

      {/* Cobrança Modals (preservando WhatsApp, Lote, Negociação, Histórico, Configurações) */}
      <WhatsAppModal
        isOpen={!!waCustomer}
        onClose={() => setWaCustomer(null)}
        customer={waCustomer}
        selectedNotes={waNotes}
        customTemplates={collectionSettings?.whatsapp_templates}
        pixKey={pixKey}
        onSentSuccess={handleRefreshAll}
      />

      <CobrancaLoteModal
        isOpen={isBatchWaOpen}
        onClose={() => setIsBatchWaOpen(false)}
        customersWithDebts={filteredCobrancas.map(toLegacyDebtGroup)}
        customTemplates={collectionSettings?.whatsapp_templates}
        pixKey={pixKey}
        onBatchComplete={handleRefreshAll}
      />

      <NegociarDividaModal
        isOpen={!!negotiateCustomer}
        onClose={() => setNegotiateCustomer(null)}
        customer={negotiateCustomer}
        selectedNotes={negotiateCustomer ? negotiateCustomer.notes.filter(n => n.balance > 0 && n.status !== 'Pago') : []}
        companyData={companyData}
        onNegotiationSuccess={handleRefreshAll}
      />

      <HistoricoCobrancaModal
        isOpen={!!historyCustomer}
        onClose={() => setHistoryCustomer(null)}
        customer={historyCustomer}
      />

      <ConfiguracoesCobrancaModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        onSettingsUpdated={handleRefreshAll}
      />

      {/* Contas a Pagar Modal */}
      <Modal
        isOpen={isPayableModalOpen}
        onClose={() => setIsPayableModalOpen(false)}
        title={editingPayableId ? 'Editar Conta a Pagar' : 'Nova Conta a Pagar'}
      >
        <form onSubmit={handleSavePayable} className="space-y-4 text-sm">
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-dashed border-slate-300 dark:border-slate-700 flex items-center justify-between gap-2">
            <div className="text-xs text-slate-600 dark:text-slate-300">
              <strong>Leitura Automática de Boleto / PIX:</strong> envie a foto ou PDF para preencher os campos.
            </div>
            <label className="px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-rose-600 text-white font-bold text-xs cursor-pointer flex items-center gap-1.5 shrink-0">
              <Upload size={13} /> {isParsingBoleto ? 'Lendo...' : 'Ler Boleto'}
              <input type="file" accept="image/*,application/pdf" onChange={handleUploadBoleto} className="hidden" disabled={isParsingBoleto} />
            </label>
          </div>
          <div>
            <label className="block text-xs font-bold mb-1">Fornecedor *</label>
            <input type="text" required value={payableForm.fornecedor} onChange={e => setPayableForm({ ...payableForm, fornecedor: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold mb-1">Valor (R$) *</label>
              <input type="number" step="0.01" min="0.01" required value={payableForm.valor} onChange={e => setPayableForm({ ...payableForm, valor: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800" />
            </div>
            <div>
              <label className="block text-xs font-bold mb-1">Vencimento *</label>
              <input type="date" required value={payableForm.due_date} onChange={e => setPayableForm({ ...payableForm, due_date: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800" />
            </div>
          </div>
          <div>
            <label className="block text-xs font-bold mb-1">Linha Digitável</label>
            <input type="text" value={payableForm.linha_digitavel} onChange={e => setPayableForm({ ...payableForm, linha_digitavel: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800" />
          </div>
          <div>
            <label className="block text-xs font-bold mb-1">Código PIX Copia e Cola</label>
            <input type="text" value={payableForm.codigo_pix} onChange={e => setPayableForm({ ...payableForm, codigo_pix: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800" />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setIsPayableModalOpen(false)} className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold">Cancelar</button>
            <button type="submit" className="px-5 py-2 rounded-xl bg-rose-600 text-white text-xs font-bold">Salvar</button>
          </div>
        </form>
      </Modal>

      {/* Abrir Caixa Modal */}
      <Modal isOpen={isCashSessionModalOpen} onClose={() => setIsCashSessionModalOpen(false)} title="Abrir Caixa Físico">
        <form onSubmit={handleOpenCashSession} className="space-y-4 text-sm">
          <div>
            <label className="block text-xs font-bold mb-1">Saldo Inicial em Dinheiro (R$)</label>
            <input type="number" step="0.01" min="0" value={openingBalanceInput} onChange={e => setOpeningBalanceInput(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800" placeholder="0,00" />
          </div>
          <div>
            <label className="block text-xs font-bold mb-1">Observações</label>
            <input type="text" value={cashSessionNotes} onChange={e => setCashSessionNotes(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800" placeholder="Fundo de troco inicial..." />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setIsCashSessionModalOpen(false)} className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold">Cancelar</button>
            <button type="submit" className="px-5 py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold">Abrir Caixa</button>
          </div>
        </form>
      </Modal>

      {/* Suprimento / Sangria Modal */}
      <Modal isOpen={isCashTxModalOpen} onClose={() => setIsCashTxModalOpen(false)} title="Registrar Movimentação no Caixa">
        <form onSubmit={handleCreateCashTx} className="space-y-4 text-sm">
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={() => setCashTxForm({ ...cashTxForm, type: 'Entrada' })} className={`py-2 rounded-xl font-bold text-xs border ${cashTxForm.type === 'Entrada' ? 'bg-emerald-600 text-white border-emerald-600' : 'border-slate-300 dark:border-slate-700'}`}>
              Entrada (Suprimento)
            </button>
            <button type="button" onClick={() => setCashTxForm({ ...cashTxForm, type: 'Saída' })} className={`py-2 rounded-xl font-bold text-xs border ${cashTxForm.type === 'Saída' ? 'bg-rose-600 text-white border-rose-600' : 'border-slate-300 dark:border-slate-700'}`}>
              Saída (Sangria)
            </button>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold mb-1">Valor (R$) *</label>
              <input type="number" step="0.01" min="0.01" required value={cashTxForm.amount} onChange={e => setCashTxForm({ ...cashTxForm, amount: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800" />
            </div>
            <div>
              <label className="block text-xs font-bold mb-1">Forma</label>
              <select value={cashTxForm.payment_method} onChange={e => setCashTxForm({ ...cashTxForm, payment_method: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800">
                <option value="Dinheiro">Dinheiro</option>
                <option value="Pix">Pix</option>
                <option value="Cartão de Débito">Cartão de Débito</option>
                <option value="Cartão de Crédito">Cartão de Crédito</option>
              </select>
            </div>
          </div>
          <div>
            <label className="block text-xs font-bold mb-1">Descrição *</label>
            <input type="text" required value={cashTxForm.description} onChange={e => setCashTxForm({ ...cashTxForm, description: e.target.value })} placeholder="Motivo do suprimento ou sangria..." className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800" />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setIsCashTxModalOpen(false)} className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold">Cancelar</button>
            <button type="submit" className="px-5 py-2 rounded-xl bg-slate-900 dark:bg-rose-600 text-white text-xs font-bold">Confirmar</button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
