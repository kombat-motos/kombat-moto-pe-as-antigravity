import React, { useState, useRef, useEffect } from 'react';
import {
  X,
  Camera,
  ScanBarcode,
  Image as ImageIcon,
  FileCode2,
  Sparkles,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Package,
  ShieldAlert,
  Crop,
  SlidersHorizontal,
  BarChart3,
  Upload,
  Check,
  ExternalLink,
  Layers,
  ArrowDownToLine
} from 'lucide-react';
import {
  processCapturedImage,
  scanBarcodeFromCanvas,
  runFreeOcr,
  parseLabelOcrText,
  SmartExtractionResult,
  FieldProvenance
} from '../../utils/smartCadastroEngine';

export interface SmartDuplicateCandidate {
  id: number;
  description: string;
  sku: string;
  barcode: string;
  brand: string;
  alt_code: string;
  stock: number;
  sale_price: number;
  purchase_price: number;
  match_reasons: string[];
  score: number;
  variants_count: number;
}

interface SmartCadastroModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialMode?: 'menu' | 'camera_label' | 'scanner' | 'gallery' | 'camera_piece' | 'xml' | 'ozzy_ia';
  onApplyFields: (payload: {
    fields: SmartExtractionResult['fields'];
    provenance: Record<string, FieldProvenance>;
    labelReferenceImage?: string;
    productMainPhoto?: string;
    usedLevel: 1 | 2 | 3;
  }) => void;
  onOpenExistingProduct?: (productId: number) => void;
  onAddVariationToExisting?: (productId: number) => void;
  onXmlImported?: () => void;
}

