import React from 'react';

/**
 * Automatically enables Christmas festive accents during December (month index 11).
 * Turns off cleanly on January 1 without needing manual code edits.
 */
export function isChristmasSeason(): boolean {
  return new Date().getMonth() === 11;
}

interface ChristmasLogoHatProps {
  className?: string;
  size?: 'xs' | 'sm';
}

/**
 * Miniature tilted Santa Hat + subtle snowflake glint placed on top-right
 * of the brand logo square. Designed with drop-shadow and crisp white trim
 * so it stays legible on both dark and light themes.
 */
export const ChristmasLogoHat: React.FC<ChristmasLogoHatProps> = ({
  className = '',
  size = 'sm',
}) => {
  if (!isChristmasSeason()) return null;

  const dims = size === 'xs' ? 'w-5 h-5 -top-2.5 -right-2' : 'w-6 h-6 -top-3 -right-2.5';

  return (
    <span
      className={`pointer-events-none select-none absolute z-20 inline-flex items-center justify-center drop-shadow-[0_2px_4px_rgba(0,0,0,0.4)] ${dims} ${className}`}
      style={{ animation: 'payslip-hat-sway 2.8s ease-in-out infinite' }}
      title="Merry Christmas"
      aria-hidden="true"
    >
      <style>{`
        @keyframes payslip-hat-sway {
          0%, 100% { transform: rotate(10deg) translateY(0px); }
          50% { transform: rotate(18deg) translateY(-1.5px); }
        }
      `}</style>
      <svg viewBox="0 0 32 32" fill="none" className="w-full h-full">
        {/* Red curved hat body */}
        <path
          d="M6 20C7 10 14 5 24 6C21 9 20 13 24 19Z"
          fill="#DC2626"
          stroke="#991B1B"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
        {/* Highlight stripe */}
        <path
          d="M10 16C11.5 11.5 15 8.5 20.5 8"
          stroke="#FCA5A5"
          strokeWidth="1.2"
          strokeLinecap="round"
          opacity="0.7"
        />
        {/* Fluffy white fur brim */}
        <rect
          x="4"
          y="18.5"
          width="21"
          height="5.5"
          rx="2.75"
          fill="#FFFFFF"
          stroke="#E2E8F0"
          strokeWidth="1"
        />
        {/* Pom-pom ball */}
        <circle
          cx="25.5"
          cy="7"
          r="3.2"
          fill="#FFFFFF"
          stroke="#E2E8F0"
          strokeWidth="1"
        />
      </svg>
    </span>
  );
};

interface ChristmasSnowfallProps {
  isDark?: boolean;
  density?: 'light' | 'normal';
}

const SNOWFLAKES = [
  { left: '4%', delay: '0s', duration: '11s', size: 14, opacity: 0.75 },
  { left: '12%', delay: '-3s', duration: '14s', size: 17, opacity: 0.65 },
  { left: '21%', delay: '-7s', duration: '12s', size: 13, opacity: 0.8 },
  { left: '30%', delay: '-2s', duration: '15s', size: 16, opacity: 0.6 },
  { left: '41%', delay: '-9s', duration: '10.5s', size: 14, opacity: 0.75 },
  { left: '52%', delay: '-4s', duration: '13s', size: 18, opacity: 0.62 },
  { left: '63%', delay: '-6s', duration: '11.5s', size: 13, opacity: 0.8 },
  { left: '72%', delay: '-1s', duration: '14.5s', size: 16, opacity: 0.65 },
  { left: '82%', delay: '-8s', duration: '12.5s', size: 15, opacity: 0.75 },
  { left: '91%', delay: '-5s', duration: '10s', size: 14, opacity: 0.7 },
  { left: '17%', delay: '-10s', duration: '16s', size: 12, opacity: 0.58 },
  { left: '46%', delay: '-11s', duration: '15.5s', size: 12, opacity: 0.6 },
  { left: '77%', delay: '-12s', duration: '13.5s', size: 13, opacity: 0.65 },
  { left: '96%', delay: '-2.5s', duration: '12s', size: 15, opacity: 0.7 },
];

/**
 * Flying Santa Claus on a reindeer-drawn sleigh (chariot) that launches from the
 * top-left logo corner and glides diagonally across the upper viewport in a
 * smooth sweeping arc. Works cleanly on both Light and Dark themes.
 */
