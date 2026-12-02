import React, { useState } from 'react';
import { Copy, Check, ExternalLink } from 'lucide-react';

export function sanitizePlate(raw?: string | null): string {
  if (!raw) return '';
  return raw.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 7);
}

export function formatPlateDisplay(raw?: string | null): string {
  const clean = sanitizePlate(raw);
  if (clean.length <= 3) return clean;
  return `${clean.slice(0, 3)} ${clean.slice(3)}`;
}

/**
 * Extrai uma placa válida (Mercosul ABC1D23 ou antiga ABC1234 / ABC-1234)
 * de strings compostas como "Honda CG 160 (ABC1D23) - KM: 12000" ou "Placa ABC1D23".
 */
export function extractPlateFromText(text?: string | null): string | null {
  if (!text) return null;
  const match = text.toUpperCase().match(/\b([A-Z]{3})[-\s]?([0-9][A-Z0-9][0-9]{2})\b/);
  if (!match) return null;
  return `${match[1]}${match[2]}`;
}

export interface MercosulPlateProps {
  value?: string | null;
  onChange?: (cleanPlate: string) => void;
  editable?: boolean;
  showActions?: boolean;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  placeholder?: string;
  className?: string;
  autoFocus?: boolean;
}

const BrazilFlagSVG: React.FC<{ className?: string }> = ({ className = 'w-6 h-4' }) => (
  <svg
    viewBox="0 0 28 20"
    className={`${className} rounded-[2px] shadow-xs shrink-0`}
    aria-label="Bandeira do Brasil"
  >
    <rect width="28" height="20" fill="#009c3b" />
    <polygon points="14,2.2 25.2,10 14,17.8 2.8,10" fill="#ffdf00" />
    <circle cx="14" cy="10" r="4.3" fill="#002776" />
    <path
      d="M10.1,9.3 Q14,7.8 17.9,10.6"
      fill="none"
      stroke="#ffffff"
      strokeWidth="0.9"
      strokeLinecap="round"
    />
  </svg>
);

const SIZE_CONFIG = {
  xs: {
    container: 'w-[96px] h-[34px] border-[1.5px] rounded-[5px]',
    header: 'h-[10px] px-1',
    mercosul: 'text-[4.5px] tracking-tight',
    brasil: 'text-[6px] tracking-[0.12em]',
    flag: 'w-[10px] h-[7px]',
    br: 'text-[5.5px] left-1 bottom-[1px]',
    text: 'text-[11px] tracking-[0.08em]',
    bodyPad: 'pt-[1px]'
  },
  sm: {
    container: 'w-[126px] h-[44px] border-[2px] rounded-[6px]',
    header: 'h-[13px] px-1.5',
    mercosul: 'text-[5.5px] tracking-tight',
    brasil: 'text-[7.5px] tracking-[0.14em]',
    flag: 'w-[13px] h-[9px]',
    br: 'text-[7px] left-1.5 bottom-[1.5px]',
    text: 'text-[14px] tracking-[0.09em]',
    bodyPad: 'pt-[1px]'
  },
  md: {
    container: 'w-[172px] h-[60px] border-[2.5px] rounded-[8px]',
    header: 'h-[18px] px-2',
    mercosul: 'text-[7px] tracking-tight',
    brasil: 'text-[10px] tracking-[0.16em]',
    flag: 'w-[18px] h-[12px]',
    br: 'text-[9px] left-2 bottom-[2px]',
    text: 'text-[20px] tracking-[0.1em]',
    bodyPad: 'pt-[2px]'
  },
  lg: {
    container: 'w-full max-w-[360px] h-[112px] sm:h-[125px] border-[3.5px] rounded-[11px]',
    header: 'h-[30px] sm:h-[34px] px-3 sm:px-3.5',
    mercosul: 'text-[9px] sm:text-[10px] tracking-wider',
    brasil: 'text-[15px] sm:text-[18px] tracking-[0.16em]',
    flag: 'w-[28px] h-[19px] sm:w-[32px] sm:h-[22px]',
    br: 'text-[14px] sm:text-[16px] left-2.5 sm:left-3 bottom-1.5',
    text: 'text-[34px] sm:text-[44px] tracking-[0.12em]',
    bodyPad: 'pb-1'
  }
} as const;

