import jsQR from 'jsqr';

export type FieldConfidence = 'green' | 'yellow' | 'red' | 'gray';
export type FieldOrigin = 'scanner' | 'ocr' | 'database' | 'xml' | 'ozzy_ia' | 'manual';

export interface FieldProvenance {
  confidence: FieldConfidence;
  origin: FieldOrigin;
  note?: string;
}

export interface SmartExtractionResult {
  fields: {
    description?: string;
    brand?: string;
    category?: string;
    unit?: string;
    application?: string;
    barcode?: string;
    alt_code?: string;
    reference?: string;
    color?: string;
    model?: string;
    size?: string;
    version?: string;
    year?: string;
    ncm?: string;
    cest?: string;
    quantity?: number;
  };
  provenance: Record<string, FieldProvenance>;
  rawOcrText?: string;
  barcodeFormat?: string;
  barcodeValid?: boolean;
  labelImageDataUrl?: string;
  productPhotoDataUrl?: string;
  usedLevel: 1 | 2 | 3;
}

/**
 * Valida dígito verificador GS1 (EAN-13, EAN-8, UPC-A, UPC-E expandido ou GTIN-14)
 */
export function validateGtinCheckDigit(code: string): boolean {
  const digits = String(code || '').replace(/\D/g, '');
  if (![8, 12, 13, 14].includes(digits.length)) return false;
  const nums = digits.split('').map(Number);
  const checkDigit = nums.pop()!;
  let sum = 0;
  // Da direita para a esquerda (antes do dígito verificador), pesos alternam 3 e 1
  for (let i = nums.length - 1, pos = 0; i >= 0; i--, pos++) {
    sum += nums[i] * (pos % 2 === 0 ? 3 : 1);
  }
  const calc = (10 - (sum % 10)) % 10;
  return calc === checkDigit;
}

/**
 * Detecta se a imagem está desfocada usando variância do Laplaciano em escala de cinza.
 * Valores < 45 costumam indicar foto desfocada/tremida.
 */
export function computeBlurScore(canvas: HTMLCanvasElement): { score: number; isBlurry: boolean } {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { score: 100, isBlurry: false };

  // Redimensiona para análise rápida (máx 320px)
  const w = Math.min(320, canvas.width);
  const h = Math.max(1, Math.round((canvas.height / canvas.width) * w));
  const tmp = document.createElement('canvas');
  tmp.width = w;
  tmp.height = h;
  const tctx = tmp.getContext('2d', { willReadFrequently: true });
  if (!tctx) return { score: 100, isBlurry: false };

  tctx.drawImage(canvas, 0, 0, w, h);
  const { data } = tctx.getImageData(0, 0, w, h);
  const gray = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const idx = i * 4;
    gray[i] = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
  }

  let sum = 0;
  let sumSq = 0;
  let count = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const c = y * w + x;
      const lap = -4 * gray[c] + gray[c - 1] + gray[c + 1] + gray[c - w] + gray[c + w];
      sum += lap;
      sumSq += lap * lap;
      count++;
    }
  }
  if (count === 0) return { score: 100, isBlurry: false };
  const mean = sum / count;
  const variance = sumSq / count - mean * mean;
  return { score: Math.round(variance), isBlurry: variance < 42 };
}

/**
 * Processa imagem capturada no iPhone/Desktop:
 * - Corrige orientação EXIF via createImageBitmap quando suportado
 * - Aplica recorte opcional (cropRect em frações 0..1)
 * - Ajusta contraste e nitidez para melhorar leitura de etiquetas
 */
