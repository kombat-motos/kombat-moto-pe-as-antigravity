// src/components/financial/PaymentReceiptModal.tsx
// Comprovante Oficial de Recebimento — Kombat Moto Peças (Impressão + Envio WhatsApp)

import React from 'react';
import { X, Printer, MessageCircle, CheckCircle, Receipt, AlertTriangle } from 'lucide-react';
import { PaymentReceiptData, formatDateBRSafe, formatDateTimeBRSafe, formatMoneyBRL } from './types';

interface PaymentReceiptModalProps {
  isOpen: boolean;
  onClose: () => void;
  receipt: PaymentReceiptData | null;
  companyData?: any;
  companyLogo?: string | null;
}

const formatPhoneForWA = (raw?: string): string => {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  return digits.startsWith('55') ? digits : `55${digits}`;
};

const statusLabel = (s: string) => {
  if (s === 'QUITADO') return 'Quitado';
  if (s === 'PARCIALMENTE_PAGO') return 'Parcialmente pago';
  if (s === 'CANCELADO') return 'Cancelado';
  return 'Em aberto';
};

export const PaymentReceiptModal: React.FC<PaymentReceiptModalProps> = ({
  isOpen,
  onClose,
  receipt,
  companyData,
  companyLogo
}) => {
  if (!isOpen || !receipt) return null;

  const storeName = companyData?.nomeFantasia || companyData?.razaoSocial || 'KOMBAT MOTO PEÇAS';
  const storePhone = companyData?.telefone || '(43) 3538-4537';
  const storeCnpj = companyData?.cnpj || '12.802.931/0001-92';
  const storeAddress = companyData?.endereco
    ? `${companyData.endereco}${companyData.cidade ? `, ${companyData.cidade}-PR` : ''}`
    : 'Andirá - PR';

  const handlePrint = () => {
    const win = window.open('', '_blank', 'width=820,height=900');
    if (!win) {
      alert('Permita pop-ups para imprimir o comprovante.');
      return;
    }

    const logoHtml = companyLogo
      ? `<img src="${companyLogo}" alt="Kombat Moto Peças" style="max-height:64px;max-width:180px;object-fit:contain;" />`
      : `<div style="display:inline-flex;align-items:center;gap:10px;">
           <div style="width:44px;height:44px;border-radius:10px;background:#e11d48;color:#fff;font-weight:900;font-size:20px;display:flex;align-items:center;justify-content:center;">KM</div>
           <div>
             <div style="font-size:18px;font-weight:900;color:#0f172a;letter-spacing:0.5px;">${storeName}</div>
             <div style="font-size:11px;color:#64748b;">Peças, Acessórios e Oficina</div>
           </div>
         </div>`;

    const rowsHtml = (receipt.allocations || []).map(a => `
      <tr>
        <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;font-weight:700;">${a.note_identifier}</td>
        <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;text-align:right;">${formatMoneyBRL(a.balance_before)}</td>
        <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;text-align:right;color:#15803d;font-weight:700;">- ${formatMoneyBRL(a.amount_applied)}</td>
        <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:700;">${formatMoneyBRL(a.balance_after)}</td>
        <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;text-align:center;">
          <span style="padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700;background:${a.status_after === 'QUITADO' ? '#dcfce7' : '#fef3c7'};color:${a.status_after === 'QUITADO' ? '#166534' : '#92400e'};">
            ${statusLabel(a.status_after)}
          </span>
        </td>
      </tr>
    `).join('');

    const estornoBanner = receipt.status !== 'ATIVO'
      ? `<div style="background:#fef2f2;border:1px solid #fecaca;color:#991b1b;padding:10px 14px;border-radius:8px;margin-bottom:16px;font-size:12px;">
           <strong>ATENÇÃO — COMPROVANTE ${receipt.status === 'ESTORNADO' ? 'ESTORNADO INTEGRALMENTE' : 'PARCIALMENTE ESTORNADO'}:</strong>
           Valor estornado: ${formatMoneyBRL(receipt.reversed_amount)}.
         </div>`
      : '';

    const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <title>Comprovante ${receipt.receipt_number} - ${receipt.customer_name}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; margin: 0; padding: 28px; color: #0f172a; background: #fff; }
    .box { max-width: 740px; margin: 0 auto; border: 2px solid #0f172a; border-radius: 14px; padding: 24px; }
    .header { display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #e2e8f0; padding-bottom: 16px; margin-bottom: 18px; }
    .badge { display: inline-block; background: #0f172a; color: #fff; padding: 5px 12px; border-radius: 8px; font-size: 12px; font-weight: 800; letter-spacing: 0.5px; }
    .grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px 18px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px; margin-bottom: 18px; font-size: 13px; }
    .summary { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-bottom: 20px; }
    .kpi { border: 1px solid #cbd5e1; border-radius: 10px; padding: 12px; text-align: center; }
    .kpi-label { font-size: 11px; text-transform: uppercase; color: #64748b; font-weight: 700; }
    .kpi-val { font-size: 20px; font-weight: 900; margin-top: 4px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 18px; }
    th { background: #0f172a; color: #fff; padding: 9px 10px; font-size: 11px; text-transform: uppercase; text-align: left; }
    .sig { display: flex; justify-content: space-around; margin-top: 42px; }
    .sig-line { width: 240px; border-top: 1px solid #334155; text-align: center; padding-top: 6px; font-size: 12px; color: #334155; }
    .footer { margin-top: 22px; text-align: center; font-size: 11px; color: #64748b; border-top: 1px dashed #cbd5e1; padding-top: 10px; }
    @media print { body { padding: 0; } .box { border: 1px solid #0f172a; } }
  </style>
</head>
<body onload="window.print()">
  <div class="box">
    <div class="header">
      <div>${logoHtml}</div>
      <div style="text-align:right;">
        <div class="badge">COMPROVANTE DE RECEBIMENTO</div>
        <div style="font-size:14px;font-weight:800;margin-top:6px;">Nº ${receipt.receipt_number}</div>
        <div style="font-size:11px;color:#64748b;">CNPJ: ${storeCnpj} • Tel: ${storePhone}</div>
        <div style="font-size:11px;color:#64748b;">${storeAddress}</div>
      </div>
    </div>

    ${estornoBanner}

    <div class="grid">
      <div><strong>Cliente:</strong> ${receipt.customer_name}</div>
      <div><strong>Data do Pagamento:</strong> ${formatDateBRSafe(receipt.payment_date)}</div>
      <div><strong>Forma de Pagamento:</strong> ${receipt.payment_method}</div>
      <div><strong>Registrado em:</strong> ${formatDateTimeBRSafe(receipt.created_at)}</div>
      <div><strong>Responsável:</strong> ${receipt.received_by}</div>
      <div><strong>CPF/CNPJ:</strong> ${receipt.customer_document || 'Não informado'}</div>
    </div>

    <div class="summary">
      <div class="kpi">
        <div class="kpi-label">Saldo Devido Anterior</div>
        <div class="kpi-val" style="color:#475569;">${formatMoneyBRL(receipt.balance_before)}</div>
      </div>
      <div class="kpi" style="background:#f0fdf4;border-color:#86efac;">
        <div class="kpi-label" style="color:#166534;">Valor Recebido</div>
        <div class="kpi-val" style="color:#15803d;">${formatMoneyBRL(receipt.amount_received)}</div>
      </div>
      <div class="kpi" style="background:${receipt.balance_after > 0 ? '#fef2f2' : '#f0fdf4'};border-color:${receipt.balance_after > 0 ? '#fecaca' : '#86efac'};">
        <div class="kpi-label">Saldo Devedor Restante</div>
        <div class="kpi-val" style="color:${receipt.balance_after > 0 ? '#b91c1c' : '#15803d'};">${formatMoneyBRL(receipt.balance_after)}</div>
      </div>
    </div>

    <h4 style="margin:0 0 8px 0;font-size:13px;text-transform:uppercase;color:#334155;">Detalhamento das Notas Abatidas</h4>
    <table>
      <thead>
        <tr>
          <th>Nota / OS</th>
          <th style="text-align:right;">Saldo Anterior</th>
          <th style="text-align:right;">Valor Abatido</th>
          <th style="text-align:right;">Saldo Restante</th>
          <th style="text-align:center;">Situação</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>

    ${receipt.observation ? `<div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:10px 12px;font-size:12px;margin-bottom:14px;"><strong>Observações:</strong> ${receipt.observation}</div>` : ''}

    <div class="sig">
      <div class="sig-line">${storeName}<br/><span style="font-size:11px;color:#64748b;">Responsável: ${receipt.received_by}</span></div>
      <div class="sig-line">${receipt.customer_name}<br/><span style="font-size:11px;color:#64748b;">Assinatura do Cliente</span></div>
    </div>

    <div class="footer">
      Comprovante emitido pelo Sistema Financeiro Kombat Moto Peças • Documento de conferência de recebimento.
    </div>
  </div>
</body>
</html>`;

    win.document.write(html);
    win.document.close();
  };

  const handleSendWhatsApp = () => {
    const waPhone = formatPhoneForWA(receipt.customer_whatsapp);
    const notesText = (receipt.allocations || [])
      .map(a => `• ${a.note_identifier}: abatido ${formatMoneyBRL(a.amount_applied)} (restante: ${formatMoneyBRL(a.balance_after)} - ${statusLabel(a.status_after)})`)
      .join('\n');

    const msg = [
      `*${storeName}*`,
      `*COMPROVANTE DE RECEBIMENTO Nº ${receipt.receipt_number}*`,
      '',
      `Cliente: *${receipt.customer_name}*`,
      `Data: ${formatDateBRSafe(receipt.payment_date)}`,
      `Forma de pagamento: *${receipt.payment_method}*`,
      '',
      `Saldo anterior: ${formatMoneyBRL(receipt.balance_before)}`,
      `Valor recebido: *${formatMoneyBRL(receipt.amount_received)}*`,
      `Saldo restante: *${formatMoneyBRL(receipt.balance_after)}*`,
      '',
      `*Notas abatidas:*`,
      notesText,
      '',
      `Responsável: ${receipt.received_by}`,
      receipt.observation ? `Obs.: ${receipt.observation}` : '',
      '',
      `Obrigado pela preferência! 🏍️`
    ].filter(Boolean).join('\n');

    const url = waPhone
      ? `https://wa.me/${waPhone}?text=${encodeURIComponent(msg)}`
      : `https://wa.me/?text=${encodeURIComponent(msg)}`;
    window.open(url, '_blank');
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-sm">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 w-full max-w-2xl rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50 dark:bg-slate-950/60">
          <div className="flex items-center gap-3">
            {companyLogo ? (
              <img src={companyLogo} alt="Kombat Moto Peças" className="h-10 w-auto object-contain rounded" />
            ) : (
              <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center">
                <Receipt size={22} />
              </div>
            )}
            <div>
              <h3 className="font-bold text-slate-900 dark:text-white text-base">
                Comprovante de Recebimento
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Nº <strong className="text-slate-700 dark:text-slate-200">{receipt.receipt_number}</strong> • {storeName}
              </p>
            </div>
          </div>
          <button onClick={onClose} className="p-2 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-200 dark:hover:bg-slate-800">
            <X size={20} />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-5 flex-1">
          {receipt.status !== 'ATIVO' ? (
            <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 flex items-center gap-3 text-rose-700 dark:text-rose-300 text-sm">
              <AlertTriangle size={20} className="shrink-0" />
              <div>
                <strong>{receipt.status === 'ESTORNADO' ? 'Pagamento Estornado Integralmente' : 'Pagamento Parcialmente Estornado'}</strong>
                <p className="text-xs">Valor estornado: {formatMoneyBRL(receipt.reversed_amount)}</p>
              </div>
            </div>
          ) : (
            <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 flex items-center gap-3 text-emerald-700 dark:text-emerald-300 text-sm">
              <CheckCircle size={20} className="shrink-0" />
              <span>Recebimento confirmado e sincronizado com Contas a Receber, Cobranças, Cadastro do Cliente e Fluxo de Caixa.</span>
            </div>
          )}

          {/* Client & Meta */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 text-sm">
            <div><span className="text-slate-500">Cliente:</span> <strong className="text-slate-900 dark:text-white">{receipt.customer_name}</strong></div>
            <div><span className="text-slate-500">Data:</span> <strong className="text-slate-900 dark:text-white">{formatDateBRSafe(receipt.payment_date)}</strong></div>
            <div><span className="text-slate-500">Forma de Pagamento:</span> <strong className="text-slate-900 dark:text-white">{receipt.payment_method}</strong></div>
            <div><span className="text-slate-500">Responsável:</span> <strong className="text-slate-900 dark:text-white">{receipt.received_by}</strong></div>
            <div><span className="text-slate-500">Horário Registro:</span> <span className="text-slate-700 dark:text-slate-300">{formatDateTimeBRSafe(receipt.created_at)}</span></div>
            <div><span className="text-slate-500">Documento:</span> <span className="text-slate-700 dark:text-slate-300">{receipt.customer_document || 'Não informado'}</span></div>
          </div>

          {/* 3 Financial KPIs */}
          <div className="grid grid-cols-3 gap-3">
            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-center">
              <div className="text-[11px] font-bold uppercase text-slate-500">Devido Anteriormente</div>
              <div className="text-lg font-black text-slate-700 dark:text-slate-200 mt-1">{formatMoneyBRL(receipt.balance_before)}</div>
            </div>
            <div className="p-3.5 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 text-center">
              <div className="text-[11px] font-bold uppercase text-emerald-700 dark:text-emerald-400">Valor Recebido</div>
              <div className="text-lg font-black text-emerald-600 dark:text-emerald-400 mt-1">{formatMoneyBRL(receipt.amount_received)}</div>
            </div>
            <div className={`p-3.5 rounded-xl border text-center ${receipt.balance_after > 0 ? 'border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30' : 'border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30'}`}>
              <div className="text-[11px] font-bold uppercase text-slate-500 dark:text-slate-400">Saldo Restante</div>
              <div className={`text-lg font-black mt-1 ${receipt.balance_after > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                {formatMoneyBRL(receipt.balance_after)}
              </div>
            </div>
          </div>

          {/* Allocations table */}
          <div>
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">Notas Abatidas</h4>
            <div className="overflow-x-auto border border-slate-200 dark:border-slate-700 rounded-xl">
              <table className="w-full text-xs">
                <thead className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                  <tr>
                    <th className="px-3 py-2 text-left">Nota / OS</th>
                    <th className="px-3 py-2 text-right">Saldo Antes</th>
                    <th className="px-3 py-2 text-right">Abatido</th>
                    <th className="px-3 py-2 text-right">Saldo Depois</th>
                    <th className="px-3 py-2 text-center">Situação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                  {(receipt.allocations || []).map((a, idx) => (
                    <tr key={idx} className="bg-white dark:bg-slate-900">
                      <td className="px-3 py-2 font-bold text-slate-900 dark:text-white">{a.note_identifier}</td>
                      <td className="px-3 py-2 text-right text-slate-600 dark:text-slate-300">{formatMoneyBRL(a.balance_before)}</td>
                      <td className="px-3 py-2 text-right font-bold text-emerald-600 dark:text-emerald-400">- {formatMoneyBRL(a.amount_applied)}</td>
                      <td className="px-3 py-2 text-right font-bold text-slate-900 dark:text-white">{formatMoneyBRL(a.balance_after)}</td>
                      <td className="px-3 py-2 text-center">
                        <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${
                          a.status_after === 'QUITADO'
                            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300'
                            : 'bg-amber-100 text-amber-700 dark:bg-amber-900/50 dark:text-amber-300'
                        }`}>
                          {statusLabel(a.status_after)}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {receipt.observation && (
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-300">
              <strong>Observações:</strong> {receipt.observation}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={handleSendWhatsApp}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm transition-colors"
          >
            <MessageCircle size={17} /> Enviar WhatsApp
          </button>
          <button
            type="button"
            onClick={handlePrint}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 dark:bg-rose-600 hover:opacity-90 text-white font-bold text-sm transition-opacity"
          >
            <Printer size={17} /> Imprimir Comprovante
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold text-sm"
          >
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
};
