import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  ScanBarcode,
  ClipboardList,
  LayoutDashboard,
  MapPin,
  Package,
  AlertTriangle,
  CheckCircle2,
  Wifi,
  WifiOff,
  RefreshCw,
  Plus,
  Minus,
  Sun,
  Moon,
  FileSpreadsheet,
  FileText,
  History,
  Sliders,
  Search,
  QrCode,
  Sparkles,
  Layers,
  ShieldCheck
} from 'lucide-react';
import * as XLSX from 'xlsx';
import jsPDF from 'jspdf';
import { InventoryProScanner } from './InventoryProScanner';
import {
  cacheProductsOffline,
  enqueueOfflineCount,
  getCachedProductsOffline,
  getPendingOfflineCounts,
  OfflineCountOp,
  removeSyncedOfflineCounts
} from '../../utils/inventoryProOffline';

interface KombatInventarioProModalProps {
  isOpen: boolean;
  onClose: () => void;
  products?: any[];
  onInventoryUpdated?: () => void;
  onRegisterMissingBarcode?: (barcode: string) => void;
}

type ViewTab =
  | 'menu'
  | 'contagem'
  | 'dashboard'
  | 'sem_codigo'
  | 'historico'
  | 'relatorios'
  | 'ajuste'
  | 'qrcode';

