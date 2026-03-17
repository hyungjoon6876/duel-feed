'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { Nav } from '@/components/nav';
import { Card } from '@/components/card';
import { Button } from '@/components/button';
import { StatSlider } from '@/components/stat-slider';
import { apiFetch } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import type { CharacterDetail, CharacterStats } from '@/lib/types';

export default function EditCharacterPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();

  const [character, setCharacter] = useState<CharacterDetail | null>(null);
  const [loading, setLoading] = useState(true);

  const [name, setName] = useState('');
  const [tagline, setTagline] = useState('');
  const [summary, setSummary] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [stats, setStats] = useState<CharacterStats>({
    power: 50, speed: 50, range: 50, durability: 50, precision: 50,
  });
  const [visibility, setVisibility] = useState<'public' | 'unlisted' | 'private'>('public');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchCharacter = useCallback(async () => {
    setLoading(true);
    const res = await apiFetch<CharacterDetail>(`/characters/${params.id}`);
    if (res.ok) {
      const c = res.data;
      setCharacter(c);
      setName(c.name);
      setTagline(c.tagline);
      setSummary(c.summary ?? '');
      setImageUrl(c.imageUrl ?? '');
      if (c.stats) setStats(c.stats);
      setVisibility(c.visibility ?? 'public');
    } else {
      setError(res.error.message);
    }
    setLoading(false);
  }, [params.id]);

  useEffect(() => {
    fetchCharacter();
  }, [fetchCharacter]);

  // Guard: admin/mod users are redirected to the admin edit page;
  // non-admin users cannot edit characters
  useEffect(() => {
    if (!authLoading && user) {
      const isMod = user.role === 'MODERATOR' || user.role === 'ADMIN';
      if (isMod) {
        router.replace(`/admin/characters/${params.id}/edit`);
        return;
      }
      // Non-admin users cannot edit characters
      router.replace(`/characters/${params.id}`);
    }
    if (!authLoading && !user) {
      router.replace('/login');
    }
  }, [user, authLoading, router, params.id]);

  function updateStat(key: keyof CharacterStats, value: number) {
    setStats((prev) => ({ ...prev, [key]: value }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);

    const res = await apiFetch<CharacterDetail>(`/characters/${params.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        name: name.trim(),
        tagline: tagline.trim(),
        summary: summary.trim(),
        imageUrl: imageUrl.trim() || null,
        stats,
        visibility,
      }),
    });

    if (res.ok) {
      router.push(`/characters/${params.id}`);
    } else {
      setError(res.error.message);
    }
    setSubmitting(false);
  }

  if (loading || authLoading) {
    return (
      <>
        <Nav />
        <main className="mx-auto max-w-2xl px-4 py-12">
          <div className="h-96 animate-pulse rounded-2xl bg-zinc-900/40" />
        </main>
      </>
    );
  }

  if (!character) {
    return (
      <>
        <Nav />
        <main className="mx-auto max-w-2xl px-4 py-12 text-center">
          <h1 className="text-2xl font-bold text-zinc-100">Character not found</h1>
          <p className="mt-2 text-zinc-500">{error}</p>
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
          <a href={`/characters/${params.id}`} className="hover:text-zinc-300">{character.name}</a>
          <span className="text-zinc-700">/</span>
          <span className="text-zinc-300">Edit</span>
        </div>

        <h1 className="mb-6 text-2xl font-black text-zinc-100">Edit Character</h1>

        <form onSubmit={handleSubmit}>
          <Card className="mb-6">
            <div className="space-y-4">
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
                  className="w-full rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-2.5 text-sm text-zinc-100 outline-none transition-colors focus:border-violet-500/50"
                />
              </div>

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
                  className="w-full rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-2.5 text-sm text-zinc-100 outline-none transition-colors focus:border-violet-500/50"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Summary
                </label>
                <textarea
                  value={summary}
                  onChange={(e) => setSummary(e.target.value)}
                  rows={4}
                  maxLength={2000}
                  className="w-full resize-none rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-3 text-sm text-zinc-100 outline-none transition-colors focus:border-violet-500/50"
                />
              </div>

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

              <div>
                <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Visibility
                </label>
                <select
                  value={visibility}
                  onChange={(e) => setVisibility(e.target.value as typeof visibility)}
                  className="w-full rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-2.5 text-sm text-zinc-100 outline-none transition-colors focus:border-violet-500/50"
                >
                  <option value="public">Public</option>
                  <option value="unlisted">Unlisted</option>
                  <option value="private">Private</option>
                </select>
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

          {error && (
            <p className="mb-4 text-sm text-red-400">{error}</p>
          )}

          <div className="flex justify-end gap-3">
            <a href={`/characters/${params.id}`}>
              <Button type="button" variant="ghost" size="md">Cancel</Button>
            </a>
            <Button
              type="submit"
              variant="primary"
              size="md"
              loading={submitting}
              disabled={!name.trim() || !tagline.trim()}
            >
              Save Changes
            </Button>
          </div>
        </form>
      </main>
    </>
  );
}
