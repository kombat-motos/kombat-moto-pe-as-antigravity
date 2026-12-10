// src/components/financial/CustomerClosingPDFGenerator.ts
// Gerador Profissional de PDF A4 para Fechamento de Clientes — Kombat Moto Peças
// Nunca inclui informações internas (custo, margem, comissão de mecânicos ou fornecedores).

import { jsPDF } from 'jspdf';
import { formatDateBRSafe, formatDateTimeBRSafe, formatMoneyBRL } from './types';

export interface ClosingNoteItem {
  id: number;
  description: string;
  variant_description: string;
  quantity: number;
  unit_price: number;
  total_price: number;
  type: 'Peça' | 'Serviço';
}

export interface ClosingNotePayment {
  payment_id: number;
  receipt_number: string;
  payment_date: string;
  payment_method: string;
  amount_applied: number;
  observation: string;
}

export interface ClosingNote {
  key: string;
  origin_type: 'VENDA' | 'OS' | 'MANUAL';
  sale_id: string | null;
  os_id: number | null;
  credit_ids: number[];
  note_number: string;
  date: string;
  date_ymd: string;
  due_date: string | null;
  moto_details: string;
  service_description: string;
  payment_method: string;
  situation: 'PAGO' | 'PENDENTE' | 'PARCIAL' | 'VENCIDO';
  is_previous_period: boolean;
  parts: ClosingNoteItem[];
  services: ClosingNoteItem[];
  parts_total: number;
  services_total: number;
  gross_total: number;
  discounts: number;
  additions: number;
  paid_total: number;
  remaining_balance: number;
  payments: ClosingNotePayment[];
}

export interface ClosingPaymentHistory {
  id: number;
  receipt_number: string;
  payment_date: string;
  created_at: string;
  amount: number;
  payment_method: string;
  observation: string;
  linked_notes: {
    credit_id: number;
    identifier: string;
    sale_id: string | null;
    amount_applied: number;
  }[];
}

export interface CustomerClosingReport {
  customer: {
    id: number;
    name: string;
    nickname: string;
    cpf: string;
    cnpj: string;
    whatsapp: string;
    phone: string;
    address: string;
    neighborhood: string;
    city: string;
  };
  period: {
    startDate: string;
    endDate: string;
    statusFilter: string;
    generatedAt: string;
  };
  summary: {
    previous_balance: number;
    previous_open_now: number;
    total_purchases: number;
    total_parts: number;
    total_services: number;
    total_payments: number;
    total_credit_payments: number;
    total_cash_payments: number;
    total_discounts: number;
    notes_count: number;
    current_debt_balance: number;
  };
  notes: ClosingNote[];
  payments_history: ClosingPaymentHistory[];
}

const KOMBAT_RED: [number, number, number] = [225, 29, 72];      // #e11d48
const KOMBAT_DARK: [number, number, number] = [15, 23, 42];      // #0f172a
const SLATE_TEXT: [number, number, number] = [51, 65, 85];       // #334155
const MUTED_TEXT: [number, number, number] = [100, 116, 139];    // #64748b
const BORDER_LIGHT: [number, number, number] = [226, 232, 240];  // #e2e8f0
const BG_SOFT: [number, number, number] = [248, 250, 252];       // #f8fafc
const EMERALD: [number, number, number] = [5, 150, 105];         // #059669
const AMBER: [number, number, number] = [217, 119, 6];           // #d97706

const SITUATION_LABEL: Record<string, string> = {
  PAGO: 'PAGO',
  PENDENTE: 'PENDENTE',
  PARCIAL: 'PARCIAL',
  VENCIDO: 'VENCIDO'
};

