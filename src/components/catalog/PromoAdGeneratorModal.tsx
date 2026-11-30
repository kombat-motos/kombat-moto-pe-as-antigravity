// src/components/catalog/PromoAdGeneratorModal.tsx
// Gerador Automático de Artes Promocionais (1080x1080, 1080x1920, 1080x1350) + PNG/JPEG + Legenda Comercial

import React, { useState, useEffect, useRef } from 'react';
import { X, Download, Copy, Check, Sparkles } from 'lucide-react';
import { PublicProduct, CatalogSettings, formatBRL, getProductPublicUrl, getQrCodeImageUrl } from './types';

interface PromoAdGeneratorModalProps {
  isOpen: boolean;
  onClose: () => void;
  product: PublicProduct | null;
  settings: CatalogSettings;
}

type AdFormat = '1080x1080' | '1080x1920' | '1080x1350';
type AdTemplate = 'oferta' | 'destaque' | 'novidade' | 'queima' | 'semana' | 'apresentacao';

const FORMATS: Record<AdFormat, { w: number; h: number; label: string }> = {
  '1080x1080': { w: 1080, h: 1080, label: '1080×1080 (Instagram / Facebook)' },
  '1080x1920': { w: 1080, h: 1920, label: '1080×1920 (Status / Stories / TikTok)' },
  '1080x1350': { w: 1080, h: 1350, label: '1080×1350 (Feed Instagram)' }
};

const TEMPLATES: Record<AdTemplate, { badge: string; accent: string; label: string }> = {
  oferta: { badge: 'OFERTA ESPECIAL', accent: '#dc2626', label: 'Oferta especial' },
  destaque: { badge: 'PRODUTO EM DESTAQUE', accent: '#e11d48', label: 'Produto em destaque' },
  novidade: { badge: 'NOVIDADE NA LOJA', accent: '#16a34a', label: 'Novidade' },
  queima: { badge: 'QUEIMA DE ESTOQUE', accent: '#ea580c', label: 'Queima de estoque' },
  semana: { badge: 'PROMOÇÃO DA SEMANA', accent: '#b91c1c', label: 'Promoção da semana' },
  apresentacao: { badge: 'CATÁLOGO OFICIAL', accent: '#dc2626', label: 'Apresentação de produto' }
};

function wrapCanvasText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, maxWidth: number, lineHeight: number, maxLines = 3) {
  const words = text.split(' ');
  let line = '';
  let linesDrawn = 0;
  for (let n = 0; n < words.length; n++) {
    const testLine = line + words[n] + ' ';
    if (ctx.measureText(testLine).width > maxWidth && n > 0) {
      ctx.fillText(line.trim(), x, y + linesDrawn * lineHeight);
      line = words[n] + ' ';
      linesDrawn++;
      if (linesDrawn >= maxLines - 1) break;
    } else {
      line = testLine;
    }
  }
  if (line.trim()) {
    ctx.fillText(line.trim(), x, y + linesDrawn * lineHeight);
  }
}

