'use client';

import { useCallback, useEffect, useState } from 'react';
import { Nav } from '@/components/nav';
import { CharacterCard } from '@/components/character-card';
import { Pagination } from '@/components/pagination';
import { Button } from '@/components/button';
import { apiFetch } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import type { Character } from '@/lib/types';

export default function CharactersPage() {
  const { user } = useAuth();
  const [characters, setCharacters] = useState<Character[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);

  const isAdmin = user?.role === 'ADMIN' || user?.role === 'MODERATOR';

  const fetchCharacters = useCallback(async (cursor?: string, reset = false) => {
    setLoading(true);
    const params = new URLSearchParams();
    if (cursor) params.set('cursor', cursor);
    params.set('limit', '12');

    const qs = params.toString();
    const res = await apiFetch<Character[]>(`/characters${qs ? `?${qs}` : ''}`);

    if (res.ok) {
      setCharacters((prev) => (reset ? res.data : [...prev, ...res.data]));
      setNextCursor(res.meta?.nextCursor);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    fetchCharacters(undefined, true);
  }, [fetchCharacters]);

  return (
    <>
      <Nav />
      <main className="mx-auto max-w-5xl px-4 py-8">
        <div className="mb-8 flex items-center justify-between">
          <h1 className="text-3xl font-black tracking-tight">
            <span className="text-fuchsia-400">Character</span>{' '}
            <span className="text-zinc-100">Gallery</span>
          </h1>
          {isAdmin && (
            <a href="/admin/characters/new">
              <Button variant="primary" size="sm">
                + New Character
              </Button>
            </a>
          )}
        </div>

        {/* Grid */}
        {!loading && characters.length === 0 ? (
          <div className="py-20 text-center">
            <p className="text-lg text-zinc-500">No characters yet.</p>
            <p className="mt-2 text-sm text-zinc-600">Characters are added by the admin team. Check back soon!</p>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {characters.map((c) => (
              <CharacterCard key={c.id} character={c} />
            ))}
            {loading &&
              Array.from({ length: 3 }).map((_, i) => (
                <div
                  key={`skeleton-${i}`}
                  className="h-28 animate-pulse rounded-2xl border border-zinc-800 bg-zinc-900/40"
                />
              ))}
          </div>
        )}

        <Pagination
          nextCursor={nextCursor}
          loading={loading}
          onLoadMore={(cursor) => fetchCharacters(cursor)}
        />
      </main>
    </>
  );
}
