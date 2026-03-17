'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/button';
import { Pagination } from '@/components/pagination';
import { apiFetch } from '@/lib/api-client';
import type { CharacterDetail } from '@/lib/types';

// ── Constants ─────────────────────────────────────────────────────

const visibilityBadge: Record<string, string> = {
  public: 'bg-emerald-500/20 text-emerald-400',
  unlisted: 'bg-amber-500/20 text-amber-400',
  private: 'bg-zinc-600/20 text-zinc-400',
};

// ── Component ─────────────────────────────────────────────────────

export default function AdminCharactersPage() {
  const [characters, setCharacters] = useState<CharacterDetail[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const searchTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchCharacters = useCallback(
    async (cursor?: string, reset = false) => {
      setLoading(true);
      const params = new URLSearchParams();
      if (cursor) params.set('cursor', cursor);
      params.set('limit', '12');
      if (search.trim()) params.set('q', search.trim());

      const res = await apiFetch<CharacterDetail[]>(
        `/admin/characters?${params.toString()}`,
      );

      // Fallback to public endpoint if admin endpoint not available
      if (!res.ok) {
        const fallbackRes = await apiFetch<CharacterDetail[]>(
          `/characters?${params.toString()}`,
        );
        if (fallbackRes.ok) {
          setCharacters((prev) =>
            reset ? fallbackRes.data : [...prev, ...fallbackRes.data],
          );
          setNextCursor(fallbackRes.meta?.nextCursor);
        }
      } else {
        setCharacters((prev) =>
          reset ? res.data : [...prev, ...res.data],
        );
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

  async function handleDelete(id: string) {
    setActionError(null);
    const res = await apiFetch(`/admin/characters/${id}`, {
      method: 'DELETE',
      headers: { 'X-Confirm-Action': 'true' },
    });
    if (res.ok) {
      setCharacters((prev) => prev.filter((c) => c.id !== id));
      setDeleteConfirm(null);
    } else if (!res.ok) {
      setActionError(res.error.message);
    }
  }

  return (
    <div>
      {/* Header */}
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-xl font-black text-zinc-100">Character Management</h1>
        <a href="/admin/characters/new">
          <Button variant="primary" size="sm">
            + Add Character
          </Button>
        </a>
      </div>

      {/* Search */}
      <div className="mb-6">
        <input
          type="text"
          value={search}
          onChange={(e) => handleSearchChange(e.target.value)}
          placeholder="Search characters by name..."
          className="w-full rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-2.5 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50 sm:max-w-md"
        />
      </div>

      {/* Action error */}
      {actionError && (
        <div className="mb-4 rounded-xl border border-red-500/20 bg-red-500/5 px-4 py-3">
          <p className="text-sm text-red-400">{actionError}</p>
        </div>
      )}

      {/* Character grid */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {characters.map((c) => (
          <div
            key={c.id}
            className="group relative rounded-2xl border border-zinc-800 bg-zinc-900/60 p-4 transition-all hover:border-zinc-700 hover:bg-zinc-900/80"
          >
            <div className="flex items-start gap-3">
              {/* Avatar */}
              {c.imageUrl ? (
                <img
                  src={c.imageUrl}
                  alt={c.name}
                  className="h-14 w-14 shrink-0 rounded-xl object-cover ring-2 ring-zinc-700"
                />
              ) : (
                <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-zinc-800 text-xl font-bold text-zinc-500 ring-2 ring-zinc-700">
                  {c.name.charAt(0).toUpperCase()}
                </div>
              )}

              <div className="min-w-0 flex-1">
                <h3 className="truncate text-sm font-bold text-zinc-100">
                  {c.name}
                </h3>
                <p className="mt-0.5 line-clamp-1 text-xs text-zinc-400">
                  {c.tagline}
                </p>

                {/* Badges */}
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <span
                    className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                      visibilityBadge[c.visibility] ?? visibilityBadge.public
                    }`}
                  >
                    {c.visibility}
                  </span>
                  {c.isOriginalConfirmed && (
                    <span className="inline-block rounded-full bg-violet-500/20 px-2 py-0.5 text-[10px] font-bold uppercase text-violet-400">
                      Original
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Stats preview */}
            {c.stats && (
              <div className="mt-3 grid grid-cols-5 gap-1 text-center">
                {(['power', 'speed', 'range', 'durability', 'precision'] as const).map(
                  (key) => (
                    <div key={key}>
                      <p className="text-[10px] uppercase text-zinc-600">
                        {key.slice(0, 3)}
                      </p>
                      <p className="text-xs font-semibold text-zinc-300">
                        {c.stats[key]}
                      </p>
                    </div>
                  ),
                )}
              </div>
            )}

            {/* Match stats */}
            <div className="mt-3 flex gap-3 text-xs text-zinc-500">
              <span>{c.matchCount} matches</span>
              <span>{c.winCount} wins</span>
            </div>

            {/* Actions */}
            <div className="mt-3 flex gap-2 border-t border-zinc-800 pt-3">
              <a href={`/admin/characters/${c.id}/edit`} className="flex-1">
                <Button variant="secondary" size="sm" className="w-full">
                  Edit
                </Button>
              </a>
              {deleteConfirm === c.id ? (
                <div className="flex gap-1">
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={() => handleDelete(c.id)}
                  >
                    Confirm
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setDeleteConfirm(null)}
                  >
                    Cancel
                  </Button>
                </div>
              ) : (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setDeleteConfirm(c.id)}
                >
                  Delete
                </Button>
              )}
            </div>
          </div>
        ))}

        {/* Loading skeletons */}
        {loading &&
          characters.length === 0 &&
          Array.from({ length: 6 }).map((_, i) => (
            <div
              key={`skeleton-${i}`}
              className="h-48 animate-pulse rounded-2xl border border-zinc-800 bg-zinc-900/40"
            />
          ))}
      </div>

      {/* Empty state */}
      {!loading && characters.length === 0 && (
        <div className="py-16 text-center">
          <p className="text-sm text-zinc-500">
            {search.trim()
              ? 'No characters found matching your search.'
              : 'No characters yet. Create the first one!'}
          </p>
        </div>
      )}

      <Pagination
        nextCursor={nextCursor}
        loading={loading}
        onLoadMore={(cursor) => fetchCharacters(cursor)}
      />
    </div>
  );
}