export async function processCapturedImage(
  fileOrBlob: Blob,
  options: {
    crop?: { x: number; y: number; w: number; h: number };
    enhanceContrast?: boolean;
    maxDimension?: number;
  } = {}
): Promise<{ dataUrl: string; canvas: HTMLCanvasElement; blurScore: number; isBlurry: boolean }> {
  const maxDim = options.maxDimension || 1400;
  let sourceWidth = 0;
  let sourceHeight = 0;
  let drawSource: CanvasImageSource;

  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(fileOrBlob, { imageOrientation: 'from-image' } as any);
      sourceWidth = bmp.width;
      sourceHeight = bmp.height;
      drawSource = bmp;
    } catch {
      const img = await blobToImage(fileOrBlob);
      sourceWidth = img.naturalWidth || img.width;
      sourceHeight = img.naturalHeight || img.height;
      drawSource = img;
    }
  } else {
    const img = await blobToImage(fileOrBlob);
    sourceWidth = img.naturalWidth || img.width;
    sourceHeight = img.naturalHeight || img.height;
    drawSource = img;
  }

  const crop = options.crop || { x: 0, y: 0, w: 1, h: 1 };
  const sx = Math.max(0, Math.round(sourceWidth * crop.x));
  const sy = Math.max(0, Math.round(sourceHeight * crop.y));
  const sw = Math.max(1, Math.round(sourceWidth * crop.w));
  const sh = Math.max(1, Math.round(sourceHeight * crop.h));

  let dw = sw;
  let dh = sh;
  if (dw > maxDim || dh > maxDim) {
    const ratio = Math.min(maxDim / dw, maxDim / dh);
    dw = Math.round(dw * ratio);
    dh = Math.round(dh * ratio);
  }

  const canvas = document.createElement('canvas');
  canvas.width = dw;
  canvas.height = dh;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(drawSource, sx, sy, sw, sh, 0, 0, dw, dh);

  const blur = computeBlurScore(canvas);

  if (options.enhanceContrast) {
    const imgData = ctx.getImageData(0, 0, dw, dh);
    const d = imgData.data;
    const factor = 1.28; // contraste suave para destacar texto da etiqueta
    for (let i = 0; i < d.length; i += 4) {
      d[i] = Math.min(255, Math.max(0, factor * (d[i] - 128) + 128));
      d[i + 1] = Math.min(255, Math.max(0, factor * (d[i + 1] - 128) + 128));
      d[i + 2] = Math.min(255, Math.max(0, factor * (d[i + 2] - 128) + 128));
    }
    ctx.putImageData(imgData, 0, 0);
  }

  const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
  return { dataUrl, canvas, blurScore: blur.score, isBlurry: blur.isBlurry };
}

function blobToImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

/**
 * NÍVEL 1: Scanner gratuito (BarcodeDetector nativo + ZXing WASM + jsQR)
 * Suporta EAN-13, EAN-8, UPC-A, UPC-E, Code 128, Code 39 e QR Code.
 */
export async function scanBarcodeFromCanvas(
  canvas: HTMLCanvasElement
): Promise<{ code: string; format: string; validCheckDigit: boolean } | null> {
  // 1. Tenta BarcodeDetector nativo do navegador (muito rápido em Safari/Chrome recentes)
  if (typeof window !== 'undefined' && 'BarcodeDetector' in window) {
    try {
      const Detector = (window as any).BarcodeDetector;
      const detector = new Detector({
        formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'qr_code']
      });
      const results = await detector.detect(canvas);
      if (Array.isArray(results) && results.length > 0 && results[0].rawValue) {
        const raw = String(results[0].rawValue).trim();
        const fmt = String(results[0].format || 'unknown').toUpperCase();
        const isGtin = /EAN|UPC/.test(fmt);
        return {
          code: raw,
          format: fmt,
          validCheckDigit: isGtin ? validateGtinCheckDigit(raw) : true
        };
      }
    } catch {}
  }

  // 2. Tenta zxing-wasm (instalado no projeto)
  try {
    const zxing: any = await import('zxing-wasm');
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (blob && typeof zxing.readBarcodesFromImageFile === 'function') {
      const results = await zxing.readBarcodesFromImageFile(blob, {
        tryHarder: true,
        formats: ['EAN-13', 'EAN-8', 'UPC-A', 'UPC-E', 'Code128', 'Code39', 'QRCode']
      });
      if (Array.isArray(results) && results.length > 0 && results[0].text) {
        const raw = String(results[0].text).trim();
        const fmt = String(results[0].format || 'ZXING').toUpperCase();
        const isGtin = /EAN|UPC/.test(fmt);
        return {
          code: raw,
          format: fmt,
          validCheckDigit: isGtin ? validateGtinCheckDigit(raw) : true
        };
      }
    }
  } catch {}

  // 3. Fallback jsQR para QR Codes
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const qr = jsQR(imgData.data, imgData.width, imgData.height);
      if (qr?.data) {
        return { code: qr.data.trim(), format: 'QR_CODE', validCheckDigit: true };
      }
    }
  } catch {}

  return null;
}

