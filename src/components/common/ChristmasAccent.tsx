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
      title="Merry Christmas & Happy Holidays!"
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
 * Pure-CSS gentle falling snowflakes overlay (0% JS/canvas loop, zero CPU lag).
 * Uses ice-blue tint on light backgrounds and crisp frosty white on dark backgrounds.
 */
export const ChristmasSnowfall: React.FC<ChristmasSnowfallProps> = ({
  isDark = true,
  density = 'light',
}) => {
  if (!isChristmasSeason()) return null;

  const flakes = density === 'light' ? SNOWFLAKES.slice(0, 10) : SNOWFLAKES;

  return (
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
  );
};
