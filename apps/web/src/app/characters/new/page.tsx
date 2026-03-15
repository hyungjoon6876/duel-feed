'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Nav } from '@/components/nav';
import { Card } from '@/components/card';
import { Button } from '@/components/button';
import { StatSlider } from '@/components/stat-slider';
import { apiFetch } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import type { Character, CharacterStats } from '@/lib/types';

const DEFAULT_STATS: CharacterStats = {
  power: 50,
  speed: 50,
  range: 50,
  durability: 50,
  precision: 50,
};

export default function NewCharacterPage() {
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();

  const [name, setName] = useState('');
  const [tagline, setTagline] = useState('');
  const [summary, setSummary] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [stats, setStats] = useState<CharacterStats>({ ...DEFAULT_STATS });
  const [isOriginalConfirmed, setIsOriginalConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Role guard: redirect non-CREATOR users
  useEffect(() => {
    if (!authLoading && (!user || (user.role !== 'CREATOR' && user.role !== 'MODERATOR' && user.role !== 'ADMIN'))) {
      router.replace('/characters');
    }
  }, [user, authLoading, router]);

  function updateStat(key: keyof CharacterStats, value: number) {
    setStats((prev) => ({ ...prev, [key]: value }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);

    const res = await apiFetch<Character>('/characters', {
      method: 'POST',
      body: JSON.stringify({
        name: name.trim(),
        tagline: tagline.trim(),
        summary: summary.trim(),
        imageUrl: imageUrl.trim() || null,
        stats,
        isOriginalConfirmed,
      }),
    });

    if (res.ok) {
      router.push(`/characters/${res.data.id}`);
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
          <div className="h-96 animate-pulse rounded-2xl bg-zinc-900/40" />
        </main>
      </>
    );
  }

  return (
    <>
      <Nav />
      <main className="mx-auto max-w-2xl px-4 py-8">
        <div className="mb-6 flex items-center gap-2 text-sm text-zinc-500">
          <a href="/characters" className="hover:text-zinc-300">Characters</a>
          <span className="text-zinc-700">/</span>
          <span className="text-zinc-300">New</span>
        </div>

        <h1 className="mb-6 text-2xl font-black text-zinc-100">Create Character</h1>

        <form onSubmit={handleSubmit}>
          <Card className="mb-6">
            <div className="space-y-4">
              {/* Name */}
              <div>
                <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Name *
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  maxLength={100}
                  placeholder="Character name"
                  className="w-full rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-2.5 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50"
                />
              </div>

              {/* Tagline */}
              <div>
                <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Tagline *
                </label>
                <input
                  type="text"
                  value={tagline}
                  onChange={(e) => setTagline(e.target.value)}
                  required
                  maxLength={200}
                  placeholder="A short tagline for the character"
                  className="w-full rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-2.5 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50"
                />
              </div>

              {/* Summary */}
              <div>
                <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Summary
                </label>
                <textarea
                  value={summary}
                  onChange={(e) => setSummary(e.target.value)}
                  rows={4}
                  maxLength={2000}
                  placeholder="Character background, abilities, personality..."
                  className="w-full resize-none rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-3 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50"
                />
              </div>

              {/* Avatar URL */}
              <div>
                <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Avatar URL
                </label>
                <input
                  type="url"
                  value={imageUrl}
                  onChange={(e) => setImageUrl(e.target.value)}
                  placeholder="https://example.com/avatar.png"
                  className="w-full rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-2.5 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50"
                />
              </div>
            </div>
          </Card>

          {/* Stats */}
          <Card className="mb-6">
            <h2 className="mb-4 text-sm font-bold uppercase tracking-wider text-zinc-400">
              Combat Stats
            </h2>
            <div className="space-y-4">
              <StatSlider label="Power" value={stats.power} onChange={(v) => updateStat('power', v)} />
              <StatSlider label="Speed" value={stats.speed} onChange={(v) => updateStat('speed', v)} />
              <StatSlider label="Range" value={stats.range} onChange={(v) => updateStat('range', v)} />
              <StatSlider label="Durability" value={stats.durability} onChange={(v) => updateStat('durability', v)} />
              <StatSlider label="Precision" value={stats.precision} onChange={(v) => updateStat('precision', v)} />
            </div>
          </Card>

          {/* Original confirmation */}
          <Card className="mb-6">
            <label className="flex items-center gap-3">
              <input
                type="checkbox"
                checked={isOriginalConfirmed}
                onChange={(e) => setIsOriginalConfirmed(e.target.checked)}
                className="h-4 w-4 rounded border-zinc-600 bg-zinc-800 text-violet-500 accent-violet-500"
              />
              <span className="text-sm text-zinc-300">
                I confirm this is an original character or I have rights to use it
              </span>
            </label>
          </Card>

          {error && (
            <p className="mb-4 text-sm text-red-400">{error}</p>
          )}

          <div className="flex justify-end gap-3">
            <a href="/characters">
              <Button type="button" variant="ghost" size="md">Cancel</Button>
            </a>
            <Button
              type="submit"
              variant="primary"
              size="md"
              loading={submitting}
              disabled={!name.trim() || !tagline.trim()}
            >
              Create Character
            </Button>
          </div>
        </form>
      </main>
    </>
  );
}