/**
 * NÍVEL 2: OCR gratuito (Tesseract.js carregado sob demanda via CDN — 0 tokens OpenAI)
 */
async function loadTesseractGlobal(): Promise<any> {
  if (typeof window === 'undefined') return null;
  if ((window as any).Tesseract) return (window as any).Tesseract;

  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
    script.async = true;
    script.onload = () => resolve((window as any).Tesseract);
    script.onerror = () => reject(new Error('Não foi possível carregar o motor OCR (sem conexão com a internet).'));
    document.head.appendChild(script);
  });
}

export async function runFreeOcr(
  imageDataUrl: string,
  onProgress?: (pct: number) => void
): Promise<string> {
  const Tesseract = await loadTesseractGlobal();
  if (!Tesseract || typeof Tesseract.recognize !== 'function') {
    throw new Error('Motor OCR indisponível neste dispositivo.');
  }
  const result = await Tesseract.recognize(imageDataUrl, 'por+eng', {
    logger: (m: any) => {
      if (m?.status === 'recognizing text' && typeof m.progress === 'number' && onProgress) {
        onProgress(Math.round(m.progress * 100));
      }
    }
  });
  return String(result?.data?.text || '').trim();
}

/**
 * Parser determinístico (0 tokens OpenAI) para extrair campos estruturados de etiquetas de moto peças.
 */
