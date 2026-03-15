'use client';

import type { CharacterStats } from '@/lib/types';

// ── Config ──────────────────────────────────────────────────────

const STAT_LABELS: { key: keyof CharacterStats; label: string }[] = [
  { key: 'power', label: 'PWR' },
  { key: 'speed', label: 'SPD' },
  { key: 'range', label: 'RNG' },
  { key: 'durability', label: 'DUR' },
  { key: 'precision', label: 'PRC' },
];

const SIZE = 200;
const CENTER = SIZE / 2;
const MAX_RADIUS = 80;
const LABEL_OFFSET = 16;

// ── Geometry helpers ────────────────────────────────────────────

function polarToCartesian(angle: number, radius: number) {
  // Start from top (-90 degrees)
  const rad = ((angle - 90) * Math.PI) / 180;
  return {
    x: CENTER + radius * Math.cos(rad),
    y: CENTER + radius * Math.sin(rad),
  };
}

function polygonPoints(values: number[]): string {
  const n = values.length;
  return values
    .map((v, i) => {
      const angle = (360 / n) * i;
      const radius = (v / 100) * MAX_RADIUS;
      const { x, y } = polarToCartesian(angle, radius);
      return `${x},${y}`;
    })
    .join(' ');
}

function gridPolygon(scale: number): string {
  const n = STAT_LABELS.length;
  return Array.from({ length: n })
    .map((_, i) => {
      const angle = (360 / n) * i;
      const { x, y } = polarToCartesian(angle, MAX_RADIUS * scale);
      return `${x},${y}`;
    })
    .join(' ');
}

// ── Component ───────────────────────────────────────────────────

export interface StatRadarProps {
  stats: CharacterStats;
  className?: string;
}

export function StatRadar({ stats, className = '' }: StatRadarProps) {
  const values = STAT_LABELS.map((s) => stats[s.key]);
  const n = STAT_LABELS.length;

  return (
    <div className={`flex justify-center ${className}`}>
      <svg viewBox={`0 0 ${SIZE} ${SIZE}`} className="h-52 w-52">
        {/* Grid lines */}
        {[0.2, 0.4, 0.6, 0.8, 1].map((scale) => (
          <polygon
            key={scale}
            points={gridPolygon(scale)}
            fill="none"
            stroke="currentColor"
            strokeWidth="0.5"
            className="text-zinc-700"
          />
        ))}

        {/* Axis lines */}
        {STAT_LABELS.map((_, i) => {
          const angle = (360 / n) * i;
          const { x, y } = polarToCartesian(angle, MAX_RADIUS);
          return (
            <line
              key={i}
              x1={CENTER}
              y1={CENTER}
              x2={x}
              y2={y}
              stroke="currentColor"
              strokeWidth="0.5"
              className="text-zinc-700"
            />
          );
        })}

        {/* Data polygon */}
        <polygon
          points={polygonPoints(values)}
          fill="url(#radarGradient)"
          stroke="url(#radarStroke)"
          strokeWidth="2"
          className="drop-shadow-lg"
        />

        {/* Data points */}
        {values.map((v, i) => {
          const angle = (360 / n) * i;
          const radius = (v / 100) * MAX_RADIUS;
          const { x, y } = polarToCartesian(angle, radius);
          return (
            <circle
              key={i}
              cx={x}
              cy={y}
              r="3"
              className="fill-violet-400"
            />
          );
        })}

        {/* Labels */}
        {STAT_LABELS.map((s, i) => {
          const angle = (360 / n) * i;
          const { x, y } = polarToCartesian(angle, MAX_RADIUS + LABEL_OFFSET);
          return (
            <text
              key={s.key}
              x={x}
              y={y}
              textAnchor="middle"
              dominantBaseline="central"
              className="fill-zinc-400 text-[10px] font-bold"
            >
              {s.label}
            </text>
          );
        })}

        {/* Gradient definitions */}
        <defs>
          <linearGradient id="radarGradient" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="rgb(139,92,246)" stopOpacity="0.25" />
            <stop offset="100%" stopColor="rgb(217,70,239)" stopOpacity="0.15" />
          </linearGradient>
          <linearGradient id="radarStroke" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="rgb(139,92,246)" />
            <stop offset="100%" stopColor="rgb(217,70,239)" />
          </linearGradient>
        </defs>
      </svg>
    </div>
  );
}