export const ChristmasSantaSleigh: React.FC<{ isDark?: boolean }> = ({ isDark = true }) => {
  if (!isChristmasSeason()) return null;

  return (
    <div
      className="pointer-events-none fixed inset-0 z-[45] overflow-hidden select-none"
      aria-hidden="true"
    >
      <style>{`
        @keyframes payslip-santa-fly {
          0% {
            opacity: 0;
            transform: translate3d(0px, 10px, 0) scale(0.45) rotate(-14deg);
          }
          5% {
            opacity: 1;
            transform: translate3d(3vw, 2px, 0) scale(0.9) rotate(-12deg);
          }
          26% {
            opacity: 1;
            transform: translate3d(46vw, -16px, 0) scale(1) rotate(-8deg);
          }
          46% {
            opacity: 0.95;
            transform: translate3d(95vw, -34px, 0) scale(0.92) rotate(-11deg);
          }
          52%, 100% {
            opacity: 0;
            transform: translate3d(112vw, -44px, 0) scale(0.75) rotate(-14deg);
          }
        }
        @keyframes payslip-reindeer-gallop {
          0%, 100% { transform: translateY(0px) rotate(0deg); }
          50% { transform: translateY(-2.5px) rotate(-4deg); }
        }
        @keyframes payslip-trail-twinkle {
          0%, 100% { opacity: 0.35; transform: scale(0.85); }
          50% { opacity: 1; transform: scale(1.2); }
        }
      `}</style>

      <div
        style={{
          position: 'absolute',
          top: '34px',
          left: '44px',
          animation: 'payslip-santa-fly 14s cubic-bezier(0.22, 0.61, 0.36, 1) 0.5s infinite',
          willChange: 'transform, opacity',
          filter: isDark
            ? 'drop-shadow(0 3px 10px rgba(251, 191, 36, 0.35))'
            : 'drop-shadow(0 3px 8px rgba(15, 23, 42, 0.22))',
        }}
      >
        <div className="flex items-center gap-1">
          {/* Trailing Golden Stardust */}
          <svg
            width="38"
            height="20"
            viewBox="0 0 38 20"
            fill="none"
            style={{ animation: 'payslip-trail-twinkle 0.8s ease-in-out infinite' }}
          >
            <path d="M2 13 Q 18 11, 36 9" stroke="#FBBF24" strokeWidth="1.4" strokeDasharray="3 3" strokeLinecap="round" opacity="0.85" />
            <circle cx="8" cy="8" r="1.6" fill="#FDE047" />
            <circle cx="18" cy="14" r="1.3" fill="#F59E0B" />
            <circle cx="28" cy="6" r="1.8" fill="#FEF08A" />
          </svg>

          {/* Santa + Sleigh + Reindeer Chariot SVG (facing right) */}
          <svg width="118" height="42" viewBox="0 0 118 42" fill="none">
            {/* Golden Sleigh Runner */}
            <path
              d="M6 34 C 14 35, 34 35, 42 33 C 45 32, 47 29, 45 26"
              stroke="#F59E0B"
              strokeWidth="2.2"
              strokeLinecap="round"
            />
            <line x1="15" y1="30" x2="14" y2="34" stroke="#D97706" strokeWidth="1.6" />
            <line x1="33" y1="30" x2="34" y2="34" stroke="#D97706" strokeWidth="1.6" />

            {/* Sleigh Body */}
            <path
              d="M8 18 L 12 30 L 38 30 C 42 30, 44 25, 41 21 L 34 23 L 16 23 L 11 17 Z"
              fill="#DC2626"
              stroke="#7F1D1D"
              strokeWidth="1.2"
              strokeLinejoin="round"
            />
            <path d="M12 24 H 39" stroke="#FBBF24" strokeWidth="1.6" strokeLinecap="round" />

            {/* Gift Sack */}
            <circle cx="17" cy="18" r="4.5" fill="#15803D" stroke="#14532D" strokeWidth="1" />
            <circle cx="22" cy="19" r="3.5" fill="#EA580C" stroke="#9A3412" strokeWidth="1" />

            {/* Santa Claus inside Sleigh */}
            <circle cx="29" cy="17" r="4.2" fill="#EF4444" stroke="#991B1B" strokeWidth="1" />
            <circle cx="30" cy="11.5" r="3.1" fill="#FDBA74" />
            {/* Santa Beard */}
            <path d="M27.5 12.5 Q 30 17, 33 12.5 Z" fill="#FFFFFF" />
            {/* Santa Hat */}
            <path d="M26.5 10 C 28 5.5, 32 5, 34.5 7.5 L 32 9.5 Z" fill="#DC2626" />
            <rect x="26.5" y="9" width="7" height="2" rx="1" fill="#FFFFFF" />
            <circle cx="35" cy="7.5" r="1.3" fill="#FFFFFF" />

            {/* Harness Reins */}
            <path d="M40 22 Q 56 26, 74 17" stroke="#FBBF24" strokeWidth="1.1" opacity="0.9" />
            <path d="M40 25 Q 60 28, 92 18" stroke="#F59E0B" strokeWidth="1.1" opacity="0.75" />

            {/* Reindeer / Steed 1 (Back) */}
            <g style={{ animation: 'payslip-reindeer-gallop 0.45s ease-in-out infinite' }}>
              <ellipse cx="70" cy="22" rx="8.5" ry="4" fill="#92400E" stroke="#451A03" strokeWidth="1" />
              {/* Neck & Head */}
              <path d="M76 20 L 81 13 L 86 14 L 83 17 L 78 22 Z" fill="#92400E" stroke="#451A03" strokeWidth="0.9" />
              {/* Antlers */}
              <path d="M81 13 L 79 8 M81 10 L 83 9" stroke="#FDE68A" strokeWidth="1.1" strokeLinecap="round" />
              {/* Galloping Legs */}
              <path d="M63 24 L 58 30 M66 25 L 64 31 M75 24 L 80 29 M73 25 L 75 31" stroke="#78350F" strokeWidth="1.6" strokeLinecap="round" />
            </g>

            {/* Reindeer / Steed 2 (Lead with glowing nose) */}
            <g style={{ animation: 'payslip-reindeer-gallop 0.45s ease-in-out 0.15s infinite' }}>
              <ellipse cx="94" cy="19" rx="9" ry="4.2" fill="#B45309" stroke="#451A03" strokeWidth="1" />
              {/* Tail */}
              <path d="M85 18 L 82 16" stroke="#FDE68A" strokeWidth="1.5" strokeLinecap="round" />
              {/* Neck & Head */}
              <path d="M100 17 L 106 10 L 112 11.5 L 108 14.5 L 102 19 Z" fill="#B45309" stroke="#451A03" strokeWidth="0.9" />
              {/* Antlers */}
              <path d="M106 10 L 104 5 M106 7 L 108.5 5.5" stroke="#FDE68A" strokeWidth="1.2" strokeLinecap="round" />
              {/* Rudolph Red Nose */}
              <circle cx="112.5" cy="11.5" r="1.8" fill="#EF4444" />
              {/* Galloping Legs */}
              <path d="M87 21 L 81 27 M90 22 L 88 28 M99 21 L 106 26 M97 22 L 100 28" stroke="#78350F" strokeWidth="1.7" strokeLinecap="round" />
            </g>
          </svg>
        </div>
      </div>
    </div>
  );
};

