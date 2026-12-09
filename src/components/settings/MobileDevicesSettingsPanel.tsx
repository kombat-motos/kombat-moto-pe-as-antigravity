import React, { useEffect, useState } from 'react';
import { Smartphone, ShieldCheck, ShieldAlert, Plus, Copy, Check, Ban, RefreshCw, Lock, Unlock } from 'lucide-react';

interface MobileDevice {
  id: number;
  jti: string;
  user_id: number;
  username: string;
  device_label: string;
  scopes: string[];
  status: string;
  computed_status: 'ATIVO' | 'EXPIRADO' | 'REVOGADO';
  expires_at: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  revoke_reason: string | null;
}

interface PairingResult {
  code: string;
  device_label: string;
  scopes: string[];
  expires_at: string;
}

export const MobileDevicesSettingsPanel: React.FC = () => {
  const [devices, setDevices] = useState<MobileDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [environment, setEnvironment] = useState('staging');
  const [adminWriteEnabled, setAdminWriteEnabled] = useState(false);
  const [envProdWriteEnabled, setEnvProdWriteEnabled] = useState(false);
  const [togglingWrite, setTogglingWrite] = useState(false);

  const [showNewForm, setShowNewForm] = useState(false);
  const [deviceLabel, setDeviceLabel] = useState('');
  const [allowWrite, setAllowWrite] = useState(true);
  const [creatingCode, setCreatingCode] = useState(false);
  const [pairingResult, setPairingResult] = useState<PairingResult | null>(null);
  const [copied, setCopied] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [revokingJti, setRevokingJti] = useState<string | null>(null);

  const fetchDevices = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const token = localStorage.getItem('auth_token') || localStorage.getItem('kombat_token');
      const res = await fetch('/api/admin/mobile/devices', {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro ao carregar dispositivos Mobile.');
      setDevices(Array.isArray(data.devices) ? data.devices : []);
      setEnvironment(data.environment || 'staging');
      setAdminWriteEnabled(Boolean(data.mobile_product_write_enabled));
      setEnvProdWriteEnabled(Boolean(data.env_prod_write_enabled));
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erro ao carregar dispositivos.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchDevices();
  }, []);

  const handleToggleWrite = async () => {
    setTogglingWrite(true);
    setErrorMsg(null);
    try {
      const token = localStorage.getItem('auth_token') || localStorage.getItem('kombat_token');
      const nextVal = !adminWriteEnabled;
      const res = await fetch('/api/admin/mobile/settings', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        credentials: 'include',
        body: JSON.stringify({
          mobile_product_write_enabled: nextVal,
          reason: nextVal
            ? 'Liberação administrativa de cadastro/edição Mobile pelo ERP Web'
            : 'Bloqueio administrativo imediato de gravações Mobile pelo ERP Web',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro ao atualizar configuração.');
      setAdminWriteEnabled(Boolean(data.mobile_product_write_enabled));
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erro ao alterar trava administrativa.');
    } finally {
      setTogglingWrite(false);
    }
  };

  const handleCreatePairingCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingCode(true);
    setErrorMsg(null);
    try {
      const token = localStorage.getItem('auth_token') || localStorage.getItem('kombat_token');
      const res = await fetch('/api/admin/mobile/pairing-codes', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        credentials: 'include',
        body: JSON.stringify({
          device_label: deviceLabel.trim() || 'iPhone Kombat Mobile',
          allow_write: allowWrite,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro ao gerar código de pareamento.');
      setPairingResult(data);
      setDeviceLabel('');
      setShowNewForm(false);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erro ao gerar código.');
    } finally {
      setCreatingCode(false);
    }
  };

  const handleRevoke = async (jti: string, label: string) => {
    if (!window.confirm(`Revogar imediatamente o acesso do dispositivo "${label}"?`)) return;
    setRevokingJti(jti);
    setErrorMsg(null);
    try {
      const token = localStorage.getItem('auth_token') || localStorage.getItem('kombat_token');
      const res = await fetch(`/api/admin/mobile/devices/${encodeURIComponent(jti)}/revoke`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        credentials: 'include',
        body: JSON.stringify({ reason: 'Revogado pelo administrador na Central de Dispositivos Mobile' }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro ao revogar dispositivo.');
      await fetchDevices();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erro ao revogar dispositivo.');
    } finally {
      setRevokingJti(null);
    }
  };

  const handleCopyCode = () => {
    if (!pairingResult?.code) return;
    navigator.clipboard.writeText(pairingResult.code);
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  const formatDate = (iso: string | null) => {
    if (!iso) return 'Nunca';
    try {
      return new Date(iso).toLocaleString('pt-BR');
    } catch {
      return iso;
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h3 className="text-lg font-bold text-white flex items-center gap-2">
            <Smartphone className="w-5 h-5 text-red-500" />
            Dispositivos Mobile (KOMBAT MOBILE AI)
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Autorize aparelhos por código temporário de uso único, controle a gravação de produtos e revogue acessos instantaneamente.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={fetchDevices}
            className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 border border-slate-700"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Atualizar
          </button>
          <button
            type="button"
            onClick={() => {
              setShowNewForm((v) => !v);
              setPairingResult(null);
            }}
            className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-bold flex items-center gap-1.5 shadow-lg shadow-red-600/20"
          >
            <Plus className="w-4 h-4" />
            Autorizar novo dispositivo
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="p-3 rounded-lg bg-red-950/60 border border-red-500/40 text-red-200 text-xs">
          {errorMsg}
        </div>
      )}

      {/* Controle de Liberação de Cadastro e Edição de Produtos (Dupla Trava) */}
      <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-700/80 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            {adminWriteEnabled ? (
              <Unlock className="w-4 h-4 text-emerald-400" />
            ) : (
              <Lock className="w-4 h-4 text-amber-400" />
            )}
            <span className="text-sm font-bold text-white">
              Liberação de cadastro e edição de produtos pelo Mobile
            </span>
          </div>
          <p className="text-xs text-slate-400">
            Ambiente: <strong className="text-slate-200 uppercase">{environment}</strong> ·
            Chave do servidor (produção):{' '}
            <strong className={envProdWriteEnabled ? 'text-emerald-400' : 'text-amber-400'}>
              {envProdWriteEnabled ? 'ATIVADA' : 'DESATIVADA'}
            </strong>
            {' '}· Interruptor administrativo:{' '}
            <strong className={adminWriteEnabled ? 'text-emerald-400' : 'text-red-400'}>
              {adminWriteEnabled ? 'ATIVADO' : 'BLOQUEADO'}
            </strong>
          </p>
        </div>
        <button
          type="button"
          disabled={togglingWrite}
          onClick={handleToggleWrite}
          className={`px-4 py-2 rounded-lg text-xs font-bold transition-colors ${
            adminWriteEnabled
              ? 'bg-red-600/20 hover:bg-red-600/30 text-red-300 border border-red-500/40'
              : 'bg-emerald-600 hover:bg-emerald-500 text-white'
          }`}
        >
          {togglingWrite
            ? 'Salvando...'
            : adminWriteEnabled
              ? 'Bloquear gravações Mobile agora'
              : 'Ativar gravações Mobile'}
        </button>
      </div>

      {/* Formulário para gerar código de pareamento */}
      {showNewForm && (
        <form
          onSubmit={handleCreatePairingCode}
          className="p-4 rounded-xl bg-slate-900 border border-red-500/30 space-y-3"
        >
          <h4 className="text-sm font-bold text-white">Gerar código de pareamento temporário (válido por 5 minutos)</h4>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-slate-300 mb-1">Nome do dispositivo</label>
              <input
                type="text"
                value={deviceLabel}
                onChange={(e) => setDeviceLabel(e.target.value)}
                placeholder="Ex: iPhone 15 Pro - Loja"
                className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-sm text-white"
              />
            </div>
            <div className="flex items-end pb-1">
              <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowWrite}
                  onChange={(e) => setAllowWrite(e.target.checked)}
                  className="rounded border-slate-600"
                />
                Permitir cadastro e edição de produtos (<code>products:write</code>)
              </label>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={creatingCode}
              className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-bold"
            >
              {creatingCode ? 'Gerando...' : 'Gerar código de uso único'}
            </button>
            <button
              type="button"
              onClick={() => setShowNewForm(false)}
              className="px-3 py-2 rounded-lg bg-slate-800 text-slate-300 text-xs font-semibold"
            >
              Cancelar
            </button>
          </div>
        </form>
      )}

      {/* Exibição do código gerado */}
      {pairingResult && (
        <div className="p-4 rounded-xl bg-emerald-950/40 border border-emerald-500/50 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-emerald-300 uppercase tracking-wider">
              Código de Pareamento (Uso Único — Expira em 5 minutos)
            </span>
            <button
              type="button"
              onClick={handleCopyCode}
              className="px-3 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1"
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copiado!' : 'Copiar código'}
            </button>
          </div>
          <div className="text-2xl font-mono font-black tracking-widest text-white select-all">
            {pairingResult.code}
          </div>
          <p className="text-xs text-slate-300">
            Dispositivo: <strong>{pairingResult.device_label}</strong> · Permissões:{' '}
            <code>{pairingResult.scopes.join(', ')}</code> · Válido até:{' '}
            <strong>{formatDate(pairingResult.expires_at)}</strong>
          </p>
        </div>
      )}

      {/* Lista de dispositivos autorizados */}
      <div className="rounded-xl border border-slate-800 overflow-hidden bg-slate-900/50">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-900 text-slate-400 uppercase border-b border-slate-800">
              <tr>
                <th className="px-4 py-3">Dispositivo</th>
                <th className="px-4 py-3">Usuário</th>
                <th className="px-4 py-3">Autorizado em</th>
                <th className="px-4 py-3">Último acesso</th>
                <th className="px-4 py-3">Permissões</th>
                <th className="px-4 py-3">Situação</th>
                <th className="px-4 py-3 text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80 text-slate-200">
              {devices.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-400">
                    {loading ? 'Carregando dispositivos...' : 'Nenhum dispositivo Mobile autorizado ainda.'}
                  </td>
                </tr>
              ) : (
                devices.map((dev) => (
                  <tr key={dev.jti} className="hover:bg-slate-800/40">
                    <td className="px-4 py-3 font-semibold text-white">{dev.device_label}</td>
                    <td className="px-4 py-3">{dev.username}</td>
                    <td className="px-4 py-3 text-slate-400">{formatDate(dev.created_at)}</td>
                    <td className="px-4 py-3 text-slate-400">{formatDate(dev.last_used_at)}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1">
                        {dev.scopes.map((sc) => (
                          <span
                            key={sc}
                            className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-[10px] font-mono text-slate-200"
                          >
                            {sc}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      {dev.computed_status === 'ATIVO' && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 font-bold text-[10px]">
                          <ShieldCheck className="w-3 h-3" /> ATIVO
                        </span>
                      )}
                      {dev.computed_status === 'EXPIRADO' && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-400 font-bold text-[10px]">
                          <ShieldAlert className="w-3 h-3" /> EXPIRADO
                        </span>
                      )}
                      {dev.computed_status === 'REVOGADO' && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-500/15 text-red-400 font-bold text-[10px]">
                          <Ban className="w-3 h-3" /> REVOGADO
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {dev.computed_status === 'ATIVO' ? (
                        <button
                          type="button"
                          disabled={revokingJti === dev.jti}
                          onClick={() => handleRevoke(dev.jti, dev.device_label)}
                          className="px-3 py-1.5 rounded-lg bg-red-600/20 hover:bg-red-600/40 text-red-300 border border-red-500/40 text-[11px] font-bold"
                        >
                          {revokingJti === dev.jti ? 'Revogando...' : 'Revogar acesso'}
                        </button>
                      ) : (
                        <span className="text-slate-500 text-[11px]">—</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
