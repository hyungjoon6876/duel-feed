'use client';

import type { CharacterDetail, CharacterStats } from '@/lib/types';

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

// ── Props ────────────────────────────────────────────────────────

export interface VsPreviewProps {
  characterA: CharacterDetail;
  characterB: CharacterDetail;
  onClearA?: () => void;
  onClearB?: () => void;
}

// ── Character Panel ──────────────────────────────────────────────

function CharacterPanel({
  character,
  side,
  onClear,
}: {
  character: CharacterDetail;
  side: 'left' | 'right';
  onClear?: () => void;
}) {
  return (
    <div
      className={[
        'flex flex-1 flex-col items-center gap-3 p-4',
        side === 'left' ? 'sm:items-end sm:text-right' : 'sm:items-start sm:text-left',
      ].join(' ')}
    >
      {/* Avatar */}
      <div className="relative">
        {character.imageUrl ? (
          <img
            src={character.imageUrl}
            alt={character.name}
            className={[
              'h-20 w-20 rounded-xl object-cover ring-2 sm:h-24 sm:w-24',
              side === 'left'
                ? 'ring-violet-500/50'
                : 'ring-fuchsia-500/50',
            ].join(' ')}
          />
        ) : (
          <div
            className={[
              'flex h-20 w-20 items-center justify-center rounded-xl bg-zinc-800 text-3xl font-bold text-zinc-400 ring-2 sm:h-24 sm:w-24',
              side === 'left'
                ? 'ring-violet-500/50'
                : 'ring-fuchsia-500/50',
            ].join(' ')}
          >
            {character.name.charAt(0).toUpperCase()}
          </div>
        )}
        {onClear && (
          <button
            type="button"
            onClick={onClear}
            className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-zinc-700 text-zinc-300 transition-colors hover:bg-red-500 hover:text-white"
            aria-label={`Remove ${character.name}`}
          >
            <svg className="h-3 w-3" viewBox="0 0 20 20" fill="currentColor">
              <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
            </svg>
          </button>
        )}
      </div>

      {/* Name */}
      <h3
        className={[
          'text-lg font-black',
          side === 'left' ? 'text-violet-300' : 'text-fuchsia-300',
        ].join(' ')}
      >
        {character.name}
      </h3>

      {/* Quick stats */}
      {character.stats && (
        <div className="flex flex-wrap justify-center gap-x-3 gap-y-0.5 text-xs text-zinc-500">
          {STAT_LABELS.map((s) => (
            <span key={s.key}>
              {s.label}: <span className="font-semibold text-zinc-300">{character.stats[s.key]}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Overlay Radar ────────────────────────────────────────────────

function OverlayRadar({
  statsA,
  statsB,
}: {
  statsA: CharacterStats;
  statsB: CharacterStats;
}) {
  const valuesA = STAT_LABELS.map((s) => statsA[s.key]);
  const valuesB = STAT_LABELS.map((s) => statsB[s.key]);
  const n = STAT_LABELS.length;

  return (
    <div className="flex justify-center">
      <svg viewBox={`0 0 ${SIZE} ${SIZE}`} className="h-44 w-44 sm:h-52 sm:w-52">
        {/* Grid */}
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

        {/* Axes */}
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

        {/* Character A polygon */}
        <polygon
          points={polygonPoints(valuesA)}
          fill="rgba(139,92,246,0.2)"
          stroke="rgb(139,92,246)"
          strokeWidth="2"
        />

        {/* Character B polygon */}
        <polygon
          points={polygonPoints(valuesB)}
          fill="rgba(217,70,239,0.15)"
          stroke="rgb(217,70,239)"
          strokeWidth="2"
        />

        {/* Data points A */}
        {valuesA.map((v, i) => {
          const angle = (360 / n) * i;
          const radius = (v / 100) * MAX_RADIUS;
          const { x, y } = polarToCartesian(angle, radius);
          return <circle key={`a-${i}`} cx={x} cy={y} r="2.5" className="fill-violet-400" />;
        })}

        {/* Data points B */}
        {valuesB.map((v, i) => {
          const angle = (360 / n) * i;
          const radius = (v / 100) * MAX_RADIUS;
          const { x, y } = polarToCartesian(angle, radius);
          return <circle key={`b-${i}`} cx={x} cy={y} r="2.5" className="fill-fuchsia-400" />;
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
      </svg>
    </div>
  );
}

// ── Main Component ───────────────────────────────────────────────

export function VsPreview({
  characterA,
  characterB,
  onClearA,
  onClearB,
}: VsPreviewProps) {
  const bothHaveStats = characterA.stats && characterB.stats;

  return (
    <div className="overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900/60">
      {/* Character panels */}
      <div className="flex flex-col items-stretch sm:flex-row">
        {/* Left */}
        <CharacterPanel character={characterA} side="left" onClear={onClearA} />

        {/* VS badge */}
        <div className="flex shrink-0 items-center justify-center px-4 py-2 sm:py-0">
          <span className="bg-gradient-to-r from-violet-400 to-fuchsia-400 bg-clip-text text-3xl font-black tracking-widest text-transparent sm:text-4xl">
            VS
          </span>
        </div>

        {/* Right */}
        <CharacterPanel character={characterB} side="right" onClear={onClearB} />
      </div>

      {/* Overlay radar comparison */}
      {bothHaveStats && (
        <div className="border-t border-zinc-800 px-4 py-4">
          <div className="mb-2 flex items-center justify-center gap-4 text-xs">
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2 w-2 rounded-full bg-violet-500" />
              <span className="text-zinc-400">{characterA.name}</span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="inline-block h-2 w-2 rounded-full bg-fuchsia-500" />
              <span className="text-zinc-400">{characterB.name}</span>
            </span>
          </div>
          <OverlayRadar statsA={characterA.stats} statsB={characterB.stats} />
        </div>
      )}
    </div>
  );
}