/**
 * Pure-CSS gentle falling snowflakes overlay (0% JS/canvas loop, zero CPU lag).
 * Also renders the sweeping Santa sleigh chariot launched from the logo corner.
 * Uses ice-blue tint on light backgrounds and crisp frosty white on dark backgrounds.
 */
export const ChristmasSnowfall: React.FC<ChristmasSnowfallProps> = ({
  isDark = true,
  density = 'light',
}) => {
  if (!isChristmasSeason()) return null;

  const flakes = density === 'light' ? SNOWFLAKES.slice(0, 10) : SNOWFLAKES;

  return (
    <>
      <ChristmasSantaSleigh isDark={isDark} />
      <div
        className="pointer-events-none fixed inset-0 z-30 overflow-hidden select-none"
        aria-hidden="true"
      >
        <style>{`
        @keyframes payslip-snowfall {
          0% {
            transform: translate3d(0, -8vh, 0) rotate(0deg);
          }
          50% {
            transform: translate3d(14px, 50vh, 0) rotate(180deg);
          }
          100% {
            transform: translate3d(-10px, 108vh, 0) rotate(360deg);
          }
        }
      `}</style>
        {flakes.map((flake, idx) => (
          <span
            key={idx}
            style={{
              position: 'absolute',
              top: '-24px',
              left: flake.left,
              fontSize: `${flake.size}px`,
              opacity: flake.opacity,
              color: isDark ? '#BAE6FD' : '#0284C7',
              textShadow: isDark
                ? '0 0 6px rgba(186, 230, 253, 0.55)'
                : '0 0 4px rgba(14, 165, 233, 0.25)',
              animation: `payslip-snowfall ${flake.duration} linear infinite`,
              animationDelay: flake.delay,
              willChange: 'transform',
            }}
          >
            ❄
          </span>
        ))}
      </div>
    </>
  );
};