export const KombatInventarioProModal: React.FC<KombatInventarioProModalProps> = ({
  isOpen,
  onClose,
  products = [],
  onInventoryUpdated,
  onRegisterMissingBarcode
}) => {
  const [activeTab, setActiveTab] = useState<ViewTab>('menu');
  const [darkTheme, setDarkTheme] = useState(true);
  const [isOnline, setIsOnline] = useState<boolean>(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [pendingOps, setPendingOps] = useState<OfflineCountOp[]>([]);
  const [isSyncing, setIsSyncing] = useState(false);

  // Sessão ativa e modo de contagem
  const [sessions, setSessions] = useState<any[]>([]);
  const [activeSession, setActiveSession] = useState<any>(null);
  const [countMode, setCountMode] = useState<'manual' | 'unitario' | 'cego' | 'recontagem'>('manual');
  const [locationFilter, setLocationFilter] = useState('');
  const [dashboard, setDashboard] = useState<any>(null);
  const [sessionCounts, setSessionCounts] = useState<any[]>([]);
  const [withoutBarcodeList, setWithoutBarcodeList] = useState<any[]>([]);
  const [auditHistory, setAuditHistory] = useState<any[]>([]);

  // Produto selecionado para contagem / ajuste
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [selectedProduct, setSelectedProduct] = useState<any>(null);
  const [selectedVariantId, setSelectedVariantId] = useState<number | null>(null);
  const [countedQty, setCountedQty] = useState<string>('0');
  const [adjustReason, setAdjustReason] = useState<string>('');
  const [notFoundCode, setNotFoundCode] = useState<string>('');
  const [feedbackMsg, setFeedbackMsg] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string>('');

  // QR Code de localização
  const [qrLabelType, setQrLabelType] = useState<'SETOR' | 'PRATELEIRA' | 'CAIXA'>('PRATELEIRA');
  const [qrLabelCode, setQrLabelCode] = useState('PRAT-A1');

  // Consultas rápidas Ozzy (zero-API)
  const [ozzyQuickAnswer, setOzzyQuickAnswer] = useState<string>('');

  const getHeaders = (): Record<string, string> => {
    const token = localStorage.getItem('token');
    return token ? { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json' };
  };

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      syncPendingOffline();
    };
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    if (products.length > 0) cacheProductsOffline(products);
    refreshAll();
  }, [isOpen]);

  const refreshAll = async () => {
    const ops = await getPendingOfflineCounts();
    setPendingOps(ops);
    if (!navigator.onLine) return;
    try {
      const [sessRes, dashRes, wbRes, histRes] = await Promise.all([
        fetch('/api/inventory-pro/sessions', { headers: getHeaders() }),
        fetch('/api/inventory-pro/dashboard', { headers: getHeaders() }),
        fetch('/api/inventory-pro/without-barcode', { headers: getHeaders() }),
        fetch('/api/inventory-pro/audit-history', { headers: getHeaders() })
      ]);
      if (sessRes.ok) {
        const d = await sessRes.json();
        setSessions(d.sessions || []);
        const running = (d.sessions || []).find((s: any) => ['em_andamento', 'aberto', 'em_revisao'].includes(s.status));
        if (running && !activeSession) {
          setActiveSession(running);
          loadSessionCounts(running.id);
        }
      }
      if (dashRes.ok) setDashboard(await dashRes.json());
      if (wbRes.ok) setWithoutBarcodeList((await wbRes.json()).products || []);
      if (histRes.ok) setAuditHistory((await histRes.json()).history || []);
    } catch {}
  };

  const loadSessionCounts = async (sessionId: number) => {
    try {
      const res = await fetch(`/api/inventory-pro/sessions/${sessionId}`, { headers: getHeaders() });
      if (res.ok) {
        const data = await res.json();
        setSessionCounts(data.counts || []);
      }
    } catch {}
  };

  const startNewSession = async (scopeType: 'rapido' | 'completo' | 'setor' | 'prateleira' | 'caixa', scopeVal = '') => {
    setErrorMsg('');
    try {
      const res = await fetch('/api/inventory-pro/sessions', {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({
          scope_type: scopeType,
          scope_value: scopeVal,
          count_mode: countMode
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro ao iniciar sessão.');
      setActiveSession(data.session);
      setLocationFilter(scopeVal);
      setActiveTab('contagem');
      setFeedbackMsg(`Sessão #${data.session.id} iniciada (${scopeType.toUpperCase()}).`);
      refreshAll();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erro ao iniciar sessão.');
    }
  };

  const syncPendingOffline = async () => {
    const ops = await getPendingOfflineCounts();
    if (!ops.length || !navigator.onLine) return;
    setIsSyncing(true);
    try {
      const res = await fetch('/api/inventory-pro/sync', {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({ counts: ops })
      });
      if (res.ok) {
        const data = await res.json();
        const syncedIds = ops
          .filter(o => !(data.errors || []).some((e: any) => e.operation_id === o.operation_id))
          .map(o => o.operation_id);
        await removeSyncedOfflineCounts(syncedIds);
        setPendingOps(await getPendingOfflineCounts());
        setFeedbackMsg(
          `Sincronização concluída: ${data.synced_count} contagem(ns) enviada(s)` +
            (data.conflicts?.length ? ` • ${data.conflicts.length} conflito(s) para revisão.` : '.')
        );
        refreshAll();
      }
    } catch {}
    setIsSyncing(false);
  };

  const handleCodeOrSearch = async (query: string) => {
    setErrorMsg('');
    setNotFoundCode('');
    const q = query.trim();
    if (!q) return;

    // QR Code de localização (ex: LOC:PRAT-A1)
    if (/^(LOC|SETOR|PRATELEIRA|CAIXA):/i.test(q)) {
      const locVal = q.split(':').slice(1).join(':').trim();
      setLocationFilter(locVal);
      setFeedbackMsg(`Localização selecionada via QR Code: ${locVal}`);
      return;
    }

    let found: any[] = [];
    if (navigator.onLine) {
      try {
        const res = await fetch(`/api/inventory-pro/search?q=${encodeURIComponent(q)}`, { headers: getHeaders() });
        if (res.ok) found = (await res.json()).products || [];
      } catch {}
    } else {
      const cached = await getCachedProductsOffline();
      const norm = q.toLowerCase();
      found = cached.filter(
        p =>
          String(p.barcode || '').toLowerCase() === norm ||
          String(p.sku || '').toLowerCase().includes(norm) ||
          String(p.description || '').toLowerCase().includes(norm)
      );
    }

    if (found.length === 0) {
      setSelectedProduct(null);
      setSearchResults([]);
      setNotFoundCode(q);
      return;
    }

    if (found.length === 1) {
      selectProductForCount(found[0]);
      setSearchResults([]);
    } else {
      // Múltiplas correspondências: exige seleção do produto correto
      setSearchResults(found);
      setSelectedProduct(null);
    }
  };

  const selectProductForCount = (prod: any) => {
    setSelectedProduct(prod);
    setSelectedVariantId(null);
    setNotFoundCode('');
    if (countMode === 'unitario') {
      // Modo unitário: cada bip válido soma +1
      if (selectedProduct && selectedProduct.id === prod.id) {
        setCountedQty(String((Number(countedQty) || 0) + 1));
      } else {
        setCountedQty('1');
      }
    } else {
      setCountedQty(countMode === 'cego' ? '' : String(Number(prod.stock || 0)));
    }
  };

  const currentExpectedStock = useMemo(() => {
    if (!selectedProduct) return 0;
    if (selectedVariantId && Array.isArray(selectedProduct.variants)) {
      const v = selectedProduct.variants.find((x: any) => Number(x.id) === Number(selectedVariantId));
      if (v) return Number(v.stock || 0);
    }
    return Number(selectedProduct.stock || 0);
  }, [selectedProduct, selectedVariantId]);

  const handleConfirmCount = async () => {
    if (!selectedProduct) return;
    if (!activeSession) {
      setErrorMsg('Inicie ou selecione uma sessão de inventário antes de confirmar a contagem.');
      return;
    }
    const qty = Number(countedQty);
    if (!Number.isFinite(qty) || qty < 0) {
      setErrorMsg('Informe uma quantidade física válida (>= 0).');
      return;
    }

    const op: OfflineCountOp = {
      operation_id: `OP-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      session_id: activeSession.id,
      product_id: selectedProduct.id,
      product_name: selectedProduct.description,
      variant_id: selectedVariantId,
      counted_qty: qty,
      location_found: locationFilter,
      recount_round: countMode === 'recontagem' ? 2 : 1,
      counted_at: new Date().toISOString()
    };

    if (!navigator.onLine) {
      await enqueueOfflineCount(op);
      setPendingOps(await getPendingOfflineCounts());
      setFeedbackMsg(`Contagem salva OFFLINE (${qty} un.) — aguardando reconexão para sincronizar.`);
      setSelectedProduct(null);
      return;
    }

    try {
      const res = await fetch('/api/inventory-pro/counts', {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify(op)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro ao registrar contagem.');
      const div = Number(data.record?.divergence_qty || 0);
      setFeedbackMsg(
        `Contagem confirmada: ${selectedProduct.description} = ${qty} un. (Divergência: ${div >= 0 ? '+' : ''}${div}).`
      );
      setSelectedProduct(null);
      setSelectedVariantId(null);
      loadSessionCounts(activeSession.id);
      refreshAll();
    } catch (err: any) {
      await enqueueOfflineCount(op);
      setPendingOps(await getPendingOfflineCounts());
      setErrorMsg(`Falha de rede — contagem salva na fila offline (${err?.message}).`);
    }
  };

  const handleIndividualAdjust = async () => {
    if (!selectedProduct) return;
    if (!adjustReason.trim()) {
      setErrorMsg('Informe a justificativa obrigatória para o ajuste individual.');
      return;
    }
    if (!window.confirm(`Confirmar ajuste direto do estoque de "${selectedProduct.description}" para ${countedQty} unidade(s)?`)) {
      return;
    }
    try {
      const res = await fetch('/api/inventory-pro/adjust', {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({
          product_id: selectedProduct.id,
          variant_id: selectedVariantId,
          new_qty: Number(countedQty),
          reason: adjustReason.trim()
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro no ajuste individual.');
      setFeedbackMsg(`Estoque ajustado com sucesso para ${countedQty} un. e registrado na auditoria.`);
      setAdjustReason('');
      setSelectedProduct(null);
      if (onInventoryUpdated) onInventoryUpdated();
      refreshAll();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erro ao ajustar estoque.');
    }
  };

  const handleApproveSession = async (reconcile = false) => {
    if (!activeSession) return;
    if (!window.confirm(`Aprovar e efetivar os ajustes da Sessão #${activeSession.id}? Produtos pendentes NÃO serão zerados.`)) {
      return;
    }
    try {
      const res = await fetch(`/api/inventory-pro/sessions/${activeSession.id}/approve`, {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify({ reconcile_movements: reconcile })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro ao aprovar sessão.');
      if (data.conflicts?.length > 0) {
        setErrorMsg(`${data.conflicts.length} item(ns) tiveram venda/movimentação durante o inventário. Revise ou aprove com reconciliação.`);
      } else {
        setFeedbackMsg(`Sessão #${activeSession.id} aprovada e finalizada! ${data.adjusted_count} item(ns) ajustado(s).`);
        if (onInventoryUpdated) onInventoryUpdated();
      }
      refreshAll();
      loadSessionCounts(activeSession.id);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erro ao aprovar sessão.');
    }
  };

  const exportExcelReport = () => {
    const rows = sessionCounts.map(c => ({
      Sessao: activeSession?.id || '-',
      Produto: c.product_name,
      SKU: c.product_sku,
      EAN: c.product_barcode,
      Localizacao: c.product_location,
      Esperado: c.expected_qty,
      Contado: c.counted_qty,
      Divergencia: c.divergence_qty,
      CustoUnitario: c.unit_cost,
      ValorDivergencia: c.divergence_value,
      Responsavel: c.counted_by,
      Data: c.counted_at
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Inventario_Kombat');
    XLSX.writeFile(wb, `kombat_inventario_pro_s${activeSession?.id || 'geral'}.xlsx`);
  };

  const exportPdfReport = () => {
    const doc = new jsPDF();
    doc.setFontSize(14);
    doc.text('KOMBAT INVENTARIO PRO - RELATORIO DE DIVERGENCIAS', 14, 18);
    doc.setFontSize(10);
    doc.text(`Sessao: #${activeSession?.id || '-'} | Gerado em: ${new Date().toLocaleString('pt-BR')}`, 14, 26);
    let y = 36;
    sessionCounts.slice(0, 35).forEach((c, i) => {
      doc.text(
        `${i + 1}. ${String(c.product_name || '').slice(0, 38)} | Sist: ${c.expected_qty} | Fis: ${c.counted_qty} | Div: ${c.divergence_qty} | R$ ${Number(c.divergence_value || 0).toFixed(2)}`,
        14,
        y
      );
      y += 6;
      if (y > 280) {
        doc.addPage();
        y = 20;
      }
    });
    doc.save(`kombat_inventario_pro_s${activeSession?.id || 'geral'}.pdf`);
  };

  const runOzzyZeroApiQuery = (type: 'pending' | 'divergent_sector' | 'no_location' | 'shortages') => {
    if (!dashboard) return;
    if (type === 'pending') {
      setOzzyQuickAnswer(`Ainda faltam conferir ${dashboard.pending_products} de ${dashboard.total_registered} produtos cadastrados (${dashboard.completion_percent}% concluído).`);
    } else if (type === 'no_location') {
      setOzzyQuickAnswer(`Existem ${dashboard.without_location_count} peças cadastradas sem localização física informada.`);
    } else if (type === 'shortages') {
      setOzzyQuickAnswer(`Foram detectadas ${dashboard.shortages_count} faltas e ${dashboard.surpluses_count} sobras na sessão atual (impacto financeiro: R$ ${Number(dashboard.divergence_financial_value || 0).toFixed(2)}).`);
    } else {
      const top = [...(dashboard.progress_by_category || [])].sort((a: any, b: any) => b.divergent - a.divergent)[0];
      setOzzyQuickAnswer(top ? `A categoria/setor com mais divergências é "${top.name}" (${top.divergent} divergência(s)).` : 'Nenhuma divergência registrada por setor até o momento.');
    }
  };

  if (!isOpen) return null;

  const bgMain = darkTheme ? 'bg-zinc-950 text-white' : 'bg-zinc-100 text-zinc-900';
  const bgCard = darkTheme ? 'bg-zinc-900 border-zinc-800' : 'bg-white border-zinc-200';

  return (
    <div
      className={`fixed inset-0 z-[130] flex flex-col ${bgMain}`}
      style={{
        paddingTop: 'env(safe-area-inset-top)',
        paddingBottom: 'env(safe-area-inset-bottom)'
      }}
    >
      {/* Header fixo Kombat */}
      <header className="px-4 py-3 bg-gradient-to-r from-red-950 via-zinc-950 to-zinc-950 border-b border-red-600/40 flex items-center justify-between text-white shrink-0">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-red-600 flex items-center justify-center font-black shadow-lg shadow-red-600/30">
            <ScanBarcode className="w-5 h-5" />
          </div>
          <div>
            <div className="font-black text-sm sm:text-base tracking-tight">KOMBAT INVENTÁRIO PRO</div>
            <div className="text-[11px] text-zinc-400 flex items-center gap-2">
              {isOnline ? (
                <span className="text-emerald-400 flex items-center gap-1"><Wifi className="w-3 h-3" /> Online</span>
              ) : (
                <span className="text-amber-400 flex items-center gap-1"><WifiOff className="w-3 h-3" /> Offline</span>
              )}
              {pendingOps.length > 0 && (
                <button
                  type="button"
                  onClick={syncPendingOffline}
                  className="px-1.5 py-0.5 rounded bg-amber-600 text-white font-bold text-[10px] flex items-center gap-1"
                >
                  <RefreshCw className={`w-3 h-3 ${isSyncing ? 'animate-spin' : ''}`} />
                  {pendingOps.length} pendente(s)
                </button>
              )}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setDarkTheme(v => !v)}
            className="p-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200"
            title="Alternar tema claro/escuro"
          >
            {darkTheme ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg bg-zinc-800 hover:bg-red-600 text-white"
            title="Fechar Kombat Inventário Pro"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </header>

      {/* Alertas globais */}
      <div className="px-4 pt-2 space-y-2 shrink-0">
        {feedbackMsg && (
          <div className="p-2.5 rounded-xl bg-emerald-950/70 border border-emerald-500/50 text-emerald-200 text-xs flex items-center justify-between gap-2">
            <span className="flex items-center gap-2"><CheckCircle2 className="w-4 h-4 shrink-0" /> {feedbackMsg}</span>
            <button type="button" onClick={() => setFeedbackMsg('')}><X className="w-3.5 h-3.5" /></button>
          </div>
        )}
        {errorMsg && (
          <div className="p-2.5 rounded-xl bg-red-950/70 border border-red-500/50 text-red-200 text-xs flex items-center justify-between gap-2">
            <span className="flex items-center gap-2"><AlertTriangle className="w-4 h-4 shrink-0" /> {errorMsg}</span>
            <button type="button" onClick={() => setErrorMsg('')}><X className="w-3.5 h-3.5" /></button>
          </div>
        )}
      </div>

      {/* Conteúdo principal com scroll */}
      <main className="flex-1 overflow-y-auto p-4 pb-24 max-w-6xl w-full mx-auto space-y-4">
        {/* 1. MENU PRINCIPAL (10 OPÇÕES) */}
        {activeTab === 'menu' && (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
            {[
              { label: '1. Contagem rápida', icon: ScanBarcode, onClick: () => startNewSession('rapido') },
              { label: '2. Inventário completo', icon: ClipboardList, onClick: () => startNewSession('completo') },
              { label: '3. Inventário por setor', icon: MapPin, onClick: () => startNewSession('setor', prompt('Informe o setor:') || '') },
              { label: '4. Inventário por prateleira', icon: Layers, onClick: () => startNewSession('prateleira', prompt('Informe a prateleira:') || '') },
              { label: '5. Inventário por caixa', icon: Package, onClick: () => startNewSession('caixa', prompt('Informe a caixa:') || '') },
              { label: '6. Ajuste individual', icon: Sliders, onClick: () => setActiveTab('ajuste') },
              { label: '7. Consulta de produtos', icon: Search, onClick: () => setActiveTab('contagem') },
              { label: '8. Sem código de barras', icon: AlertTriangle, onClick: () => setActiveTab('sem_codigo') },
              { label: '9. Histórico de contagens', icon: History, onClick: () => setActiveTab('historico') },
              { label: '10. Relatórios de divergências', icon: FileSpreadsheet, onClick: () => setActiveTab('relatorios') }
            ].map((item, idx) => (
              <button
                key={idx}
                type="button"
                onClick={item.onClick}
                className={`p-4 rounded-2xl border ${bgCard} hover:border-red-500 active:scale-[0.98] flex flex-col items-start gap-2.5 text-left transition-all cursor-pointer`}
              >
                <item.icon className="w-6 h-6 text-red-500" />
                <span className="font-bold text-xs sm:text-sm leading-tight">{item.label}</span>
              </button>
            ))}
          </div>
        )}

        {/* 2. TELA DE CONTAGEM / SCANNER / CONSULTA */}
        {(activeTab === 'contagem' || activeTab === 'ajuste') && (
          <div className="space-y-4">
            {/* Seletor de Modo de Contagem */}
            {activeTab === 'contagem' && (
              <div className={`p-3 rounded-2xl border ${bgCard} flex flex-wrap items-center justify-between gap-2`}>
                <div className="text-xs">
                  <span className="text-zinc-400">Sessão ativa: </span>
                  <strong className="text-red-400">{activeSession ? `#${activeSession.id} — ${activeSession.title}` : 'Nenhuma (clique em Nova Sessão)'}</strong>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {(['manual', 'unitario', 'cego', 'recontagem'] as const).map(m => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setCountMode(m)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold uppercase ${
                        countMode === m ? 'bg-red-600 text-white' : 'bg-zinc-800 text-zinc-400'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Scanner Profissional iPhone 15 Pro */}
            <InventoryProScanner
              onCodeDetected={(code) => handleCodeOrSearch(code)}
              continuous={countMode === 'unitario'}
            />

            {/* Aviso: Produto não localizado */}
            {notFoundCode && (
              <div className="p-4 rounded-2xl bg-red-950/50 border border-red-500/60 flex flex-col sm:flex-row items-center justify-between gap-3">
                <div className="text-xs sm:text-sm font-bold text-red-200">
                  PRODUTO NÃO LOCALIZADO. DESEJA CADASTRAR?
                  <span className="block text-xs font-mono text-zinc-300 mt-0.5">Código: {notFoundCode}</span>
                </div>
                {onRegisterMissingBarcode && (
                  <button
                    type="button"
                    onClick={() => {
                      onRegisterMissingBarcode(notFoundCode);
                      onClose();
                    }}
                    className="px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-black"
                  >
                    Cadastrar agora
                  </button>
                )}
              </div>
            )}

            {/* Múltiplas correspondências */}
            {searchResults.length > 1 && (
              <div className={`p-3 rounded-2xl border ${bgCard} space-y-2`}>
                <div className="text-xs font-bold text-amber-400">Selecione o produto correto ({searchResults.length} encontrados):</div>
                {searchResults.map(p => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => selectProductForCount(p)}
                    className="w-full p-3 rounded-xl bg-zinc-950/60 hover:bg-zinc-800 border border-zinc-800 text-left flex justify-between items-center text-xs"
                  >
                    <div>
                      <div className="font-bold text-white">{p.description}</div>
                      <div className="text-zinc-400">SKU: {p.sku || '-'} • EAN: {p.barcode || '-'} • Local: {p.location || '-'}</div>
                    </div>
                    <span className="font-mono font-bold text-emerald-400">{countMode === 'cego' ? '•••' : `${p.stock} un.`}</span>
                  </button>
                ))}
              </div>
            )}

            {/* Card do Produto Selecionado + Contagem Grande (Operação com uma mão) */}
            {selectedProduct && (
              <div className={`p-4 rounded-2xl border ${bgCard} space-y-4`}>
                <div className="flex gap-3 items-start">
                  {selectedProduct.image_url ? (
                    <img src={selectedProduct.image_url} alt="" className="w-16 h-16 rounded-xl object-cover border border-zinc-700 shrink-0" />
                  ) : (
                    <div className="w-16 h-16 rounded-xl bg-zinc-800 flex items-center justify-center text-zinc-500 shrink-0">
                      <Package className="w-7 h-7" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1 text-xs space-y-0.5">
                    <div className="font-black text-sm sm:text-base leading-snug">{selectedProduct.description}</div>
                    <div className="text-zinc-400">SKU: {selectedProduct.sku || '-'} • EAN: {selectedProduct.barcode || '-'} • Fab: {selectedProduct.alt_code || '-'}</div>
                    <div className="text-zinc-400">Marca: {selectedProduct.brand || '-'} • Local: <strong className="text-white">{selectedProduct.location || 'Sem local'}</strong></div>
                  </div>
                </div>

                {/* Variações do produto */}
                {Array.isArray(selectedProduct.variants) && selectedProduct.variants.length > 0 && (
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-zinc-400">Selecione a variação (opcional):</label>
                    <select
                      value={selectedVariantId ?? ''}
                      onChange={e => setSelectedVariantId(e.target.value ? Number(e.target.value) : null)}
                      className="w-full p-2.5 rounded-xl bg-zinc-950 border border-zinc-700 text-xs text-white"
                    >
                      <option value="">Produto Principal (Saldo: {countMode === 'cego' ? 'Oculto' : selectedProduct.stock})</option>
                      {selectedProduct.variants.map((v: any) => (
                        <option key={v.id} value={v.id}>
                          Variação SKU {v.sku || v.id} {v.barcode ? `(${v.barcode})` : ''} — Saldo: {countMode === 'cego' ? 'Oculto' : v.stock}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Comparativo Estoque Registrado vs Físico */}
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="p-2.5 rounded-xl bg-zinc-950/60 border border-zinc-800">
                    <div className="text-[10px] text-zinc-400 uppercase">Registrado</div>
                    <div className="text-lg font-black">{countMode === 'cego' && activeTab === 'contagem' ? '•••' : currentExpectedStock}</div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-zinc-950/60 border border-red-600/50">
                    <div className="text-[10px] text-zinc-400 uppercase">Físico</div>
                    <div className="text-lg font-black text-red-400">{countedQty === '' ? '-' : countedQty}</div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-zinc-950/60 border border-zinc-800">
                    <div className="text-[10px] text-zinc-400 uppercase">Divergência</div>
                    <div className="text-lg font-black">
                      {countMode === 'cego' && activeTab === 'contagem'
                        ? '•••'
                        : `${(Number(countedQty || 0) - currentExpectedStock) >= 0 ? '+' : ''}${Number(countedQty || 0) - currentExpectedStock}`}
                    </div>
                  </div>
                </div>

                {/* Controle numérico grande para uma mão */}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setCountedQty(String(Math.max(0, (Number(countedQty) || 0) - 1)))}
                    className="w-14 h-14 rounded-2xl bg-zinc-800 hover:bg-zinc-700 text-white flex items-center justify-center active:scale-95"
                  >
                    <Minus className="w-6 h-6" />
                  </button>
                  <input
                    type="number"
                    inputMode="decimal"
                    value={countedQty}
                    onChange={e => setCountedQty(e.target.value)}
                    className="flex-1 h-14 text-center text-2xl font-black rounded-2xl bg-zinc-950 border border-zinc-700 text-white outline-none focus:border-red-500"
                  />
                  <button
                    type="button"
                    onClick={() => setCountedQty(String((Number(countedQty) || 0) + 1))}
                    className="w-14 h-14 rounded-2xl bg-zinc-800 hover:bg-zinc-700 text-white flex items-center justify-center active:scale-95"
                  >
                    <Plus className="w-6 h-6" />
                  </button>
                </div>

                {activeTab === 'ajuste' && (
                  <input
                    type="text"
                    placeholder="Justificativa obrigatória do ajuste individual..."
                    value={adjustReason}
                    onChange={e => setAdjustReason(e.target.value)}
                    className="w-full p-3 rounded-xl bg-zinc-950 border border-zinc-700 text-xs text-white"
                  />
                )}

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedProduct(null)}
                    className="py-3.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-xs font-bold text-zinc-200"
                  >
                    Próximo produto
                  </button>
                  <button
                    type="button"
                    onClick={activeTab === 'ajuste' ? handleIndividualAdjust : handleConfirmCount}
                    className="py-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black flex items-center justify-center gap-2"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    {activeTab === 'ajuste' ? 'Confirmar Ajuste' : 'Confirmar Contagem'}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 3. CENTRAL ADMINISTRATIVA (DASHBOARD + OZZY ZERO-API + APROVAÇÃO) */}
        {activeTab === 'dashboard' && dashboard && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className={`p-3 rounded-2xl border ${bgCard}`}>
                <div className="text-zinc-400">Total Cadastrados</div>
                <div className="text-xl font-black mt-1">{dashboard.total_registered}</div>
              </div>
              <div className={`p-3 rounded-2xl border ${bgCard}`}>
                <div className="text-zinc-400">Conferidos / Pendentes</div>
                <div className="text-xl font-black mt-1 text-emerald-400">{dashboard.counted_products} <span className="text-xs text-zinc-400">/ {dashboard.pending_products}</span></div>
              </div>
              <div className={`p-3 rounded-2xl border ${bgCard}`}>
                <div className="text-zinc-400">Faltas / Sobras</div>
                <div className="text-xl font-black mt-1 text-red-400">{dashboard.shortages_count} <span className="text-xs text-amber-400">/ +{dashboard.surpluses_count}</span></div>
              </div>
              <div className={`p-3 rounded-2xl border ${bgCard}`}>
                <div className="text-zinc-400">Valor Divergências</div>
                <div className="text-xl font-black mt-1">R$ {Number(dashboard.divergence_financial_value || 0).toFixed(2)}</div>
              </div>
            </div>

            {/* Consultas Ozzy IA (Zero-API — 0 tokens) */}
            <div className={`p-4 rounded-2xl border ${bgCard} space-y-2.5`}>
              <div className="flex items-center gap-2 text-xs font-black text-red-400">
                <Sparkles className="w-4 h-4" /> CONSULTAS RÁPIDAS OZZY (0 TOKENS — BANCO LOCAL)
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => runOzzyZeroApiQuery('pending')} className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs text-white">Quais produtos ainda não foram conferidos?</button>
                <button type="button" onClick={() => runOzzyZeroApiQuery('divergent_sector')} className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs text-white">Qual setor possui mais divergências?</button>
                <button type="button" onClick={() => runOzzyZeroApiQuery('no_location')} className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs text-white">Quais peças estão sem localização?</button>
                <button type="button" onClick={() => runOzzyZeroApiQuery('shortages')} className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs text-white">Quais produtos estão faltando?</button>
              </div>
              {ozzyQuickAnswer && <div className="p-3 rounded-xl bg-zinc-950/70 border border-zinc-800 text-xs text-zinc-200">{ozzyQuickAnswer}</div>}
            </div>

            {/* Aprovação da Sessão */}
            {activeSession && activeSession.status !== 'finalizado' && (
              <div className={`p-4 rounded-2xl border ${bgCard} flex flex-wrap items-center justify-between gap-3`}>
                <div className="text-xs">
                  <div className="font-bold">Sessão #{activeSession.id}: {activeSession.title}</div>
                  <div className="text-zinc-400">Status: {activeSession.status} • Conclusão: {dashboard.completion_percent}%</div>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => handleApproveSession(false)}
                    className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black flex items-center gap-1.5"
                  >
                    <ShieldCheck className="w-4 h-4" /> Aprovar e Efetivar
                  </button>
                  <button
                    type="button"
                    onClick={() => handleApproveSession(true)}
                    className="px-3 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold"
                  >
                    Reconciliar Movimentos
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 4. PRODUTOS SEM CÓDIGO DE BARRAS */}
        {activeTab === 'sem_codigo' && (
          <div className={`p-4 rounded-2xl border ${bgCard} space-y-2`}>
            <div className="font-bold text-sm">Produtos sem código de barras ({withoutBarcodeList.length})</div>
            <div className="divide-y divide-zinc-800 max-h-[60vh] overflow-y-auto text-xs">
              {withoutBarcodeList.map(p => (
                <div key={p.id} className="py-2 flex justify-between items-center">
                  <div>
                    <div className="font-bold">{p.description}</div>
                    <div className="text-zinc-400">SKU: {p.sku || '-'} • Local: {p.location || 'Sem local'}</div>
                  </div>
                  <span className="font-mono font-bold">{p.stock} un.</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 5. HISTÓRICO DE AUDITORIA IMUTÁVEL */}
        {activeTab === 'historico' && (
          <div className={`p-4 rounded-2xl border ${bgCard} space-y-2`}>
            <div className="font-bold text-sm">Histórico Imutável de Movimentações ({auditHistory.length})</div>
            <div className="divide-y divide-zinc-800 max-h-[60vh] overflow-y-auto text-xs">
              {auditHistory.map(h => (
                <div key={h.id} className="py-2 flex justify-between items-center gap-2">
                  <div>
                    <div className="font-bold">{h.product_name || `Produto #${h.product_id}`}</div>
                    <div className="text-zinc-400">{h.reason} • Por: {h.responsible}</div>
                  </div>
                  <div className="text-right font-mono">
                    <div>{h.previous_qty} → {h.counted_qty}</div>
                    <div className="text-[10px] text-zinc-500">{h.created_at}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 6. RELATÓRIOS PDF E EXCEL */}
        {activeTab === 'relatorios' && (
          <div className={`p-4 rounded-2xl border ${bgCard} space-y-4`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-bold text-sm">Relatório de Divergências ({sessionCounts.length} registros)</div>
              <div className="flex gap-2">
                <button type="button" onClick={exportExcelReport} className="px-3 py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold flex items-center gap-1.5">
                  <FileSpreadsheet className="w-4 h-4" /> Exportar Excel
                </button>
                <button type="button" onClick={exportPdfReport} className="px-3 py-2 rounded-xl bg-red-600 text-white text-xs font-bold flex items-center gap-1.5">
                  <FileText className="w-4 h-4" /> Exportar PDF
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 7. GERADOR DE QR CODE DE LOCALIZAÇÃO */}
        {activeTab === 'qrcode' && (
          <div className={`p-4 rounded-2xl border ${bgCard} space-y-3`}>
            <div className="font-bold text-sm flex items-center gap-2"><QrCode className="w-4 h-4 text-red-500" /> Gerar QR Code de Localização (Setor / Prateleira / Caixa)</div>
            <div className="flex flex-wrap gap-2">
              <select value={qrLabelType} onChange={e => setQrLabelType(e.target.value as any)} className="p-2 rounded-xl bg-zinc-950 border border-zinc-700 text-xs text-white">
                <option value="SETOR">SETOR</option>
                <option value="PRATELEIRA">PRATELEIRA</option>
                <option value="CAIXA">CAIXA</option>
              </select>
              <input value={qrLabelCode} onChange={e => setQrLabelCode(e.target.value)} className="flex-1 p-2 rounded-xl bg-zinc-950 border border-zinc-700 text-xs text-white" />
            </div>
            <div className="p-4 rounded-xl bg-white text-black inline-flex flex-col items-center gap-2">
              <img
                src={`https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(`${qrLabelType}:${qrLabelCode}`)}`}
                alt="QR Code Localização"
                className="w-44 h-44"
              />
              <div className="font-black text-sm">{qrLabelType}: {qrLabelCode}</div>
            </div>
          </div>
        )}
      </main>

      {/* Navegação Inferior Fixa (Mobile-First iPhone 15 Pro) */}
      <nav className="fixed bottom-0 inset-x-0 bg-zinc-950/95 backdrop-blur border-t border-zinc-800 px-2 py-2 flex justify-around items-center text-[10px] font-bold text-zinc-400">
        {[
          { id: 'menu', label: 'Menu', icon: ClipboardList },
          { id: 'contagem', label: 'Scanner', icon: ScanBarcode },
          { id: 'dashboard', label: 'Central', icon: LayoutDashboard },
          { id: 'relatorios', label: 'Relatórios', icon: FileSpreadsheet },
          { id: 'qrcode', label: 'QR Local', icon: QrCode }
        ].map(nav => (
          <button
            key={nav.id}
            type="button"
            onClick={() => setActiveTab(nav.id as ViewTab)}
            className={`flex flex-col items-center gap-1 px-3 py-1 rounded-xl ${activeTab === nav.id ? 'text-red-500' : 'text-zinc-400'}`}
          >
            <nav.icon className="w-5 h-5" />
            <span>{nav.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
};
