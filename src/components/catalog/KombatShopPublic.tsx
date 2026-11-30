// src/components/catalog/KombatShopPublic.tsx
// KOMBAT SHOP – CATÁLOGO DIGITAL PROFISSIONAL 3.0 (Público, sem login, responsivo, Dark Mode padrão)

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Search, ShoppingCart, Share2, MessageCircle, Sun, Moon, Bike,
  X, Plus, Minus, Trash2, Check, Copy, ArrowLeft, QrCode, Sparkles,
  MapPin, Clock, Package, ShieldCheck, SlidersHorizontal, Home, Grid,
  ChevronLeft, ChevronRight, ZoomIn, AlertTriangle, Truck, Store, Tag
} from 'lucide-react';
import {
  PublicProduct,
  PublicVariant,
  CatalogSettings,
  CartItem,
  SavedMoto,
  formatBRL,
  getProductPublicUrl,
  getQrCodeImageUrl,
  buildProductWhatsAppMessage
} from './types';
import { ShareProductModal } from './ShareProductModal';
import { PromoAdGeneratorModal } from './PromoAdGeneratorModal';
import { OzzyCatalogAssistant } from './OzzyCatalogAssistant';
import { CardInstallmentSimulatorModal } from '../fees/CardInstallmentSimulatorModal';
import {
  CARD_BRANDS,
  CARD_CHANNELS,
  CardBrand,
  CardChannel,
  PublicFeeTableDTO,
  simulateLocallyFromTable
} from '../fees/types';

const DEFAULT_SETTINGS: CatalogSettings = {
  store_name: 'KOMBAT MOTO PEÇAS',
  store_tagline: 'Peças, Acessórios e Oficina Especializada',
  whatsapp_number: '554335384537',
  phone_display: '(43) 3538-4537',
  address: 'Andirá - PR',
  business_hours: 'Seg a Sex: 08h às 18h | Sáb: 08h às 12h',
  instagram_url: '',
  facebook_url: '',
  tiktok_url: '',
  banner_title: 'KOMBAT SHOP 3.0 — PEÇAS E ACESSÓRIOS',
  banner_subtitle: 'Encontre a peça certa para sua moto com agilidade e garantia Kombat Moto Peças.',
  banner_badge: 'CATÁLOGO OFICIAL',
  banner_cta: 'Explorar Ofertas',
  banner_active: true,
  pix_discount_percent: 0,
  max_installments: 6,
  card_interest_percent: 0,
  hide_30_days_price: true,
  disable_fiado_after_date: '2027-01-04',
  show_exact_stock: false,
  pickup_info: 'Retire grátis em nossa loja física em Andirá - PR.',
  delivery_info: 'Entregamos na região — consulte taxa por bairro no checkout.',
  delivery_areas: [],
  fiado_disabled: false
};

interface KombatShopPublicProps {
  initialSlug?: string | null;
  onBackToErp?: () => void;
}

