// src/components/ozzy/OzzyMascotBadge.tsx
import React from 'react';

export const OzzyAvatar: React.FC<{ size?: 'sm' | 'md' | 'lg' }> = ({ size = 'md' }) => {
  const dims = size === 'sm' ? 'w-7 h-7' : size === 'lg' ? 'w-12 h-12' : 'w-9 h-9';
  return (
    <div
      className={`${dims} rounded-xl bg-gradient-to-br from-red-600 via-red-700 to-zinc-950 border border-red-500/50 shadow-lg shadow-red-950/50 flex items-center justify-center shrink-0 select-none`}
      title="OZZY IA — Mascote Oficial Kombat Moto Peças"
    >
      <svg viewBox="0 0 40 40" className="w-[78%] h-[78%]" aria-label="Mascote Ozzy IA">
        {/* Capacete estilizado Kombat */}
        <path
          d="M8 22 C8 12, 14 7, 21 7 C29 7, 33 13, 33 21 L33 26 C33 30, 29 33, 24 33 L15 33 C10 33, 8 29, 8 22 Z"
          fill="#18181b"
          stroke="#ef4444"
          strokeWidth="2"
        />
        {/* Viseira luminosa */}
        <path
          d="M14 16 L30 16 C31 19, 30 23, 27 24 L15 24 C13 22, 13 18, 14 16 Z"
          fill="#dc2626"
        />
        {/* Olhos digitais da Ozzy */}
        <circle cx="19" cy="20" r="1.8" fill="#ffffff" />
        <circle cx="26" cy="20" r="1.8" fill="#ffffff" />
        {/* Faixa superior */}
        <path d="M16 9 L25 9" stroke="#f87171" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    </div>
  );
};

export default OzzyAvatar;
