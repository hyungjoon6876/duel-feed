'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Nav } from '@/components/nav';
import { Card } from '@/components/card';
import { Button } from '@/components/button';
import { apiFetch } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import type { Character, Match } from '@/lib/types';

export default function NewMatchPage() {
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();

  const [characters, setCharacters] = useState<Character[]>([]);
  const [characterAId, setCharacterAId] = useState('');
  const [characterBId, setCharacterBId] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadingChars, setLoadingChars] = useState(true);

  // Role guard
  useEffect(() => {
    if (!authLoading && (!user || (user.role !== 'CREATOR' && user.role !== 'MODERATOR' && user.role !== 'ADMIN'))) {
      router.replace('/matches');
    }
  }, [user, authLoading, router]);

  const fetchCharacters = useCallback(async () => {
    setLoadingChars(true);
    // Fetch all available characters for the dropdown
    const res = await apiFetch<Character[]>('/characters?limit=100');
    if (res.ok) {
      setCharacters(res.data);
    }
    setLoadingChars(false);
  }, []);

  useEffect(() => {
    fetchCharacters();
  }, [fetchCharacters]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (characterAId === characterBId) {
      setError('Please select two different characters.');
      return;
    }

    setSubmitting(true);
    setError(null);

    const res = await apiFetch<Match>('/matches', {
      method: 'POST',
      body: JSON.stringify({
        characterAId,
        characterBId,
        title: title.trim() || undefined,
        description: description.trim() || undefined,
      }),
    });

    if (res.ok) {
      router.push(`/matches/${res.data.id}`);
    } else {
      setError(res.error.message);
    }
    setSubmitting(false);
  }

  if (authLoading) {
    return (
      <>
        <Nav />
        <main className="mx-auto max-w-2xl px-4 py-12">
          <div className="h-64 animate-pulse rounded-2xl bg-zinc-900/40" />
        </main>
      </>
    );
  }

  return (
    <>
      <Nav />
      <main className="mx-auto max-w-2xl px-4 py-8">
        <div className="mb-6 flex items-center gap-2 text-sm text-zinc-500">
          <a href="/matches" className="hover:text-zinc-300">Matches</a>
          <span className="text-zinc-700">/</span>
          <span className="text-zinc-300">New</span>
        </div>

        <h1 className="mb-6 text-2xl font-black text-zinc-100">Create Match</h1>

        <form onSubmit={handleSubmit}>
          <Card className="mb-6">
            <div className="space-y-4">
              {/* Character A */}
              <div>
                <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Character A *
                </label>
                <select
                  value={characterAId}
                  onChange={(e) => setCharacterAId(e.target.value)}
                  required
                  disabled={loadingChars}
                  className="w-full rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-2.5 text-sm text-zinc-100 outline-none transition-colors focus:border-violet-500/50"
                >
                  <option value="">Select character...</option>
                  {characters.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>

              {/* VS divider */}
              <div className="flex items-center justify-center py-2">
                <span className="text-lg font-black tracking-wider text-transparent bg-clip-text bg-gradient-to-r from-violet-400 to-fuchsia-400">
                  VS
                </span>
              </div>

              {/* Character B */}
              <div>
                <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Character B *
                </label>
                <select
                  value={characterBId}
                  onChange={(e) => setCharacterBId(e.target.value)}
                  required
                  disabled={loadingChars}
                  className="w-full rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-2.5 text-sm text-zinc-100 outline-none transition-colors focus:border-violet-500/50"
                >
                  <option value="">Select character...</option>
                  {characters.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>

              {/* Title */}
              <div>
                <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Title (optional)
                </label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  maxLength={200}
                  placeholder="e.g. Battle of the Century"
                  className="w-full rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-2.5 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50"
                />
              </div>

              {/* Description */}
              <div>
                <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Description (optional)
                </label>
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  rows={3}
                  maxLength={2000}
                  placeholder="Set the scene for this battle..."
                  className="w-full resize-none rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-3 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50"
                />
              </div>
            </div>
          </Card>

          {error && (
            <p className="mb-4 text-sm text-red-400">{error}</p>
          )}

          <div className="flex justify-end gap-3">
            <a href="/matches">
              <Button type="button" variant="ghost" size="md">Cancel</Button>
            </a>
            <Button
              type="submit"
              variant="primary"
              size="md"
              loading={submitting}
              disabled={!characterAId || !characterBId}
            >
              Create Match
            </Button>
          </div>
        </form>
      </main>
    </>
  );
}
