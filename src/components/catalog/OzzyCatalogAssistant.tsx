// src/components/catalog/OzzyCatalogAssistant.tsx
// Mascote Ozzy Virtual integrado ao Catálogo Público Kombat Shop 3.0

import React, { useState } from 'react';
import { Bot, X, Send, ShoppingCart, MessageCircle, Sparkles } from 'lucide-react';
import { PublicProduct, CatalogSettings, SavedMoto, formatBRL } from './types';

interface OzzyCatalogAssistantProps {
  settings: CatalogSettings;
  savedMoto: SavedMoto | null;
  onSelectProduct: (product: PublicProduct) => void;
  onAddToCart: (product: PublicProduct) => void;
}

interface OzzyMessage {
  role: 'ozzy' | 'user';
  text: string;
  products?: PublicProduct[];
}

export const OzzyCatalogAssistant: React.FC<OzzyCatalogAssistantProps> = ({
  settings,
  savedMoto,
  onSelectProduct,
  onAddToCart
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [messages, setMessages] = useState<OzzyMessage[]>([
    {
      role: 'ozzy',
      text: `Fala, piloto! Sou o **Ozzy**, assistente virtual da **${settings.store_name || 'KOMBAT MOTO PEÇAS'}** 🏍️\nDigite o nome da peça, código ou modelo da sua moto que eu busco no nosso estoque real!`
    }
  ]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = input.trim();
    if (!q || loading) return;
    setInput('');
    setMessages(prev => [...prev, { role: 'user', text: q }]);
    setLoading(true);
    try {
      const res = await fetch('/api/public/catalog/ozzy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: q, moto: savedMoto || undefined })
      });
      const data = await res.json();
      setMessages(prev => [...prev, { role: 'ozzy', text: data.reply || 'Não consegui consultar agora.', products: data.products || [] }]);
    } catch {
      setMessages(prev => [...prev, { role: 'ozzy', text: 'Erro ao consultar o catálogo. Tente novamente ou fale conosco no WhatsApp!' }]);
    } finally {
      setLoading(false);
    }
  };

  const storeWa = String(settings.whatsapp_number || '554335384537').replace(/\D/g, '');
  const waFull = storeWa.startsWith('55') ? storeWa : `55${storeWa}`;

  return (
    <>
      {!isOpen && (
        <button
          type="button"
          onClick={() => setIsOpen(true)}
          className="fixed bottom-20 lg:bottom-6 right-5 z-50 flex items-center gap-2 px-4 py-3 rounded-full bg-red-600 hover:bg-red-700 text-white font-black text-xs shadow-2xl shadow-red-900/50 border border-red-400/30 transition-transform hover:scale-105"
        >
          <Bot size={18} />
          <span>Ozzy Virtual</span>
        </button>
      )}

      {isOpen && (
        <div className="fixed bottom-20 lg:bottom-6 right-4 z-50 w-[340px] sm:w-[380px] max-h-[75vh] bg-zinc-900 border border-zinc-700 rounded-2xl shadow-2xl flex flex-col overflow-hidden text-white">
          <div className="px-4 py-3 bg-gradient-to-r from-red-700 to-red-600 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-full bg-black/30 flex items-center justify-center">
                <Sparkles size={16} />
              </div>
              <div>
                <div className="font-black text-xs">OZZY VIRTUAL</div>
                <div className="text-[10px] text-red-100">Assistente Oficial • Kombat Moto Peças</div>
              </div>
            </div>
            <button onClick={() => setIsOpen(false)} className="p-1.5 rounded-lg hover:bg-black/20">
              <X size={16} />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
            {messages.map((m, idx) => (
              <div key={idx} className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}>
                <div className={`px-3 py-2 rounded-2xl max-w-[90%] whitespace-pre-wrap ${
                  m.role === 'user' ? 'bg-red-600 text-white' : 'bg-zinc-800 text-zinc-100 border border-zinc-700'
                }`}>
                  {m.text}
                </div>
                {m.products && m.products.length > 0 && (
                  <div className="mt-2 space-y-1.5 w-full">
                    {m.products.map(p => (
                      <div key={p.id} className="p-2 rounded-xl bg-zinc-950 border border-zinc-800 flex items-center justify-between gap-2">
                        <button type="button" onClick={() => onSelectProduct(p)} className="text-left flex-1 min-w-0">
                          <div className="font-bold text-white truncate">{p.name}</div>
                          <div className="text-[10px] text-emerald-400 font-bold">
                            {p.price_on_request ? 'Sob consulta' : formatBRL(p.price)}
                          </div>
                        </button>
                        {p.available && !p.has_variants && (
                          <button
                            type="button"
                            onClick={() => onAddToCart(p)}
                            className="p-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white shrink-0"
                            title="Adicionar ao carrinho"
                          >
                            <ShoppingCart size={13} />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
            {loading && <div className="text-zinc-400 text-[11px] italic">Ozzy está consultando o estoque...</div>}
          </div>

          <div className="p-2.5 border-t border-zinc-800 bg-zinc-950 space-y-2">
            <form onSubmit={handleSend} className="flex gap-1.5">
              <input
                type="text"
                value={input}
                onChange={e => setInput(e.target.value)}
                placeholder="Ex.: pastilha Bros, cabo Titan 150..."
                className="flex-1 px-3 py-2 rounded-xl bg-zinc-800 border border-zinc-700 text-xs text-white outline-none focus:border-red-500"
              />
              <button type="submit" disabled={loading} className="px-3 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white">
                <Send size={14} />
              </button>
            </form>
            <a
              href={`https://wa.me/${waFull}?text=${encodeURIComponent('Olá! Vim pelo Catálogo Kombat Shop e preciso de ajuda com uma peça.')}`}
              target="_blank"
              rel="noreferrer"
              className="w-full py-1.5 rounded-lg bg-emerald-600/20 border border-emerald-600/40 text-emerald-400 hover:bg-emerald-600/30 font-bold text-[11px] flex items-center justify-center gap-1.5"
            >
              <MessageCircle size={13} /> Falar com um Vendedor no WhatsApp
            </a>
          </div>
        </div>
      )}
    </>
  );
};
