// src/components/ozzy/OzzyCenterModule.tsx
import React, { useState, useEffect, useCallback } from 'react';
import {
  LayoutDashboard, MessageSquare, GraduationCap, BookOpen, BarChart3,
  Bell, Headphones, FlaskConical, History, ShieldCheck, Search, CheckCircle,
  AlertTriangle, RefreshCw, Plus, Trash2, Edit2, Archive, RotateCcw,
  Download, Power, Sparkles, Save, Wifi, WifiOff, BookMarked
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { OzzyAvatar } from './OzzyMascotBadge';
import { OzzyChatPanel } from './OzzyChatPanel';

type OzzyMenu =
  | 'overview'
  | 'chat'
  | 'teach'
  | 'knowledge'
  | 'analytics'
  | 'alerts'
  | 'virtual'
  | 'test'
  | 'history'
  | 'settings';

const MENUS: { id: OzzyMenu; label: string; desc: string; icon: any }[] = [
  { id: 'overview', label: 'Visão geral', desc: 'Resumo real da Ozzy IA e indicadores', icon: LayoutDashboard },
  { id: 'chat', label: 'Conversar com a Ozzy', desc: 'Pergunte sobre vendas, estoque e oficina', icon: MessageSquare },
  { id: 'teach', label: 'Ensinar a Ozzy', desc: 'Ensine regras da loja em português simples', icon: GraduationCap },
  { id: 'knowledge', label: 'O que a Ozzy sabe', desc: 'Biblioteca de regras e apelidos da loja', icon: BookOpen },
  { id: 'analytics', label: 'Análise da empresa', desc: 'Estoque, lista de compras, financeiro e pátio', icon: BarChart3 },
  { id: 'alerts', label: 'Central de alertas', desc: 'Monitoramento automático de vencimentos e pátio', icon: Bell },
  { id: 'virtual', label: 'Atendimento ao cliente', desc: 'Configurações isoladas da Ozzy Virtual', icon: Headphones },
  { id: 'test', label: 'Testar conhecimentos', desc: 'Simule perguntas antes de colocar em uso', icon: FlaskConical },
  { id: 'history', label: 'Histórico de conversas', desc: 'Todas as conversas salvas e auditoria', icon: History },
  { id: 'settings', label: 'Permissões e configurações', desc: 'Acessos, motor de IA e teste de conexão', icon: ShieldCheck }
];

function fmtBRL(v: number) {
  return `R$ ${(Number(v) || 0).toFixed(2).replace('.', ',')}`;
}

export const OzzyCenterModule: React.FC = () => {
  const [menu, setMenu] = useState<OzzyMenu>('overview');
  const [overview, setOverview] = useState<any>(null);
  const [categories, setCategories] = useState<string[]>([]);
  const [openConvId, setOpenConvId] = useState<string | null>(null);

  // Ensinar a Ozzy
  const [teachText, setTeachText] = useState('');
  const [teachPreview, setTeachPreview] = useState<any>(null);
  const [teachCategory, setTeachCategory] = useState('Informações gerais');
  const [teachAudience, setTeachAudience] = useState<'INTERNA' | 'EXTERNA' | 'AMBAS'>('AMBAS');
  const [teachTitle, setTeachTitle] = useState('');
  const [teachExplanation, setTeachExplanation] = useState('');
  const [teachPriority, setTeachPriority] = useState<'CRITICA' | 'ALTA' | 'NORMAL' | 'BAIXA'>('NORMAL');

  // Biblioteca & Dicionário
  const [knowSubTab, setKnowSubTab] = useState<'regras' | 'apelidos'>('regras');
  const [knowledgeList, setKnowledgeList] = useState<any[]>([]);
  const [knowSearch, setKnowSearch] = useState('');
  const [knowCat, setKnowCat] = useState('all');
  const [versionsModal, setVersionsModal] = useState<{ item: any; versions: any[] } | null>(null);
  const [dictList, setDictList] = useState<any[]>([]);
  const [newDict, setNewDict] = useState({ term: '', meaning: '', synonyms: '' });

  // Análise da empresa
  const [bizData, setBizData] = useState<any>(null);
  const [bizSubTab, setBizSubTab] = useState<'estoque' | 'financeiro' | 'oficina'>('estoque');

  // Alertas
  const [alertsData, setAlertsData] = useState<{ alerts: any[]; rules: any }>({ alerts: [], rules: null });
  const [sweeping, setSweeping] = useState(false);

  // Ozzy Virtual
  const [virtualCfg, setVirtualCfg] = useState<any>(null);

  // Testar conhecimentos
  const [testDomain, setTestDomain] = useState('atendimento');
  const [testQuestion, setTestQuestion] = useState('');
  const [testResult, setTestResult] = useState<any>(null);
  const [testing, setTesting] = useState(false);

  // Histórico
  const [allConversations, setAllConversations] = useState<any[]>([]);
  const [histSearch, setHistSearch] = useState('');

  // Engine Config
  const [engineCfg, setEngineCfg] = useState<any>(null);
  const [connTestResult, setConnTestResult] = useState<any>(null);

  const authHeaders = () => ({
    'Content-Type': 'application/json',
    Authorization: `Bearer ${localStorage.getItem('token')}`
  });

  const loadOverview = useCallback(async () => {
    const res = await fetch('/api/ozzy/overview', { headers: authHeaders() });
    if (res.ok) {
      const data = await res.json();
      setOverview(data);
      if (Array.isArray(data.categories)) setCategories(data.categories);
    }
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (menu === 'knowledge') {
      const qp = new URLSearchParams();
      if (knowSearch.trim()) qp.set('search', knowSearch.trim());
      if (knowCat !== 'all') qp.set('category', knowCat);
      fetch(`/api/ozzy/knowledge?${qp.toString()}`, { headers: authHeaders() })
        .then(r => (r.ok ? r.json() : []))
        .then(setKnowledgeList);
      fetch('/api/ozzy/dictionary', { headers: authHeaders() })
        .then(r => (r.ok ? r.json() : []))
        .then(setDictList);
    } else if (menu === 'analytics') {
      fetch('/api/ozzy/analytics/business', { headers: authHeaders() })
        .then(r => (r.ok ? r.json() : null))
        .then(setBizData);
    } else if (menu === 'alerts') {
      fetch('/api/ozzy/alerts', { headers: authHeaders() })
        .then(r => (r.ok ? r.json() : { alerts: [], rules: null }))
        .then(setAlertsData);
    } else if (menu === 'virtual') {
      fetch('/api/ozzy/virtual/config', { headers: authHeaders() })
        .then(r => (r.ok ? r.json() : null))
        .then(setVirtualCfg);
    } else if (menu === 'history') {
      const q = histSearch.trim() ? `?search=${encodeURIComponent(histSearch.trim())}` : '';
      fetch(`/api/ozzy/conversations${q}`, { headers: authHeaders() })
        .then(r => (r.ok ? r.json() : []))
        .then(setAllConversations);
    } else if (menu === 'settings') {
      fetch('/api/ozzy/engine/config', { headers: authHeaders() })
        .then(r => (r.ok ? r.json() : null))
        .then(setEngineCfg);
    }
  }, [menu, knowSearch, knowCat, histSearch]);

  // Handlers Ensinar
  const handleInterpretTeaching = async () => {
    if (!teachText.trim()) return;
    const res = await fetch('/api/ozzy/teach/interpret', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ text: teachText })
    });
    const data = await res.json();
    if (!res.ok) return alert(data.error || 'Erro ao interpretar');
    setTeachPreview(data);
    setTeachTitle(data.suggested_title);
    setTeachExplanation(data.interpreted_explanation);
    setTeachCategory(data.suggested_category);
    setTeachAudience(data.suggested_audience);
  };

  const handleConfirmTeaching = async (replaceId?: string | null) => {
    const res = await fetch('/api/ozzy/teach/confirm', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        title: teachTitle,
        explanation: teachExplanation,
        raw_teaching: teachText,
        category: teachCategory,
        audience: teachAudience,
        priority: teachPriority,
        replace_knowledge_id: replaceId || null
      })
    });
    if (res.ok) {
      alert('Conhecimento aprendido e salvo com sucesso pela Ozzy!');
      setTeachText('');
      setTeachPreview(null);
      loadOverview();
    } else {
      const d = await res.json();
      alert(d.error || 'Erro ao salvar conhecimento');
    }
  };

  const handleOpenVersions = async (item: any) => {
    const res = await fetch(`/api/ozzy/knowledge/${item.id}/versions`, { headers: authHeaders() });
    const versions = res.ok ? await res.json() : [];
    setVersionsModal({ item, versions });
  };

  const handleRestoreVersion = async (knowledgeId: string, versionId: string) => {
    const res = await fetch(`/api/ozzy/knowledge/${knowledgeId}/restore/${versionId}`, {
      method: 'POST',
      headers: authHeaders()
    });
    if (res.ok) {
      alert('Versão restaurada com sucesso!');
      setVersionsModal(null);
      setKnowSearch(s => s);
      fetch('/api/ozzy/knowledge', { headers: authHeaders() }).then(r => r.json()).then(setKnowledgeList);
    }
  };

  const handleExportShoppingList = () => {
    if (!bizData?.stock?.shopping_list?.length) return;
    const rows = bizData.stock.shopping_list.map((p: any) => ({
      'Produto': p.description,
      'Código': p.sku,
      'Estoque Atual': p.stock,
      'Estoque Mínimo': p.min_stock,
      'Vendas (60d)': p.sold_60d,
      'Qtd Sugerida': p.suggested_buy_qty,
      'Fornecedor': p.supplier,
      'Custo Estimado (R$)': p.estimated_cost ?? ''
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Lista_Compras_Ozzy');
    XLSX.writeFile(wb, `lista_compras_ozzy_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  const handleRunSweep = async () => {
    setSweeping(true);
    try {
      await fetch('/api/ozzy/alerts/sweep', { method: 'POST', headers: authHeaders() });
      const res = await fetch('/api/ozzy/alerts', { headers: authHeaders() });
      if (res.ok) setAlertsData(await res.json());
      loadOverview();
    } finally {
      setSweeping(false);
    }
  };

  const handleRunTest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!testQuestion.trim()) return;
    setTesting(true);
    try {
      const res = await fetch('/api/ozzy/test', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ question: testQuestion, domain: testDomain })
      });
      setTestResult(await res.json());
    } finally {
      setTesting(false);
    }
  };

  const currentMenuMeta = MENUS.find(m => m.id === menu)!;

  return (
    <div className="w-full min-h-[82dvh] flex flex-col lg:flex-row gap-4 text-zinc-100">
      {/* MENU LATERAL OZZY IA 2.0 (10 MENUS COM ÍCONES E DESCRIÇÕES) */}
      <aside className="w-full lg:w-64 shrink-0 rounded-2xl bg-zinc-950 border border-zinc-800 p-3 flex flex-col gap-3">
        <div className="flex items-center gap-3 p-2 border-b border-zinc-800 pb-3">
          <OzzyAvatar size="md" />
          <div className="min-w-0">
            <div className="text-sm font-black tracking-wide text-white flex items-center gap-1.5">
              OZZY IA <span className="px-1.5 py-0.5 rounded bg-red-600 text-[9px] font-black">2.0</span>
            </div>
            <p className="text-[10px] text-zinc-400 truncate">Inteligência Kombat Moto</p>
          </div>
        </div>

        <nav className="grid grid-cols-2 sm:grid-cols-5 lg:grid-cols-1 gap-1">
          {MENUS.map(m => {
            const Icon = m.icon;
            const active = menu === m.id;
            const badge = m.id === 'alerts' && overview?.pending_alerts > 0 ? overview.pending_alerts : null;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => setMenu(m.id)}
                className={`flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-left transition cursor-pointer ${
                  active
                    ? 'bg-red-600 text-white shadow-md shadow-red-950/50'
                    : 'text-zinc-300 hover:bg-zinc-900 hover:text-white'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <Icon size={15} className={active ? 'text-white shrink-0' : 'text-red-400 shrink-0'} />
                  <div className="min-w-0">
                    <div className="text-xs font-bold truncate">{m.label}</div>
                    <div className={`text-[9px] truncate hidden lg:block ${active ? 'text-red-100' : 'text-zinc-500'}`}>
                      {m.desc}
                    </div>
                  </div>
                </div>
                {badge && (
                  <span className={`px-1.5 py-0.5 rounded-full text-[9px] font-black ${active ? 'bg-white text-red-600' : 'bg-red-600 text-white'}`}>
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </aside>

      {/* ÁREA PRINCIPAL */}
      <main className="flex-1 min-w-0 space-y-4">
        {/* Banner explicativo do menu ativo (linguagem simples, zero jargão) */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 rounded-2xl bg-zinc-950 border border-zinc-800">
          <div>
            <h3 className="text-sm font-black uppercase tracking-wider text-white flex items-center gap-2">
              <currentMenuMeta.icon size={16} className="text-red-500" />
              {currentMenuMeta.label}
            </h3>
            <p className="text-xs text-zinc-400 mt-0.5">{currentMenuMeta.desc}</p>
          </div>
          {overview && (
            <div className="flex items-center gap-2 text-[11px]">
              <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-bold ${overview.engine_connected ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30' : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'}`}>
                {overview.engine_connected ? <Wifi size={12} /> : <WifiOff size={12} />}
                {overview.engine_connected ? `IA Conectada (${overview.engine_model})` : 'Modo Dados Reais Locais'}
              </span>
            </div>
          )}
        </div>

        {/* 1. VISÃO GERAL */}
        {menu === 'overview' && overview && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
              {[
                { label: 'Conhecimentos', val: overview.knowledge_total, color: 'text-white' },
                { label: 'Regras Ativas', val: overview.knowledge_active, color: 'text-emerald-400' },
                { label: 'Conversas', val: overview.conversations_total, color: 'text-sky-400' },
                { label: 'Avaliações', val: overview.rated_responses, color: 'text-amber-400' },
                { label: 'Correções', val: overview.corrections_applied, color: 'text-purple-400' },
                { label: 'Consultas Mês', val: overview.module_queries_month, color: 'text-white' },
                { label: 'Alertas Abertos', val: overview.pending_alerts, color: overview.pending_alerts > 0 ? 'text-red-400' : 'text-emerald-400' },
                { label: 'Erros no Mês', val: overview.errors_month, color: overview.errors_month > 0 ? 'text-red-400' : 'text-zinc-400' },
                { label: 'Chamadas API', val: overview.api_calls_month, color: 'text-zinc-300' },
                { label: 'Custo Est. Mês', val: fmtBRL(overview.estimated_cost_brl), color: 'text-zinc-300' }
              ].map((k, i) => (
                <div key={i} className="p-4 rounded-2xl bg-zinc-950 border border-zinc-800">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-zinc-400 block">{k.label}</span>
                  <strong className={`text-xl font-black mt-1 block ${k.color}`}>{k.val}</strong>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <button onClick={() => setMenu('chat')} className="p-5 rounded-2xl bg-zinc-950 hover:bg-zinc-900 border border-zinc-800 hover:border-red-500/50 text-left transition cursor-pointer space-y-1.5">
                <MessageSquare size={20} className="text-red-500" />
                <div className="text-sm font-black text-white">Conversar com a Ozzy</div>
                <p className="text-xs text-zinc-400">Pergunte quanto vendeu hoje, quem está devendo, motos no pátio ou peça uma lista de compras.</p>
              </button>
              <button onClick={() => setMenu('teach')} className="p-5 rounded-2xl bg-zinc-950 hover:bg-zinc-900 border border-zinc-800 hover:border-red-500/50 text-left transition cursor-pointer space-y-1.5">
                <GraduationCap size={20} className="text-red-500" />
                <div className="text-sm font-black text-white">Ensinar uma Regra Nova</div>
                <p className="text-xs text-zinc-400">Escreva em português comum como a Ozzy deve responder sobre pagamentos, descontos ou garantias.</p>
              </button>
              <button onClick={() => setMenu('alerts')} className="p-5 rounded-2xl bg-zinc-950 hover:bg-zinc-900 border border-zinc-800 hover:border-red-500/50 text-left transition cursor-pointer space-y-1.5">
                <Bell size={20} className="text-red-500" />
                <div className="text-sm font-black text-white">Ver Alertas da Empresa ({overview.pending_alerts})</div>
                <p className="text-xs text-zinc-400">Contas a vencer em 2 dias, estoque zerado, clientes atrasados e motos paradas no pátio.</p>
              </button>
            </div>
          </div>
        )}

        {/* 2. CONVERSAR COM A OZZY */}
        {menu === 'chat' && (
          <OzzyChatPanel
            initialConversationId={openConvId}
            onTeachCorrection={txt => {
              setTeachText(`Corrigir esta informação: ${txt.slice(0, 180)}`);
              setMenu('teach');
            }}
          />
        )}

        {/* 3. ENSINAR A OZZY */}
        {menu === 'teach' && (
          <div className="p-5 rounded-2xl bg-zinc-950 border border-zinc-800 space-y-5">
            <div className="space-y-2">
              <label className="block text-xs font-black uppercase text-zinc-200">
                O que você quer ensinar para a Ozzy? (Escreva com suas próprias palavras)
              </label>
              <textarea
                rows={4}
                placeholder="Exemplo: Quando um cliente perguntar se vendemos fiado, informe quais são as formas de pagamento autorizadas pela empresa."
                value={teachText}
                onChange={e => setTeachText(e.target.value)}
                className="w-full p-3.5 bg-zinc-900 border border-zinc-700 rounded-xl text-sm text-white placeholder:text-zinc-500 outline-none focus:border-red-500"
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleInterpretTeaching}
                  disabled={!teachText.trim()}
                  className="px-5 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-40 text-white text-xs font-black uppercase flex items-center gap-2 cursor-pointer"
                >
                  <Sparkles size={14} /> Analisar e Mostrar Prévia
                </button>
              </div>
            </div>

            {teachPreview && (
              <div className="p-5 rounded-2xl bg-zinc-900 border border-red-500/40 space-y-4">
                <div className="flex items-center justify-between border-b border-zinc-800 pb-2.5">
                  <span className="text-xs font-black uppercase text-red-400">Prévia do Aprendizado — Confira antes de salvar</span>
                  <span className="text-[11px] text-zinc-400">Só será gravado após sua confirmação</span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-zinc-400 mb-1">Título do Conhecimento</label>
                    <input type="text" value={teachTitle} onChange={e => setTeachTitle(e.target.value)} className="w-full px-3 py-2 bg-zinc-950 border border-zinc-700 rounded-lg text-xs text-white" />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-zinc-400 mb-1">Categoria Sugerida</label>
                    <select value={teachCategory} onChange={e => setTeachCategory(e.target.value)} className="w-full px-3 py-2 bg-zinc-950 border border-zinc-700 rounded-lg text-xs text-white">
                      {categories.map(c => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-zinc-400 mb-1">Onde a Ozzy deve usar</label>
                    <select value={teachAudience} onChange={e => setTeachAudience(e.target.value as any)} className="w-full px-3 py-2 bg-zinc-950 border border-zinc-700 rounded-lg text-xs text-white">
                      <option value="AMBAS">Interno + Atendimento ao Cliente</option>
                      <option value="INTERNA">Somente Interno (Equipe / Gestão)</option>
                      <option value="EXTERNA">Somente Atendimento ao Cliente (Ozzy Virtual)</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-zinc-400 mb-1">Como a Ozzy interpretou (você pode ajustar o texto)</label>
                  <textarea rows={3} value={teachExplanation} onChange={e => setTeachExplanation(e.target.value)} className="w-full p-3 bg-zinc-950 border border-zinc-700 rounded-lg text-xs text-white" />
                </div>

                <div className="p-3 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-zinc-300">
                  <strong className="text-white">Quando será utilizado:</strong> {teachPreview.when_used}
                </div>

                {teachPreview.conflicts?.length > 0 && (
                  <div className="p-3 rounded-xl bg-amber-500/15 border border-amber-500/40 space-y-2">
                    <div className="text-xs font-black text-amber-300 flex items-center gap-1.5">
                      <AlertTriangle size={14} /> Possível conflito com regra anterior detectado!
                    </div>
                    {teachPreview.conflicts.map((c: any) => (
                      <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 text-xs bg-zinc-950 p-2.5 rounded-lg">
                        <div>
                          <strong className="text-white">{c.title}</strong>
                          <p className="text-zinc-400 text-[11px]">{c.explanation}</p>
                        </div>
                        <button type="button" onClick={() => handleConfirmTeaching(c.id)} className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold cursor-pointer">
                          Substituir esta regra
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex flex-wrap justify-end gap-2 pt-2">
                  <button type="button" onClick={() => setTeachPreview(null)} className="px-4 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-bold cursor-pointer">
                    Cancelar
                  </button>
                  <button type="button" onClick={() => handleConfirmTeaching(null)} className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black uppercase flex items-center gap-1.5 cursor-pointer">
                    <CheckCircle size={14} /> Confirmar Aprendizado
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 4. O QUE A OZZY SABE (BIBLIOTECA + PALAVRAS E APELIDOS DA LOJA) */}
        {menu === 'knowledge' && (
          <div className="space-y-4">
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => setKnowSubTab('regras')} className={`px-4 py-2 rounded-xl text-xs font-black uppercase cursor-pointer ${knowSubTab === 'regras' ? 'bg-red-600 text-white' : 'bg-zinc-950 border border-zinc-800 text-zinc-400'}`}>
                Conhecimentos Aprendidos ({knowledgeList.length})
              </button>
              <button type="button" onClick={() => setKnowSubTab('apelidos')} className={`px-4 py-2 rounded-xl text-xs font-black uppercase flex items-center gap-1.5 cursor-pointer ${knowSubTab === 'apelidos' ? 'bg-red-600 text-white' : 'bg-zinc-950 border border-zinc-800 text-zinc-400'}`}>
                <BookMarked size={13} /> Palavras e Apelidos da Loja ({dictList.length})
              </button>
            </div>

            {knowSubTab === 'regras' ? (
              <div className="space-y-3">
                <div className="flex flex-wrap gap-2">
                  <div className="relative flex-1 min-w-[220px]">
                    <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
                    <input type="text" placeholder="Pesquisar conhecimentos..." value={knowSearch} onChange={e => setKnowSearch(e.target.value)} className="w-full pl-9 pr-3 py-2 bg-zinc-950 border border-zinc-800 rounded-xl text-xs text-white outline-none focus:border-red-500" />
                  </div>
                  <select value={knowCat} onChange={e => setKnowCat(e.target.value)} className="px-3 py-2 bg-zinc-950 border border-zinc-800 rounded-xl text-xs text-white">
                    <option value="all">Todas Categorias</option>
                    {categories.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </div>

                <div className="space-y-2.5">
                  {knowledgeList.map(k => (
                    <div key={k.id} className={`p-4 rounded-2xl bg-zinc-950 border border-zinc-800 space-y-2 ${k.status !== 'ATIVA' ? 'opacity-60' : ''}`}>
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <h4 className="text-sm font-black text-white">{k.title}</h4>
                            <span className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-[10px] text-zinc-300">{k.category}</span>
                            <span className="px-2 py-0.5 rounded bg-red-600/15 text-red-400 text-[10px] font-bold">{k.audience}</span>
                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${k.status === 'ATIVA' ? 'bg-emerald-500/15 text-emerald-400' : 'bg-zinc-800 text-zinc-400'}`}>{k.status}</span>
                            {k.has_duplicate_warning && <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] font-bold">Possível duplicado</span>}
                          </div>
                          <p className="text-xs text-zinc-300 mt-1.5">{k.explanation}</p>
                          <p className="text-[10px] text-zinc-500 mt-1">
                            Origem: {k.origin} · Responsável: {k.updated_by} · Atualizado: {new Date(k.updated_at).toLocaleString('pt-BR')}
                          </p>
                        </div>
                        <div className="flex items-center gap-1">
                          <button type="button" onClick={() => handleOpenVersions(k)} className="p-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-zinc-300 cursor-pointer" title="Ver versões anteriores"><RotateCcw size={13} /></button>
                          <button
                            type="button"
                            onClick={async () => {
                              const next = k.status === 'ATIVA' ? 'INATIVA' : 'ATIVA';
                              await fetch(`/api/ozzy/knowledge/${k.id}`, { method: 'PUT', headers: authHeaders(), body: JSON.stringify({ status: next, change_reason: `Status alterado para ${next}` }) });
                              fetch('/api/ozzy/knowledge', { headers: authHeaders() }).then(r => r.json()).then(setKnowledgeList);
                            }}
                            className="p-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-amber-400 cursor-pointer"
                            title="Ativar / Desativar"
                          >
                            <Power size={13} />
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await fetch(`/api/ozzy/knowledge/${k.id}`, { method: 'PUT', headers: authHeaders(), body: JSON.stringify({ status: 'ARQUIVADA', change_reason: 'Arquivado pelo administrador' }) });
                              fetch('/api/ozzy/knowledge', { headers: authHeaders() }).then(r => r.json()).then(setKnowledgeList);
                            }}
                            className="p-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-zinc-400 cursor-pointer"
                            title="Arquivar"
                          >
                            <Archive size={13} />
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              if (!confirm(`Excluir definitivamente "${k.title}"?`)) return;
                              await fetch(`/api/ozzy/knowledge/${k.id}`, { method: 'DELETE', headers: authHeaders() });
                              fetch('/api/ozzy/knowledge', { headers: authHeaders() }).then(r => r.json()).then(setKnowledgeList);
                            }}
                            className="p-1.5 rounded-lg bg-zinc-900 hover:bg-red-600/20 text-red-400 cursor-pointer"
                            title="Excluir"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              /* PALAVRAS E APELIDOS DA LOJA */
              <div className="space-y-4">
                <form
                  onSubmit={async e => {
                    e.preventDefault();
                    if (!newDict.term.trim() || !newDict.meaning.trim()) return;
                    const res = await fetch('/api/ozzy/dictionary', { method: 'POST', headers: authHeaders(), body: JSON.stringify(newDict) });
                    if (res.ok) {
                      setNewDict({ term: '', meaning: '', synonyms: '' });
                      fetch('/api/ozzy/dictionary', { headers: authHeaders() }).then(r => r.json()).then(setDictList);
                    }
                  }}
                  className="p-4 rounded-2xl bg-zinc-950 border border-zinc-800 grid grid-cols-1 md:grid-cols-12 gap-2.5"
                >
                  <input type="text" placeholder="Apelido / Abreviação (ex: Kit rel)" value={newDict.term} onChange={e => setNewDict({ ...newDict, term: e.target.value })} className="md:col-span-3 px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-xs text-white" />
                  <input type="text" placeholder="Significado oficial (ex: Kit relação completo)" value={newDict.meaning} onChange={e => setNewDict({ ...newDict, meaning: e.target.value })} className="md:col-span-4 px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-xs text-white" />
                  <input type="text" placeholder="Sinônimos (separados por vírgula)" value={newDict.synonyms} onChange={e => setNewDict({ ...newDict, synonyms: e.target.value })} className="md:col-span-3 px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-xs text-white" />
                  <button type="submit" className="md:col-span-2 px-3 py-2 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-black uppercase flex items-center justify-center gap-1 cursor-pointer">
                    <Plus size={14} /> Salvar
                  </button>
                </form>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  {dictList.map(d => (
                    <div key={d.id} className="p-3.5 rounded-xl bg-zinc-950 border border-zinc-800 flex items-start justify-between gap-2">
                      <div>
                        <span className="text-xs font-black text-red-400">{d.term}</span>
                        <span className="text-xs text-zinc-300"> = {d.meaning}</span>
                        {d.synonyms && <p className="text-[10px] text-zinc-500 mt-0.5">Sinônimos: {d.synonyms}</p>}
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          await fetch(`/api/ozzy/dictionary/${d.id}`, { method: 'DELETE', headers: authHeaders() });
                          fetch('/api/ozzy/dictionary', { headers: authHeaders() }).then(r => r.json()).then(setDictList);
                        }}
                        className="p-1 text-zinc-500 hover:text-red-400 cursor-pointer"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Modal de Versões Anteriores */}
            {versionsModal && (
              <div className="fixed inset-0 z-[280] bg-black/80 flex items-center justify-center p-4">
                <div className="w-full max-w-xl rounded-2xl bg-zinc-950 border border-zinc-800 p-5 space-y-3">
                  <div className="flex justify-between items-center border-b border-zinc-800 pb-2">
                    <h4 className="text-sm font-black text-white">Versões — {versionsModal.item.title}</h4>
                    <button onClick={() => setVersionsModal(null)} className="text-zinc-400 hover:text-white cursor-pointer">×</button>
                  </div>
                  <div className="max-h-72 overflow-y-auto space-y-2">
                    {versionsModal.versions.map(v => (
                      <div key={v.id} className="p-3 rounded-xl bg-zinc-900 border border-zinc-800 flex items-start justify-between gap-3">
                        <div className="text-xs">
                          <div className="font-bold text-white">Versão #{v.version_number} — {v.changed_by}</div>
                          <p className="text-zinc-300 mt-0.5">{v.explanation}</p>
                          <span className="text-[10px] text-zinc-500">{v.change_reason} · {new Date(v.created_at).toLocaleString('pt-BR')}</span>
                        </div>
                        <button type="button" onClick={() => handleRestoreVersion(versionsModal.item.id, v.id)} className="px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[10px] font-bold shrink-0 cursor-pointer">
                          Restaurar
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 5. ANÁLISE DA EMPRESA (ESTOQUE / FINANCEIRO / OFICINA) */}
        {menu === 'analytics' && bizData && (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
              {(['estoque', 'financeiro', 'oficina'] as const).map(t => (
                <button key={t} type="button" onClick={() => setBizSubTab(t)} className={`px-4 py-2 rounded-xl text-xs font-black uppercase cursor-pointer ${bizSubTab === t ? 'bg-red-600 text-white' : 'bg-zinc-950 border border-zinc-800 text-zinc-400'}`}>
                  {t === 'estoque' ? 'Inteligência de Estoque' : t === 'financeiro' ? 'Inteligência Financeira' : 'Inteligência da Oficina & Pátio'}
                </button>
              ))}
            </div>

            {bizSubTab === 'estoque' && bizData.stock && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  <div className="p-3.5 rounded-xl bg-zinc-950 border border-zinc-800"><span className="text-[10px] text-zinc-400 uppercase block">Total Produtos</span><strong className="text-lg font-black text-white">{bizData.stock.total_products}</strong></div>
                  <div className="p-3.5 rounded-xl bg-zinc-950 border border-zinc-800"><span className="text-[10px] text-zinc-400 uppercase block">Sem Estoque</span><strong className="text-lg font-black text-red-400">{bizData.stock.out_of_stock_count}</strong></div>
                  <div className="p-3.5 rounded-xl bg-zinc-950 border border-zinc-800"><span className="text-[10px] text-zinc-400 uppercase block">Estoque Baixo</span><strong className="text-lg font-black text-amber-400">{bizData.stock.low_stock_count}</strong></div>
                  <div className="p-3.5 rounded-xl bg-zinc-950 border border-zinc-800"><span className="text-[10px] text-zinc-400 uppercase block">Custo Est. Reposição</span><strong className="text-lg font-black text-emerald-400">{fmtBRL(bizData.stock.shopping_list_estimated_total)}</strong></div>
                </div>
                <div className="rounded-2xl bg-zinc-950 border border-zinc-800 overflow-hidden">
                  <div className="flex items-center justify-between px-4 py-3 bg-zinc-900 border-b border-zinc-800">
                    <span className="text-xs font-black uppercase text-white">Lista de Compras Sugerida (Não executa compras automaticamente)</span>
                    <button type="button" onClick={handleExportShoppingList} className="px-3 py-1.5 rounded-lg bg-emerald-600/20 border border-emerald-500/40 text-emerald-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer">
                      <Download size={13} /> Exportar Excel
                    </button>
                  </div>
                  <div className="overflow-x-auto max-h-96">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-zinc-950 text-zinc-400 uppercase text-[10px] sticky top-0">
                        <tr>
                          <th className="p-2.5">Produto</th>
                          <th className="p-2.5">Código</th>
                          <th className="p-2.5">Atual</th>
                          <th className="p-2.5">Mínimo</th>
                          <th className="p-2.5">Vendas 60d</th>
                          <th className="p-2.5">Sugestão</th>
                          <th className="p-2.5">Fornecedor</th>
                          <th className="p-2.5">Custo Est.</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-800">
                        {bizData.stock.shopping_list.map((p: any) => (
                          <tr key={p.id}>
                            <td className="p-2.5 font-bold text-white">{p.description}</td>
                            <td className="p-2.5 font-mono text-zinc-400">{p.sku}</td>
                            <td className="p-2.5 font-black text-red-400">{p.stock}</td>
                            <td className="p-2.5 text-zinc-400">{p.min_stock}</td>
                            <td className="p-2.5 text-zinc-300">{p.sold_60d}</td>
                            <td className="p-2.5 font-black text-emerald-400">{p.suggested_buy_qty} un</td>
                            <td className="p-2.5 text-zinc-400">{p.supplier}</td>
                            <td className="p-2.5 text-zinc-200">{p.estimated_cost !== null ? fmtBRL(p.estimated_cost) : 'Sem custo'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {bizSubTab === 'financeiro' && bizData.financial && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                  <div className="p-3.5 rounded-xl bg-zinc-950 border border-zinc-800"><span className="text-[10px] text-zinc-400 uppercase block">Faturamento Mês</span><strong className="text-base font-black text-white">{fmtBRL(bizData.financial.sales.gross_revenue)}</strong></div>
                  <div className="p-3.5 rounded-xl bg-zinc-950 border border-zinc-800"><span className="text-[10px] text-zinc-400 uppercase block">Recebido Efetivo</span><strong className="text-base font-black text-emerald-400">{fmtBRL(bizData.financial.sales.received_amount)}</strong></div>
                  <div className="p-3.5 rounded-xl bg-zinc-950 border border-zinc-800"><span className="text-[10px] text-zinc-400 uppercase block">A Receber Aberto</span><strong className="text-base font-black text-sky-400">{fmtBRL(bizData.financial.accounts_receivable.total_open)}</strong></div>
                  <div className="p-3.5 rounded-xl bg-zinc-950 border border-zinc-800"><span className="text-[10px] text-zinc-400 uppercase block">A Pagar Aberto</span><strong className="text-base font-black text-red-400">{fmtBRL(bizData.financial.accounts_payable.total_open)}</strong></div>
                  <div className="p-3.5 rounded-xl bg-zinc-950 border border-zinc-800"><span className="text-[10px] text-zinc-400 uppercase block">Repasses Pendentes</span><strong className="text-base font-black text-amber-400">{fmtBRL(bizData.financial.total_pending_mechanic_payouts)}</strong></div>
                </div>
                <p className="text-[11px] text-zinc-500">
                  * Separação contábil preservada: faturamento bruto ≠ lucro líquido; contas pendentes nunca são contabilizadas como recebidas.
                </p>
              </div>
            )}

            {bizSubTab === 'oficina' && bizData.workshop && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  <div className="p-3.5 rounded-xl bg-zinc-950 border border-zinc-800"><span className="text-[10px] text-zinc-400 uppercase block">Motos Cadastradas</span><strong className="text-lg font-black text-white">{bizData.workshop.motorcycles_count}</strong></div>
                  <div className="p-3.5 rounded-xl bg-zinc-950 border border-zinc-800"><span className="text-[10px] text-zinc-400 uppercase block">No Pátio</span><strong className="text-lg font-black text-amber-400">{bizData.workshop.patio_total_count}</strong></div>
                  <div className="p-3.5 rounded-xl bg-zinc-950 border border-zinc-800"><span className="text-[10px] text-zinc-400 uppercase block">OS Abertas</span><strong className="text-lg font-black text-sky-400">{bizData.workshop.open_os_count}</strong></div>
                  <div className="p-3.5 rounded-xl bg-zinc-950 border border-zinc-800"><span className="text-[10px] text-zinc-400 uppercase block">Prontas p/ Entrega</span><strong className="text-lg font-black text-emerald-400">{bizData.workshop.ready_for_delivery_count}</strong></div>
                </div>
                <div className="rounded-2xl bg-zinc-950 border border-zinc-800 overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-zinc-900 text-zinc-400 uppercase text-[10px]">
                      <tr>
                        <th className="p-3">Cliente</th>
                        <th className="p-3">Placa</th>
                        <th className="p-3">Modelo</th>
                        <th className="p-3">Dias no Pátio</th>
                        <th className="p-3">Situação</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800">
                      {bizData.workshop.stuck_bikes.length === 0 ? (
                        <tr><td colSpan={5} className="p-6 text-center text-zinc-500">Nenhuma moto parada há 3+ dias no pátio.</td></tr>
                      ) : (
                        bizData.workshop.stuck_bikes.map((b: any) => (
                          <tr key={b.id}>
                            <td className="p-3 font-bold text-white">{b.customer_name}</td>
                            <td className="p-3 font-mono text-red-400">{b.plate}</td>
                            <td className="p-3 text-zinc-300">{b.model}</td>
                            <td className="p-3 font-black text-amber-400">{b.days_in_patio} dia(s)</td>
                            <td className="p-3 text-zinc-300">{b.status}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 6. CENTRAL DE ALERTAS */}
        {menu === 'alerts' && (
          <div className="space-y-4">
            {alertsData.rules && (
              <div className="p-4 rounded-2xl bg-zinc-950 border border-zinc-800 flex flex-wrap items-end justify-between gap-3">
                <div className="flex flex-wrap items-end gap-3">
                  <div>
                    <label className="block text-[10px] font-bold text-zinc-400 uppercase mb-1">Avisar Contas a Pagar (dias antes)</label>
                    <input
                      type="number"
                      min="0"
                      value={alertsData.rules.payable_days_before}
                      onChange={e => setAlertsData(prev => ({ ...prev, rules: { ...prev.rules, payable_days_before: Number(e.target.value) } }))}
                      className="w-28 px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-xs font-bold text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-zinc-400 uppercase mb-1">Moto Parada no Pátio (dias)</label>
                    <input
                      type="number"
                      min="1"
                      value={alertsData.rules.patio_max_days}
                      onChange={e => setAlertsData(prev => ({ ...prev, rules: { ...prev.rules, patio_max_days: Number(e.target.value) } }))}
                      className="w-28 px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-xs font-bold text-white"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      await fetch('/api/ozzy/alerts/rules', { method: 'PUT', headers: authHeaders(), body: JSON.stringify(alertsData.rules) });
                      alert('Regras de alerta salvas!');
                    }}
                    className="px-4 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-xs font-bold text-white flex items-center gap-1.5 cursor-pointer"
                  >
                    <Save size={13} /> Salvar Prazos
                  </button>
                </div>
                <button
                  type="button"
                  onClick={handleRunSweep}
                  disabled={sweeping}
                  className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-black uppercase flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw size={13} className={sweeping ? 'animate-spin' : ''} /> Verificar Agora
                </button>
              </div>
            )}

            <div className="space-y-2.5">
              {alertsData.alerts.length === 0 ? (
                <div className="p-8 text-center rounded-2xl bg-zinc-950 border border-zinc-800 text-zinc-400 text-xs">
                  Nenhum alerta pendente no momento! Clique em <strong>Verificar Agora</strong> para varrer o sistema.
                </div>
              ) : (
                alertsData.alerts.map(a => (
                  <div key={a.id} className="p-4 rounded-2xl bg-zinc-950 border border-zinc-800 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className={`px-2 py-0.5 rounded text-[9px] font-black uppercase ${a.severity === 'CRITICA' ? 'bg-red-600 text-white' : a.severity === 'ALTA' ? 'bg-amber-500/20 text-amber-300' : 'bg-sky-500/20 text-sky-300'}`}>
                          {a.severity}
                        </span>
                        <h4 className="text-xs font-black text-white">{a.title}</h4>
                      </div>
                      <p className="text-xs text-zinc-400 mt-1">{a.description}</p>
                    </div>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={async () => {
                          await fetch(`/api/ozzy/alerts/${a.id}`, { method: 'PATCH', headers: authHeaders(), body: JSON.stringify({ status: 'RESOLVIDO' }) });
                          handleRunSweep();
                        }}
                        className="px-3 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 text-[11px] font-bold cursor-pointer"
                      >
                        Resolver
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await fetch(`/api/ozzy/alerts/${a.id}`, { method: 'PATCH', headers: authHeaders(), body: JSON.stringify({ status: 'IGNORADO' }) });
                          const res = await fetch('/api/ozzy/alerts', { headers: authHeaders() });
                          if (res.ok) setAlertsData(await res.json());
                        }}
                        className="px-3 py-1.5 rounded-lg bg-zinc-800 text-zinc-400 text-[11px] font-bold cursor-pointer"
                      >
                        Ignorar
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* 7. ATENDIMENTO AO CLIENTE (OZZY VIRTUAL ISOLADA) */}
        {menu === 'virtual' && virtualCfg && (
          <div className="p-5 rounded-2xl bg-zinc-950 border border-zinc-800 space-y-4">
            <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-200">
              <strong>Isolamento Garantido:</strong> A <strong>Ozzy Virtual</strong> é separada da Ozzy Administrativa. Ela nunca revela custos de aquisição, margens, comissões dos mecânicos, dados de outros clientes ou informações financeiras internas.
            </div>
            {!virtualCfg.whatsapp_integrated && (
              <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">
                Integração automática com WhatsApp está <strong>desativada</strong> (requer conexão autorizada). A Ozzy Virtual atende no Catálogo Público e no Simulador de Testes.
              </div>
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {[
                { key: 'greeting', label: 'Saudação Inicial' },
                { key: 'tone', label: 'Tom de Atendimento' },
                { key: 'business_hours', label: 'Horário de Funcionamento' },
                { key: 'payment_rules', label: 'Formas de Pagamento Vigentes' },
                { key: 'warranty_policy', label: 'Política de Garantias' },
                { key: 'discount_policy', label: 'Política de Descontos' },
                { key: 'order_procedures', label: 'Procedimento de Encomendas' },
                { key: 'human_handoff_message', label: 'Mensagem ao Chamar Atendente Humano' }
              ].map(f => (
                <div key={f.key}>
                  <label className="block text-[11px] font-bold text-zinc-400 mb-1">{f.label}</label>
                  <textarea
                    rows={2}
                    value={virtualCfg[f.key] || ''}
                    onChange={e => setVirtualCfg({ ...virtualCfg, [f.key]: e.target.value })}
                    className="w-full p-2.5 bg-zinc-900 border border-zinc-700 rounded-xl text-xs text-white outline-none focus:border-red-500"
                  />
                </div>
              ))}
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={async () => {
                  const res = await fetch('/api/ozzy/virtual/config', { method: 'PUT', headers: authHeaders(), body: JSON.stringify(virtualCfg) });
                  if (res.ok) alert('Configurações da Ozzy Virtual salvas com sucesso!');
                }}
                className="px-5 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-black uppercase flex items-center gap-1.5 cursor-pointer"
              >
                <Save size={14} /> Salvar Configurações da Ozzy Virtual
              </button>
            </div>
          </div>
        )}

        {/* 8. TESTAR CONHECIMENTOS ("TESTAR A OZZY") */}
        {menu === 'test' && (
          <div className="p-5 rounded-2xl bg-zinc-950 border border-zinc-800 space-y-4">
            <form onSubmit={handleRunTest} className="grid grid-cols-1 md:grid-cols-12 gap-3">
              <select value={testDomain} onChange={e => setTestDomain(e.target.value)} className="md:col-span-3 px-3 py-2.5 bg-zinc-900 border border-zinc-700 rounded-xl text-xs font-bold text-white">
                <option value="atendimento">Atendimento ao cliente (Ozzy Virtual)</option>
                <option value="compatibilidade">Compatibilidade de peças (Ozzy Virtual)</option>
                <option value="vendas">Vendas (Administrativo)</option>
                <option value="estoque">Estoque (Administrativo)</option>
                <option value="oficina">Oficina (Administrativo)</option>
                <option value="financeiro">Financeiro (Administrativo)</option>
                <option value="cobrancas">Cobranças (Administrativo)</option>
              </select>
              <input
                type="text"
                placeholder="Digite uma pergunta de teste (não altera dados nem envia mensagens)..."
                value={testQuestion}
                onChange={e => setTestQuestion(e.target.value)}
                className="md:col-span-7 px-3.5 py-2.5 bg-zinc-900 border border-zinc-700 rounded-xl text-xs text-white"
              />
              <button type="submit" disabled={testing} className="md:col-span-2 px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-black uppercase cursor-pointer">
                {testing ? 'Testando...' : 'Testar Agora'}
              </button>
            </form>

            {testResult && (
              <div className="p-4 rounded-xl bg-zinc-900 border border-zinc-800 space-y-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-black uppercase text-red-400">Resultado da Simulação (Ambiente: {testResult.mode})</span>
                  <button
                    type="button"
                    onClick={() => {
                      setTeachText(`Quando perguntarem "${testQuestion}", responder corretamente: `);
                      setMenu('teach');
                    }}
                    className="px-3 py-1 rounded-lg bg-amber-600/20 text-amber-300 font-bold cursor-pointer"
                  >
                    Corrigir / Ensinar Regra
                  </button>
                </div>
                <div className="p-3 rounded-lg bg-zinc-950 text-zinc-100 whitespace-pre-line">{testResult.reply}</div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-[11px]">
                  <div className="p-2.5 rounded-lg bg-zinc-950"><strong className="text-zinc-400 block">Conhecimentos usados:</strong> {testResult.knowledge_used?.map((k: any) => k.title).join(', ') || 'Nenhum'}</div>
                  <div className="p-2.5 rounded-lg bg-zinc-950"><strong className="text-zinc-400 block">Dados consultados:</strong> {testResult.modules_consulted?.join(', ') || 'Nenhum'}</div>
                  <div className="p-2.5 rounded-lg bg-zinc-950"><strong className="text-zinc-400 block">Informações ausentes:</strong> {testResult.missing_info?.join(', ') || 'Nenhuma'}</div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 9. HISTÓRICO DE CONVERSAS */}
        {menu === 'history' && (
          <div className="space-y-3">
            <input type="text" placeholder="Pesquisar no histórico de conversas..." value={histSearch} onChange={e => setHistSearch(e.target.value)} className="w-full px-4 py-2.5 bg-zinc-950 border border-zinc-800 rounded-xl text-xs text-white" />
            <div className="divide-y divide-zinc-800 rounded-2xl bg-zinc-950 border border-zinc-800 overflow-hidden">
              {allConversations.length === 0 ? (
                <p className="p-8 text-center text-xs text-zinc-500">Nenhuma conversa registrada.</p>
              ) : (
                allConversations.map(c => (
                  <div key={c.id} className="p-3.5 flex items-center justify-between hover:bg-zinc-900/50">
                    <div>
                      <div className="text-xs font-bold text-white">{c.title}</div>
                      <span className="text-[10px] text-zinc-500">{c.message_count} mensagem(ns) · Atualizada em {new Date(c.updated_at).toLocaleString('pt-BR')}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => { setOpenConvId(c.id); setMenu('chat'); }}
                      className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[11px] font-bold cursor-pointer"
                    >
                      Abrir no Chat
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* 10. PERMISSÕES E CONFIGURAÇÕES */}
        {menu === 'settings' && engineCfg && (
          <div className="space-y-4">
            <div className="p-5 rounded-2xl bg-zinc-950 border border-zinc-800 space-y-4">
              <h4 className="text-xs font-black uppercase text-red-400">Motor de Inteligência Artificial (Chaves protegidas no servidor)</h4>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-zinc-400 mb-1">Provedor</label>
                  <select value={engineCfg.provider} onChange={e => setEngineCfg({ ...engineCfg, provider: e.target.value })} className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-xs text-white">
                    <option value="gemini">Google Gemini (Nativo)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-zinc-400 mb-1">Modelo</label>
                  <select value={engineCfg.model} onChange={e => setEngineCfg({ ...engineCfg, model: e.target.value })} className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-xs text-white">
                    <option value="gemini-2.5-flash">gemini-2.5-flash (Rápido e econômico)</option>
                    <option value="gemini-2.5-pro">gemini-2.5-pro (Análise profunda)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-zinc-400 mb-1">Limite Mensal de Consultas</label>
                  <input type="number" value={engineCfg.monthly_limit} onChange={e => setEngineCfg({ ...engineCfg, monthly_limit: Number(e.target.value) })} className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-xs text-white" />
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    await fetch('/api/ozzy/engine/config', { method: 'PUT', headers: authHeaders(), body: JSON.stringify(engineCfg) });
                    alert('Configurações do motor salvas!');
                  }}
                  className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-black uppercase cursor-pointer"
                >
                  Salvar Motor
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const res = await fetch('/api/ozzy/engine/test-connection', { method: 'POST', headers: authHeaders() });
                    setConnTestResult(await res.json());
                  }}
                  className="px-4 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-bold cursor-pointer"
                >
                  Testar Conexão
                </button>
              </div>
              {connTestResult && (
                <div className={`p-3 rounded-xl text-xs ${connTestResult.connected ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30' : 'bg-amber-500/15 text-amber-200 border border-amber-500/30'}`}>
                  {connTestResult.message}
                </div>
              )}
            </div>

            <div className="p-5 rounded-2xl bg-zinc-950 border border-zinc-800 space-y-2.5">
              <h4 className="text-xs font-black uppercase text-white">Níveis de Acesso e Segurança Ativos no Backend</h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
                <div className="p-3 rounded-xl bg-zinc-900 border border-zinc-800"><strong className="text-red-400 block">Administrador</strong>Acesso total, ensinar regras, financeiro, aprovar ações e configurações.</div>
                <div className="p-3 rounded-xl bg-zinc-900 border border-zinc-800"><strong className="text-sky-400 block">Atendente / Vendedor</strong>Consultas comerciais e operacionais permitidas, sem custos/margens.</div>
                <div className="p-3 rounded-xl bg-zinc-900 border border-zinc-800"><strong className="text-amber-400 block">Mecânico</strong>Serviços, motocicletas no pátio e próprios repasses.</div>
                <div className="p-3 rounded-xl bg-zinc-900 border border-zinc-800"><strong className="text-emerald-400 block">Cliente (Ozzy Virtual)</strong>Somente catálogo público, horários e formas de pagamento.</div>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
};

export default OzzyCenterModule;