export function parseLabelOcrText(rawText: string, scannedBarcode?: string): SmartExtractionResult {
  const text = String(rawText || '').replace(/\r/g, '');
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);

  const fields: SmartExtractionResult['fields'] = {};
  const provenance: Record<string, FieldProvenance> = {};

  const setField = (
    key: keyof SmartExtractionResult['fields'],
    value: any,
    confidence: FieldConfidence,
    origin: FieldOrigin,
    note?: string
  ) => {
    if (value === undefined || value === null || String(value).trim() === '') return;
    (fields as any)[key] = value;
    provenance[key] = { confidence, origin, note };
  };

  if (scannedBarcode) {
    const isGtin = /^\d{8,14}$/.test(scannedBarcode);
    const valid = isGtin ? validateGtinCheckDigit(scannedBarcode) : true;
    setField('barcode', scannedBarcode, valid ? 'green' : 'yellow', 'scanner', valid ? 'Código validado pelo scanner' : 'Código lido — conferir dígito');
  }

  // Padrões explícitos de etiqueta
  const extractByRegex = (regex: RegExp): string => {
    const m = text.match(regex);
    return m && m[1] ? m[1].trim() : '';
  };

  // EAN / GTIN no texto OCR (se scanner não pegou)
  if (!fields.barcode) {
    const eanMatch = extractByRegex(/(?:EAN|GTIN|C[ÓO]D\.?\s*BARRAS?)[\s:\-#]*([0-9]{8,14})/i)
      || (text.match(/\b(789\d{10}|790\d{10}|\d{13})\b/)?.[1] || '');
    if (eanMatch) {
      const valid = validateGtinCheckDigit(eanMatch);
      setField('barcode', eanMatch, valid ? 'green' : 'yellow', 'ocr', valid ? 'EAN extraído do OCR e validado' : 'EAN extraído do OCR — conferir');
    }
  }

  // REF / REFERÊNCIA / CÓDIGO / COD / PART NUMBER
  const refMatch = extractByRegex(/(?:REF\.?|REFER[ÊE]NCIA|PART\s*NUMBER|P\/N|C[ÓO]D(?:IGO)?\.?(?:\s*(?:FAB|ORIG|OEM))?)[\s:\-#]+([A-Z0-9.\-\/]{3,28})/i);
  if (refMatch) {
    setField('alt_code', refMatch, 'green', 'ocr', 'Identificado por rótulo de referência/código');
    setField('reference', refMatch, 'green', 'ocr', 'Referência comercial da etiqueta');
  }

  // MARCA / FABRICANTE
  const knownBrands = [
    'HONDA', 'YAMAHA', 'SUZUKI', 'KAWASAKI', 'SHINERAY', 'DAFRA', 'HAOJUE',
    'PRO TORK', 'PROTORK', 'COFAP', 'NGK', 'MOBIL', 'MOTUL', 'YAMALUBE', 'CASTROL',
    'PIRELLI', 'MICHELIN', 'LEVOIR', 'RIFFEL', 'VAZ', 'DID', 'KMC', 'COBREQ',
    'FRAS-LE', 'DIAFRAG', 'WESTER', 'MELC', 'TORK', 'MAGNETRON', 'SERVITEC',
    'METAL LEVE', 'MAHLE', 'VEDAMOTORS', 'SCUD', 'CIRCUIT', 'GVS', 'PLASMOTO',
    'SPORTIVE', 'SMARTFOX', 'MOURA', 'HELIAR', 'YUASA', 'ROUTE', 'ALLEN', 'DANIDREA'
  ];
  const explicitBrand = extractByRegex(/(?:MARCA|FABRICANTE|BRAND)[\s:\-]*([A-Z0-9\s\-]{2,30})/i);
  if (explicitBrand) {
    setField('brand', explicitBrand.split('\n')[0].trim(), 'green', 'ocr', 'Rótulo MARCA/FABRICANTE');
  } else {
    const upperText = text.toUpperCase();
    const foundBrand = knownBrands.find(b => upperText.includes(b));
    if (foundBrand) {
      setField('brand', foundBrand, 'yellow', 'ocr', 'Marca reconhecida no texto — conferir');
    }
  }

  // APLICAÇÃO / MODELO
  const appMatch = extractByRegex(/(?:APLICA[ÇC][ÃA]O|COMPAT[ÍI]VEL|MOTO)[\s:\-]*([^\n]{3,80})/i);
  if (appMatch) {
    setField('application', appMatch, 'green', 'ocr', 'Rótulo APLICAÇÃO');
  }
  const modelMatch = extractByRegex(/(?:MODELO|MODEL)[\s:\-]*([^\n]{2,50})/i);
  if (modelMatch) {
    setField('model', modelMatch, 'yellow', 'ocr', 'Rótulo MODELO');
  }

  // COR
  const colorMatch = extractByRegex(/(?:COR|COLOR)[\s:\-]*([A-ZÀ-Úa-zà-ú0-9\s\/]{2,25})/i);
  if (colorMatch) {
    setField('color', colorMatch.split('\n')[0].trim(), 'yellow', 'ocr', 'Rótulo COR');
  }

  // NCM
  const ncmMatch = extractByRegex(/(?:NCM)[\s:\-]*([0-9]{4}\.?[0-9]{2}\.?[0-9]{2})/i);
  if (ncmMatch) {
    setField('ncm', ncmMatch.replace(/\D/g, ''), 'green', 'ocr', 'NCM extraído da etiqueta');
  }

  // QUANTIDADE
  const qtyMatch = extractByRegex(/(?:QTD|QTDE|QUANTIDADE|CONT[ÉE]M)[\s:\-]*(\d{1,4})/i);
  if (qtyMatch) {
    setField('quantity', Number(qtyMatch), 'yellow', 'ocr', 'Quantidade informada na etiqueta');
  }

  // DESCRIÇÃO (primeira linha relevante que não seja apenas número/rótulo curto)
  const descCandidate = lines.find(
    l =>
      l.length >= 6 &&
      !/^(REF|COD|EAN|GTIN|NCM|COR|QTD|MARCA|FABRICANTE|CNPJ|SAC)/i.test(l) &&
      !/^\d[\d\s\-]{5,}$/.test(l)
  );
  if (descCandidate) {
    setField('description', descCandidate.slice(0, 120), 'yellow', 'ocr', 'Descrição sugerida da etiqueta — conferir');
  }

  return {
    fields,
    provenance,
    rawOcrText: rawText,
    usedLevel: scannedBarcode && !rawText ? 1 : 2
  };
}
