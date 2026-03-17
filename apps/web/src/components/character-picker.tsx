'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import type { CharacterDetail } from '@/lib/types';

// ── Props ────────────────────────────────────────────────────────

export interface CharacterPickerProps {
  onSelect: (character: CharacterDetail) => void;
  selectedIds: string[];
  excludeId?: string;
}

// ── Component ────────────────────────────────────────────────────

export function CharacterPicker({
  onSelect,
  selectedIds,
  excludeId,
}: CharacterPickerProps) {
  const [characters, setCharacters] = useState<CharacterDetail[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');

  const searchTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchCharacters = useCallback(
    async (cursor?: string, reset = false) => {
      setLoading(true);
      const params = new URLSearchParams();
      if (cursor) params.set('cursor', cursor);
      params.set('limit', '12');
      params.set('visibility', 'public');
      if (search.trim()) params.set('q', search.trim());

      const res = await apiFetch<CharacterDetail[]>(
        `/characters?${params.toString()}`,
      );
      if (res.ok) {
        setCharacters((prev) => (reset ? res.data : [...prev, ...res.data]));
        setNextCursor(res.meta?.nextCursor);
      }
      setLoading(false);
    },
    [search],
  );

  useEffect(() => {
    fetchCharacters(undefined, true);
  }, [fetchCharacters]);

  function handleSearchChange(value: string) {
    setSearch(value);
    if (searchTimeoutRef.current) {
      clearTimeout(searchTimeoutRef.current);
    }
    searchTimeoutRef.current = setTimeout(() => {
      // fetchCharacters triggers via dependency on `search`
    }, 300);
  }

  const visibleCharacters = characters.filter((c) => c.id !== excludeId);

  return (
    <div>
      {/* Search */}
      <div className="mb-4">
        <input
          type="text"
          value={search}
          onChange={(e) => handleSearchChange(e.target.value)}
          placeholder="Search characters..."
          className="w-full rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-2.5 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50"
        />
      </div>

      {/* Grid */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {visibleCharacters.map((c) => {
          const isSelected = selectedIds.includes(c.id);
          return (
            <button
              key={c.id}
              type="button"
              onClick={() => !isSelected && onSelect(c)}
              disabled={isSelected}
              className={[
                'group relative flex flex-col items-center gap-2 rounded-xl border p-3 text-center transition-all',
                isSelected
                  ? 'border-violet-500/60 bg-violet-500/10 opacity-60'
                  : 'border-zinc-800 bg-zinc-900/60 hover:border-violet-500/40 hover:bg-zinc-900/80 hover:shadow-lg hover:shadow-violet-500/5',
              ].join(' ')}
            >
              {/* Checkmark for selected */}
              {isSelected && (
                <div className="absolute right-2 top-2 flex h-5 w-5 items-center justify-center rounded-full bg-violet-500">
                  <svg className="h-3 w-3 text-white" viewBox="0 0 20 20" fill="currentColor">
                    <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                  </svg>
                </div>
              )}

              {/* Avatar */}
              {c.imageUrl ? (
                <img
                  src={c.imageUrl}
                  alt={c.name}
                  className="h-16 w-16 rounded-xl object-cover ring-2 ring-zinc-700 transition-all group-hover:ring-violet-500/40"
                />
              ) : (
                <div className="flex h-16 w-16 items-center justify-center rounded-xl bg-zinc-800 text-xl font-bold text-zinc-500 ring-2 ring-zinc-700 transition-all group-hover:ring-violet-500/40">
                  {c.name.charAt(0).toUpperCase()}
                </div>
              )}

              {/* Name */}
              <p className="line-clamp-1 text-sm font-semibold text-zinc-200 transition-colors group-hover:text-violet-300">
                {c.name}
              </p>

              {/* Mini stats */}
              {c.stats && (
                <div className="flex gap-1 text-[10px] text-zinc-500">
                  <span>P:{c.stats.power}</span>
                  <span>S:{c.stats.speed}</span>
                  <span>D:{c.stats.durability}</span>
                </div>
              )}
            </button>
          );
        })}

        {/* Loading skeletons */}
        {loading &&
          characters.length === 0 &&
          Array.from({ length: 8 }).map((_, i) => (
            <div
              key={`skeleton-${i}`}
              className="h-32 animate-pulse rounded-xl border border-zinc-800 bg-zinc-900/40"
            />
          ))}
      </div>

      {/* Empty state */}
      {!loading && visibleCharacters.length === 0 && (
        <div className="py-12 text-center">
          <p className="text-sm text-zinc-500">
            {search.trim()
              ? 'No characters match your search.'
              : 'No characters available.'}
          </p>
        </div>
      )}

      {/* Load more */}
      {nextCursor && (
        <div className="mt-4 flex justify-center">
          <button
            type="button"
            onClick={() => fetchCharacters(nextCursor)}
            disabled={loading}
            className="rounded-xl bg-zinc-800 px-5 py-2 text-sm font-semibold text-zinc-300 transition-colors hover:bg-zinc-700 hover:text-zinc-100 disabled:opacity-50"
          >
            {loading ? 'Loading...' : 'Load More'}
          </button>
        </div>
      )}
    </div>
  );
}