export const SmartCadastroModal: React.FC<SmartCadastroModalProps> = ({
  isOpen,
  onClose,
  initialMode = 'menu',
  onApplyFields,
  onOpenExistingProduct,
  onAddVariationToExisting,
  onXmlImported
}) => {
  const [mode, setMode] = useState<string>(initialMode);
  const [statusMsg, setStatusMsg] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [ocrProgress, setOcrProgress] = useState<number>(0);

  // Imagem capturada e controles iPhone
  const [capturedPreview, setCapturedPreview] = useState<string>('');
  const [rawBlob, setRawBlob] = useState<Blob | null>(null);
  const [isBlurry, setIsBlurry] = useState(false);
  const [blurScore, setBlurScore] = useState<number>(100);
  const [enhanceContrast, setEnhanceContrast] = useState(true);
  const [cropCenterLabel, setCropCenterLabel] = useState(false);

  // Resultado da extração (3 níveis)
  const [extraction, setExtraction] = useState<SmartExtractionResult | null>(null);
  const [duplicates, setDuplicates] = useState<SmartDuplicateCandidate[]>([]);
  const [allowVisionFallback, setAllowVisionFallback] = useState(false);
  const [iaUsageInfo, setIaUsageInfo] = useState<{ tokens: number; costBrl: number; cacheHit: boolean } | null>(null);

  // XML NF-e
  const [xmlData, setXmlData] = useState<any>(null);
  const [xmlItemsState, setXmlItemsState] = useState<any[]>([]);
  const [xmlRegisterStock, setXmlRegisterStock] = useState(false);
  const [isImportingXml, setIsImportingXml] = useState(false);

  // Estatísticas do Smart Cadastro
  const [stats, setStats] = useState<any>(null);

  const cameraLabelInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const cameraPieceInputRef = useRef<HTMLInputElement | null>(null);
  const xmlInputRef = useRef<HTMLInputElement | null>(null);

  const getAuthHeaders = (): Record<string, string> => {
    const token = localStorage.getItem('token');
    return token ? { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json' };
  };

  useEffect(() => {
    if (isOpen) {
      setMode(initialMode);
      setErrorMsg('');
      setStatusMsg('');
      fetchStats();
    }
  }, [isOpen, initialMode]);

  const fetchStats = async () => {
    try {
      const res = await fetch('/api/smart-cadastro/stats', { headers: getAuthHeaders() });
      if (res.ok) setStats(await res.json());
    } catch {}
  };

  const recordTelemetry = async (source: 'scanner' | 'ocr' | 'xml' | 'ozzy_ia' | 'manual', barcode?: string) => {
    try {
      await fetch('/api/smart-cadastro/record-event', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ source, barcode })
      });
      fetchStats();
    } catch {}
  };

  const checkDuplicatesBackend = async (fields: SmartExtractionResult['fields']) => {
    try {
      const res = await fetch('/api/smart-cadastro/check-duplicates', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          barcode: fields.barcode,
          alt_code: fields.alt_code,
          brand: fields.brand,
          description: fields.description
        })
      });
      if (res.ok) {
        const data = await res.json();
        setDuplicates(data.duplicates || []);
      }
    } catch {}
  };

  const processLabelBlob = async (blob: Blob, runOcrToo: boolean) => {
    setIsProcessing(true);
    setErrorMsg('');
    setDuplicates([]);
    setIaUsageInfo(null);
    setRawBlob(blob);

    try {
      setStatusMsg('Corrigindo orientação, nitidez e avaliando foco...');
      const processed = await processCapturedImage(blob, {
        enhanceContrast,
        crop: cropCenterLabel ? { x: 0.1, y: 0.15, w: 0.8, h: 0.7 } : undefined,
        maxDimension: 1400
      });

      setCapturedPreview(processed.dataUrl);
      setIsBlurry(processed.isBlurry);
      setBlurScore(processed.blurScore);

      // NÍVEL 1: Scanner gratuito
      setStatusMsg('Nível 1 (Gratuito): Lendo código de barras / QR Code...');
      const scan = await scanBarcodeFromCanvas(processed.canvas);
      let scannedCode = '';
      if (scan?.code) {
        scannedCode = scan.code;
        recordTelemetry('scanner', scannedCode);

        // Consulta banco interno antes de acionar OCR/IA
        const lookupRes = await fetch(`/api/smart-cadastro/lookup-barcode?barcode=${encodeURIComponent(scannedCode)}`, {
          headers: getAuthHeaders()
        });
        if (lookupRes.ok) {
          const lookup = await lookupRes.json();
          if (lookup.found && lookup.product) {
            const p = lookup.product;
            const dbResult: SmartExtractionResult = {
              fields: {
                description: p.description,
                brand: p.brand,
                category: p.category,
                unit: p.unit,
                application: p.application,
                barcode: p.barcode || scannedCode,
                alt_code: p.alt_code,
                ncm: p.ncm,
                cest: p.cest
              },
              provenance: {
                barcode: { confidence: 'green', origin: 'scanner', note: `Formato ${scan.format}` },
                description: { confidence: 'green', origin: 'database', note: 'Encontrado no banco interno' },
                brand: { confidence: 'green', origin: 'database' }
              },
              barcodeFormat: scan.format,
              barcodeValid: scan.validCheckDigit,
              labelImageDataUrl: processed.dataUrl,
              usedLevel: 1
            };
            setExtraction(dbResult);
            await checkDuplicatesBackend(dbResult.fields);
            setStatusMsg(`Código ${scannedCode} localizado no banco interno (0 tokens de IA).`);
            setIsProcessing(false);
            return;
          }
        }
      }

      // NÍVEL 2: OCR gratuito (Tesseract.js)
      let rawOcr = '';
      if (runOcrToo) {
        try {
          setStatusMsg('Nível 2 (Gratuito): Extraindo texto da etiqueta com OCR...');
          setOcrProgress(0);
          rawOcr = await runFreeOcr(processed.dataUrl, (pct) => setOcrProgress(pct));
          if (rawOcr) recordTelemetry('ocr', scannedCode);
        } catch (ocrErr: any) {
          setErrorMsg(ocrErr?.message || 'OCR offline indisponível — você pode usar o código de barras ou a Ozzy IA.');
        }
      }

      const parsed = parseLabelOcrText(rawOcr, scannedCode);
      parsed.labelImageDataUrl = processed.dataUrl;
      parsed.barcodeFormat = scan?.format;
      parsed.barcodeValid = scan?.validCheckDigit;
      setExtraction(parsed);
      await checkDuplicatesBackend(parsed.fields);

      setStatusMsg(
        scannedCode
          ? `Leitura concluída! Código ${scannedCode} + OCR gratuito (0 tokens).`
          : rawOcr
            ? 'Texto extraído via OCR gratuito (0 tokens). Revise ou acione a Ozzy IA se precisar.'
            : 'Nenhum código legível detectado. Tente aproximar a câmera, melhorar o foco ou acionar a Ozzy IA.'
      );
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erro ao processar imagem.');
    } finally {
      setIsProcessing(false);
    }
  };

  const handlePiecePhotoSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setIsProcessing(true);
    setErrorMsg('');
    try {
      const processed = await processCapturedImage(file, { enhanceContrast: false, maxDimension: 1200 });
      onApplyFields({
        fields: {},
        provenance: {},
        productMainPhoto: processed.dataUrl,
        usedLevel: 1
      });
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erro ao processar foto da peça.');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleInterpretWithOzzyIA = async () => {
    if (!extraction?.rawOcrText && !capturedPreview) {
      setErrorMsg('Capture uma foto da etiqueta primeiro para interpretar com a Ozzy IA.');
      return;
    }
    setIsProcessing(true);
    setErrorMsg('');
    setStatusMsg('Nível 3 (Ozzy IA): Interpretando dados estruturados...');
    try {
      const res = await fetch('/api/smart-cadastro/interpret-ia', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          ocr_text: extraction?.rawOcrText || '',
          barcode: extraction?.fields?.barcode || '',
          image_base64: allowVisionFallback ? capturedPreview : undefined,
          use_vision: allowVisionFallback
        })
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Erro ao consultar Ozzy IA.');
      }

      const iaFields = data.fields || {};
      const mergedFields: SmartExtractionResult['fields'] = { ...(extraction?.fields || {}) };
      const mergedProv: Record<string, FieldProvenance> = { ...(extraction?.provenance || {}) };

      Object.entries(iaFields).forEach(([k, v]) => {
        if (k === 'confidence_notes') return;
        if (v !== null && v !== undefined && String(v).trim() !== '') {
          // Não sobrescreve código de barras já validado pelo scanner
          if (k === 'barcode' && mergedProv.barcode?.origin === 'scanner' && mergedProv.barcode.confidence === 'green') {
            return;
          }
          (mergedFields as any)[k] = v;
          mergedProv[k] = {
            confidence: 'yellow',
            origin: 'ozzy_ia',
            note: 'Sugerido pela Ozzy IA — conferir antes de salvar'
          };
        }
      });

      const nextExtraction: SmartExtractionResult = {
        ...(extraction || { fields: {}, provenance: {}, usedLevel: 3 }),
        fields: mergedFields,
        provenance: mergedProv,
        usedLevel: 3
      };
      setExtraction(nextExtraction);
      setIaUsageInfo({
        tokens: data.usage?.total_tokens || 0,
        costBrl: data.usage?.estimated_cost_brl || 0,
        cacheHit: Boolean(data.cache_hit)
      });
      await checkDuplicatesBackend(mergedFields);
      fetchStats();
      setStatusMsg(
        data.cache_hit
          ? 'Ozzy IA respondeu do cache (0 tokens gastos).'
          : `Ozzy IA concluiu (${data.usage?.total_tokens || 0} tokens • ~R$ ${(data.usage?.estimated_cost_brl || 0).toFixed(4)}).`
      );
    } catch (err: any) {
      setErrorMsg(err?.message || 'Falha ao consultar Ozzy IA.');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleXmlFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setIsProcessing(true);
    setErrorMsg('');
    setMode('xml');
    try {
      const text = await file.text();
      const res = await fetch('/api/smart-cadastro/parse-xml', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ xml: text })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro ao ler XML da NF-e.');

      setXmlData(data);
      setXmlItemsState(
        (data.document?.items || []).map((it: any) => ({
          ...it,
          action: it.matched_product ? 'link_existing' : 'create_new',
          linked_product_id: it.matched_product?.id || undefined,
          sale_price: it.matched_product?.sale_price || Number((it.vUnCom * 1.5).toFixed(2))
        }))
      );
      setXmlRegisterStock(false);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erro ao processar XML.');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleConfirmXmlImport = async () => {
    if (!xmlData?.document) return;
    setIsImportingXml(true);
    setErrorMsg('');
    try {
      const res = await fetch('/api/smart-cadastro/import-xml', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          nfe_key: xmlData.document.nfe_key,
          nfe_number: xmlData.document.nfe_number,
          nfe_series: xmlData.document.nfe_series,
          supplier_name: xmlData.document.supplier_name,
          supplier_cnpj: xmlData.document.supplier_cnpj,
          total_value: xmlData.document.total_value,
          register_stock_entry: xmlRegisterStock,
          items: xmlItemsState
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro ao importar XML.');
      alert(`Importação concluída! ${data.created_count} produto(s) criado(s) e ${data.linked_count} vinculado(s).`);
      fetchStats();
      if (onXmlImported) onXmlImported();
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erro ao confirmar importação.');
    } finally {
      setIsImportingXml(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[120] bg-black/85 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4 overflow-y-auto">
      <div className="w-full max-w-4xl bg-zinc-950 border border-red-600/40 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header Kombat Vermelho & Preto */}
        <div className="px-5 py-4 bg-gradient-to-r from-red-950/90 via-zinc-950 to-zinc-950 border-b border-red-600/30 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-red-600 flex items-center justify-center text-white shadow-lg shadow-red-600/30">
              <Camera className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-black text-white tracking-tight">
                KOMBAT SMART CADASTRO
              </h2>
              <p className="text-xs text-zinc-400">
                Scanner gratuito (Nível 1) • OCR gratuito (Nível 2) • Ozzy IA (Nível 3) • XML NF-e
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Inputs ocultos compatíveis com iPhone 15 Pro Safari / PWA */}
        <input
          ref={cameraLabelInputRef}
          type="file"
          accept="image/*,.heic,.heif"
          capture="environment"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) {
              setMode('review');
              processLabelBlob(f, true);
            }
          }}
        />
        <input
          ref={galleryInputRef}
          type="file"
          accept="image/*,.heic,.heif"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) {
              setMode('review');
              processLabelBlob(f, true);
            }
          }}
        />
        <input
          ref={cameraPieceInputRef}
          type="file"
          accept="image/*,.heic,.heif"
          capture="environment"
          className="hidden"
          onChange={handlePiecePhotoSelected}
        />
        <input
          ref={xmlInputRef}
          type="file"
          accept=".xml,text/xml,application/xml"
          className="hidden"
          onChange={handleXmlFileSelected}
        />

        {/* Corpo */}
        <div className="p-4 sm:p-5 overflow-y-auto space-y-4 flex-1">
          {/* Estatísticas rápidas do Smart Cadastro */}
          {stats && (
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
              <div className="bg-zinc-900/90 border border-zinc-800 rounded-lg p-2.5">
                <div className="text-zinc-400 flex items-center gap-1"><ScanBarcode className="w-3.5 h-3.5 text-emerald-400" /> Scanner</div>
                <div className="text-white font-bold text-sm mt-0.5">{stats.scanner_count}</div>
              </div>
              <div className="bg-zinc-900/90 border border-zinc-800 rounded-lg p-2.5">
                <div className="text-zinc-400 flex items-center gap-1"><BarChart3 className="w-3.5 h-3.5 text-sky-400" /> OCR Grátis</div>
                <div className="text-white font-bold text-sm mt-0.5">{stats.ocr_count}</div>
              </div>
              <div className="bg-zinc-900/90 border border-zinc-800 rounded-lg p-2.5">
                <div className="text-zinc-400 flex items-center gap-1"><FileCode2 className="w-3.5 h-3.5 text-amber-400" /> XML NF-e</div>
                <div className="text-white font-bold text-sm mt-0.5">{stats.xml_count}</div>
              </div>
              <div className="bg-zinc-900/90 border border-zinc-800 rounded-lg p-2.5">
                <div className="text-zinc-400 flex items-center gap-1"><Sparkles className="w-3.5 h-3.5 text-red-400" /> Ozzy IA</div>
                <div className="text-white font-bold text-sm mt-0.5">{stats.ozzy_ia_count}</div>
              </div>
              <div className="bg-zinc-900/90 border border-zinc-800 rounded-lg p-2.5 col-span-2 sm:col-span-1">
                <div className="text-zinc-400">Tokens / Custo</div>
                <div className="text-white font-bold text-sm mt-0.5">
                  {stats.tokens_total} • R$ {Number(stats.estimated_cost_brl || 0).toFixed(2)}
                </div>
              </div>
            </div>
          )}

          {/* Menu Principal de 6 Opções */}
          {mode === 'menu' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <button
                type="button"
                onClick={() => cameraLabelInputRef.current?.click()}
                className="flex flex-col items-start gap-2 p-4 rounded-xl bg-red-600/15 hover:bg-red-600/25 border border-red-500/50 text-left transition-all"
              >
                <Camera className="w-6 h-6 text-red-400" />
                <div className="font-bold text-white text-sm">Fotografar etiqueta</div>
                <div className="text-xs text-zinc-400">Usa a câmera traseira do iPhone com foco, contraste, scanner + OCR gratuito.</div>
              </button>

              <button
                type="button"
                onClick={() => cameraLabelInputRef.current?.click()}
                className="flex flex-col items-start gap-2 p-4 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-left transition-all"
              >
                <ScanBarcode className="w-6 h-6 text-emerald-400" />
                <div className="font-bold text-white text-sm">Escanear código de barras</div>
                <div className="text-xs text-zinc-400">EAN-13, EAN-8, UPC, Code 128, Code 39 e QR Code com validação GS1.</div>
              </button>

              <button
                type="button"
                onClick={() => galleryInputRef.current?.click()}
                className="flex flex-col items-start gap-2 p-4 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-left transition-all"
              >
                <ImageIcon className="w-6 h-6 text-sky-400" />
                <div className="font-bold text-white text-sm">Enviar imagem da galeria</div>
                <div className="text-xs text-zinc-400">Selecione uma foto da etiqueta salva no iPhone ou computador.</div>
              </button>

              <button
                type="button"
                onClick={() => cameraPieceInputRef.current?.click()}
                className="flex flex-col items-start gap-2 p-4 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-left transition-all"
              >
                <Package className="w-6 h-6 text-purple-400" />
                <div className="font-bold text-white text-sm">Fotografar a peça</div>
                <div className="text-xs text-zinc-400">Salva diretamente como Foto Principal do produto na Galeria.</div>
              </button>

              <button
                type="button"
                onClick={() => xmlInputRef.current?.click()}
                className="flex flex-col items-start gap-2 p-4 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-left transition-all"
              >
                <FileCode2 className="w-6 h-6 text-amber-400" />
                <div className="font-bold text-white text-sm">Importar XML da nota fiscal</div>
                <div className="text-xs text-zinc-400">Extrai cProd, xProd, cEAN, NCM, CEST, custo e vincula produtos.</div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMode('review');
                  galleryInputRef.current?.click();
                }}
                className="flex flex-col items-start gap-2 p-4 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-red-500/30 text-left transition-all"
              >
                <Sparkles className="w-6 h-6 text-red-400" />
                <div className="font-bold text-white text-sm">Interpretar com Ozzy IA</div>
                <div className="text-xs text-zinc-400">Nível 3 sob demanda quando o scanner e o OCR não forem suficientes.</div>
              </button>
            </div>
          )}

          {/* Barra de Status / Erro */}
          {statusMsg && (
            <div className="p-3 rounded-xl bg-zinc-900 border border-zinc-700 text-xs text-zinc-200 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {isProcessing ? <RefreshCw className="w-4 h-4 animate-spin text-red-500" /> : <CheckCircle2 className="w-4 h-4 text-emerald-400" />}
                <span>{statusMsg}</span>
              </div>
              {isProcessing && ocrProgress > 0 && <span className="font-mono text-red-400">{ocrProgress}%</span>}
            </div>
          )}

          {errorMsg && (
            <div className="p-3 rounded-xl bg-red-950/60 border border-red-500/50 text-xs text-red-200 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Revisão da Etiqueta (Níveis 1, 2 e 3) */}
          {mode === 'review' && (
            <div className="space-y-4">
              {capturedPreview && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <div className="relative rounded-xl overflow-hidden border border-zinc-700 bg-black">
                      <img src={capturedPreview} alt="Etiqueta capturada" className="w-full max-h-64 object-contain" />
                      {isBlurry && (
                        <div className="absolute top-2 left-2 right-2 bg-amber-600/95 text-white text-xs font-bold px-3 py-1.5 rounded-lg flex items-center gap-2">
                          <AlertTriangle className="w-4 h-4 shrink-0" />
                          Imagem desfocada detectada (foco: {blurScore}). Recomendado refazer a foto.
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => cameraLabelInputRef.current?.click()}
                        className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-bold text-white flex items-center gap-1.5"
                      >
                        <Camera className="w-3.5 h-3.5" /> Refazer foto
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEnhanceContrast(v => !v);
                          if (rawBlob) processLabelBlob(rawBlob, true);
                        }}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 ${
                          enhanceContrast ? 'bg-red-600 text-white' : 'bg-zinc-800 text-zinc-300'
                        }`}
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5" /> Contraste
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setCropCenterLabel(v => !v);
                          if (rawBlob) processLabelBlob(rawBlob, true);
                        }}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 ${
                          cropCenterLabel ? 'bg-red-600 text-white' : 'bg-zinc-800 text-zinc-300'
                        }`}
                      >
                        <Crop className="w-3.5 h-3.5" /> Recortar centro
                      </button>
                    </div>
                  </div>

                  {/* Campos Extraídos */}
                  <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-zinc-300 uppercase">Dados Identificados</span>
                      <span className="text-[11px] px-2 py-0.5 rounded bg-zinc-800 text-zinc-300">
                        Nível {extraction?.usedLevel || 1}
                      </span>
                    </div>

                    {extraction ? (
                      <div className="space-y-1.5 text-xs">
                        {Object.entries(extraction.fields).map(([k, v]) => {
                          if (!v) return null;
                          const prov = extraction.provenance[k];
                          const dotColor =
                            prov?.confidence === 'green'
                              ? 'bg-emerald-500'
                              : prov?.confidence === 'yellow'
                                ? 'bg-amber-400'
                                : prov?.confidence === 'red'
                                  ? 'bg-red-500'
                                  : 'bg-zinc-500';
                          return (
                            <div key={k} className="flex items-center justify-between gap-2 bg-zinc-950/70 px-2.5 py-1.5 rounded-lg border border-zinc-800">
                              <div className="flex items-center gap-2 min-w-0">
                                <span className={`w-2 h-2 rounded-full shrink-0 ${dotColor}`} title={prov?.note || prov?.origin} />
                                <span className="text-zinc-400 uppercase text-[10px]">{k}:</span>
                                <span className="text-white font-medium truncate">{String(v)}</span>
                              </div>
                              <span className="text-[10px] text-zinc-500 shrink-0">{prov?.origin || 'ocr'}</span>
                            </div>
                          );
                        })}
                        {Object.values(extraction.fields).filter(Boolean).length === 0 && (
                          <p className="text-zinc-500 py-4 text-center">Nenhum campo estruturado extraído ainda.</p>
                        )}
                      </div>
                    ) : (
                      <p className="text-xs text-zinc-500 py-4 text-center">Aguardando leitura...</p>
                    )}

                    {/* Botão Nível 3: Ozzy IA */}
                    <div className="pt-2 border-t border-zinc-800 space-y-2">
                      <label className="flex items-center gap-2 text-[11px] text-zinc-400 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={allowVisionFallback}
                          onChange={(e) => setAllowVisionFallback(e.target.checked)}
                          className="rounded border-zinc-700"
                        />
                        Enviar foto recortada à IA (usar só se o OCR não leu bem)
                      </label>
                      <button
                        type="button"
                        disabled={isProcessing}
                        onClick={handleInterpretWithOzzyIA}
                        className="w-full py-2 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-bold flex items-center justify-center gap-2"
                      >
                        <Sparkles className="w-4 h-4" /> Interpretar com Ozzy IA (Nível 3)
                      </button>
                      {iaUsageInfo && (
                        <div className="text-[11px] text-zinc-400 text-center">
                          {iaUsageInfo.cacheHit ? 'Cache (0 tokens)' : `${iaUsageInfo.tokens} tokens • ~R$ ${iaUsageInfo.costBrl.toFixed(4)}`}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Alerta de Prevenção de Duplicados */}
              {duplicates.length > 0 && (
                <div className="p-4 rounded-xl bg-amber-950/50 border border-amber-500/60 space-y-3">
                  <div className="flex items-center gap-2 text-amber-300 font-black text-sm">
                    <ShieldAlert className="w-5 h-5 shrink-0" />
                    ATENÇÃO: ESTE PRODUTO PODE JÁ ESTAR CADASTRADO.
                  </div>
                  <div className="space-y-2">
                    {duplicates.map((d) => (
                      <div key={d.id} className="p-3 rounded-lg bg-zinc-950/90 border border-zinc-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div className="text-xs">
                          <div className="font-bold text-white">{d.description}</div>
                          <div className="text-zinc-400">
                            SKU: {d.sku || '-'} • EAN: {d.barcode || '-'} • Marca: {d.brand || '-'} • Estoque: {d.stock}
                          </div>
                          <div className="text-amber-400 text-[11px] mt-0.5">{d.match_reasons.join(' • ')}</div>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {onOpenExistingProduct && (
                            <button
                              type="button"
                              onClick={() => {
                                onOpenExistingProduct(d.id);
                                onClose();
                              }}
                              className="px-2.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-bold flex items-center gap-1"
                            >
                              <ExternalLink className="w-3 h-3" /> Abrir existente
                            </button>
                          )}
                          {onAddVariationToExisting && (
                            <button
                              type="button"
                              onClick={() => {
                                onAddVariationToExisting(d.id);
                                onClose();
                              }}
                              className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-white text-[11px] font-bold flex items-center gap-1"
                            >
                              <Layers className="w-3 h-3" /> Nova variação
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Ações finais da revisão */}
              <div className="flex flex-wrap justify-between gap-2 pt-2 border-t border-zinc-800">
                <button
                  type="button"
                  onClick={() => setMode('menu')}
                  className="px-4 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-xs font-bold text-zinc-200"
                >
                  Voltar às opções
                </button>
                <button
                  type="button"
                  disabled={!extraction}
                  onClick={() => {
                    if (!extraction) return;
                    onApplyFields({
                      fields: extraction.fields,
                      provenance: extraction.provenance,
                      labelReferenceImage: capturedPreview || undefined,
                      usedLevel: extraction.usedLevel
                    });
                    onClose();
                  }}
                  className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-black flex items-center gap-2"
                >
                  <Check className="w-4 h-4" />
                  {duplicates.length > 0 ? 'Confirmar e preencher novo cadastro' : 'Preencher cadastro automaticamente'}
                </button>
              </div>
            </div>
          )}

          {/* Revisão de XML da NF-e */}
          {mode === 'xml' && xmlData?.document && (
            <div className="space-y-4">
              <div className="p-3 rounded-xl bg-zinc-900 border border-zinc-800 text-xs flex flex-wrap justify-between gap-2">
                <div>
                  <div className="font-bold text-white">NF-e Nº {xmlData.document.nfe_number || '-'} • {xmlData.document.supplier_name}</div>
                  <div className="text-zinc-400 font-mono text-[11px]">Chave: {xmlData.document.nfe_key}</div>
                </div>
                <div className="text-right">
                  <div className="text-zinc-400">Total da Nota</div>
                  <div className="font-bold text-emerald-400 text-sm">R$ {Number(xmlData.document.total_value || 0).toFixed(2)}</div>
                </div>
              </div>

              {xmlData.already_imported && (
                <div className="p-3 rounded-xl bg-red-950/70 border border-red-500 text-xs text-red-200 font-bold flex items-center gap-2">
                  <ShieldAlert className="w-5 h-5 text-red-400 shrink-0" />
                  Esta chave de NF-e já foi importada anteriormente. A reimportação está bloqueada para evitar duplicidade.
                </div>
              )}

              <div className="overflow-x-auto border border-zinc-800 rounded-xl">
                <table className="w-full text-xs text-left">
                  <thead className="bg-zinc-900 text-zinc-400 uppercase text-[10px]">
                    <tr>
                      <th className="p-2">Cód. Forn.</th>
                      <th className="p-2">Descrição (xProd)</th>
                      <th className="p-2">EAN / GTIN</th>
                      <th className="p-2">NCM</th>
                      <th className="p-2">Qtd</th>
                      <th className="p-2">Custo Un.</th>
                      <th className="p-2">Ação</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800">
                    {xmlItemsState.map((it, idx) => (
                      <tr key={idx} className="bg-zinc-950/60 hover:bg-zinc-900/60">
                        <td className="p-2 font-mono text-zinc-300">{it.cProd}</td>
                        <td className="p-2 text-white font-medium">{it.xProd}</td>
                        <td className="p-2 font-mono text-zinc-400">{it.barcode || 'SEM GTIN'}</td>
                        <td className="p-2 font-mono text-zinc-400">{it.ncm || '-'}</td>
                        <td className="p-2 text-zinc-200">{it.qCom} {it.uCom}</td>
                        <td className="p-2 text-emerald-400 font-mono">R$ {Number(it.vUnCom || 0).toFixed(2)}</td>
                        <td className="p-2">
                          <select
                            value={it.action}
                            onChange={(e) => {
                              const next = [...xmlItemsState];
                              next[idx] = { ...next[idx], action: e.target.value };
                              setXmlItemsState(next);
                            }}
                            className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-xs text-white"
                          >
                            <option value="create_new">Criar novo</option>
                            {it.matched_product && <option value="link_existing">Vincular (#{it.matched_product.id})</option>}
                            <option value="skip">Ignorar</option>
                          </select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <label className="flex items-center gap-2 text-xs text-amber-300 bg-amber-950/30 border border-amber-600/40 p-3 rounded-xl cursor-pointer">
                <input
                  type="checkbox"
                  checked={xmlRegisterStock}
                  onChange={(e) => setXmlRegisterStock(e.target.checked)}
                />
                <ArrowDownToLine className="w-4 h-4 shrink-0" />
                Autorizo registrar entrada de estoque dos itens importados (desmarcado por padrão para segurança).
              </label>

              <div className="flex justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setMode('menu')}
                  className="px-4 py-2 rounded-xl bg-zinc-800 text-xs font-bold text-zinc-200"
                >
                  Voltar
                </button>
                <button
                  type="button"
                  disabled={xmlData.already_imported || isImportingXml}
                  onClick={handleConfirmXmlImport}
                  className="px-5 py-2.5 rounded-xl bg-red-600 hover:bg-red-500 disabled:opacity-40 text-white text-xs font-black flex items-center gap-2"
                >
                  <Upload className="w-4 h-4" />
                  {isImportingXml ? 'Importando...' : 'Confirmar importação da NF-e'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
