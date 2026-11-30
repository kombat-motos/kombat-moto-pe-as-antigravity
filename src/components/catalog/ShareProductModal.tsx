// src/components/catalog/ShareProductModal.tsx
// Central de Compartilhamento (WhatsApp Cliente/Vendedor, Facebook, Instagram, TikTok, Telegram, Link, Descrição, QR Code, Arte)

import React, { useState } from 'react';
import {
  X, Share2, MessageCircle, Copy, Check, QrCode, Image as ImageIcon,
  Send, ExternalLink, Smartphone, Sparkles
} from 'lucide-react';
import {
  PublicProduct,
  CatalogSettings,
  getProductPublicUrl,
  getQrCodeImageUrl,
  buildProductWhatsAppMessage
} from './types';

interface ShareProductModalProps {
  isOpen: boolean;
  onClose: () => void;
  product: PublicProduct | null;
  settings: CatalogSettings;
  onOpenAdGenerator?: (product: PublicProduct) => void;
}

export const ShareProductModal: React.FC<ShareProductModalProps> = ({
  isOpen,
  onClose,
  product,
  settings,
  onOpenAdGenerator
}) => {
  const [mode, setMode] = useState<'cliente' | 'vendedor'>('vendedor');
  const [copied, setCopied] = useState<string | null>(null);
  const [showQr, setShowQr] = useState(false);

  if (!isOpen || !product) return null;

  const productUrl = getProductPublicUrl(product.slug);
  const message = buildProductWhatsAppMessage(product, settings, mode);
  const storeWaPhone = String(settings.whatsapp_number || '554335384537').replace(/\D/g, '');
  const fullStoreWa = storeWaPhone.startsWith('55') ? storeWaPhone : `55${storeWaPhone}`;

  const trackShare = () => {
    fetch('/api/public/catalog/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_type: 'SHARE', product_id: product.id, source: mode })
    }).catch(() => {});
  };

  const handleCopy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      trackShare();
      setTimeout(() => setCopied(null), 2000);
    } catch {
      alert('Copie manualmente: ' + text);
    }
  };

  const handleWhatsApp = () => {
    trackShare();
    const url = mode === 'cliente'
      ? `https://wa.me/${fullStoreWa}?text=${encodeURIComponent(message)}`
      : `https://wa.me/?text=${encodeURIComponent(message)}`;
    window.open(url, '_blank');
  };

  const handleNativeShare = async () => {
    trackShare();
    if (navigator.share) {
      try {
        await navigator.share({
          title: `${product.name} — ${settings.store_name}`,
          text: message,
          url: productUrl
        });
      } catch {}
    } else {
      handleCopy(message, 'desc');
    }
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm">
      <div className="bg-zinc-900 border border-zinc-800 w-full max-w-lg rounded-2xl shadow-2xl overflow-hidden text-white">
        <div className="px-5 py-4 border-b border-zinc-800 flex items-center justify-between bg-zinc-950/70">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-red-600 flex items-center justify-center">
              <Share2 size={18} />
            </div>
            <div>
              <h3 className="font-black text-sm">COMPARTILHAR PRODUTO</h3>
              <p className="text-[11px] text-zinc-400 truncate max-w-[280px]">{product.name}</p>
            </div>
          </div>
          <button onClick={onClose} className="p-2 rounded-xl text-zinc-400 hover:text-white hover:bg-zinc-800">
            <X size={18} />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[82vh] overflow-y-auto text-xs">
          {/* Mode Switch: Cliente vs Vendedor */}
          <div className="grid grid-cols-2 gap-2 bg-zinc-950 p-1 rounded-xl border border-zinc-800">
            <button
              type="button"
              onClick={() => setMode('vendedor')}
              className={`py-2 rounded-lg font-bold transition-colors ${mode === 'vendedor' ? 'bg-red-600 text-white' : 'text-zinc-400 hover:text-white'}`}
            >
              Modo Vendedor (Enviar p/ Cliente)
            </button>
            <button
              type="button"
              onClick={() => setMode('cliente')}
              className={`py-2 rounded-lg font-bold transition-colors ${mode === 'cliente' ? 'bg-emerald-600 text-white' : 'text-zinc-400 hover:text-white'}`}
            >
              Modo Cliente (Falar c/ Loja)
            </button>
          </div>

          {/* Primary Social & Direct Actions */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            <button
              type="button"
              onClick={handleWhatsApp}
              className="p-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 font-bold flex flex-col items-center gap-1.5"
            >
              <MessageCircle size={20} />
              <span>WhatsApp</span>
            </button>
            <button
              type="button"
              onClick={() => { trackShare(); window.open(`https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(productUrl)}`, '_blank'); }}
              className="p-3 rounded-xl bg-blue-600 hover:bg-blue-700 font-bold flex flex-col items-center gap-1.5"
            >
              <ExternalLink size={20} />
              <span>Facebook</span>
            </button>
            <button
              type="button"
              onClick={() => { trackShare(); window.open(`https://t.me/share/url?url=${encodeURIComponent(productUrl)}&text=${encodeURIComponent(message)}`, '_blank'); }}
              className="p-3 rounded-xl bg-sky-600 hover:bg-sky-700 font-bold flex flex-col items-center gap-1.5"
            >
              <Send size={20} />
              <span>Telegram</span>
            </button>
            <button
              type="button"
              onClick={() => {
                handleCopy(message, 'instagram');
                if (onOpenAdGenerator) onOpenAdGenerator(product);
              }}
              className="p-3 rounded-xl bg-gradient-to-tr from-amber-500 via-pink-600 to-purple-600 hover:opacity-90 font-bold flex flex-col items-center gap-1.5"
            >
              <ImageIcon size={20} />
              <span>Instagram (Arte+Legenda)</span>
            </button>
            <button
              type="button"
              onClick={() => {
                handleCopy(message, 'tiktok');
                if (onOpenAdGenerator) onOpenAdGenerator(product);
              }}
              className="p-3 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 font-bold flex flex-col items-center gap-1.5"
            >
              <Sparkles size={20} className="text-pink-400" />
              <span>TikTok / Status</span>
            </button>
            <button
              type="button"
              onClick={handleNativeShare}
              className="p-3 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 font-bold flex flex-col items-center gap-1.5"
            >
              <Smartphone size={20} />
              <span>Compartilhar Nativo</span>
            </button>
          </div>

          {/* Copy Link, Copy Description, QR Code, Ad Generator */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => handleCopy(productUrl, 'link')}
              className="px-3 py-2.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 font-bold flex items-center justify-center gap-1.5"
            >
              {copied === 'link' ? <Check size={15} className="text-emerald-400" /> : <Copy size={15} />}
              {copied === 'link' ? 'Link Copiado!' : 'Copiar Link'}
            </button>
            <button
              type="button"
              onClick={() => handleCopy(message, 'desc')}
              className="px-3 py-2.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 font-bold flex items-center justify-center gap-1.5"
            >
              {copied === 'desc' ? <Check size={15} className="text-emerald-400" /> : <Copy size={15} />}
              {copied === 'desc' ? 'Descrição Copiada!' : 'Copiar Descrição'}
            </button>
            <button
              type="button"
              onClick={() => setShowQr(!showQr)}
              className="px-3 py-2.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 font-bold flex items-center justify-center gap-1.5"
            >
              <QrCode size={15} /> {showQr ? 'Ocultar QR Code' : 'Gerar QR Code'}
            </button>
            {onOpenAdGenerator && (
              <button
                type="button"
                onClick={() => onOpenAdGenerator(product)}
                className="px-3 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 font-bold flex items-center justify-center gap-1.5"
              >
                <Sparkles size={15} /> Gerar Arte / Stories
              </button>
            )}
          </div>

          {showQr && (
            <div className="p-4 rounded-xl bg-white text-zinc-900 flex flex-col items-center gap-2">
              <img src={getQrCodeImageUrl(productUrl, 220)} alt="QR Code do Produto" className="w-44 h-44" />
              <div className="text-[11px] font-bold text-center break-all">{productUrl}</div>
            </div>
          )}

          {/* Message Preview */}
          <div className="p-3 rounded-xl bg-zinc-950 border border-zinc-800">
            <div className="text-[10px] uppercase font-bold text-zinc-400 mb-1.5">Prévia da Mensagem</div>
            <pre className="whitespace-pre-wrap font-sans text-zinc-200 text-xs leading-relaxed">{message}</pre>
          </div>
        </div>
      </div>
    </div>
  );
};
