'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Nav } from '@/components/nav';
import { Card } from '@/components/card';
import { Button } from '@/components/button';
import { Pagination } from '@/components/pagination';
import { apiFetch } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import type { Character } from '@/lib/types';

export default function MyCharactersPage() {
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();

  const [characters, setCharacters] = useState<Character[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!authLoading && !user) {
      router.replace('/login');
    }
  }, [user, authLoading, router]);

  const fetchCharacters = useCallback(async (cursor?: string, reset = false) => {
    if (!user) return;
    setLoading(true);
    const params = new URLSearchParams();
    if (cursor) params.set('cursor', cursor);
    params.set('limit', '20');
    params.set('creatorId', user.id);

    const qs = params.toString();
    const res = await apiFetch<Character[]>(`/characters?${qs}`);

    if (res.ok) {
      setCharacters((prev) => (reset ? res.data : [...prev, ...res.data]));
      setNextCursor(res.meta?.nextCursor);
    }
    setLoading(false);
  }, [user]);

  useEffect(() => {
    if (user) fetchCharacters(undefined, true);
  }, [fetchCharacters, user]);

  if (authLoading || !user) {
    return (
      <>
        <Nav />
        <main className="mx-auto max-w-3xl px-4 py-12">
          <div className="h-48 animate-pulse rounded-2xl bg-zinc-900/40" />
        </main>
      </>
    );
  }

  return (
    <>
      <Nav />
      <main className="mx-auto max-w-3xl px-4 py-8">
        <div className="mb-6 flex items-center gap-2 text-sm text-zinc-500">
          <a href="/me" className="hover:text-zinc-300">Profile</a>
          <span className="text-zinc-700">/</span>
          <span className="text-zinc-300">My Characters</span>
        </div>

        <div className="mb-6 flex items-center justify-between">
          <h1 className="text-2xl font-black text-zinc-100">My Characters</h1>
          <a href="/characters/new">
            <Button variant="primary" size="sm">+ New</Button>
          </a>
        </div>

        {!loading && characters.length === 0 ? (
          <div className="py-16 text-center">
            <p className="text-zinc-500">You haven&apos;t created any characters yet.</p>
            <a href="/characters/new" className="mt-2 inline-block text-sm text-violet-400 hover:underline">
              Create your first character
            </a>
          </div>
        ) : (
          <div className="space-y-3">
            {characters.map((c) => (
              <Card key={c.id} className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-3 min-w-0">
                  {c.imageUrl ? (
                    <img
                      src={c.imageUrl}
                      alt={c.name}
                      className="h-10 w-10 shrink-0 rounded-lg object-cover"
                    />
                  ) : (
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-zinc-800 text-sm font-bold text-zinc-500">
                      {c.name.charAt(0).toUpperCase()}
                    </div>
                  )}
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-zinc-100">{c.name}</p>
                    <p className="truncate text-xs text-zinc-500">{c.tagline}</p>
                  </div>
                </div>
                <a href={`/characters/${c.id}/edit`}>
                  <Button variant="ghost" size="sm">Edit</Button>
                </a>
              </Card>
            ))}

            {loading && (
              <div className="space-y-3">
                {Array.from({ length: 3 }).map((_, i) => (
                  <div key={i} className="h-16 animate-pulse rounded-2xl bg-zinc-900/40" />
                ))}
              </div>
            )}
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