export function generateCustomerClosingPDF(
  report: CustomerClosingReport,
  companyData?: any,
  companyLogo?: string | null,
  mode: 'download' | 'print' = 'download'
) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 14;
  const contentWidth = pageWidth - margin * 2;
  let y = 14;

  const companyName = companyData?.name || companyData?.company_name || 'KOMBAT MOTO PEÇAS';
  const companyDoc = companyData?.cnpj ? `CNPJ: ${companyData.cnpj}` : '';
  const companyPhone = companyData?.phone || companyData?.whatsapp || '';
  const companyAddress = [companyData?.address, companyData?.city].filter(Boolean).join(' - ');

  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > pageHeight - 18) {
      doc.addPage();
      y = 16;
    }
  };

  // ==================== HEADER ====================
  doc.setFillColor(...KOMBAT_DARK);
  doc.rect(0, 0, pageWidth, 34, 'F');
  doc.setFillColor(...KOMBAT_RED);
  doc.rect(0, 34, pageWidth, 1.8, 'F');

  let textStartX = margin;
  if (companyLogo && companyLogo.startsWith('data:image')) {
    try {
      const fmt = companyLogo.includes('image/png') ? 'PNG' : 'JPEG';
      doc.addImage(companyLogo, fmt, margin, 6, 22, 22);
      textStartX = margin + 26;
    } catch {
      // Fallback if logo fails to decode
    }
  }

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text(companyName.toUpperCase(), textStartX, 13);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(203, 213, 225);
  const companySub = [companyDoc, companyPhone].filter(Boolean).join('  |  ');
  if (companySub) doc.text(companySub, textStartX, 19);
  if (companyAddress) doc.text(companyAddress, textStartX, 24);

  // Right title
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('FECHAMENTO DE CLIENTE', pageWidth - margin, 13, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(203, 213, 225);
  doc.text(
    `Período: ${formatDateBRSafe(report.period.startDate)} a ${formatDateBRSafe(report.period.endDate)}`,
    pageWidth - margin,
    19,
    { align: 'right' }
  );
  doc.text(
    `Emissão: ${formatDateTimeBRSafe(report.period.generatedAt)}`,
    pageWidth - margin,
    24,
    { align: 'right' }
  );

  y = 42;

  // ==================== CUSTOMER INFO BOX ====================
  doc.setFillColor(...BG_SOFT);
  doc.setDrawColor(...BORDER_LIGHT);
  doc.roundedRect(margin, y, contentWidth, 20, 2, 2, 'FD');

  doc.setTextColor(...MUTED_TEXT);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.text('CLIENTE', margin + 4, y + 5.5);

  doc.setTextColor(...KOMBAT_DARK);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  const custTitle = report.customer.nickname
    ? `${report.customer.name} (${report.customer.nickname})`
    : report.customer.name;
  doc.text(custTitle, margin + 4, y + 11.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(...SLATE_TEXT);
  const docStr = report.customer.cpf
    ? `CPF: ${report.customer.cpf}`
    : report.customer.cnpj
      ? `CNPJ: ${report.customer.cnpj}`
      : '';
  const phoneStr = report.customer.whatsapp || report.customer.phone ? `Tel/WhatsApp: ${report.customer.whatsapp || report.customer.phone}` : '';
  const addrStr = [report.customer.address, report.customer.neighborhood, report.customer.city].filter(Boolean).join(', ');
  const line2 = [docStr, phoneStr, addrStr].filter(Boolean).join('  •  ');
  if (line2) {
    doc.text(doc.splitTextToSize(line2, contentWidth - 8)[0], margin + 4, y + 17);
  }

  y += 25;

  // ==================== SUMMARY CARDS (4x2) ====================
  const cards = [
    { label: 'SALDO ANTERIOR', value: formatMoneyBRL(report.summary.previous_balance), color: SLATE_TEXT },
    { label: 'COMPRAS NO PERÍODO', value: formatMoneyBRL(report.summary.total_purchases), color: KOMBAT_DARK },
    { label: 'TOTAL DE PEÇAS', value: formatMoneyBRL(report.summary.total_parts), color: SLATE_TEXT },
    { label: 'TOTAL DE SERVIÇOS', value: formatMoneyBRL(report.summary.total_services), color: SLATE_TEXT },
    { label: 'TOTAL RECEBIDO', value: formatMoneyBRL(report.summary.total_payments), color: EMERALD },
    { label: 'DESCONTOS CONCEDIDOS', value: formatMoneyBRL(report.summary.total_discounts), color: AMBER },
    { label: 'QTD. DE NOTAS', value: String(report.summary.notes_count), color: KOMBAT_DARK },
    { label: 'SALDO DEVEDOR FINAL', value: formatMoneyBRL(report.summary.current_debt_balance), color: KOMBAT_RED, highlight: true }
  ];

  const cardGap = 3;
  const cardW = (contentWidth - cardGap * 3) / 4;
  const cardH = 15;

  cards.forEach((c, idx) => {
    const col = idx % 4;
    const row = Math.floor(idx / 4);
    const cx = margin + col * (cardW + cardGap);
    const cy = y + row * (cardH + cardGap);

    if (c.highlight) {
      doc.setFillColor(255, 241, 242);
      doc.setDrawColor(...KOMBAT_RED);
    } else {
      doc.setFillColor(255, 255, 255);
      doc.setDrawColor(...BORDER_LIGHT);
    }
    doc.roundedRect(cx, cy, cardW, cardH, 1.8, 1.8, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    doc.setTextColor(...MUTED_TEXT);
    doc.text(c.label, cx + 3, cy + 5);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(...c.color);
    doc.text(c.value, cx + 3, cy + 11.5);
  });

  y += cardH * 2 + cardGap + 7;

  // ==================== DETAILED NOTES ====================
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(...KOMBAT_DARK);
  doc.text(`RELAÇÃO DETALHADA DAS NOTAS (${report.notes.length})`, margin, y);
  y += 4;

  if (report.notes.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8.5);
    doc.setTextColor(...MUTED_TEXT);
    doc.text('Nenhuma nota encontrada para os filtros selecionados.', margin, y + 4);
    y += 10;
  } else {
    for (const note of report.notes) {
      ensureSpace(26);

      // Note header bar
      doc.setFillColor(241, 245, 249);
      doc.setDrawColor(...BORDER_LIGHT);
      doc.roundedRect(margin, y, contentWidth, 9, 1.5, 1.5, 'FD');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(...KOMBAT_DARK);
      const prevTag = note.is_previous_period ? ' [PERÍODO ANTERIOR]' : '';
      doc.text(`${note.note_number}${prevTag}`, margin + 3, y + 5.8);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.8);
      doc.setTextColor(...SLATE_TEXT);
      const dateStr = formatDateTimeBRSafe(note.date);
      doc.text(`Data: ${dateStr}  |  Pgto: ${note.payment_method}`, margin + 52, y + 5.8);

      // Situation badge text
      const sitColor =
        note.situation === 'PAGO'
          ? EMERALD
          : note.situation === 'VENCIDO'
            ? KOMBAT_RED
            : note.situation === 'PARCIAL'
              ? AMBER
              : SLATE_TEXT;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.8);
      doc.setTextColor(...sitColor);
      doc.text(SITUATION_LABEL[note.situation] || note.situation, pageWidth - margin - 3, y + 5.8, { align: 'right' });

      y += 11;

      if (note.moto_details) {
        ensureSpace(6);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.8);
        doc.setTextColor(...MUTED_TEXT);
        doc.text(`Veículo / Placa: ${note.moto_details}`, margin + 3, y);
        y += 4.5;
      }

      // Parts table
      if (note.parts.length > 0) {
        ensureSpace(10);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.2);
        doc.setTextColor(...MUTED_TEXT);
        doc.text('PEÇAS', margin + 3, y);
        doc.text('QTD', margin + 114, y, { align: 'right' });
        doc.text('UNIT.', margin + 144, y, { align: 'right' });
        doc.text('TOTAL', pageWidth - margin - 3, y, { align: 'right' });
        y += 3.5;

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8);
        doc.setTextColor(...SLATE_TEXT);
        for (const item of note.parts) {
          ensureSpace(6);
          const desc = item.variant_description
            ? `${item.description} (${item.variant_description})`
            : item.description;
          const truncDesc = doc.splitTextToSize(desc, 102)[0];
          doc.text(truncDesc, margin + 3, y);
          doc.text(String(item.quantity), margin + 114, y, { align: 'right' });
          doc.text(formatMoneyBRL(item.unit_price), margin + 144, y, { align: 'right' });
          doc.text(formatMoneyBRL(item.total_price), pageWidth - margin - 3, y, { align: 'right' });
          y += 4.2;
        }
        y += 1;
      }

      // Services table
      if (note.services.length > 0) {
        ensureSpace(10);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.2);
        doc.setTextColor(...MUTED_TEXT);
        doc.text('SERVIÇOS', margin + 3, y);
        doc.text('QTD', margin + 114, y, { align: 'right' });
        doc.text('UNIT.', margin + 144, y, { align: 'right' });
        doc.text('TOTAL', pageWidth - margin - 3, y, { align: 'right' });
        y += 3.5;

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8);
        doc.setTextColor(...SLATE_TEXT);
        for (const item of note.services) {
          ensureSpace(6);
          const truncDesc = doc.splitTextToSize(item.description, 102)[0];
          doc.text(truncDesc, margin + 3, y);
          doc.text(String(item.quantity), margin + 114, y, { align: 'right' });
          doc.text(formatMoneyBRL(item.unit_price), margin + 144, y, { align: 'right' });
          doc.text(formatMoneyBRL(item.total_price), pageWidth - margin - 3, y, { align: 'right' });
          y += 4.2;
        }
        y += 1;
      }

      // Note financial footer
      ensureSpace(8);
      doc.setDrawColor(...BORDER_LIGHT);
      doc.line(margin + 2, y, pageWidth - margin - 2, y);
      y += 4;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.8);
      doc.setTextColor(...SLATE_TEXT);
      const footerParts = [
        `Total Nota: ${formatMoneyBRL(note.gross_total)}`,
        note.discounts > 0 ? `Desconto: -${formatMoneyBRL(note.discounts)}` : null,
        `Pago: ${formatMoneyBRL(note.paid_total)}`
      ].filter(Boolean).join('   |   ');
      doc.text(footerParts, margin + 3, y);

      doc.setTextColor(...(note.remaining_balance > 0 ? KOMBAT_RED : EMERALD));
      doc.text(
        `Saldo Restante: ${formatMoneyBRL(note.remaining_balance)}`,
        pageWidth - margin - 3,
        y,
        { align: 'right' }
      );
      y += 7;
    }
  }

  // ==================== PAYMENT HISTORY ====================
  ensureSpace(22);
  y += 2;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(...KOMBAT_DARK);
  doc.text(`HISTÓRICO DE PAGAMENTOS NO PERÍODO (${report.payments_history.length})`, margin, y);
  y += 5;

  if (report.payments_history.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8.5);
    doc.setTextColor(...MUTED_TEXT);
    doc.text('Nenhum pagamento de crediário registrado neste período.', margin, y);
    y += 8;
  } else {
    doc.setFillColor(241, 245, 249);
    doc.rect(margin, y - 3.5, contentWidth, 6, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    doc.setTextColor(...MUTED_TEXT);
    doc.text('DATA', margin + 2, y);
    doc.text('RECIBO', margin + 26, y);
    doc.text('FORMA', margin + 62, y);
    doc.text('NOTAS VINCULADAS / OBS', margin + 92, y);
    doc.text('VALOR', pageWidth - margin - 2, y, { align: 'right' });
    y += 5;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(...SLATE_TEXT);

    for (const p of report.payments_history) {
      ensureSpace(7);
      doc.text(formatDateBRSafe(p.payment_date), margin + 2, y);
      doc.text(p.receipt_number.slice(0, 20), margin + 26, y);
      doc.text(p.payment_method.slice(0, 16), margin + 62, y);
      const linkedStr = p.linked_notes.map(l => l.identifier).join(', ');
      const info = [linkedStr, p.observation].filter(Boolean).join(' - ') || '—';
      doc.text(doc.splitTextToSize(info, 62)[0], margin + 92, y);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(...EMERALD);
      doc.text(formatMoneyBRL(p.amount), pageWidth - margin - 2, y, { align: 'right' });
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(...SLATE_TEXT);
      y += 5;
    }
  }

  // ==================== FINAL BALANCE BOX ====================
  ensureSpace(24);
  y += 4;
  doc.setFillColor(...KOMBAT_DARK);
  doc.roundedRect(margin, y, contentWidth, 16, 2, 2, 'F');
  doc.setTextColor(203, 213, 225);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.text('DEMONSTRATIVO DE CONFERÊNCIA — NÃO ALTERA LANÇAMENTOS FINANCEIROS', margin + 4, y + 6);
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text(`Total Compras no Período: ${formatMoneyBRL(report.summary.total_purchases)}`, margin + 4, y + 12);

  doc.setFontSize(12);
  doc.text(`SALDO DEVEDOR FINAL: ${formatMoneyBRL(report.summary.current_debt_balance)}`, pageWidth - margin - 4, y + 10.5, { align: 'right' });

  // ==================== PAGE NUMBERS & FOOTER ====================
  const totalPages = doc.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setDrawColor(...BORDER_LIGHT);
    doc.line(margin, pageHeight - 12, pageWidth - margin, pageHeight - 12);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(...MUTED_TEXT);
    doc.text(`${companyName} • Fechamento de Cliente (${report.customer.name})`, margin, pageHeight - 7.5);
    doc.text(`Página ${i} de ${totalPages}`, pageWidth - margin, pageHeight - 7.5, { align: 'right' });
  }

  const safeName = report.customer.name.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 35);
  const filename = `Fechamento_${safeName}_${report.period.startDate}_a_${report.period.endDate}.pdf`;

  if (mode === 'print') {
    doc.autoPrint();
    const blobUrl = doc.output('bloburl');
    window.open(blobUrl, '_blank');
  } else {
    doc.save(filename);
  }
  return filename;
}
