// src/components/ozzy/OzzyOpenAISettingsPanel.tsx
import React, { useState, useEffect, useCallback } from 'react';
import {
  ShieldCheck, KeyRound, Eye, EyeOff, Wifi, WifiOff, RefreshCw, Save,
  DollarSign, Activity, AlertTriangle, CheckCircle2, Lock, Cpu, Trash2, Sparkles
} from 'lucide-react';

interface OzzyOpenAISettingsPanelProps {
  onConfigUpdated?: () => void;
}

export const OzzyOpenAISettingsPanel: React.FC<OzzyOpenAISettingsPanelProps> = ({
  onConfigUpdated
}) => {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [loadingModels, setLoadingModels] = useState(false);

  const [config, setConfig] = useState<any>(null);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [selectedModel, setSelectedModel] = useState('');
  const [availableModels, setAvailableModels] = useState<any[]>([]);

  // Limites operacionais e financeiros (padrões econômicos protegidos)
  const [dailyLimit, setDailyLimit] = useState(100);
  const [monthlyLimit, setMonthlyLimit] = useState(3000);
  const [dailyBudgetUsd, setDailyBudgetUsd] = useState(0.25);
  const [monthlyBudgetBrl, setMonthlyBudgetBrl] = useState(30.0);
  const [usdToBrlRate, setUsdToBrlRate] = useState(5.80);

  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err' | 'warn'; text: string } | null>(null);

  const authHeaders = () => ({
    'Content-Type': 'application/json',
    Authorization: `Bearer ${localStorage.getItem('token')}`
  });

  const loadConfig = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/ozzy/engine/config', { headers: authHeaders() });
      if (res.ok) {
        const data = await res.json();
        setConfig(data);
        setSelectedModel(data.model || '');
        setAvailableModels(Array.isArray(data.available_models) ? data.available_models : []);
        setDailyLimit(Number(data.daily_limit ?? 300));
        setMonthlyLimit(Number(data.monthly_limit ?? 5000));
        setDailyBudgetUsd(Number(data.daily_budget_usd ?? 5.0));
        setMonthlyBudgetBrl(Number(data.monthly_budget_brl ?? 150.0));
        setUsdToBrlRate(Number(data.usd_to_brl_rate ?? 5.80));
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadConfig();
    const handleUsageUpdated = () => {
      loadConfig();
    };
    window.addEventListener('ozzy:usage-updated', handleUsageUpdated);
    return () => window.removeEventListener('ozzy:usage-updated', handleUsageUpdated);
  }, [loadConfig]);

  const handleLoadModels = async () => {
    setLoadingModels(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/ozzy/engine/models', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          api_key: apiKeyInput.trim() ? apiKeyInput.trim() : undefined
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro ao carregar modelos');
      setAvailableModels(data.models || []);
      if (data.selected_model && !selectedModel) {
        setSelectedModel(data.selected_model);
      } else if (data.models?.length > 0 && !data.models.some((m: any) => m.id === selectedModel)) {
        setSelectedModel(data.models[0].id);
      }
      setFeedback({
        type: 'ok',
        text: `${(data.models || []).length} modelo(s) oficiais compatíveis com a Responses API carregados da sua conta OpenAI!`
      });
    } catch (err: any) {
      setFeedback({ type: 'err', text: err.message || 'Falha ao consultar modelos da conta OpenAI.' });
    } finally {
      setLoadingModels(false);
    }
  };

  const handleTestConnection = async () => {
    setTesting(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/ozzy/engine/test-connection', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          api_key: apiKeyInput.trim() ? apiKeyInput.trim() : undefined,
          model: selectedModel || undefined
        })
      });
      const data = await res.json();
      if (Array.isArray(data.models) && data.models.length > 0) {
        setAvailableModels(data.models);
      }
      if (data.model) setSelectedModel(data.model);

      setFeedback({
        type: data.connected ? 'ok' : 'warn',
        text: data.message
      });
      await loadConfig();
      onConfigUpdated?.();
    } catch (err: any) {
      setFeedback({ type: 'err', text: err.message || 'Erro ao testar conexão com a OpenAI.' });
    } finally {
      setTesting(false);
    }
  };

  const handleSaveConfig = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const monthlyUsdCalc = Math.round((monthlyBudgetBrl / Math.max(1, usdToBrlRate)) * 100) / 100;
      const res = await fetch('/api/ozzy/engine/config', {
        method: 'PUT',
        headers: authHeaders(),
        body: JSON.stringify({
          provider: 'openai',
          model: selectedModel,
          api_key: apiKeyInput.trim() ? apiKeyInput.trim() : undefined,
          daily_limit: dailyLimit,
          monthly_limit: monthlyLimit,
          daily_budget_usd: dailyBudgetUsd,
          monthly_budget_usd: monthlyUsdCalc,
          monthly_budget_brl: monthlyBudgetBrl,
          usd_to_brl_rate: usdToBrlRate
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro ao salvar configurações');
      setConfig(data);
      setApiKeyInput(''); // Limpa do estado do navegador imediatamente após gravar no cofre do backend
      if (Array.isArray(data.available_models)) setAvailableModels(data.available_models);
      if (data.model) setSelectedModel(data.model);
      setFeedback({
        type: 'ok',
        text: 'Configurações da OpenAI salvas com segurança no servidor (OPENAI_API_KEY protegida no backend)!'
      });
      onConfigUpdated?.();
    } catch (err: any) {
      setFeedback({ type: 'err', text: err.message || 'Erro ao salvar configurações.' });
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveKey = async () => {
    if (!confirm('Deseja remover a chave OpenAI armazenada no servidor?')) return;
    setSaving(true);
    try {
      const res = await fetch('/api/ozzy/engine/config', {
        method: 'PUT',
        headers: authHeaders(),
        body: JSON.stringify({ clear_api_key: true })
      });
      if (res.ok) {
        const data = await res.json();
        setConfig(data);
        setApiKeyInput('');
        setFeedback({ type: 'warn', text: 'Chave OpenAI removida do servidor. O sistema operará em modo local até nova configuração.' });
        onConfigUpdated?.();
      }
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="p-8 rounded-2xl bg-zinc-950 border border-zinc-800 text-center text-xs text-zinc-400">
        Carregando painel administrativo de Inteligência Artificial OpenAI...
      </div>
    );
  }

  if (config && config.can_manage === false) {
    return (
      <div className="p-6 rounded-2xl bg-zinc-950 border border-zinc-800 space-y-3">
        <div className="flex items-center gap-2 text-amber-400 text-sm font-black">
          <Lock size={16} /> Acesso Restrito à Administração
        </div>
        <p className="text-xs text-zinc-400">
          Somente usuários com perfil <strong>Administrador</strong> ou <strong>Gerente</strong> podem configurar a chave oficial da OpenAI, modelos e limites financeiros.
        </p>
      </div>
    );
  }

  const isConnected = Boolean(config?.api_key_configured) && config?.last_connection_status !== 'ERRO';
  const usage = config?.usage || {
    today: { calls: 0, limit_calls: dailyLimit, total_tokens: 0, cost_usd: 0, cost_brl: 0, budget_usd: dailyBudgetUsd, budget_brl: dailyBudgetUsd * usdToBrlRate },
    month: { calls: 0, limit_calls: monthlyLimit, total_tokens: 0, cost_usd: 0, cost_brl: 0, budget_usd: monthlyBudgetBrl / usdToBrlRate, budget_brl: monthlyBudgetBrl },
    daily_history: [],
    limit_blocked: false,
    limit_reason: null
  };

  const dailyPctCalls = usage.today.limit_calls > 0 ? Math.min(100, Math.round((usage.today.calls / usage.today.limit_calls) * 100)) : 0;
  const monthPctBrl = monthlyBudgetBrl > 0 ? Math.min(100, Math.round((usage.month.cost_brl / monthlyBudgetBrl) * 100)) : 0;
  const maxHistTokens = Math.max(...(usage.daily_history || []).map((d: any) => Number(d.tokens) || 0), 1);

  return (
    <div className="space-y-4">
      {/* CABEÇALHO DE CONEXÃO & CREDENCIAL PROTEGIDA */}
      <div className="p-5 rounded-2xl bg-zinc-950 border border-zinc-800 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
              <Cpu size={20} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h4 className="text-sm font-black uppercase tracking-wide text-white">
                  Configuração Oficial OpenAI — Responses API
                </h4>
                <span className="px-2 py-0.5 rounded bg-emerald-600/20 border border-emerald-500/30 text-emerald-300 text-[10px] font-black">
                  SDK Oficial
                </span>
              </div>
              <p className="text-xs text-zinc-400 mt-0.5">
                Chave armazenada exclusivamente no backend (<code className="text-zinc-200">OPENAI_API_KEY</code> + cofre AES-256-GCM) — nunca exposta no navegador.
              </p>
            </div>
          </div>

          {/* Indicador de Conexão em Tempo Real */}
          <div className="flex items-center gap-2">
            <span
              className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-xs font-black border ${
                isConnected
                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                  : config?.api_key_configured
                  ? 'bg-red-500/15 text-red-300 border-red-500/40'
                  : 'bg-amber-500/15 text-amber-300 border-amber-500/40'
              }`}
            >
              {isConnected ? <Wifi size={14} /> : <WifiOff size={14} />}
              {isConnected
                ? `Conectado à OpenAI (${selectedModel || 'Responses API'})`
                : config?.api_key_configured
                ? 'Erro de Conexão — Verifique a Chave'
                : 'Aguardando Chave OpenAI'}
            </span>
          </div>
        </div>

        {/* Alerta de bloqueio de limite financeiro caso ativo */}
        {usage.limit_blocked && (
          <div className="p-3.5 rounded-xl bg-amber-500/15 border border-amber-500/40 flex items-center gap-2.5 text-xs text-amber-200">
            <AlertTriangle size={16} className="text-amber-400 shrink-0" />
            <div>
              <strong className="block text-amber-300">Proteção de Gasto Ativada pelo Backend:</strong>
              {usage.limit_reason} Aumente o limite abaixo caso deseje continuar utilizando chamadas à API neste período.
            </div>
          </div>
        )}

        {/* Formulário Principal: Provedor + Chave API + Seletor Oficial de Modelos */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Provedor */}
          <div className="lg:col-span-3">
            <label className="block text-[11px] font-black uppercase text-zinc-400 mb-1.5">
              Provedor de IA
            </label>
            <div className="px-3.5 py-2.5 rounded-xl bg-zinc-900 border border-zinc-700 text-xs font-black text-white flex items-center justify-between">
              <span className="flex items-center gap-2">
                <Sparkles size={14} className="text-emerald-400" />
                OpenAI (Oficial)
              </span>
              <span className="text-[10px] text-emerald-400 font-bold">Responses API</span>
            </div>
          </div>

          {/* Campo protegido para Chave API */}
          <div className="lg:col-span-5">
            <label className="block text-[11px] font-black uppercase text-zinc-400 mb-1.5">
              Chave API Oficial (<code className="text-zinc-300">OPENAI_API_KEY</code>)
              {config?.key_hint && (
                <span className="ml-2 text-emerald-400 font-mono normal-case">
                  Ativa: {config.key_hint}
                </span>
              )}
            </label>
            <div className="relative flex items-center gap-1.5">
              <div className="relative flex-1">
                <KeyRound size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
                <input
                  type={showKey ? 'text' : 'password'}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={
                    config?.api_key_configured
                      ? `Chave protegida no servidor (${config.key_hint || 'sk-••••••••'}) — digite para substituir`
                      : 'Cole aqui sua chave sk-proj-... da OpenAI'
                  }
                  value={apiKeyInput}
                  onChange={e => setApiKeyInput(e.target.value)}
                  className="w-full pl-9 pr-9 py-2.5 bg-zinc-900 border border-zinc-700 rounded-xl text-xs text-white placeholder:text-zinc-500 outline-none focus:border-emerald-500 font-mono"
                />
                <button
                  type="button"
                  onClick={() => setShowKey(s => !s)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-white cursor-pointer"
                  title={showKey ? 'Ocultar digitação' : 'Mostrar digitação'}
                >
                  {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
              {config?.api_key_configured && (
                <button
                  type="button"
                  onClick={handleRemoveKey}
                  className="p-2.5 rounded-xl bg-zinc-900 hover:bg-red-600/20 border border-zinc-700 text-zinc-400 hover:text-red-400 cursor-pointer"
                  title="Remover chave salva no servidor"
                >
                  <Trash2 size={14} />
                </button>
              )}
            </div>
          </div>

          {/* Seletor de Modelos Disponíveis na Conta */}
          <div className="lg:col-span-4">
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-[11px] font-black uppercase text-zinc-400">
                Modelo Disponível na Conta
              </label>
              <button
                type="button"
                onClick={handleLoadModels}
                disabled={loadingModels}
                className="text-[10px] font-bold text-emerald-400 hover:text-emerald-300 flex items-center gap-1 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw size={11} className={loadingModels ? 'animate-spin' : ''} />
                Atualizar modelos da conta
              </button>
            </div>
            <select
              value={selectedModel}
              onChange={e => setSelectedModel(e.target.value)}
              className="w-full px-3 py-2.5 bg-zinc-900 border border-zinc-700 rounded-xl text-xs font-bold text-white outline-none focus:border-emerald-500"
            >
              {availableModels.length === 0 ? (
                <option value={selectedModel || ''}>
                  {selectedModel
                    ? `${selectedModel} (Salvo)`
                    : 'Clique em "Testar Conexão" ou "Atualizar modelos" após inserir a chave'}
                </option>
              ) : (
                availableModels.map((m: any) => (
                  <option key={m.id} value={m.id}>
                    {m.label || m.id}
                  </option>
                ))
              )}
            </select>
          </div>
        </div>

        {/* Botões de Ação: Testar Conexão + Salvar Configurações */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
          <div className="text-[11px] text-zinc-500 flex items-center gap-1.5">
            <ShieldCheck size={14} className="text-emerald-400 shrink-0" />
            <span>
              Os modelos listados são consultados diretamente na API oficial da sua conta OpenAI, evitando identificadores incompatíveis.
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={handleTestConnection}
              disabled={testing}
              className="px-4 py-2.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-100 text-xs font-black uppercase flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw size={14} className={testing ? 'animate-spin text-emerald-400' : 'text-emerald-400'} />
              {testing ? 'Testando na OpenAI...' : 'Testar Conexão'}
            </button>

            <button
              type="button"
              onClick={handleSaveConfig}
              disabled={saving}
              className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black uppercase flex items-center gap-2 shadow-lg shadow-emerald-950/50 cursor-pointer disabled:opacity-50"
            >
              <Save size={14} />
              {saving ? 'Salvando...' : 'Salvar Configurações'}
            </button>
          </div>
        </div>

        {feedback && (
          <div
            className={`p-3.5 rounded-xl text-xs flex items-start gap-2.5 border ${
              feedback.type === 'ok'
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
                : feedback.type === 'warn'
                ? 'bg-amber-500/15 border-amber-500/40 text-amber-200'
                : 'bg-red-500/15 border-red-500/40 text-red-200'
            }`}
          >
            {feedback.type === 'ok' ? (
              <CheckCircle2 size={16} className="text-emerald-400 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle size={16} className="shrink-0 mt-0.5" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}
      </div>

      {/* CONTROLE DE CONSUMO DIÁRIO E MENSAL + ESTIMATIVA EM R$ E US$ + LIMITES FINANCEIROS */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Painel de Consumo Atual */}
        <div className="lg:col-span-7 p-5 rounded-2xl bg-zinc-950 border border-zinc-800 space-y-4">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-black uppercase tracking-wider text-white flex items-center gap-2">
              <Activity size={15} className="text-red-500" />
              Consumo Diário e Mensal (Reais R$ e Dólares US$)
            </h4>
            <span className="text-[10px] text-zinc-400 font-mono">
              Câmbio ref.: US$ 1 = R$ {Number(usdToBrlRate).toFixed(2).replace('.', ',')}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Card Hoje */}
            <div className="p-4 rounded-xl bg-zinc-900 border border-zinc-800 space-y-2">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-black uppercase text-zinc-400">Consumo Hoje</span>
                <span className="font-mono text-zinc-300">
                  {usage.today.calls} / {dailyLimit} req.
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <strong className="text-xl font-black text-emerald-400">
                  R$ {Number(usage.today.cost_brl || 0).toFixed(2).replace('.', ',')}
                </strong>
                <span className="text-xs font-bold text-zinc-400 font-mono">
                  US$ {Number(usage.today.cost_usd || 0).toFixed(4)}
                </span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-zinc-950 overflow-hidden">
                <div
                  className="h-full bg-emerald-500 transition-all"
                  style={{ width: `${Math.max(2, dailyPctCalls)}%` }}
                />
              </div>
              <div className="text-[10px] text-zinc-500 flex justify-between">
                <span>Tokens hoje: {(usage.today.total_tokens || 0).toLocaleString('pt-BR')}</span>
                <span>Teto dia: US$ {Number(dailyBudgetUsd).toFixed(2)}</span>
              </div>
            </div>

            {/* Card Mês */}
            <div className="p-4 rounded-xl bg-zinc-900 border border-zinc-800 space-y-2">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-black uppercase text-zinc-400">Consumo no Mês</span>
                <span className="font-mono text-zinc-300">
                  {usage.month.calls} / {monthlyLimit} req.
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <strong className="text-xl font-black text-sky-400">
                  R$ {Number(usage.month.cost_brl || 0).toFixed(2).replace('.', ',')}
                </strong>
                <span className="text-xs font-bold text-zinc-400 font-mono">
                  US$ {Number(usage.month.cost_usd || 0).toFixed(4)}
                </span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-zinc-950 overflow-hidden">
                <div
                  className={`h-full transition-all ${monthPctBrl >= 90 ? 'bg-red-500' : 'bg-sky-500'}`}
                  style={{ width: `${Math.max(2, monthPctBrl)}%` }}
                />
              </div>
              <div className="text-[10px] text-zinc-500 flex justify-between">
                <span>Tokens mês: {(usage.month.total_tokens || 0).toLocaleString('pt-BR')}</span>
                <span>Limite: R$ {Number(monthlyBudgetBrl).toFixed(2).replace('.', ',')}</span>
              </div>
            </div>
          </div>

          {/* Mini Gráfico de Consumo dos últimos 7 dias */}
          {Array.isArray(usage.daily_history) && usage.daily_history.length > 0 && (
            <div className="pt-2 space-y-2">
              <span className="text-[10px] font-bold uppercase text-zinc-400 block">
                Histórico de Utilização nos Últimos 7 Dias
              </span>
              <div className="grid grid-cols-7 gap-2 items-end h-24 pt-2 px-2 rounded-xl bg-zinc-900/60 border border-zinc-800/80 pb-2">
                {usage.daily_history.map((d: any) => {
                  const hPct = Math.max(8, Math.round(((Number(d.tokens) || 0) / maxHistTokens) * 100));
                  return (
                    <div key={d.date} className="flex flex-col items-center justify-end h-full gap-1">
                      <span className="text-[9px] text-zinc-400 font-mono">{d.calls}</span>
                      <div className="w-full max-w-[24px] bg-zinc-800 rounded-t overflow-hidden flex items-end h-12">
                        <div
                          className="w-full bg-red-500/80 rounded-t transition-all"
                          style={{ height: `${d.calls > 0 ? hPct : 4}%` }}
                          title={`${d.label}: ${d.calls} chamadas · R$ ${Number(d.cost_brl).toFixed(3)}`}
                        />
                      </div>
                      <span className="text-[9px] text-zinc-500">{d.label}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Limite Financeiro e Operacional Aplicado pelo Backend */}
        <div className="lg:col-span-5 p-5 rounded-2xl bg-zinc-950 border border-zinc-800 space-y-4">
          <h4 className="text-xs font-black uppercase tracking-wider text-white flex items-center gap-2">
            <DollarSign size={15} className="text-emerald-400" />
            Limites Financeiros e de Utilização (Backend)
          </h4>
          <p className="text-[11px] text-zinc-400">
            Quando qualquer limite abaixo é atingido, o servidor bloqueia automaticamente novas cobranças na OpenAI para proteger seus créditos.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div>
              <label className="block text-[10px] font-bold uppercase text-zinc-400 mb-1">
                Limite Financeiro Mensal (R$)
              </label>
              <input
                type="number"
                step="1"
                min="0"
                value={monthlyBudgetBrl}
                onChange={e => setMonthlyBudgetBrl(Math.max(0, Number(e.target.value)))}
                className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-white font-bold outline-none focus:border-emerald-500"
              />
              <span className="text-[10px] text-zinc-500 mt-0.5 block">
                ≈ US$ {(monthlyBudgetBrl / Math.max(1, usdToBrlRate)).toFixed(2)} / mês
              </span>
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase text-zinc-400 mb-1">
                Limite Financeiro Diário (US$)
              </label>
              <input
                type="number"
                step="0.5"
                min="0"
                value={dailyBudgetUsd}
                onChange={e => setDailyBudgetUsd(Math.max(0, Number(e.target.value)))}
                className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-white font-bold outline-none focus:border-emerald-500"
              />
              <span className="text-[10px] text-zinc-500 mt-0.5 block">
                ≈ R$ {(dailyBudgetUsd * usdToBrlRate).toFixed(2).replace('.', ',')} / dia
              </span>
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase text-zinc-400 mb-1">
                Máx. Consultas por Dia
              </label>
              <input
                type="number"
                min="1"
                value={dailyLimit}
                onChange={e => setDailyLimit(Math.max(1, Number(e.target.value)))}
                className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-white font-bold outline-none focus:border-emerald-500"
              />
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase text-zinc-400 mb-1">
                Máx. Consultas no Mês
              </label>
              <input
                type="number"
                min="1"
                value={monthlyLimit}
                onChange={e => setMonthlyLimit(Math.max(1, Number(e.target.value)))}
                className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-white font-bold outline-none focus:border-emerald-500"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-[10px] font-bold uppercase text-zinc-400 mb-1">
                Cotação Dólar (US$ → R$) para Estimativa
              </label>
              <input
                type="number"
                step="0.05"
                min="1"
                value={usdToBrlRate}
                onChange={e => setUsdToBrlRate(Math.max(1, Number(e.target.value)))}
                className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-xl text-white font-bold outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          <button
            type="button"
            onClick={handleSaveConfig}
            disabled={saving}
            className="w-full py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-black uppercase flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
          >
            <Save size={14} /> Salvar Limites e Configurações
          </button>
        </div>
      </div>

      {/* PAINEL DE ECONOMIA E AUDITORIA EM TEMPO REAL (POR CONSULTA) */}
      <div className="p-5 rounded-2xl bg-zinc-950 border border-zinc-800 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs font-black uppercase tracking-wider text-white flex items-center gap-2">
            <Sparkles size={15} className="text-emerald-400" />
            Painel de Economia &amp; Eficiência de Tokens (Atualização Automática)
          </h4>
          <button
            type="button"
            onClick={loadConfig}
            className="text-[10px] font-bold text-zinc-400 hover:text-white flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw size={11} /> Atualizar agora
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="p-3.5 rounded-xl bg-zinc-900 border border-zinc-800">
            <span className="text-[10px] font-bold uppercase text-zinc-400 block">Média Tokens / API</span>
            <strong className="text-lg font-black text-white mt-0.5 block">
              {Number(usage?.economy?.avg_tokens_per_api_call || 0).toLocaleString('pt-BR')}
            </strong>
          </div>
          <div className="p-3.5 rounded-xl bg-zinc-900 border border-zinc-800">
            <span className="text-[10px] font-bold uppercase text-zinc-400 block">Tokens de Cache (Mês)</span>
            <strong className="text-lg font-black text-sky-400 mt-0.5 block">
              {Number(usage?.economy?.cached_tokens_month || 0).toLocaleString('pt-BR')}
            </strong>
          </div>
          <div className="p-3.5 rounded-xl bg-zinc-900 border border-zinc-800">
            <span className="text-[10px] font-bold uppercase text-zinc-400 block">Resolvidas Sem API</span>
            <strong className="text-lg font-black text-emerald-400 mt-0.5 block">
              {Number((usage?.economy?.local_zero_api_month || 0) + (usage?.economy?.cache_hits_month || 0))}
              <span className="text-[10px] text-zinc-400 font-normal ml-1">
                ({Number(usage?.economy?.local_zero_api_today || 0)} hoje)
              </span>
            </strong>
          </div>
          <div className="p-3.5 rounded-xl bg-zinc-900 border border-emerald-500/30">
            <span className="text-[10px] font-bold uppercase text-emerald-300 block">Economia Estimada</span>
            <strong className="text-lg font-black text-emerald-400 mt-0.5 block">
              R$ {Number(usage?.economy?.estimated_savings_brl || 0).toFixed(4).replace('.', ',')}
            </strong>
          </div>
        </div>

        {/* Tabela das Últimas Consultas com Consumo Individual */}
        {Array.isArray(usage?.economy?.recent_queries) && usage.economy.recent_queries.length > 0 && (
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 overflow-hidden">
            <div className="px-3.5 py-2 bg-zinc-900 border-b border-zinc-800 text-[10px] font-black uppercase text-zinc-300">
              Últimas Consultas — Tokens, Cache, Modo, Tempo e Custo Individual
            </div>
            <div className="overflow-x-auto max-h-64">
              <table className="w-full text-[11px] text-left">
                <thead className="bg-zinc-950 text-zinc-400 uppercase text-[9px] sticky top-0">
                  <tr>
                    <th className="p-2">Pergunta</th>
                    <th className="p-2">Modo</th>
                    <th className="p-2 text-right">Entrada</th>
                    <th className="p-2 text-right">Saída</th>
                    <th className="p-2 text-right">Cache</th>
                    <th className="p-2 text-right">Custo (R$)</th>
                    <th className="p-2 text-right">Tempo</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/70">
                  {usage.economy.recent_queries.map((q: any) => (
                    <tr key={q.id} className="hover:bg-zinc-900/60">
                      <td className="p-2 text-zinc-200 max-w-[220px] truncate" title={q.question}>{q.question}</td>
                      <td className="p-2">
                        <span className={`px-1.5 py-0.5 rounded text-[9px] font-black uppercase ${
                          q.processing_mode === 'LOCAL_ZERO_API' || q.processing_mode === 'CACHE'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : q.processing_mode === 'AVANCADO'
                            ? 'bg-purple-500/15 text-purple-300'
                            : q.processing_mode === 'INTELIGENTE'
                            ? 'bg-sky-500/15 text-sky-300'
                            : 'bg-zinc-800 text-zinc-300'
                        }`}>
                          {q.processing_mode}
                        </span>
                      </td>
                      <td className="p-2 text-right font-mono text-zinc-300">{q.input_tokens}</td>
                      <td className="p-2 text-right font-mono text-zinc-300">{q.output_tokens}</td>
                      <td className="p-2 text-right font-mono text-sky-400">{q.cached_tokens}</td>
                      <td className="p-2 text-right font-mono text-emerald-400">
                        R$ {Number(q.cost_brl || 0).toFixed(4).replace('.', ',')}
                      </td>
                      <td className="p-2 text-right font-mono text-zinc-400">{q.response_time_ms}ms</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* NÍVEIS DE ACESSO E REGRAS DE SEGURANÇA DO OZZY VIRTUAL */}
      <div className="p-5 rounded-2xl bg-zinc-950 border border-zinc-800 space-y-3">
        <h4 className="text-xs font-black uppercase text-white flex items-center gap-2">
          <Lock size={14} className="text-red-500" />
          Governança, Permissões e Proteção de Dados no Backend
        </h4>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
          <div className="p-3 rounded-xl bg-zinc-900 border border-zinc-800">
            <strong className="text-red-400 block mb-0.5">Administrador / Gerente</strong>
            Configura <code className="text-[10px]">OPENAI_API_KEY</code>, limites financeiros, relatórios completos, contas a pagar/receber e inadimplência.
          </div>
          <div className="p-3 rounded-xl bg-zinc-900 border border-zinc-800">
            <strong className="text-sky-400 block mb-0.5">Vendedor / Atendente</strong>
            Consulta estoque, peças mais vendidas, sugestões de reposição e histórico comercial (sem custos ou chave API).
          </div>
          <div className="p-3 rounded-xl bg-zinc-900 border border-zinc-800">
            <strong className="text-amber-400 block mb-0.5">Mecânico</strong>
            Consulta ordens de serviço, pátio da oficina, peças técnicas e próprios serviços.
          </div>
          <div className="p-3 rounded-xl bg-zinc-900 border border-zinc-800">
            <strong className="text-emerald-400 block mb-0.5">Garantia Anti-Invenção</strong>
            Consultas 100% parametrizadas no SQLite real, somente-leitura e zero alteração de dados sem aprovação humana.
          </div>
        </div>
      </div>
    </div>
  );
};

export default OzzyOpenAISettingsPanel;
