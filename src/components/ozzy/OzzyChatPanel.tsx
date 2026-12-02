// src/components/ozzy/OzzyChatPanel.tsx
import React, { useState, useEffect, useRef } from 'react';
import {
  Send, Plus, Search, Copy, Check, Mic, MicOff, Paperclip, ThumbsUp,
  ThumbsDown, Edit3, Sparkles, AlertCircle, Download, CheckCircle, XCircle,
  MessageSquare, BarChart3
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { OzzyAvatar } from './OzzyMascotBadge';

interface OzzyChatPanelProps {
  onTeachCorrection: (prefillText: string) => void;
  initialConversationId?: string | null;
  onQueryCompleted?: () => void;
}

const SUGGESTED_QUESTIONS = [
  'Quais são os produtos mais vendidos da loja?',
  'Quais peças precisam de reposição e qual a sugestão de compras?',
  'Mostre o faturamento diário e mensal da loja',
  'Quais clientes estão inadimplentes?',
  'Quais contas tenho a pagar e a receber?',
  'Quais ordens de serviço estão abertas e motos no pátio?',
  'Mostre o histórico recente de vendas',
  'Gere um relatório financeiro completo da empresa',
  'Consulte o estoque de peças de freio ou relação',
  'Compare minhas vendas deste mês com o mês passado'
];

function fmtChartVal(val: number, unit?: string) {
  if (unit === 'BRL') {
    return `R$ ${(Number(val) || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  return `${Number(val) || 0}${unit ? ` ${unit}` : ''}`;
}

export const OzzyStructuredDataView: React.FC<{
  data: any;
  onExportTable?: (table: { title: string; columns: string[]; rows: string[][] }) => void;
}> = ({ data, onExportTable }) => {
  if (!data) return null;

  const chart = data.type === 'chart' ? data : data.type === 'composite' ? data.chart : null;
  const table = data.type === 'table' ? data : data.type === 'composite' ? data.table : null;

  const maxChartVal = chart?.series?.length
    ? Math.max(...chart.series.map((s: any) => Math.abs(Number(s.value) || 0)), 1)
    : 1;

  return (
    <div className="space-y-3 mt-2">
      {/* Gráfico Executivo Interativo */}
      {chart && Array.isArray(chart.series) && chart.series.length > 0 && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2 border-b border-zinc-800/80 pb-2">
            <span className="text-[11px] font-black text-zinc-100 flex items-center gap-1.5">
              <BarChart3 size={13} className="text-red-500" />
              {chart.title}
            </span>
            <span className="text-[9px] uppercase font-bold text-zinc-500">Dados Reais SQLite</span>
          </div>
          <div className="space-y-2">
            {chart.series.map((item: any, idx: number) => {
              const val = Math.max(0, Number(item.value) || 0);
              const pct = Math.max(4, Math.min(100, Math.round((val / maxChartVal) * 100)));
              return (
                <div key={idx} className="space-y-1">
                  <div className="flex items-center justify-between text-[10px] gap-2">
                    <span className="font-bold text-zinc-200 truncate">{item.label}</span>
                    <div className="flex items-center gap-2 shrink-0">
                      {item.secondaryLabel && (
                        <span className="text-zinc-500">{item.secondaryLabel}</span>
                      )}
                      <span className="font-black text-emerald-400 font-mono">
                        {fmtChartVal(val, chart.unit)}
                      </span>
                    </div>
                  </div>
                  <div className="w-full h-2 rounded-full bg-zinc-900 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-red-600 via-rose-500 to-amber-500 transition-all duration-500"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Tabela Estruturada + Exportar Excel */}
      {table && Array.isArray(table.rows) && table.rows.length > 0 && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-950 overflow-hidden">
          <div className="flex items-center justify-between px-3 py-2 bg-zinc-900 border-b border-zinc-800">
            <span className="text-[11px] font-black text-zinc-200">{table.title}</span>
            {onExportTable && (
              <button
                type="button"
                onClick={() => onExportTable(table)}
                className="text-[10px] font-bold text-emerald-400 hover:text-emerald-300 flex items-center gap-1 cursor-pointer"
              >
                <Download size={11} /> Exportar Excel
              </button>
            )}
          </div>
          <div className="overflow-x-auto max-h-64">
            <table className="w-full text-[11px] text-left">
              <thead className="bg-zinc-950 text-zinc-400 uppercase text-[9px] sticky top-0">
                <tr>
                  {(table.columns || []).map((c: string, i: number) => (
                    <th key={i} className="p-2 whitespace-nowrap">{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {table.rows.map((row: string[], ri: number) => (
                  <tr key={ri} className="hover:bg-zinc-900/50">
                    {row.map((cell, ci) => (
                      <td key={ci} className="p-2 text-zinc-200 whitespace-nowrap">{cell}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};

export const OzzyChatPanel: React.FC<OzzyChatPanelProps> = ({
  onTeachCorrection,
  initialConversationId = null,
  onQueryCompleted
}) => {
  const [conversations, setConversations] = useState<any[]>([]);
  const [convSearch, setConvSearch] = useState('');
  const [activeConvId, setActiveConvId] = useState<string | null>(initialConversationId);
  const [messages, setMessages] = useState<any[]>([]);
  const [input, setInput] = useState('');
  const [attachmentName, setAttachmentName] = useState('');
  const [sending, setSending] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const endRef = useRef<HTMLDivElement | null>(null);

  const authHeaders = () => ({
    'Content-Type': 'application/json',
    Authorization: `Bearer ${localStorage.getItem('token')}`
  });

  const loadConversations = async () => {
    const q = convSearch.trim() ? `?search=${encodeURIComponent(convSearch.trim())}` : '';
    const res = await fetch(`/api/ozzy/conversations${q}`, { headers: authHeaders() });
    if (res.ok) setConversations(await res.json());
  };

  const loadMessages = async (convId: string) => {
    const res = await fetch(`/api/ozzy/conversations/${convId}/messages`, { headers: authHeaders() });
    if (res.ok) setMessages(await res.json());
  };

  useEffect(() => {
    loadConversations();
  }, [convSearch]);

  useEffect(() => {
    if (initialConversationId) {
      setActiveConvId(initialConversationId);
    }
  }, [initialConversationId]);

  useEffect(() => {
    if (activeConvId) loadMessages(activeConvId);
    else setMessages([]);
  }, [activeConvId]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  const handleNewConversation = () => {
    setActiveConvId(null);
    setMessages([]);
  };

  const handleRenameConversation = async (conv: any) => {
    const nextTitle = prompt('Novo nome da conversa:', conv.title);
    if (!nextTitle || !nextTitle.trim()) return;
    await fetch(`/api/ozzy/conversations/${conv.id}`, {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify({ title: nextTitle.trim() })
    });
    loadConversations();
  };

  const handleSend = async (customText?: string) => {
    const text = (customText ?? input).trim();
    if (!text || sending) return;
    setSending(true);
    setInput('');

    const tempUserMsg = {
      id: `tmp-${Date.now()}`,
      role: 'user',
      content: text,
      attachment_name: attachmentName || null
    };
    setMessages(prev => [...prev, tempUserMsg]);

    try {
      const res = await fetch('/api/ozzy/chat', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          message: text,
          conversation_id: activeConvId,
          mode: 'ADMIN',
          attachment_name: attachmentName || undefined
        })
      });
      const data = await res.json();
      setAttachmentName('');
      if (!res.ok) throw new Error(data.error || 'Erro ao conversar com a Ozzy');

      if (!activeConvId && data.conversation_id) {
        setActiveConvId(data.conversation_id);
      }
      setMessages(prev => [
        ...prev,
        {
          id: data.message_id || `ozzy-${Date.now()}`,
          role: 'ozzy',
          content: data.reply,
          structured_data: data.structured_data,
          knowledge_used: data.knowledge_used || [],
          modules_consulted: data.modules_consulted || [],
          action_proposal: data.action_proposal || null,
          metrics: data.metrics || null
        }
      ]);
      loadConversations();
      onQueryCompleted?.();
      window.dispatchEvent(new CustomEvent('ozzy:usage-updated'));
    } catch (err: any) {
      setMessages(prev => [
        ...prev,
        { id: `err-${Date.now()}`, role: 'ozzy', content: `Erro: ${err.message}` }
      ]);
    } finally {
      setSending(false);
    }
  };

  const handleVoiceInput = () => {
    const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      alert('Seu navegador não suporta entrada por voz.');
      return;
    }
    const rec = new SpeechRec();
    rec.lang = 'pt-BR';
    rec.onstart = () => setListening(true);
    rec.onend = () => setListening(false);
    rec.onresult = (e: any) => {
      const transcript = e.results?.[0]?.[0]?.transcript || '';
      if (transcript) setInput(prev => (prev ? `${prev} ${transcript}` : transcript));
    };
    rec.start();
  };

  const handleCopy = (id: string, text: string) => {
    navigator.clipboard?.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
  };

  const handleFeedback = async (msgId: string, rating: string) => {
    await fetch(`/api/ozzy/messages/${msgId}/feedback`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ rating })
    });
    setMessages(prev => prev.map(m => (m.id === msgId ? { ...m, feedback_rating: rating } : m)));
  };

  const handleDecideAction = async (msgId: string, proposalId: string, approve: boolean) => {
    const res = await fetch(`/api/ozzy/actions/${proposalId}/decide`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ approve })
    });
    if (res.ok) {
      setMessages(prev =>
        prev.map(m =>
          m.id === msgId && m.action_proposal
            ? { ...m, action_proposal: { ...m.action_proposal, status: approve ? 'APROVADA' : 'REJEITADA' } }
            : m
        )
      );
    }
  };

  const handleExportTable = (table: { title: string; columns: string[]; rows: string[][] }) => {
    const objs = table.rows.map(r => {
      const obj: Record<string, string> = {};
      table.columns.forEach((c, i) => { obj[c] = r[i] || ''; });
      return obj;
    });
    const ws = XLSX.utils.json_to_sheet(objs);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Relatorio_Ozzy');
    XLSX.writeFile(wb, `ozzy_relatorio_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 h-[74dvh] min-h-[540px]">
      {/* Coluna Esquerda: Histórico de Conversas */}
      <aside className="lg:col-span-3 flex flex-col rounded-2xl bg-zinc-950 border border-zinc-800 overflow-hidden">
        <div className="p-3 border-b border-zinc-800 space-y-2">
          <button
            type="button"
            onClick={handleNewConversation}
            className="w-full py-2 px-3 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-black uppercase tracking-wider flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Plus size={14} /> Nova Conversa
          </button>
          <div className="relative">
            <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              placeholder="Buscar no histórico..."
              value={convSearch}
              onChange={e => setConvSearch(e.target.value)}
              className="w-full pl-8 pr-3 py-1.5 bg-zinc-900 border border-zinc-800 rounded-lg text-xs text-white placeholder:text-zinc-500 outline-none focus:border-red-500"
            />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {conversations.length === 0 ? (
            <p className="text-[11px] text-zinc-500 text-center py-6">Nenhuma conversa salva ainda.</p>
          ) : (
            conversations.map(c => (
              <div
                key={c.id}
                onClick={() => setActiveConvId(c.id)}
                className={`group flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs cursor-pointer transition ${
                  activeConvId === c.id
                    ? 'bg-red-600/20 border border-red-500/40 text-white font-bold'
                    : 'text-zinc-300 hover:bg-zinc-900'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <MessageSquare size={12} className="text-red-400 shrink-0" />
                  <span className="truncate">{c.title}</span>
                </div>
                <button
                  type="button"
                  onClick={e => { e.stopPropagation(); handleRenameConversation(c); }}
                  className="opacity-0 group-hover:opacity-100 p-1 text-zinc-400 hover:text-white cursor-pointer"
                  title="Renomear"
                >
                  <Edit3 size={11} />
                </button>
              </div>
            ))
          )}
        </div>
      </aside>

      {/* Coluna Direita: Área de Chat */}
      <section className="lg:col-span-9 flex flex-col rounded-2xl bg-zinc-950 border border-zinc-800 overflow-hidden">
        {/* Mensagens */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {messages.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center max-w-2xl mx-auto space-y-5">
              <OzzyAvatar size="lg" />
              <div>
                <h3 className="text-lg font-black text-white">Ozzy Virtual Empresarial — OpenAI Responses API</h3>
                <p className="text-xs text-zinc-400 mt-1">
                  Pergunte em linguagem natural sobre estoque, mais vendidos, reposição, contas a pagar/receber, inadimplentes, OS, faturamento e relatórios financeiros.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 w-full">
                {SUGGESTED_QUESTIONS.map(q => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => handleSend(q)}
                    className="p-2.5 text-left rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 hover:border-red-500/40 text-xs text-zinc-200 transition cursor-pointer"
                  >
                    “{q}”
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map(m => (
              <div key={m.id} className={`flex gap-3 ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                {m.role !== 'user' && <OzzyAvatar size="sm" />}
                <div className={`max-w-[90%] rounded-2xl p-3.5 text-xs leading-relaxed space-y-3 ${
                  m.role === 'user'
                    ? 'bg-red-600 text-white font-medium'
                    : 'bg-zinc-900 border border-zinc-800 text-zinc-100'
                }`}>
                  {m.attachment_name && (
                    <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-black/30 text-[10px]">
                      <Paperclip size={11} /> {m.attachment_name}
                    </div>
                  )}
                  <div className="whitespace-pre-line">{m.content}</div>

                  {/* Gráficos e Tabelas Estruturadas + Exportar */}
                  <OzzyStructuredDataView
                    data={m.structured_data}
                    onExportTable={handleExportTable}
                  />

                  {/* Proposta de Ação Assistida (3 etapas: Entendido -> Prévia -> Aprovar) */}
                  {m.action_proposal && (
                    <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/40 space-y-2">
                      <div className="text-[11px] font-black uppercase text-amber-300">
                        Prévia de Ação Assistida — {m.action_proposal.title}
                      </div>
                      {m.action_proposal.preview?.message_preview && (
                        <p className="p-2.5 rounded-lg bg-zinc-950 text-zinc-200 text-xs italic">
                          “{m.action_proposal.preview.message_preview}”
                        </p>
                      )}
                      {m.action_proposal.status === 'PENDENTE' ? (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleDecideAction(m.id, m.action_proposal.id, true)}
                            className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                          >
                            <CheckCircle size={12} /> Aprovar Prévia
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDecideAction(m.id, m.action_proposal.id, false)}
                            className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                          >
                            <XCircle size={12} /> Cancelar
                          </button>
                        </div>
                      ) : (
                        <span className="text-[11px] font-bold text-emerald-400">Status: {m.action_proposal.status}</span>
                      )}
                    </div>
                  )}

                  {/* Rodapé da resposta da Ozzy: fontes + telemetria em tempo real + copiar + avaliação */}
                  {m.role !== 'user' && (
                    <div className="pt-2 border-t border-zinc-800/80 flex flex-wrap items-center justify-between gap-2 text-[10px]">
                      <div className="flex flex-wrap items-center gap-1.5 text-zinc-500">
                        {m.modules_consulted?.length > 0 && (
                          <span>Consultado: <strong className="text-zinc-300">{m.modules_consulted.join(', ')}</strong></span>
                        )}
                        {m.metrics && (
                          <span className={`px-1.5 py-0.5 rounded font-bold ${
                            m.metrics.resolved_locally || m.metrics.cache_hit
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-zinc-800 text-zinc-300'
                          }`}>
                            {m.metrics.processing_mode === 'LOCAL_ZERO_API'
                              ? `Zero-API · 0 tokens · ${m.metrics.response_time_ms}ms`
                              : m.metrics.processing_mode === 'CACHE'
                              ? `Cache · 0 tokens · ${m.metrics.response_time_ms}ms`
                              : `${m.metrics.processing_mode} · ${m.metrics.total_tokens} tok (ent:${m.metrics.input_tokens}/sai:${m.metrics.output_tokens}${m.metrics.cached_tokens > 0 ? `/cache:${m.metrics.cached_tokens}` : ''}) · R$ ${Number(m.metrics.cost_brl || 0).toFixed(4)} · ${m.metrics.response_time_ms}ms`}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        <button type="button" onClick={() => handleCopy(m.id, m.content)} className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 flex items-center gap-1 cursor-pointer">
                          {copiedId === m.id ? <Check size={10} className="text-emerald-400" /> : <Copy size={10} />} Copiar
                        </button>
                        <button type="button" onClick={() => handleFeedback(m.id, 'CORRETA')} className={`px-2 py-1 rounded flex items-center gap-1 cursor-pointer ${m.feedback_rating === 'CORRETA' ? 'bg-emerald-600 text-white' : 'bg-zinc-800 text-zinc-400 hover:text-emerald-400'}`} title="Resposta correta">
                          <ThumbsUp size={10} /> Correta
                        </button>
                        <button type="button" onClick={() => handleFeedback(m.id, 'INCORRETA')} className={`px-2 py-1 rounded flex items-center gap-1 cursor-pointer ${m.feedback_rating === 'INCORRETA' ? 'bg-red-600 text-white' : 'bg-zinc-800 text-zinc-400 hover:text-red-400'}`} title="Resposta incorreta">
                          <ThumbsDown size={10} /> Incorreta
                        </button>
                        <button type="button" onClick={() => onTeachCorrection(m.content)} className="px-2 py-1 rounded bg-zinc-800 hover:bg-amber-600/30 text-amber-300 flex items-center gap-1 cursor-pointer">
                          <Sparkles size={10} /> Ensinar correta
                        </button>
                        <button type="button" onClick={() => handleFeedback(m.id, 'INCOMPLETA')} className={`px-2 py-1 rounded flex items-center gap-1 cursor-pointer ${m.feedback_rating === 'INCOMPLETA' ? 'bg-amber-600 text-white' : 'bg-zinc-800 text-zinc-400 hover:text-amber-300'}`}>
                          <AlertCircle size={10} /> Incompleta
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ))
          )}
          {sending && (
            <div className="flex items-center gap-2.5 text-xs text-zinc-400">
              <OzzyAvatar size="sm" />
              <span className="animate-pulse">Ozzy está consultando o banco de dados real e processando a resposta...</span>
            </div>
          )}
          <div ref={endRef} />
        </div>

        {/* Barra de Digitação */}
        <div className="p-3 border-t border-zinc-800 bg-zinc-900/60">
          {attachmentName && (
            <div className="mb-2 inline-flex items-center gap-2 px-2.5 py-1 rounded-lg bg-zinc-800 text-[11px] text-zinc-200">
              <Paperclip size={12} className="text-red-400" /> {attachmentName}
              <button type="button" onClick={() => setAttachmentName('')} className="text-zinc-400 hover:text-white cursor-pointer">×</button>
            </div>
          )}
          <form
            onSubmit={e => { e.preventDefault(); handleSend(); }}
            className="flex items-center gap-2"
          >
            <label className="p-2.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-400 hover:text-white cursor-pointer" title="Anexar imagem ou documento">
              <Paperclip size={16} />
              <input type="file" accept="image/*,.pdf,.txt,.csv,.xlsx" className="hidden" onChange={e => setAttachmentName(e.target.files?.[0]?.name || '')} />
            </label>
            <button
              type="button"
              onClick={handleVoiceInput}
              className={`p-2.5 rounded-xl border cursor-pointer ${listening ? 'bg-red-600 border-red-500 text-white animate-pulse' : 'bg-zinc-900 hover:bg-zinc-800 border-zinc-700 text-zinc-400 hover:text-white'}`}
              title="Falar pergunta por voz"
            >
              {listening ? <MicOff size={16} /> : <Mic size={16} />}
            </button>
            <input
              type="text"
              placeholder="Pergunte em linguagem natural (ex: Quais peças mais vendem? Quem está inadimplente? Relatório financeiro)..."
              value={input}
              onChange={e => setInput(e.target.value)}
              className="flex-1 px-4 py-2.5 bg-zinc-950 border border-zinc-700 rounded-xl text-xs text-white placeholder:text-zinc-500 outline-none focus:border-red-500"
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              className="px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-40 text-white text-xs font-black uppercase flex items-center gap-1.5 cursor-pointer"
            >
              <Send size={14} /> Enviar
            </button>
          </form>
        </div>
      </section>
    </div>
  );
};