export const PromoAdGeneratorModal: React.FC<PromoAdGeneratorModalProps> = ({
  isOpen,
  onClose,
  product,
  settings
}) => {
  const [format, setFormat] = useState<AdFormat>('1080x1080');
  const [template, setTemplate] = useState<AdTemplate>('oferta');
  const [showPrice, setShowPrice] = useState(true);
  const [showQr, setShowQr] = useState(true);
  const [showOzzy, setShowOzzy] = useState(true);
  const [copiedCaption, setCopiedCaption] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const productUrl = product ? getProductPublicUrl(product.slug) : '';
  const caption = product
    ? [
        `🔥 ${TEMPLATES[template].badge} — ${settings.store_name}!`,
        '',
        `📦 ${product.name}`,
        product.brand ? `🏷️ Marca: ${product.brand}` : '',
        product.application_summary ? `🔧 Aplicação: ${product.application_summary}` : '',
        showPrice && !product.price_on_request ? `💰 Apenas ${formatBRL(product.price)}${product.pix_price ? ` (${formatBRL(product.pix_price)} no Pix!)` : ''}` : '💬 Consulte condições especiais no WhatsApp!',
        '',
        `📲 Peça agora pelo catálogo oficial:`,
        productUrl,
        '',
        `#KombatMotoPecas #MotoPecas #Motos #OficinaDeMotos #${(product.brand || 'Kombat').replace(/\s+/g, '')}`
      ].filter(Boolean).join('\n')
    : '';

  useEffect(() => {
    if (!isOpen || !product || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const { w, h } = FORMATS[format];
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const tmpl = TEMPLATES[template];

    const draw = (prodImg?: HTMLImageElement | null, qrImg?: HTMLImageElement | null) => {
      // Dark background gradient
      const bg = ctx.createLinearGradient(0, 0, w, h);
      bg.addColorStop(0, '#09090b');
      bg.addColorStop(0.55, '#18181b');
      bg.addColorStop(1, '#270909');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);

      // Top red header bar
      ctx.fillStyle = tmpl.accent;
      ctx.fillRect(0, 0, w, 16);

      // Brand Header
      ctx.fillStyle = '#ffffff';
      ctx.font = '900 48px system-ui, -apple-system, sans-serif';
      ctx.fillText(settings.store_name || 'KOMBAT MOTO PEÇAS', 64, 105);
      ctx.fillStyle = '#a1a1aa';
      ctx.font = '600 24px system-ui, -apple-system, sans-serif';
      ctx.fillText(settings.store_tagline || 'Peças, Acessórios e Oficina Especializada', 64, 142);

      // Template Badge
      ctx.fillStyle = tmpl.accent;
      ctx.fillRect(64, 175, 420, 56);
      ctx.fillStyle = '#ffffff';
      ctx.font = '900 28px system-ui, -apple-system, sans-serif';
      ctx.fillText(tmpl.badge, 86, 213);

      // Product Photo Box (standardized white studio card)
      const imgBoxY = 265;
      const imgBoxH = format === '1080x1920' ? 760 : format === '1080x1350' ? 540 : 420;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.roundRect(64, imgBoxY, w - 128, imgBoxH, 28);
      ctx.fill();

      if (prodImg && prodImg.width > 0) {
        const pad = 36;
        const maxW = w - 128 - pad * 2;
        const maxH = imgBoxH - pad * 2;
        const scale = Math.min(maxW / prodImg.width, maxH / prodImg.height);
        const drawW = prodImg.width * scale;
        const drawH = prodImg.height * scale;
        ctx.drawImage(prodImg, (w - drawW) / 2, imgBoxY + (imgBoxH - drawH) / 2, drawW, drawH);
      } else {
        ctx.fillStyle = '#71717a';
        ctx.font = '700 32px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('FOTO INDISPONÍVEL', w / 2, imgBoxY + imgBoxH / 2);
        ctx.textAlign = 'left';
      }

      // Product Name & Info
      const infoY = imgBoxY + imgBoxH + 62;
      ctx.fillStyle = '#ffffff';
      ctx.font = '900 42px system-ui, -apple-system, sans-serif';
      wrapCanvasText(ctx, product.name, 64, infoY, w - 128, 50, 2);

      ctx.fillStyle = '#d4d4d8';
      ctx.font = '600 26px system-ui, -apple-system, sans-serif';
      const metaLine = [product.brand, product.sku ? `SKU: ${product.sku}` : '', product.application_summary].filter(Boolean).join(' • ');
      wrapCanvasText(ctx, metaLine, 64, infoY + 106, w - 320, 34, 2);

      // Price Block
      const footerY = h - 220;
      if (showPrice && !product.price_on_request) {
        ctx.fillStyle = '#16a34a';
        ctx.beginPath();
        ctx.roundRect(64, footerY - 25, 480, 128, 22);
        ctx.fill();

        ctx.fillStyle = '#dcfce7';
        ctx.font = '700 22px system-ui, sans-serif';
        ctx.fillText('PREÇO À VISTA', 92, footerY + 14);

        ctx.fillStyle = '#ffffff';
        ctx.font = '900 62px system-ui, sans-serif';
        ctx.fillText(formatBRL(product.price), 92, footerY + 80);
      }

      // Optional Ozzy Badge
      if (showOzzy) {
        ctx.fillStyle = '#27272a';
        ctx.beginPath();
        ctx.roundRect(64, h - 76, 480, 48, 12);
        ctx.fill();
        ctx.fillStyle = '#f4f4f5';
        ctx.font = '700 22px system-ui, sans-serif';
        ctx.fillText(`🏍️ Ozzy recomenda • WhatsApp ${settings.phone_display || '(43) 3538-4537'}`, 82, h - 44);
      }

      // Optional QR Code
      if (showQr && qrImg && qrImg.width > 0) {
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.roundRect(w - 254, footerY - 30, 190, 190, 18);
        ctx.fill();
        ctx.drawImage(qrImg, w - 242, footerY - 18, 166, 166);
      }
    };

    const loadImg = (src: string) =>
      new Promise<HTMLImageElement | null>((resolve) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = src;
      });

    Promise.all([
      product.image_url ? loadImg(product.image_url) : Promise.resolve(null),
      showQr ? loadImg(getQrCodeImageUrl(productUrl, 200)) : Promise.resolve(null)
    ]).then(([pImg, qImg]) => draw(pImg, qImg));
  }, [isOpen, product, format, template, showPrice, showQr, showOzzy, settings, productUrl]);

  if (!isOpen || !product) return null;

  const handleDownload = (ext: 'png' | 'jpeg') => {
    if (!canvasRef.current) return;
    const mime = ext === 'png' ? 'image/png' : 'image/jpeg';
    const dataUrl = canvasRef.current.toDataURL(mime, 0.94);
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `kombat-anuncio-${product.slug}-${format}.${ext}`;
    a.click();
  };

  const handleCopyCaption = async () => {
    await navigator.clipboard.writeText(caption);
    setCopiedCaption(true);
    setTimeout(() => setCopiedCaption(false), 2000);
  };

  return (
    <div className="fixed inset-0 z-[85] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
      <div className="bg-zinc-900 border border-zinc-800 w-full max-w-4xl rounded-2xl shadow-2xl overflow-hidden text-white flex flex-col max-h-[94vh]">
        <div className="px-5 py-4 border-b border-zinc-800 flex items-center justify-between bg-zinc-950/70">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-red-600 flex items-center justify-center">
              <Sparkles size={18} />
            </div>
            <div>
              <h3 className="font-black text-sm">GERAR ANÚNCIO PROMOCIONAL</h3>
              <p className="text-[11px] text-zinc-400">Arte pronta para Instagram, Facebook, Status WhatsApp e TikTok</p>
            </div>
          </div>
          <button onClick={onClose} className="p-2 rounded-xl text-zinc-400 hover:text-white hover:bg-zinc-800">
            <X size={18} />
          </button>
        </div>

        <div className="p-5 overflow-y-auto grid grid-cols-1 lg:grid-cols-2 gap-5 flex-1">
          {/* Controls */}
          <div className="space-y-4 text-xs">
            <div>
              <label className="block font-bold text-zinc-400 uppercase mb-1.5">Formato da Arte</label>
              <div className="space-y-1.5">
                {(Object.keys(FORMATS) as AdFormat[]).map(f => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setFormat(f)}
                    className={`w-full px-3 py-2 rounded-xl border text-left font-bold ${
                      format === f ? 'bg-red-600 border-red-600 text-white' : 'bg-zinc-800 border-zinc-700 text-zinc-300'
                    }`}
                  >
                    {FORMATS[f].label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block font-bold text-zinc-400 uppercase mb-1.5">Modelo Comercial</label>
              <div className="grid grid-cols-2 gap-1.5">
                {(Object.keys(TEMPLATES) as AdTemplate[]).map(t => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setTemplate(t)}
                    className={`px-3 py-2 rounded-xl border font-bold ${
                      template === t ? 'bg-red-600 border-red-600 text-white' : 'bg-zinc-800 border-zinc-700 text-zinc-300'
                    }`}
                  >
                    {TEMPLATES[t].label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap gap-3 pt-1">
              <label className="flex items-center gap-2 cursor-pointer font-bold">
                <input type="checkbox" checked={showPrice} onChange={e => setShowPrice(e.target.checked)} className="accent-red-600" />
                Exibir preço
              </label>
              <label className="flex items-center gap-2 cursor-pointer font-bold">
                <input type="checkbox" checked={showQr} onChange={e => setShowQr(e.target.checked)} className="accent-red-600" />
                Exibir QR Code
              </label>
              <label className="flex items-center gap-2 cursor-pointer font-bold">
                <input type="checkbox" checked={showOzzy} onChange={e => setShowOzzy(e.target.checked)} className="accent-red-600" />
                Assinatura Ozzy
              </label>
            </div>

            <div className="flex flex-wrap gap-2 pt-2">
              <button type="button" onClick={() => handleDownload('png')} className="flex-1 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 font-black flex items-center justify-center gap-1.5">
                <Download size={15} /> Baixar PNG
              </button>
              <button type="button" onClick={() => handleDownload('jpeg')} className="flex-1 px-4 py-2.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 font-black flex items-center justify-center gap-1.5">
                <Download size={15} /> Baixar JPEG
              </button>
            </div>

            <div className="p-3 rounded-xl bg-zinc-950 border border-zinc-800 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase text-zinc-400">Legenda Comercial + Hashtags</span>
                <button type="button" onClick={handleCopyCaption} className="text-emerald-400 font-bold flex items-center gap-1">
                  {copiedCaption ? <Check size={13} /> : <Copy size={13} />} {copiedCaption ? 'Copiada!' : 'Copiar Legenda'}
                </button>
              </div>
              <pre className="whitespace-pre-wrap font-sans text-zinc-300 text-[11px] max-h-32 overflow-y-auto">{caption}</pre>
            </div>
          </div>

          {/* Live Canvas Preview */}
          <div className="flex items-center justify-center bg-zinc-950 rounded-2xl border border-zinc-800 p-4">
            <canvas ref={canvasRef} className="max-w-full max-h-[520px] rounded-xl shadow-2xl border border-zinc-700" />
          </div>
        </div>
      </div>
    </div>
  );
};
