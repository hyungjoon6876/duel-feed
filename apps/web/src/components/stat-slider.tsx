'use client';

export interface StatSliderProps {
  label: string;
  value: number;
  onChange: (value: number) => void;
}

export function StatSlider({ label, value, onChange }: StatSliderProps) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between">
        <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
          {label}
        </label>
        <span className="text-sm font-bold text-zinc-200">{value}</span>
      </div>
      <input
        type="range"
        min={0}
        max={100}
        step={1}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full cursor-pointer accent-violet-500"
        style={{
          background: `linear-gradient(to right, rgb(139,92,246) 0%, rgb(139,92,246) ${value}%, rgb(63,63,70) ${value}%, rgb(63,63,70) 100%)`,
          height: '6px',
          borderRadius: '9999px',
          WebkitAppearance: 'none',
          appearance: 'none',
        }}
      />
    </div>
  );
}