export const MercosulPlate: React.FC<MercosulPlateProps> = ({
  value = '',
  onChange,
  editable = false,
  showActions = false,
  size = editable ? 'lg' : 'sm',
  placeholder = 'ABC1D23',
  className = '',
  autoFocus = false
}) => {
  const [copied, setCopied] = useState(false);
  const cfg = SIZE_CONFIG[size];
  const cleanValue = sanitizePlate(value);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!onChange) return;
    onChange(sanitizePlate(e.target.value));
  };

  const handleCopy = async () => {
    if (!cleanValue) return;
    try {
      await navigator.clipboard.writeText(cleanValue);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = cleanValue;
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleConsultar = () => {
    window.open('https://buscaplacas.com.br/', '_blank', 'noopener,noreferrer');
  };

  return (
    <div className={`inline-flex flex-col items-center ${editable ? 'w-full' : ''} ${className}`}>
      {/* Representação Visual da Placa Mercosul */}
      <div
        className={`relative flex flex-col overflow-hidden bg-white border-black shadow-md select-none ${cfg.container} ${
          editable ? 'focus-within:ring-2 focus-within:ring-red-500/70 focus-within:shadow-lg transition-all' : ''
        }`}
        title={cleanValue ? `Placa ${formatPlateDisplay(cleanValue)}` : 'Sem placa'}
      >
        {/* Faixa Superior Azul Oficial Mercosul */}
        <div
          className={`flex items-center justify-between bg-[#003399] text-white shrink-0 ${cfg.header}`}
        >
          <span className={`font-bold uppercase leading-none opacity-95 ${cfg.mercosul}`}>
            MERCOSUL
          </span>
          <span className={`font-black uppercase leading-none ${cfg.brasil}`}>
            BRASIL
          </span>
          <BrazilFlagSVG className={cfg.flag} />
        </div>

        {/* Corpo Branco da Placa */}
        <div className={`relative flex-1 flex items-center justify-center bg-white ${cfg.bodyPad}`}>
          {/* Identificação BR canto inferior esquerdo */}
          <span
            className={`absolute font-black text-black leading-none pointer-events-none select-none ${cfg.br}`}
          >
            BR
          </span>

          {editable ? (
            <input
              type="text"
              inputMode="text"
              autoComplete="off"
              spellCheck={false}
              maxLength={8}
              autoFocus={autoFocus}
              placeholder={placeholder}
              value={cleanValue}
              onChange={handleInputChange}
              aria-label="Placa da motocicleta"
              className={`w-full h-full bg-transparent border-0 outline-none focus:ring-0 text-center font-black uppercase text-[#1c1c1c] placeholder:text-slate-300 font-sans px-6 ${cfg.text}`}
            />
          ) : (
            <span
              className={`font-black uppercase text-[#1c1c1c] leading-none font-sans select-text ${cfg.text}`}
            >
              {cleanValue ? formatPlateDisplay(cleanValue) : '---'}
            </span>
          )}
        </div>
      </div>

      {/* Botões de Consulta abaixo da placa */}
      {showActions && (
        <div className="w-full max-w-[360px] grid grid-cols-2 gap-2.5 mt-3">
          <button
            type="button"
            onClick={handleCopy}
            disabled={!cleanValue}
            className="flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 hover:border-red-500/60 text-white text-xs font-extrabold tracking-wide uppercase transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {copied ? (
              <>
                <Check size={14} className="text-emerald-400" />
                <span className="text-emerald-400">Placa Copiada</span>
              </>
            ) : (
              <>
                <Copy size={14} className="text-red-500" />
                <span>Copiar Placa</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleConsultar}
            className="flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-extrabold tracking-wide uppercase transition-all cursor-pointer shadow-md shadow-red-950/40"
          >
            <ExternalLink size={14} />
            <span>Consultar Placa / FIPE</span>
          </button>
        </div>
      )}
    </div>
  );
};

export default MercosulPlate;
