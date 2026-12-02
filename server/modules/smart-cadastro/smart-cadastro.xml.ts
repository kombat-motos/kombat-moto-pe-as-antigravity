export interface ParsedNfeItem {
  item_number: number;
  cProd: string;          // Código do produto no fornecedor (preserva zeros à esquerda)
  xProd: string;          // Descrição comercial
  cEAN: string;           // EAN comercial (vazio se SEM GTIN)
  cEANTrib: string;       // EAN tributável (vazio se SEM GTIN)
  barcode: string;        // Melhor EAN válido (cEAN || cEANTrib)
  ncm: string;
  cest: string;
  cfop: string;
  uCom: string;           // Unidade comercial
  qCom: number;           // Quantidade comercial
  vUnCom: number;         // Valor unitário comercial
  vProd: number;          // Valor total do item
}

export interface ParsedNfeDocument {
  nfe_key: string;
  nfe_number: string;
  nfe_series: string;
  issue_date: string;
  supplier_name: string;
  supplier_fantasy_name: string;
  supplier_cnpj: string;
  total_value: number;
  items: ParsedNfeItem[];
}

function decodeXmlEntities(str: string): string {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .trim();
}

function extractTagValue(xml: string, tagName: string): string {
  const regex = new RegExp(`<(?:[a-zA-Z0-9_]+:)?${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_]+:)?${tagName}>`, 'i');
  const m = xml.match(regex);
  return m ? decodeXmlEntities(m[1]) : '';
}

function extractTagBlock(xml: string, tagName: string): string {
  const regex = new RegExp(`<(?:[a-zA-Z0-9_]+:)?${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_]+:)?${tagName}>`, 'i');
  const m = xml.match(regex);
  return m ? m[1] : '';
}

export function sanitizeGtin(raw: string): string {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return '';
  if (/^sem\s*gtin$/i.test(cleaned)) return '';
  // Preserva zeros iniciais; mantém apenas dígitos se for GTIN numérico
  const digits = cleaned.replace(/\D/g, '');
  if (!digits || /^0+$/.test(digits)) return '';
  if (![8, 12, 13, 14].includes(digits.length)) return '';
  return digits;
}

export function parseNfeXml(xmlContent: string): ParsedNfeDocument {
  const xml = String(xmlContent || '').trim();
  if (!xml || (!xml.includes('<infNFe') && !xml.includes('<NFe') && !xml.includes('<det'))) {
    throw new Error('Arquivo XML inválido ou não corresponde a uma NF-e.');
  }

  // Extrair chave da NF-e (44 dígitos)
  let nfeKey = '';
  const chNFe = extractTagValue(xml, 'chNFe').replace(/\D/g, '');
  if (chNFe.length === 44) {
    nfeKey = chNFe;
  } else {
    const idMatch = xml.match(/infNFe[^>]*\bId=["'](?:NFe)?(\d{44})["']/i);
    if (idMatch) nfeKey = idMatch[1];
  }

  const ideBlock = extractTagBlock(xml, 'ide');
  const emitBlock = extractTagBlock(xml, 'emit');
  const totalBlock = extractTagBlock(xml, 'ICMSTot');

  const nfeNumber = extractTagValue(ideBlock, 'nNF');
  const nfeSeries = extractTagValue(ideBlock, 'serie');
  const issueDate = extractTagValue(ideBlock, 'dhEmi') || extractTagValue(ideBlock, 'dEmi');

  const supplierName = extractTagValue(emitBlock, 'xNome');
  const supplierFantasyName = extractTagValue(emitBlock, 'xFant') || supplierName;
  const supplierCnpj = extractTagValue(emitBlock, 'CNPJ') || extractTagValue(emitBlock, 'CPF');
  const totalValue = Number(extractTagValue(totalBlock, 'vNF') || 0) || 0;

  // Fallback de chave se o XML não tiver Id de 44 dígitos (ex: XML simplificado de teste)
  if (!nfeKey) {
    nfeKey = `NFE-${supplierCnpj || 'SEMCNPJ'}-${nfeSeries || '0'}-${nfeNumber || Date.now()}`;
  }

  const detRegex = /<(?:[a-zA-Z0-9_]+:)?det(?:\s+[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?det>/gi;
  const items: ParsedNfeItem[] = [];
  let match: RegExpExecArray | null;
  let index = 0;

  while ((match = detRegex.exec(xml)) !== null) {
    index += 1;
    const detBody = match[1];
    const prodBlock = extractTagBlock(detBody, 'prod') || detBody;

    const cProd = extractTagValue(prodBlock, 'cProd'); // Preserva zeros à esquerda!
    const xProd = extractTagValue(prodBlock, 'xProd');
    const cEAN = sanitizeGtin(extractTagValue(prodBlock, 'cEAN'));
    const cEANTrib = sanitizeGtin(extractTagValue(prodBlock, 'cEANTrib'));
    const ncm = extractTagValue(prodBlock, 'NCM').replace(/\D/g, '');
    const cest = extractTagValue(prodBlock, 'CEST').replace(/\D/g, '');
    const cfop = extractTagValue(prodBlock, 'CFOP').replace(/\D/g, '');
    const uCom = extractTagValue(prodBlock, 'uCom') || 'UN';
    const qCom = Number(extractTagValue(prodBlock, 'qCom') || 0) || 0;
    const vUnCom = Number(extractTagValue(prodBlock, 'vUnCom') || 0) || 0;
    const vProd = Number(extractTagValue(prodBlock, 'vProd') || 0) || Number((qCom * vUnCom).toFixed(2));

    if (!xProd && !cProd) continue;

    items.push({
      item_number: index,
      cProd,
      xProd,
      cEAN,
      cEANTrib,
      barcode: cEAN || cEANTrib || '',
      ncm,
      cest,
      cfop,
      uCom,
      qCom,
      vUnCom,
      vProd
    });
  }

  if (items.length === 0) {
    throw new Error('Nenhum item (<det>/<prod>) encontrado no XML da NF-e.');
  }

  return {
    nfe_key: nfeKey,
    nfe_number: nfeNumber,
    nfe_series: nfeSeries,
    issue_date: issueDate,
    supplier_name: supplierName || 'Fornecedor não identificado',
    supplier_fantasy_name: supplierFantasyName || supplierName || 'Fornecedor não identificado',
    supplier_cnpj: supplierCnpj,
    total_value: totalValue || Number(items.reduce((acc, i) => acc + i.vProd, 0).toFixed(2)),
    items
  };
}