export const KombatShopPublic: React.FC<KombatShopPublicProps> = ({ initialSlug = null, onBackToErp }) => {
  // Theme: Dark professional default, toggleable
  const [darkMode, setDarkMode] = useState<boolean>(() => localStorage.getItem('kombat_shop_theme') !== 'light');
  useEffect(() => {
    localStorage.setItem('kombat_shop_theme', darkMode ? 'dark' : 'light');
  }, [darkMode]);

  const [settings, setSettings] = useState<CatalogSettings>(DEFAULT_SETTINGS);
  const [categories, setCategories] = useState<Array<{ name: string; count: number }>>([]);
  const [brands, setBrands] = useState<string[]>([]);
  const [motosMeta, setMotosMeta] = useState<Array<{ brand: string; models: Array<{ model: string; years: number[] }> }>>([]);

  // Product listing & filters
  const [products, setProducts] = useState<PublicProduct[]>([]);
  const [totalProducts, setTotalProducts] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);

  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [suggestions, setSuggestions] = useState<any[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);

  const [selectedCategory, setSelectedCategory] = useState('Todas');
  const [selectedBrand, setSelectedBrand] = useState('Todas');
  const [availabilityFilter, setAvailabilityFilter] = useState('todos');
  const [promoOnly, setPromoOnly] = useState(false);
  const [featuredOnly, setFeaturedOnly] = useState(false);
  const [sortOrder, setSortOrder] = useState('relevancia');
  const [showFiltersBar, setShowFiltersBar] = useState(false);

  // Filtro MINHA MOTO (saved in browser)
  const [savedMoto, setSavedMoto] = useState<SavedMoto | null>(() => {
    try {
      const raw = localStorage.getItem('kombat_shop_minha_moto');
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });
  const [motoModalOpen, setMotoModalOpen] = useState(false);
  const [motoBrandDraft, setMotoBrandDraft] = useState(savedMoto?.brand || '');
  const [motoModelDraft, setMotoModelDraft] = useState(savedMoto?.model || '');
  const [motoYearDraft, setMotoYearDraft] = useState<string>(savedMoto?.year ? String(savedMoto.year) : '');

  // Product detail page state (/catalogo/produto/:slug)
  const [activeProduct, setActiveProduct] = useState<PublicProduct | null>(null);
  const [relatedProducts, setRelatedProducts] = useState<PublicProduct[]>([]);
  const [activeImageIdx, setActiveImageIdx] = useState(0);
  const [zoomImage, setZoomImage] = useState<string | null>(null);
  const [selectedVariant, setSelectedVariant] = useState<PublicVariant | null>(null);
  const [detailQty, setDetailQty] = useState(1);
  const [showProductQr, setShowProductQr] = useState(false);

  // Cart (persisted in localStorage)
  const [cart, setCart] = useState<CartItem[]>(() => {
    try {
      const raw = localStorage.getItem('kombat_shop_cart');
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });
  const [cartOpen, setCartOpen] = useState(false);
  const [checkoutStep, setCheckoutStep] = useState(false);
  const [checkoutLoading, setCheckoutLoading] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [checkoutForm, setCheckoutForm] = useState({
    customer_name: '',
    customer_phone: '',
    delivery_method: 'RETIRADA' as 'RETIRADA' | 'ENTREGA',
    payment_method: 'Pix' as 'Pix' | 'Dinheiro' | 'Cartão de Débito' | 'Cartão de Crédito',
    card_channel: 'POS' as CardChannel,
    card_brand: 'Visa' as CardBrand,
    change_for: '',
    installments: 1,
    observation: '',
    area_name: '',
    zip: '',
    city: 'Andirá',
    neighborhood: '',
    street: '',
    number: '',
    complement: '',
    reference: ''
  });

  // Modals: Share & Ad Generator & Card Installment Simulator
  const [shareProduct, setShareProduct] = useState<PublicProduct | null>(null);
  const [adProduct, setAdProduct] = useState<PublicProduct | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [feeTable, setFeeTable] = useState<PublicFeeTableDTO | null>(null);
  const [simModalState, setSimModalState] = useState<{ open: boolean; amount: number; productName?: string }>({
    open: false,
    amount: 0
  });

  useEffect(() => {
    fetch('/api/public/fees/table')
      .then(r => (r.ok ? r.json() : null))
      .then(data => { if (data) setFeeTable(data); })
      .catch(() => {});
  }, []);

  useEffect(() => {
    localStorage.setItem('kombat_shop_cart', JSON.stringify(cart));
  }, [cart]);

  // Debounced search
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchInput);
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  // Autocomplete suggestions
  useEffect(() => {
    if (searchInput.trim().length < 2) {
      setSuggestions([]);
      return;
    }
    const t = setTimeout(() => {
      fetch(`/api/public/catalog/suggestions?q=${encodeURIComponent(searchInput.trim())}`)
        .then(r => r.ok ? r.json() : [])
        .then(data => setSuggestions(Array.isArray(data) ? data : []))
        .catch(() => {});
    }, 220);
    return () => clearTimeout(t);
  }, [searchInput]);

  // Initial load: settings, filters, visit tracking, and optional product slug
  useEffect(() => {
    fetch('/api/public/catalog/settings').then(r => r.ok ? r.json() : null).then(d => { if (d) setSettings(d); }).catch(() => {});
    fetch('/api/public/catalog/filters').then(r => r.ok ? r.json() : null).then(d => {
      if (d) {
        setCategories(d.categories || []);
        setBrands(d.brands || []);
        setMotosMeta(d.motos || []);
      }
    }).catch(() => {});
    fetch('/api/public/catalog/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_type: 'VIEW_CATALOG', source: document.referrer || 'direto' })
    }).catch(() => {});

    if (initialSlug) {
      loadProductDetail(initialSlug);
    }
  }, [initialSlug]);

  // Fetch products whenever filters/page change
  const loadProducts = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (debouncedSearch.trim()) params.set('q', debouncedSearch.trim());
      if (selectedCategory !== 'Todas') params.set('category', selectedCategory);
      if (selectedBrand !== 'Todas') params.set('brand', selectedBrand);
      if (availabilityFilter !== 'todos') params.set('availability', availabilityFilter);
      if (promoOnly) params.set('promo', 'true');
      if (featuredOnly) params.set('featured', 'true');
      if (savedMoto?.brand) params.set('motoBrand', savedMoto.brand);
      if (savedMoto?.model) params.set('motoModel', savedMoto.model);
      if (savedMoto?.year) params.set('motoYear', String(savedMoto.year));
      params.set('sort', sortOrder);
      params.set('page', String(page));
      params.set('pageSize', '24');

      const res = await fetch(`/api/public/catalog/products?${params.toString()}`);
      if (res.ok) {
        const data = await res.json();
        setProducts(data.items || []);
        setTotalProducts(data.total || 0);
        setTotalPages(data.totalPages || 1);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  }, [debouncedSearch, selectedCategory, selectedBrand, availabilityFilter, promoOnly, featuredOnly, savedMoto, sortOrder, page]);

  useEffect(() => {
    loadProducts();
  }, [loadProducts]);

  const loadProductDetail = async (slugOrId: string) => {
    try {
      const res = await fetch(`/api/public/catalog/products/${encodeURIComponent(slugOrId)}`);
      if (!res.ok) return;
      const data = await res.json();
      setActiveProduct(data.product);
      setRelatedProducts(data.related || []);
      setActiveImageIdx(0);
      setDetailQty(1);
      setSelectedVariant(null);
      setShowProductQr(false);
      if (typeof window !== 'undefined' && window.location.pathname.startsWith('/catalogo')) {
        window.history.pushState({}, '', `/catalogo/produto/${data.product.slug}`);
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch {}
  };

  const closeProductDetail = () => {
    setActiveProduct(null);
    if (typeof window !== 'undefined' && window.location.pathname.startsWith('/catalogo')) {
      window.history.pushState({}, '', '/catalogo');
    }
  };

  // Cart operations
  const handleAddToCart = (product: PublicProduct, variant?: PublicVariant | null, qty = 1) => {
    if (!product.available) {
      alert('Este produto está indisponível no momento.');
      return;
    }
    if (product.has_variants && !variant) {
      loadProductDetail(product.slug);
      return;
    }
    if (variant && !variant.available && !product.accept_order) {
      alert('Esta variação está indisponível no momento.');
      return;
    }

    const key = `${product.id}_${variant ? variant.id : 0}`;
    const unitPrice = variant && variant.sale_price > 0 ? variant.sale_price : product.price;

    if (cart.length === 0) {
      fetch('/api/public/catalog/events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event_type: 'CART_START', product_id: product.id })
      }).catch(() => {});
    }

    setCart(prev => {
      const exists = prev.find(i => i.key === key);
      if (exists) {
        return prev.map(i => i.key === key ? { ...i, quantity: i.quantity + qty } : i);
      }
      return [...prev, {
        key,
        product_id: product.id,
        slug: product.slug,
        name: product.name,
        sku: variant?.sku || product.sku,
        brand: product.brand,
        image_url: variant?.image_url || product.image_url,
        variant_id: variant?.id,
        variant_name: variant?.name,
        unit_price: unitPrice,
        quantity: qty
      }];
    });
    setCartOpen(true);
  };

  const cartCount = useMemo(() => cart.reduce((acc, i) => acc + i.quantity, 0), [cart]);
  const cartSubtotal = useMemo(() => cart.reduce((acc, i) => acc + i.unit_price * i.quantity, 0), [cart]);
  const cartPixDiscount = checkoutForm.payment_method === 'Pix' && settings.pix_discount_percent > 0
    ? Number((cartSubtotal * (settings.pix_discount_percent / 100)).toFixed(2))
    : 0;

  const selectedArea = useMemo(
    () => (settings.delivery_areas || []).find(a => a.name === checkoutForm.area_name),
    [settings.delivery_areas, checkoutForm.area_name]
  );

  const deliveryFeeInfo = useMemo(() => {
    if (checkoutForm.delivery_method === 'RETIRADA') return { fee: 0, pending: false, label: 'Grátis (Retirada na loja)' };
    if (!selectedArea) return { fee: 0, pending: true, label: 'A combinar (selecione a região)' };
    if (selectedArea.manual_quote) return { fee: 0, pending: true, label: 'A consultar no WhatsApp' };
    if (selectedArea.free_above > 0 && cartSubtotal >= selectedArea.free_above) return { fee: 0, pending: false, label: 'Frete Grátis!' };
    return { fee: Number(selectedArea.fee || 0), pending: false, label: formatBRL(selectedArea.fee) };
  }, [checkoutForm.delivery_method, selectedArea, cartSubtotal]);

  const cartTotal = Math.max(0, Number((cartSubtotal - cartPixDiscount + deliveryFeeInfo.fee).toFixed(2)));

  const checkoutCardSim = useMemo(() => {
    if (checkoutForm.payment_method !== 'Cartão de Crédito' && checkoutForm.payment_method !== 'Cartão de Débito') {
      return null;
    }
    const modality = checkoutForm.payment_method === 'Cartão de Débito' ? 'DEBITO' : 'CREDITO';
    return simulateLocallyFromTable(
      feeTable,
      cartTotal,
      checkoutForm.card_channel,
      checkoutForm.card_brand,
      modality,
      modality === 'DEBITO' ? 1 : checkoutForm.installments,
      true
    );
  }, [feeTable, cartTotal, checkoutForm.payment_method, checkoutForm.card_channel, checkoutForm.card_brand, checkoutForm.installments]);

  const finalCheckoutTotal = checkoutCardSim && checkoutCardSim.available ? checkoutCardSim.gross_total : cartTotal;

  const handleFinishCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (checkoutLoading) return;
    if (checkoutCardSim && !checkoutCardSim.available) {
      setCheckoutError(checkoutCardSim.unavailable_reason || 'Modalidade de cartão indisponível.');
      return;
    }
    setCheckoutError(null);
    setCheckoutLoading(true);
    try {
      const res = await fetch('/api/public/catalog/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customer_name: checkoutForm.customer_name,
          customer_phone: checkoutForm.customer_phone,
          delivery_method: checkoutForm.delivery_method,
          payment_method: checkoutForm.payment_method,
          card_channel: checkoutForm.card_channel,
          card_brand: checkoutForm.card_brand,
          change_for: checkoutForm.payment_method === 'Dinheiro' && checkoutForm.change_for ? Number(checkoutForm.change_for) : null,
          installments: checkoutForm.payment_method === 'Cartão de Crédito' ? checkoutForm.installments : 1,
          observation: checkoutForm.observation,
          address: checkoutForm.delivery_method === 'ENTREGA' ? {
            area_name: checkoutForm.area_name,
            zip: checkoutForm.zip,
            city: checkoutForm.city,
            neighborhood: checkoutForm.neighborhood,
            street: checkoutForm.street,
            number: checkoutForm.number,
            complement: checkoutForm.complement,
            reference: checkoutForm.reference
          } : null,
          items: cart.map(i => ({
            product_id: i.product_id,
            variant_id: i.variant_id,
            quantity: i.quantity
          }))
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro ao finalizar pedido.');

      window.open(data.whatsapp_url, '_blank');
      setCart([]);
      setCheckoutStep(false);
      setCartOpen(false);
      alert(`Pedido ${data.order_number} registrado! A mensagem foi aberta no WhatsApp da ${settings.store_name} para confirmação.`);
    } catch (err: any) {
      setCheckoutError(err.message || 'Erro ao enviar pedido.');
    } finally {
      setCheckoutLoading(false);
    }
  };

  const handleSaveMoto = () => {
    if (!motoBrandDraft && !motoModelDraft) {
      setSavedMoto(null);
      localStorage.removeItem('kombat_shop_minha_moto');
    } else {
      const next: SavedMoto = {
        brand: motoBrandDraft,
        model: motoModelDraft,
        year: motoYearDraft ? Number(motoYearDraft) : undefined
      };
      setSavedMoto(next);
      localStorage.setItem('kombat_shop_minha_moto', JSON.stringify(next));
    }
    setPage(1);
    setMotoModalOpen(false);
  };

  const handleCopyProductLink = async (p: PublicProduct) => {
    const url = getProductPublicUrl(p.slug);
    await navigator.clipboard.writeText(url);
    setCopiedId(p.id);
    setTimeout(() => setCopiedId(null), 1800);
  };

  const handleWhatsAppProduct = (p: PublicProduct) => {
    fetch('/api/public/catalog/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_type: 'WHATSAPP_CLICK', product_id: p.id })
    }).catch(() => {});
    const msg = buildProductWhatsAppMessage(p, settings, 'cliente');
    const wa = String(settings.whatsapp_number || '554335384537').replace(/\D/g, '');
    const waFull = wa.startsWith('55') ? wa : `55${wa}`;
    window.open(`https://wa.me/${waFull}?text=${encodeURIComponent(msg)}`, '_blank');
  };

  const handleShareCatalog = async () => {
    const url = `${window.location.origin}/catalogo`;
    if (navigator.share) {
      try {
        await navigator.share({ title: settings.store_name, text: settings.banner_subtitle, url });
        return;
      } catch {}
    }
    await navigator.clipboard.writeText(url);
    alert('Link do catálogo copiado: ' + url);
  };

  const storeWaPhone = String(settings.whatsapp_number || '554335384537').replace(/\D/g, '');
  const fullStoreWa = storeWaPhone.startsWith('55') ? storeWaPhone : `55${storeWaPhone}`;

  const themeBg = darkMode ? 'bg-zinc-950 text-zinc-100' : 'bg-slate-50 text-slate-900';
  const cardBg = darkMode ? 'bg-zinc-900 border-zinc-800' : 'bg-white border-slate-200';
  const mutedText = darkMode ? 'text-zinc-400' : 'text-slate-500';

  const selectedBrandModels = useMemo(() => {
    const b = motosMeta.find(m => m.brand === motoBrandDraft);
    return b ? b.models : [];
  }, [motosMeta, motoBrandDraft]);

  const selectedModelYears = useMemo(() => {
    const m = selectedBrandModels.find(x => x.model === motoModelDraft);
    return m ? m.years : [];
  }, [selectedBrandModels, motoModelDraft]);

  return (
    <div className={`min-h-screen ${themeBg} pb-20 lg:pb-8 transition-colors`}>
      {/* FIXED HEADER */}
      <header className={`sticky top-0 z-40 border-b backdrop-blur-md ${darkMode ? 'bg-zinc-950/95 border-zinc-800' : 'bg-white/95 border-slate-200'}`}>
        <div className="max-w-7xl mx-auto px-4 py-3 flex items-center gap-3">
          {onBackToErp && (
            <button onClick={onBackToErp} className="p-2 rounded-xl bg-zinc-800 text-white hover:bg-zinc-700" title="Voltar ao ERP">
              <ArrowLeft size={18} />
            </button>
          )}

          {/* Brand Logo */}
          <button
            type="button"
            onClick={() => { closeProductDetail(); setSelectedCategory('Todas'); setPromoOnly(false); setFeaturedOnly(false); }}
            className="flex items-center gap-2.5 shrink-0 text-left"
          >
            <div className="w-10 h-10 rounded-xl bg-red-600 text-white flex items-center justify-center shadow-lg shadow-red-600/30">
              <Bike size={22} />
            </div>
            <div className="hidden sm:block">
              <div className="font-black text-sm tracking-tight leading-none">{settings.store_name}</div>
              <div className="text-[10px] text-red-500 font-bold tracking-wider uppercase mt-0.5">KOMBAT SHOP 3.0</div>
            </div>
          </button>

          {/* Smart Search Bar with Autocomplete */}
          <div className="relative flex-1 max-w-2xl">
            <Search size={17} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-400" />
            <input
              type="text"
              value={searchInput}
              onFocus={() => setShowSuggestions(true)}
              onBlur={() => setTimeout(() => setShowSuggestions(false), 180)}
              onChange={e => setSearchInput(e.target.value)}
              placeholder="Buscar peça, SKU, código, Titan 150, pastilha Bros..."
              className={`w-full pl-10 pr-9 py-2.5 rounded-xl border text-sm outline-none focus:ring-2 focus:ring-red-600 ${
                darkMode ? 'bg-zinc-900 border-zinc-700 text-white placeholder-zinc-500' : 'bg-slate-100 border-slate-300 text-slate-900'
              }`}
            />
            {searchInput && (
              <button onClick={() => setSearchInput('')} className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-white">
                <X size={15} />
              </button>
            )}

            {showSuggestions && suggestions.length > 0 && (
              <div className={`absolute left-0 right-0 top-full mt-1.5 rounded-xl border shadow-2xl overflow-hidden z-50 ${cardBg}`}>
                {suggestions.map(s => (
                  <button
                    key={s.id}
                    type="button"
                    onMouseDown={() => { setShowSuggestions(false); loadProductDetail(s.slug); }}
                    className={`w-full px-3.5 py-2.5 flex items-center gap-3 text-left text-xs border-b last:border-b-0 ${
                      darkMode ? 'border-zinc-800 hover:bg-zinc-800' : 'border-slate-100 hover:bg-slate-50'
                    }`}
                  >
                    <div className="w-9 h-9 rounded-lg bg-white p-1 flex items-center justify-center shrink-0">
                      {s.image_url ? <img src={s.image_url} alt="" className="max-w-full max-h-full object-contain" /> : <Package size={16} className="text-slate-400" />}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="font-bold truncate">{s.name}</div>
                      <div className="text-[10px] text-zinc-400">{s.brand} {s.sku ? `• SKU ${s.sku}` : ''}</div>
                    </div>
                    <div className="font-black text-emerald-500 shrink-0">{formatBRL(s.price)}</div>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Header Actions */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setMotoModalOpen(true)}
              className={`hidden md:flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-bold transition-colors ${
                savedMoto
                  ? 'bg-red-600/20 border-red-500 text-red-400'
                  : darkMode ? 'bg-zinc-900 border-zinc-700 text-zinc-200 hover:border-red-500' : 'bg-white border-slate-300 text-slate-700'
              }`}
            >
              <Bike size={15} />
              <span>{savedMoto ? `${savedMoto.model} ${savedMoto.year || ''}`.trim() : 'Minha Moto'}</span>
            </button>

            <button onClick={() => setDarkMode(!darkMode)} className={`p-2.5 rounded-xl border ${darkMode ? 'bg-zinc-900 border-zinc-800 text-amber-400' : 'bg-white border-slate-200 text-slate-700'}`} title="Alternar tema Claro/Escuro">
              {darkMode ? <Sun size={17} /> : <Moon size={17} />}
            </button>

            <button onClick={handleShareCatalog} className={`hidden sm:flex p-2.5 rounded-xl border ${darkMode ? 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:text-white' : 'bg-white border-slate-200 text-slate-700'}`} title="Compartilhar Catálogo">
              <Share2 size={17} />
            </button>

            <a
              href={`https://wa.me/${fullStoreWa}?text=${encodeURIComponent(`Olá! Vim pelo catálogo ${settings.store_name}.`)}`}
              target="_blank"
              rel="noreferrer"
              className="hidden sm:flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs"
            >
              <MessageCircle size={16} /> <span className="hidden lg:inline">WhatsApp</span>
            </a>

            <button
              type="button"
              onClick={() => { setCheckoutStep(false); setCartOpen(true); }}
              className="relative px-3.5 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white font-black text-xs flex items-center gap-1.5 shadow-lg shadow-red-600/25"
            >
              <ShoppingCart size={17} />
              <span className="hidden sm:inline">Carrinho</span>
              {cartCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-white text-red-600 text-[10px] font-black">{cartCount}</span>
              )}
            </button>
          </div>
        </div>
      </header>

      {/* MAIN CONTENT: PRODUCT DETAIL PAGE OR STOREFRONT */}
      <main className="max-w-7xl mx-auto px-4 py-6 space-y-6">
        {activeProduct ? (
          /* ================= INDIVIDUAL PRODUCT PAGE (/catalogo/produto/:slug) ================= */
          <div className="space-y-6">
            <button onClick={closeProductDetail} className="inline-flex items-center gap-1.5 text-xs font-bold text-red-500 hover:underline">
              <ArrowLeft size={15} /> Voltar para o Catálogo
            </button>

            <div className={`rounded-2xl border p-5 lg:p-8 grid grid-cols-1 lg:grid-cols-2 gap-8 ${cardBg}`}>
              {/* Gallery */}
              <div className="space-y-3">
                <div className="aspect-square rounded-2xl bg-white p-6 flex items-center justify-center relative overflow-hidden border border-slate-200">
                  {activeProduct.images.length > 0 ? (
                    <>
                      <img
                        src={activeProduct.images[activeImageIdx] || activeProduct.images[0]}
                        alt={activeProduct.name}
                        className="max-w-full max-h-full object-contain cursor-zoom-in"
                        onClick={() => setZoomImage(activeProduct.images[activeImageIdx] || activeProduct.images[0])}
                      />
                      <button
                        type="button"
                        onClick={() => setZoomImage(activeProduct.images[activeImageIdx] || activeProduct.images[0])}
                        className="absolute bottom-3 right-3 p-2 rounded-xl bg-black/70 text-white hover:bg-black"
                        title="Ampliar imagem"
                      >
                        <ZoomIn size={16} />
                      </button>
                    </>
                  ) : (
                    <div className="text-center text-slate-400">
                      <Package size={64} className="mx-auto mb-2 opacity-40" />
                      <div className="text-xs font-bold uppercase">Foto indisponível</div>
                    </div>
                  )}
                </div>

                {activeProduct.images.length > 1 && (
                  <div className="flex gap-2 overflow-x-auto">
                    {activeProduct.images.map((img, i) => (
                      <button
                        key={i}
                        type="button"
                        onClick={() => setActiveImageIdx(i)}
                        className={`w-16 h-16 rounded-xl bg-white p-1.5 border-2 shrink-0 ${activeImageIdx === i ? 'border-red-600' : 'border-slate-200'}`}
                      >
                        <img src={img} alt="" className="w-full h-full object-contain" />
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Product Details */}
              <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-2.5 py-1 rounded-lg bg-red-600/15 text-red-500 text-[11px] font-black uppercase">{activeProduct.category}</span>
                  {activeProduct.brand && <span className="px-2.5 py-1 rounded-lg bg-zinc-800 text-zinc-200 text-[11px] font-bold">{activeProduct.brand}</span>}
                  <span className={`px-2.5 py-1 rounded-lg text-[11px] font-black ${
                    activeProduct.availability_status === 'DISPONIVEL'
                      ? 'bg-emerald-500/15 text-emerald-500'
                      : activeProduct.availability_status === 'SOB_ENCOMENDA'
                        ? 'bg-amber-500/15 text-amber-500'
                        : 'bg-rose-500/15 text-rose-500'
                  }`}>
                    {activeProduct.availability_status === 'DISPONIVEL' ? 'Disponível em estoque' : activeProduct.availability_status === 'SOB_ENCOMENDA' ? 'Sob encomenda' : 'Indisponível'}
                  </span>
                </div>

                <h1 className="text-2xl font-black leading-tight">{activeProduct.name}</h1>

                <div className={`text-xs flex flex-wrap gap-3 ${mutedText}`}>
                  {activeProduct.sku && <span>SKU: <strong className="text-current">{activeProduct.sku}</strong></span>}
                  {activeProduct.barcode && <span>EAN: <strong className="text-current">{activeProduct.barcode}</strong></span>}
                  {activeProduct.alt_code && <span>Cód. Fabr.: <strong className="text-current">{activeProduct.alt_code}</strong></span>}
                </div>

                {/* Price Box */}
                <div className={`p-4 rounded-2xl border ${darkMode ? 'bg-zinc-950 border-zinc-800' : 'bg-slate-50 border-slate-200'}`}>
                  {activeProduct.price_on_request ? (
                    <div className="text-xl font-black text-amber-500">Preço sob consulta via WhatsApp</div>
                  ) : (
                    <>
                      {activeProduct.original_price && (
                        <div className="text-xs text-zinc-500 line-through">{formatBRL(activeProduct.original_price)}</div>
                      )}
                      <div className="text-3xl font-black text-emerald-500">
                        {formatBRL(selectedVariant && selectedVariant.sale_price > 0 ? selectedVariant.sale_price : activeProduct.price)}
                      </div>
                      <div className="text-xs font-bold text-emerald-400 mt-1">
                        ⚡ À vista no Pix ou dinheiro{activeProduct.pix_price ? `: ${formatBRL(activeProduct.pix_price)} (${activeProduct.pix_discount_percent}% OFF)` : ''}
                      </div>
                      <div className={`text-xs mt-1 flex flex-wrap items-center gap-2 ${mutedText}`}>
                        <span>💳 Até {feeTable?.max_installments || 12}x no cartão com acréscimo</span>
                        <button
                          type="button"
                          onClick={() => setSimModalState({
                            open: true,
                            amount: selectedVariant && selectedVariant.sale_price > 0 ? selectedVariant.sale_price : activeProduct.price,
                            productName: activeProduct.name
                          })}
                          className="text-red-400 hover:text-red-300 font-bold underline underline-offset-2"
                        >
                          Simular parcelamento
                        </button>
                      </div>
                    </>
                  )}
                </div>

                {/* Variants Selector (Mandatory before adding to cart) */}
                {activeProduct.has_variants && (
                  <div className="space-y-2">
                    <div className="text-xs font-black uppercase text-red-500">Selecione a Variação *</div>
                    <div className="flex flex-wrap gap-2">
                      {activeProduct.variants.map(v => (
                        <button
                          key={v.id}
                          type="button"
                          disabled={!v.available && !activeProduct.accept_order}
                          onClick={() => setSelectedVariant(v)}
                          className={`px-3 py-2 rounded-xl border text-xs font-bold transition-all ${
                            selectedVariant?.id === v.id
                              ? 'bg-red-600 border-red-600 text-white'
                              : !v.available && !activeProduct.accept_order
                                ? 'opacity-40 cursor-not-allowed border-zinc-700 line-through'
                                : darkMode ? 'bg-zinc-800 border-zinc-700 hover:border-red-500' : 'bg-white border-slate-300 hover:border-red-500'
                          }`}
                        >
                          {v.name} {v.sale_price > 0 && v.sale_price !== activeProduct.price ? `(${formatBRL(v.sale_price)})` : ''}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Quantity + Primary CTAs */}
                <div className="flex flex-wrap items-center gap-3 pt-2">
                  <div className={`flex items-center border rounded-xl overflow-hidden ${darkMode ? 'border-zinc-700 bg-zinc-950' : 'border-slate-300 bg-white'}`}>
                    <button type="button" onClick={() => setDetailQty(q => Math.max(1, q - 1))} className="px-3 py-2.5 hover:bg-zinc-800"><Minus size={15} /></button>
                    <span className="px-4 font-black text-sm">{detailQty}</span>
                    <button type="button" onClick={() => setDetailQty(q => q + 1)} className="px-3 py-2.5 hover:bg-zinc-800"><Plus size={15} /></button>
                  </div>

                  <button
                    type="button"
                    disabled={!activeProduct.available || (activeProduct.has_variants && !selectedVariant)}
                    onClick={() => handleAddToCart(activeProduct, selectedVariant, detailQty)}
                    className="flex-1 px-5 py-3 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-black text-sm flex items-center justify-center gap-2 shadow-lg shadow-red-600/25"
                  >
                    <ShoppingCart size={18} />
                    {activeProduct.has_variants && !selectedVariant ? 'Selecione uma variação' : 'ADICIONAR AO CARRINHO'}
                  </button>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  <button type="button" onClick={() => handleWhatsAppProduct(activeProduct)} className="px-3 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center justify-center gap-1.5">
                    <MessageCircle size={15} /> Comprar no WhatsApp
                  </button>
                  <button type="button" onClick={() => setShareProduct(activeProduct)} className={`px-3 py-2.5 rounded-xl border font-bold text-xs flex items-center justify-center gap-1.5 ${darkMode ? 'bg-zinc-800 border-zinc-700' : 'bg-slate-100 border-slate-300'}`}>
                    <Share2 size={15} /> Compartilhar
                  </button>
                  <button type="button" onClick={() => setShowProductQr(!showProductQr)} className={`px-3 py-2.5 rounded-xl border font-bold text-xs flex items-center justify-center gap-1.5 ${darkMode ? 'bg-zinc-800 border-zinc-700' : 'bg-slate-100 border-slate-300'}`}>
                    <QrCode size={15} /> QR Code
                  </button>
                </div>

                {showProductQr && (
                  <div className="p-4 rounded-xl bg-white text-zinc-900 inline-flex flex-col items-center gap-2">
                    <img src={getQrCodeImageUrl(getProductPublicUrl(activeProduct.slug), 180)} alt="QR Code" className="w-40 h-40" />
                    <span className="text-[10px] font-bold">Escaneie para abrir no celular</span>
                  </div>
                )}

                {/* Applications & Compatibility */}
                <div className={`p-4 rounded-xl border text-xs space-y-2 ${darkMode ? 'bg-zinc-950 border-zinc-800' : 'bg-slate-50 border-slate-200'}`}>
                  <div className="font-black uppercase text-red-500">Aplicação & Compatibilidade</div>
                  {activeProduct.applications.length > 0 ? (
                    <ul className="space-y-1">
                      {activeProduct.applications.map(a => (
                        <li key={a.id} className="flex items-center gap-1.5">
                          <Check size={13} className="text-emerald-500 shrink-0" />
                          <span><strong>{a.brand} {a.model}</strong> {a.engine_cc ? `(${a.engine_cc}cc)` : ''} {a.year_start ? `— ${a.year_start} a ${a.year_end || 'atual'}` : ''}</span>
                        </li>
                      ))}
                    </ul>
                  ) : activeProduct.application ? (
                    <p>{activeProduct.application}</p>
                  ) : (
                    <p className="text-amber-500 flex items-center gap-1.5">
                      <AlertTriangle size={14} /> Compatibilidade específica não cadastrada. Confirme com nosso vendedor no WhatsApp antes da compra.
                    </p>
                  )}
                </div>
              </div>
            </div>

            {/* Related Products */}
            {relatedProducts.length > 0 && (
              <div className="space-y-3">
                <h3 className="font-black text-base">Produtos Relacionados</h3>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                  {relatedProducts.map(rp => (
                    <button key={rp.id} type="button" onClick={() => loadProductDetail(rp.slug)} className={`p-3 rounded-2xl border text-left hover:border-red-500 transition-colors ${cardBg}`}>
                      <div className="aspect-square rounded-xl bg-white p-2 flex items-center justify-center mb-2">
                        {rp.image_url ? <img src={rp.image_url} alt={rp.name} loading="lazy" className="max-w-full max-h-full object-contain" /> : <Package size={28} className="text-slate-300" />}
                      </div>
                      <div className="text-xs font-bold line-clamp-2">{rp.name}</div>
                      <div className="text-sm font-black text-emerald-500 mt-1">{formatBRL(rp.price)}</div>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          /* ================= STOREFRONT HOME & PRODUCT GRID ================= */
          <>
            {/* Configurable Promotional Banner */}
            {settings.banner_active && (
              <section className="rounded-3xl bg-gradient-to-r from-red-700 via-red-600 to-zinc-900 p-6 sm:p-8 text-white shadow-2xl relative overflow-hidden">
                <div className="max-w-2xl space-y-3 relative z-10">
                  <span className="inline-block px-3 py-1 rounded-full bg-black/30 text-[11px] font-black tracking-wider uppercase">
                    {settings.banner_badge}
                  </span>
                  <h1 className="text-2xl sm:text-4xl font-black tracking-tight leading-tight">{settings.banner_title}</h1>
                  <p className="text-sm text-red-100">{settings.banner_subtitle}</p>
                  <div className="flex flex-wrap gap-2.5 pt-2">
                    <button
                      type="button"
                      onClick={() => setMotoModalOpen(true)}
                      className="px-5 py-2.5 rounded-xl bg-white text-red-700 hover:bg-red-50 font-black text-xs flex items-center gap-2 shadow-lg"
                    >
                      <Bike size={16} /> {savedMoto ? `Minha Moto: ${savedMoto.brand} ${savedMoto.model}` : 'Selecionar Minha Moto'}
                    </button>
                    <button
                      type="button"
                      onClick={() => { setPromoOnly(!promoOnly); setPage(1); }}
                      className="px-5 py-2.5 rounded-xl bg-black/30 hover:bg-black/45 border border-white/25 text-white font-black text-xs flex items-center gap-2"
                    >
                      <Tag size={15} /> {settings.banner_cta || 'Ver Ofertas'}
                    </button>
                  </div>
                </div>
              </section>
            )}

            {/* Saved Moto Active Banner */}
            {savedMoto && (
              <div className="p-3.5 rounded-2xl bg-red-600/15 border border-red-500/40 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 font-bold">
                  <Bike size={17} className="text-red-500" />
                  <span>
                    Exibindo peças com compatibilidade cadastrada para: <strong className="text-red-400">{savedMoto.brand} {savedMoto.model} {savedMoto.year || ''}</strong>
                  </span>
                </div>
                <div className="flex gap-2">
                  <button onClick={() => setMotoModalOpen(true)} className="text-red-400 font-bold hover:underline">Alterar Moto</button>
                  <button onClick={() => { setSavedMoto(null); localStorage.removeItem('kombat_shop_minha_moto'); setPage(1); }} className="text-zinc-400 hover:text-white">Limpar filtro</button>
                </div>
              </div>
            )}

            {/* 17 Categories Horizontal Bar */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h2 className="font-black text-sm uppercase tracking-wider">Categorias</h2>
                <button
                  type="button"
                  onClick={() => setShowFiltersBar(!showFiltersBar)}
                  className={`px-3 py-1.5 rounded-xl border text-xs font-bold flex items-center gap-1.5 ${cardBg}`}
                >
                  <SlidersHorizontal size={14} /> Filtros & Ordenação
                </button>
              </div>
              <div className="flex gap-2 overflow-x-auto pb-2 scrollbar-thin">
                <button
                  type="button"
                  onClick={() => { setSelectedCategory('Todas'); setPage(1); }}
                  className={`px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap border transition-colors ${
                    selectedCategory === 'Todas' ? 'bg-red-600 border-red-600 text-white' : cardBg
                  }`}
                >
                  Todas
                </button>
                {categories.map(c => (
                  <button
                    key={c.name}
                    type="button"
                    onClick={() => { setSelectedCategory(c.name); setPage(1); }}
                    className={`px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap border transition-colors ${
                      selectedCategory === c.name ? 'bg-red-600 border-red-600 text-white' : cardBg
                    }`}
                  >
                    {c.name} {c.count > 0 && <span className="opacity-65 ml-1">({c.count})</span>}
                  </button>
                ))}
              </div>
            </section>

            {/* Quick Tabs + Combined Filters */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                {[
                  { label: 'Todos', active: !promoOnly && !featuredOnly && sortOrder === 'relevancia', onClick: () => { setPromoOnly(false); setFeaturedOnly(false); setSortOrder('relevancia'); setPage(1); } },
                  { label: 'Destaques', active: featuredOnly, onClick: () => { setFeaturedOnly(!featuredOnly); setPromoOnly(false); setPage(1); } },
                  { label: 'Ofertas', active: promoOnly, onClick: () => { setPromoOnly(!promoOnly); setFeaturedOnly(false); setPage(1); } },
                  { label: 'Mais Vendidos', active: sortOrder === 'mais_vendidos', onClick: () => { setSortOrder('mais_vendidos'); setPage(1); } },
                  { label: 'Novidades', active: sortOrder === 'novidades', onClick: () => { setSortOrder('novidades'); setPage(1); } }
                ].map(t => (
                  <button
                    key={t.label}
                    type="button"
                    onClick={t.onClick}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold ${
                      t.active ? 'bg-red-600 text-white' : darkMode ? 'bg-zinc-900 text-zinc-300 border border-zinc-800' : 'bg-white text-slate-700 border border-slate-200'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2 text-xs">
                <span className={mutedText}>{totalProducts} produto(s)</span>
                <select
                  value={sortOrder}
                  onChange={e => { setSortOrder(e.target.value); setPage(1); }}
                  className={`px-3 py-1.5 rounded-xl border font-bold ${darkMode ? 'bg-zinc-900 border-zinc-700 text-white' : 'bg-white border-slate-300'}`}
                >
                  <option value="relevancia">Relevância</option>
                  <option value="menor_preco">Menor preço</option>
                  <option value="maior_preco">Maior preço</option>
                  <option value="az">Ordem alfabética (A–Z)</option>
                  <option value="mais_vendidos">Mais vendidos</option>
                  <option value="novidades">Novidades</option>
                </select>
              </div>
            </div>

            {showFiltersBar && (
              <div className={`p-4 rounded-2xl border grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs ${cardBg}`}>
                <div>
                  <label className="block font-bold mb-1">Marca da Peça</label>
                  <select value={selectedBrand} onChange={e => { setSelectedBrand(e.target.value); setPage(1); }} className={`w-full px-3 py-2 rounded-xl border ${darkMode ? 'bg-zinc-950 border-zinc-700' : 'bg-white border-slate-300'}`}>
                    <option value="Todas">Todas as marcas</option>
                    {brands.map(b => <option key={b} value={b}>{b}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block font-bold mb-1">Disponibilidade</label>
                  <select value={availabilityFilter} onChange={e => { setAvailabilityFilter(e.target.value); setPage(1); }} className={`w-full px-3 py-2 rounded-xl border ${darkMode ? 'bg-zinc-950 border-zinc-700' : 'bg-white border-slate-300'}`}>
                    <option value="todos">Todos</option>
                    <option value="disponivel">Somente Disponíveis</option>
                    <option value="encomenda">Sob Encomenda</option>
                  </select>
                </div>
                <div className="flex items-end">
                  <button
                    type="button"
                    onClick={() => { setSelectedCategory('Todas'); setSelectedBrand('Todas'); setAvailabilityFilter('todos'); setPromoOnly(false); setFeaturedOnly(false); setSearchInput(''); setPage(1); }}
                    className="w-full py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-white font-bold"
                  >
                    Limpar Todos os Filtros
                  </button>
                </div>
              </div>
            )}

            {/* Responsive Product Grid */}
            {loading ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                {Array.from({ length: 8 }).map((_, i) => (
                  <div key={i} className={`h-80 rounded-2xl border animate-pulse ${cardBg}`} />
                ))}
              </div>
            ) : products.length === 0 ? (
              <div className={`p-12 rounded-2xl border text-center space-y-2 ${cardBg}`}>
                <Package size={44} className="mx-auto text-zinc-500 opacity-50" />
                <div className="font-bold">Nenhum produto encontrado</div>
                <p className={`text-xs ${mutedText}`}>Tente ajustar os filtros ou pergunte ao Ozzy Virtual no canto inferior direito.</p>
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4">
                {products.map(p => (
                  <div key={p.id} className={`rounded-2xl border overflow-hidden flex flex-col group hover:border-red-500/70 transition-all shadow-sm ${cardBg}`}>
                    {/* Standardized Photo Box */}
                    <div
                      onClick={() => loadProductDetail(p.slug)}
                      className="aspect-square bg-white p-3 flex items-center justify-center relative cursor-pointer overflow-hidden"
                    >
                      {p.image_url ? (
                        <img src={p.image_url} alt={p.name} loading="lazy" decoding="async" className="max-w-full max-h-full object-contain group-hover:scale-105 transition-transform duration-300" />
                      ) : (
                        <div className="text-center text-slate-400">
                          <Package size={40} className="mx-auto opacity-35" />
                          <span className="text-[10px] font-bold uppercase block mt-1">Foto indisponível</span>
                        </div>
                      )}

                      <div className="absolute top-2 left-2 flex flex-col gap-1">
                        {p.is_promo && <span className="px-2 py-0.5 rounded-md bg-red-600 text-white text-[10px] font-black">OFERTA</span>}
                        {p.is_featured && <span className="px-2 py-0.5 rounded-md bg-amber-500 text-black text-[10px] font-black">DESTAQUE</span>}
                      </div>

                      <span className={`absolute bottom-2 left-2 px-2 py-0.5 rounded-md text-[10px] font-black ${
                        p.availability_status === 'DISPONIVEL'
                          ? 'bg-emerald-600 text-white'
                          : p.availability_status === 'SOB_ENCOMENDA'
                            ? 'bg-amber-500 text-black'
                            : 'bg-zinc-800 text-zinc-300'
                      }`}>
                        {p.availability_status === 'DISPONIVEL' ? 'Disponível' : p.availability_status === 'SOB_ENCOMENDA' ? 'Sob encomenda' : 'Indisponível'}
                      </span>
                    </div>

                    {/* Card Body */}
                    <div className="p-3.5 flex-1 flex flex-col justify-between gap-2.5">
                      <div className="space-y-1">
                        <div className="text-[10px] font-bold uppercase text-red-500 truncate">
                          {p.brand || p.category} {p.sku ? `• ${p.sku}` : ''}
                        </div>
                        <h3
                          onClick={() => loadProductDetail(p.slug)}
                          className="font-bold text-xs sm:text-sm line-clamp-2 cursor-pointer hover:text-red-500 transition-colors"
                        >
                          {p.name}
                        </h3>
                        {p.application_summary && (
                          <div className={`text-[11px] line-clamp-1 ${mutedText}`}>🔧 {p.application_summary}</div>
                        )}
                      </div>

                      <div className="space-y-2">
                        <div>
                          {p.price_on_request ? (
                            <div className="text-sm font-black text-amber-500">Sob consulta</div>
                          ) : (
                            <>
                              {p.original_price && <div className="text-[11px] text-zinc-500 line-through">{formatBRL(p.original_price)}</div>}
                              <div className="text-lg font-black text-emerald-500 leading-none">{formatBRL(p.price)}</div>
                              {p.pix_price && <div className="text-[10px] font-bold text-emerald-400 mt-0.5">{formatBRL(p.pix_price)} no Pix</div>}
                              {p.max_installments > 1 && <div className={`text-[10px] ${mutedText}`}>ou {p.max_installments}x de {formatBRL(p.installment_value)}</div>}
                            </>
                          )}
                        </div>

                        <div className="grid grid-cols-2 gap-1.5">
                          <button
                            type="button"
                            onClick={() => loadProductDetail(p.slug)}
                            className={`py-2 rounded-xl border text-[11px] font-bold ${darkMode ? 'bg-zinc-800 border-zinc-700 hover:bg-zinc-700' : 'bg-slate-100 border-slate-200 hover:bg-slate-200'}`}
                          >
                            Ver Detalhes
                          </button>
                          <button
                            type="button"
                            disabled={!p.available}
                            onClick={() => handleAddToCart(p)}
                            className="py-2 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-40 text-white text-[11px] font-black flex items-center justify-center gap-1"
                          >
                            <ShoppingCart size={12} /> {p.has_variants ? 'Opções' : 'Carrinho'}
                          </button>
                        </div>

                        <div className="grid grid-cols-3 gap-1">
                          <button type="button" onClick={() => handleWhatsAppProduct(p)} className="py-1.5 rounded-lg bg-emerald-600/15 hover:bg-emerald-600/25 text-emerald-500 text-[10px] font-bold flex items-center justify-center gap-1" title="WhatsApp">
                            <MessageCircle size={12} /> Zap
                          </button>
                          <button type="button" onClick={() => setShareProduct(p)} className={`py-1.5 rounded-lg text-[10px] font-bold flex items-center justify-center gap-1 ${darkMode ? 'bg-zinc-800 text-zinc-300 hover:text-white' : 'bg-slate-100 text-slate-700'}`} title="Compartilhar">
                            <Share2 size={12} /> Enviar
                          </button>
                          <button type="button" onClick={() => handleCopyProductLink(p)} className={`py-1.5 rounded-lg text-[10px] font-bold flex items-center justify-center gap-1 ${darkMode ? 'bg-zinc-800 text-zinc-300 hover:text-white' : 'bg-slate-100 text-slate-700'}`} title="Copiar Link">
                            {copiedId === p.id ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />} Link
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Pagination */}
            {totalPages > 1 && (
              <div className="flex items-center justify-center gap-2 pt-2">
                <button disabled={page <= 1} onClick={() => { setPage(p => Math.max(1, p - 1)); window.scrollTo({ top: 0, behavior: 'smooth' }); }} className={`px-3.5 py-2 rounded-xl border text-xs font-bold disabled:opacity-40 flex items-center gap-1 ${cardBg}`}>
                  <ChevronLeft size={15} /> Anterior
                </button>
                <span className="text-xs font-bold px-3">Página {page} de {totalPages}</span>
                <button disabled={page >= totalPages} onClick={() => { setPage(p => Math.min(totalPages, p + 1)); window.scrollTo({ top: 0, behavior: 'smooth' }); }} className={`px-3.5 py-2 rounded-xl border text-xs font-bold disabled:opacity-40 flex items-center gap-1 ${cardBg}`}>
                  Próxima <ChevronRight size={15} />
                </button>
              </div>
            )}

            {/* Pickup & Delivery Info + Footer */}
            <section className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4">
              <div className={`p-5 rounded-2xl border flex items-start gap-3 ${cardBg}`}>
                <Store size={24} className="text-red-500 shrink-0" />
                <div>
                  <h4 className="font-black text-sm">Retirada na Loja</h4>
                  <p className={`text-xs mt-1 ${mutedText}`}>{settings.pickup_info}</p>
                </div>
              </div>
              <div className={`p-5 rounded-2xl border flex items-start gap-3 ${cardBg}`}>
                <Truck size={24} className="text-emerald-500 shrink-0" />
                <div>
                  <h4 className="font-black text-sm">Entrega Rápida</h4>
                  <p className={`text-xs mt-1 ${mutedText}`}>{settings.delivery_info}</p>
                </div>
              </div>
            </section>

            <footer className={`rounded-2xl border p-6 text-xs space-y-3 ${cardBg}`}>
              <div className="flex flex-col sm:flex-row justify-between gap-4">
                <div>
                  <div className="font-black text-base text-red-500">{settings.store_name}</div>
                  <p className={mutedText}>{settings.store_tagline}</p>
                  <div className={`mt-2 flex items-center gap-1.5 ${mutedText}`}><MapPin size={13} /> {settings.address}</div>
                  <div className={`mt-1 flex items-center gap-1.5 ${mutedText}`}><Clock size={13} /> {settings.business_hours}</div>
                </div>
                <div className="space-y-2">
                  <div className="font-bold">Atendimento & Redes Sociais</div>
                  <div className="flex flex-wrap gap-2">
                    <a href={`https://wa.me/${fullStoreWa}`} target="_blank" rel="noreferrer" className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-bold">WhatsApp {settings.phone_display}</a>
                    {settings.instagram_url && <a href={settings.instagram_url} target="_blank" rel="noreferrer" className="px-3 py-1.5 rounded-lg bg-pink-600 text-white font-bold">Instagram</a>}
                    {settings.facebook_url && <a href={settings.facebook_url} target="_blank" rel="noreferrer" className="px-3 py-1.5 rounded-lg bg-blue-600 text-white font-bold">Facebook</a>}
                    {settings.tiktok_url && <a href={settings.tiktok_url} target="_blank" rel="noreferrer" className="px-3 py-1.5 rounded-lg bg-zinc-800 text-white font-bold">TikTok</a>}
                  </div>
                </div>
              </div>
              <div className={`pt-3 border-t text-[11px] flex items-center justify-between ${darkMode ? 'border-zinc-800' : 'border-slate-200'} ${mutedText}`}>
                <span>© {new Date().getFullYear()} {settings.store_name} — Catálogo Digital Oficial</span>
                <span className="flex items-center gap-1"><ShieldCheck size={13} className="text-emerald-500" /> Compra segura via WhatsApp Business</span>
              </div>
            </footer>
          </>
        )}
      </main>

      {/* MOBILE BOTTOM NAVIGATION */}
      <nav className={`lg:hidden fixed bottom-0 left-0 right-0 z-40 border-t grid grid-cols-5 py-2 text-[10px] font-bold ${darkMode ? 'bg-zinc-950/95 border-zinc-800 text-zinc-300' : 'bg-white/95 border-slate-200 text-slate-700'}`}>
        <button onClick={() => { closeProductDetail(); window.scrollTo({ top: 0, behavior: 'smooth' }); }} className="flex flex-col items-center gap-0.5"><Home size={18} /> Início</button>
        <button onClick={() => { closeProductDetail(); setShowFiltersBar(true); }} className="flex flex-col items-center gap-0.5"><Grid size={18} /> Categorias</button>
        <button onClick={() => setMotoModalOpen(true)} className="flex flex-col items-center gap-0.5 text-red-500"><Bike size={18} /> Minha Moto</button>
        <button onClick={() => { setCheckoutStep(false); setCartOpen(true); }} className="flex flex-col items-center gap-0.5 relative">
          <ShoppingCart size={18} />
          Carrinho
          {cartCount > 0 && <span className="absolute -top-1 right-4 px-1.5 rounded-full bg-red-600 text-white text-[9px]">{cartCount}</span>}
        </button>
        <a href={`https://wa.me/${fullStoreWa}`} target="_blank" rel="noreferrer" className="flex flex-col items-center gap-0.5 text-emerald-500"><MessageCircle size={18} /> WhatsApp</a>
      </nav>

      {/* FILTRO MINHA MOTO MODAL */}
      {motoModalOpen && (
        <div className="fixed inset-0 z-[75] flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm">
          <div className="bg-zinc-900 border border-zinc-800 w-full max-w-md rounded-2xl p-6 text-white space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-black text-base flex items-center gap-2"><Bike size={20} className="text-red-500" /> FILTRO MINHA MOTO</h3>
              <button onClick={() => setMotoModalOpen(false)} className="p-1.5 rounded-lg hover:bg-zinc-800"><X size={18} /></button>
            </div>
            <p className="text-xs text-zinc-400">Selecione sua motocicleta para ver peças com compatibilidade cadastrada. Sua moto fica salva no navegador.</p>
            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-bold mb-1">1. Fabricante</label>
                <input list="moto-brands-list" value={motoBrandDraft} onChange={e => { setMotoBrandDraft(e.target.value); setMotoModelDraft(''); setMotoYearDraft(''); }} placeholder="Ex.: Honda, Yamaha, Suzuki..." className="w-full px-3 py-2.5 rounded-xl bg-zinc-950 border border-zinc-700" />
                <datalist id="moto-brands-list">{motosMeta.map(m => <option key={m.brand} value={m.brand} />)}</datalist>
              </div>
              <div>
                <label className="block font-bold mb-1">2. Modelo</label>
                <input list="moto-models-list" value={motoModelDraft} onChange={e => { setMotoModelDraft(e.target.value); setMotoYearDraft(''); }} placeholder="Ex.: CG Titan 150, Bros 160, Biz 125..." className="w-full px-3 py-2.5 rounded-xl bg-zinc-950 border border-zinc-700" />
                <datalist id="moto-models-list">{selectedBrandModels.map(m => <option key={m.model} value={m.model} />)}</datalist>
              </div>
              <div>
                <label className="block font-bold mb-1">3. Ano (opcional)</label>
                <input list="moto-years-list" type="number" value={motoYearDraft} onChange={e => setMotoYearDraft(e.target.value)} placeholder="Ex.: 2008, 2022..." className="w-full px-3 py-2.5 rounded-xl bg-zinc-950 border border-zinc-700" />
                <datalist id="moto-years-list">{selectedModelYears.map(y => <option key={y} value={y} />)}</datalist>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => { setMotoBrandDraft(''); setMotoModelDraft(''); setMotoYearDraft(''); setSavedMoto(null); localStorage.removeItem('kombat_shop_minha_moto'); setMotoModalOpen(false); }} className="px-4 py-2 rounded-xl border border-zinc-700 text-xs font-bold">Limpar</button>
              <button onClick={handleSaveMoto} className="px-5 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-xs font-black">Aplicar & Salvar Moto</button>
            </div>
          </div>
        </div>
      )}

      {/* CART & SIMPLIFIED CHECKOUT DRAWER */}
      {cartOpen && (
        <div className="fixed inset-0 z-[75] flex justify-end bg-black/75 backdrop-blur-sm">
          <div className="bg-zinc-900 border-l border-zinc-800 w-full max-w-md h-full flex flex-col text-white">
            <div className="px-5 py-4 border-b border-zinc-800 flex items-center justify-between bg-zinc-950">
              <h3 className="font-black text-sm flex items-center gap-2">
                <ShoppingCart size={18} className="text-red-500" />
                {checkoutStep ? 'FINALIZAR PEDIDO' : `MEU CARRINHO (${cartCount})`}
              </h3>
              <button onClick={() => setCartOpen(false)} className="p-1.5 rounded-lg hover:bg-zinc-800"><X size={18} /></button>
            </div>

            {!checkoutStep ? (
              <>
                <div className="flex-1 overflow-y-auto p-4 space-y-3">
                  {cart.length === 0 ? (
                    <div className="text-center py-16 text-zinc-500 text-xs">Seu carrinho está vazio.</div>
                  ) : (
                    cart.map(item => (
                      <div key={item.key} className="p-3 rounded-xl bg-zinc-950 border border-zinc-800 flex gap-3 items-center">
                        <div className="w-14 h-14 rounded-lg bg-white p-1 flex items-center justify-center shrink-0">
                          {item.image_url ? <img src={item.image_url} alt="" className="max-w-full max-h-full object-contain" /> : <Package size={20} className="text-slate-400" />}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="font-bold text-xs truncate">{item.name}</div>
                          {item.variant_name && <div className="text-[10px] text-red-400 font-bold">{item.variant_name}</div>}
                          <div className="text-xs font-black text-emerald-400 mt-0.5">{formatBRL(item.unit_price * item.quantity)}</div>
                          <div className="flex items-center gap-2 mt-1.5">
                            <button onClick={() => setCart(prev => prev.map(i => i.key === item.key ? { ...i, quantity: Math.max(1, i.quantity - 1) } : i))} className="p-1 rounded bg-zinc-800"><Minus size={12} /></button>
                            <span className="text-xs font-bold">{item.quantity}</span>
                            <button onClick={() => setCart(prev => prev.map(i => i.key === item.key ? { ...i, quantity: i.quantity + 1 } : i))} className="p-1 rounded bg-zinc-800"><Plus size={12} /></button>
                            <button onClick={() => setCart(prev => prev.filter(i => i.key !== item.key))} className="ml-auto text-rose-500"><Trash2 size={14} /></button>
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </div>

                {cart.length > 0 && (
                  <div className="p-4 border-t border-zinc-800 bg-zinc-950 space-y-3 text-xs">
                    <div className="flex justify-between font-black text-base">
                      <span>Subtotal</span>
                      <span className="text-emerald-400">{formatBRL(cartSubtotal)}</span>
                    </div>
                    <button onClick={() => setCheckoutStep(true)} className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 font-black text-sm flex items-center justify-center gap-2">
                      <MessageCircle size={17} /> Finalizar pelo WhatsApp
                    </button>
                    <div className="flex justify-between">
                      <button onClick={() => setCartOpen(false)} className="text-zinc-400 hover:text-white font-bold">Continuar comprando</button>
                      <button onClick={() => setCart([])} className="text-rose-400 hover:text-rose-300 font-bold">Esvaziar carrinho</button>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <form onSubmit={handleFinishCheckout} className="flex-1 overflow-y-auto p-4 space-y-3.5 text-xs">
                <button type="button" onClick={() => setCheckoutStep(false)} className="text-red-400 font-bold flex items-center gap-1"><ArrowLeft size={14} /> Voltar ao carrinho</button>

                <div>
                  <label className="block font-bold mb-1">Seu Nome *</label>
                  <input required value={checkoutForm.customer_name} onChange={e => setCheckoutForm({ ...checkoutForm, customer_name: e.target.value })} placeholder="Nome completo" className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-700" />
                </div>
                <div>
                  <label className="block font-bold mb-1">Telefone / WhatsApp *</label>
                  <input required value={checkoutForm.customer_phone} onChange={e => setCheckoutForm({ ...checkoutForm, customer_phone: e.target.value })} placeholder="(43) 99999-9999" className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-700" />
                </div>

                <div>
                  <label className="block font-bold mb-1">Forma de Recebimento</label>
                  <div className="grid grid-cols-2 gap-2">
                    <button type="button" onClick={() => setCheckoutForm({ ...checkoutForm, delivery_method: 'RETIRADA' })} className={`py-2 rounded-xl border font-bold ${checkoutForm.delivery_method === 'RETIRADA' ? 'bg-red-600 border-red-600' : 'bg-zinc-950 border-zinc-700'}`}>Retirada na Loja</button>
                    <button type="button" onClick={() => setCheckoutForm({ ...checkoutForm, delivery_method: 'ENTREGA' })} className={`py-2 rounded-xl border font-bold ${checkoutForm.delivery_method === 'ENTREGA' ? 'bg-red-600 border-red-600' : 'bg-zinc-950 border-zinc-700'}`}>Entrega</button>
                  </div>
                </div>

                {checkoutForm.delivery_method === 'ENTREGA' && (
                  <div className="p-3 rounded-xl bg-zinc-950 border border-zinc-800 space-y-2">
                    <select value={checkoutForm.area_name} onChange={e => setCheckoutForm({ ...checkoutForm, area_name: e.target.value })} className="w-full px-3 py-2 rounded-lg bg-zinc-900 border border-zinc-700" required>
                      <option value="">Selecione a região de entrega *</option>
                      {(settings.delivery_areas || []).map(a => (
                        <option key={a.name} value={a.name}>
                          {a.name} — {a.manual_quote ? 'Frete a consultar' : formatBRL(a.fee)}
                        </option>
                      ))}
                    </select>
                    <div className="grid grid-cols-2 gap-2">
                      <input required placeholder="CEP *" value={checkoutForm.zip} onChange={e => setCheckoutForm({ ...checkoutForm, zip: e.target.value })} className="px-2.5 py-2 rounded-lg bg-zinc-900 border border-zinc-700" />
                      <input required placeholder="Cidade *" value={checkoutForm.city} onChange={e => setCheckoutForm({ ...checkoutForm, city: e.target.value })} className="px-2.5 py-2 rounded-lg bg-zinc-900 border border-zinc-700" />
                    </div>
                    <input required placeholder="Bairro *" value={checkoutForm.neighborhood} onChange={e => setCheckoutForm({ ...checkoutForm, neighborhood: e.target.value })} className="w-full px-2.5 py-2 rounded-lg bg-zinc-900 border border-zinc-700" />
                    <div className="grid grid-cols-3 gap-2">
                      <input required placeholder="Rua *" value={checkoutForm.street} onChange={e => setCheckoutForm({ ...checkoutForm, street: e.target.value })} className="col-span-2 px-2.5 py-2 rounded-lg bg-zinc-900 border border-zinc-700" />
                      <input required placeholder="Nº *" value={checkoutForm.number} onChange={e => setCheckoutForm({ ...checkoutForm, number: e.target.value })} className="px-2.5 py-2 rounded-lg bg-zinc-900 border border-zinc-700" />
                    </div>
                    <input placeholder="Complemento" value={checkoutForm.complement} onChange={e => setCheckoutForm({ ...checkoutForm, complement: e.target.value })} className="w-full px-2.5 py-2 rounded-lg bg-zinc-900 border border-zinc-700" />
                    <input placeholder="Ponto de referência" value={checkoutForm.reference} onChange={e => setCheckoutForm({ ...checkoutForm, reference: e.target.value })} className="w-full px-2.5 py-2 rounded-lg bg-zinc-900 border border-zinc-700" />
                  </div>
                )}

                <div>
                  <label className="block font-bold mb-1">Forma de Pagamento</label>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(['Pix', 'Dinheiro', 'Cartão de Débito', 'Cartão de Crédito'] as const).map(pm => (
                      <button key={pm} type="button" onClick={() => setCheckoutForm({ ...checkoutForm, payment_method: pm })} className={`py-2 rounded-xl border font-bold ${checkoutForm.payment_method === pm ? 'bg-emerald-600 border-emerald-600' : 'bg-zinc-950 border-zinc-700'}`}>
                        {pm}
                      </button>
                    ))}
                  </div>
                </div>

                {checkoutForm.payment_method === 'Dinheiro' && (
                  <input type="number" step="0.01" placeholder="Precisa de troco para quanto? (opcional)" value={checkoutForm.change_for} onChange={e => setCheckoutForm({ ...checkoutForm, change_for: e.target.value })} className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-700" />
                )}

                {(checkoutForm.payment_method === 'Cartão de Crédito' || checkoutForm.payment_method === 'Cartão de Débito') && (
                  <div className="p-3 rounded-xl bg-zinc-950 border border-zinc-800 space-y-2.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-zinc-300">Pagamento no Cartão (InfinitePay)</span>
                      <button
                        type="button"
                        onClick={() => setSimModalState({ open: true, amount: cartTotal, productName: 'Carrinho de Compras' })}
                        className="text-red-400 hover:text-red-300 font-bold underline"
                      >
                        Ver tabela
                      </button>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {CARD_CHANNELS.map(ch => (
                        <button
                          key={ch.id}
                          type="button"
                          onClick={() => setCheckoutForm({ ...checkoutForm, card_channel: ch.id })}
                          className={`py-1.5 px-2 rounded-lg border font-bold text-[11px] ${checkoutForm.card_channel === ch.id ? 'bg-red-600 border-red-500 text-white' : 'bg-zinc-900 border-zinc-700 text-zinc-300'}`}
                        >
                          {ch.short}
                        </button>
                      ))}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {CARD_BRANDS.map(b => (
                        <button
                          key={b.id}
                          type="button"
                          onClick={() => setCheckoutForm({ ...checkoutForm, card_brand: b.id })}
                          className={`py-1 px-2.5 rounded-lg border font-bold text-[11px] ${checkoutForm.card_brand === b.id ? 'bg-white text-zinc-950 border-white' : 'bg-zinc-900 border-zinc-700 text-zinc-300'}`}
                        >
                          {b.label}
                        </button>
                      ))}
                    </div>
                    {checkoutForm.payment_method === 'Cartão de Crédito' && (
                      <select
                        value={checkoutForm.installments}
                        onChange={e => setCheckoutForm({ ...checkoutForm, installments: Number(e.target.value) })}
                        className="w-full px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-700 text-white"
                      >
                        {Array.from({ length: feeTable?.max_installments || 12 }, (_, i) => i + 1).map(n => {
                          const sim = simulateLocallyFromTable(feeTable, cartTotal, checkoutForm.card_channel, checkoutForm.card_brand, 'CREDITO', n, true);
                          return (
                            <option key={n} value={n} disabled={!sim.available}>
                              {sim.available ? `${n}x — ${sim.installment_summary} (Total ${formatBRL(sim.gross_total)})` : `${n}x — Indisponível`}
                            </option>
                          );
                        })}
                      </select>
                    )}
                    {checkoutCardSim && !checkoutCardSim.available && (
                      <div className="text-amber-400 font-semibold">{checkoutCardSim.unavailable_reason}</div>
                    )}
                  </div>
                )}

                <textarea rows={2} placeholder="Observações (opcional)" value={checkoutForm.observation} onChange={e => setCheckoutForm({ ...checkoutForm, observation: e.target.value })} className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-700" />

                <div className="p-3 rounded-xl bg-zinc-950 border border-zinc-800 space-y-1">
                  <div className="flex justify-between"><span>Subtotal:</span><span>{formatBRL(cartSubtotal)}</span></div>
                  {cartPixDiscount > 0 && <div className="flex justify-between text-emerald-400"><span>Desconto Pix:</span><span>- {formatBRL(cartPixDiscount)}</span></div>}
                  <div className="flex justify-between"><span>Entrega:</span><span>{deliveryFeeInfo.label}</span></div>
                  {checkoutCardSim && checkoutCardSim.available && checkoutCardSim.surcharge_amount > 0 && (
                    <div className="flex justify-between text-amber-400">
                      <span>Acréscimo cartão ({checkoutCardSim.brand}):</span>
                      <span>+ {formatBRL(checkoutCardSim.surcharge_amount)}</span>
                    </div>
                  )}
                  <div className="flex justify-between font-black text-base pt-1 border-t border-zinc-800">
                    <span>Total:</span>
                    <span className="text-emerald-400">{formatBRL(finalCheckoutTotal)}</span>
                  </div>
                  {checkoutCardSim && checkoutCardSim.available && checkoutCardSim.modality === 'CREDITO' && (
                    <div className="text-[11px] text-zinc-400 text-right">{checkoutCardSim.installment_summary}</div>
                  )}
                </div>

                {checkoutError && <div className="p-2.5 rounded-xl bg-rose-950 border border-rose-700 text-rose-200 font-bold">{checkoutError}</div>}

                <button type="submit" disabled={checkoutLoading} className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 font-black text-sm flex items-center justify-center gap-2">
                  <MessageCircle size={17} /> {checkoutLoading ? 'Enviando...' : 'Enviar Pedido no WhatsApp'}
                </button>
              </form>
            )}
          </div>
        </div>
      )}

      {/* IMAGE ZOOM MODAL */}
      {zoomImage && (
        <div onClick={() => setZoomImage(null)} className="fixed inset-0 z-[90] bg-black/90 flex items-center justify-center p-4 cursor-zoom-out">
          <img src={zoomImage} alt="Zoom" className="max-w-full max-h-[90vh] object-contain rounded-xl bg-white p-2" />
        </div>
      )}

      {/* CARD INSTALLMENT SIMULATOR MODAL */}
      <CardInstallmentSimulatorModal
        open={simModalState.open}
        onClose={() => setSimModalState(prev => ({ ...prev, open: false }))}
        amount={simModalState.amount}
        productName={simModalState.productName}
        feeTable={feeTable}
        defaultChannel={checkoutForm.delivery_method === 'ENTREGA' ? 'LINK' : 'POS'}
        defaultBrand={checkoutForm.card_brand}
        publicMode={true}
      />

      {/* SHARE CENTER MODAL */}
      <ShareProductModal
        isOpen={!!shareProduct}
        onClose={() => setShareProduct(null)}
        product={shareProduct}
        settings={settings}
        onOpenAdGenerator={(p) => { setShareProduct(null); setAdProduct(p); }}
      />

      {/* PROMO AD GENERATOR MODAL */}
      <PromoAdGeneratorModal
        isOpen={!!adProduct}
        onClose={() => setAdProduct(null)}
        product={adProduct}
        settings={settings}
      />

      {/* OZZY VIRTUAL ASSISTANT */}
      <OzzyCatalogAssistant
        settings={settings}
        savedMoto={savedMoto}
        onSelectProduct={(p) => loadProductDetail(p.slug)}
        onAddToCart={(p) => handleAddToCart(p)}
      />
    </div>
  );
};
