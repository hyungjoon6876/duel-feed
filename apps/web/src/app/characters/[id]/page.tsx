'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { Nav } from '@/components/nav';
import { StatRadar } from '@/components/stat-radar';
import { MatchCard } from '@/components/match-card';
import { ReportDialog } from '@/components/report-dialog';
import { Card } from '@/components/card';
import { Button } from '@/components/button';
import { Pagination } from '@/components/pagination';
import { apiFetch } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import type { CharacterDetail, MatchSummary } from '@/lib/types';

export default function CharacterDetailPage() {
  const params = useParams<{ id: string }>();
  const { user } = useAuth();

  const [character, setCharacter] = useState<CharacterDetail | null>(null);
  const [matches, setMatches] = useState<MatchSummary[]>([]);
  const [matchCursor, setMatchCursor] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const [matchesLoading, setMatchesLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reportOpen, setReportOpen] = useState(false);

  const fetchCharacter = useCallback(async () => {
    setLoading(true);
    const res = await apiFetch<CharacterDetail>(`/characters/${params.id}`);
    if (res.ok) {
      setCharacter(res.data);
    } else {
      setError(res.error.message);
    }
    setLoading(false);
  }, [params.id]);

  const fetchMatches = useCallback(async (cursor?: string, reset = false) => {
    setMatchesLoading(true);
    const qs = new URLSearchParams();
    if (cursor) qs.set('cursor', cursor);
    qs.set('limit', '6');
    qs.set('characterId', params.id);

    const res = await apiFetch<MatchSummary[]>(`/matches?${qs.toString()}`);
    if (res.ok) {
      setMatches((prev) => (reset ? res.data : [...prev, ...res.data]));
      setMatchCursor(res.meta?.nextCursor);
    }
    setMatchesLoading(false);
  }, [params.id]);

  useEffect(() => {
    fetchCharacter();
    fetchMatches(undefined, true);
  }, [fetchCharacter, fetchMatches]);

  const canEdit = user && (user.id === character?.creatorId || user.role === 'MODERATOR' || user.role === 'ADMIN');

  if (loading) {
    return (
      <>
        <Nav />
        <main className="mx-auto max-w-4xl px-4 py-12">
          <div className="h-64 animate-pulse rounded-2xl bg-zinc-900/40" />
        </main>
      </>
    );
  }

  if (error || !character) {
    return (
      <>
        <Nav />
        <main className="mx-auto max-w-4xl px-4 py-12 text-center">
          <h1 className="text-2xl font-bold text-zinc-100">Character not found</h1>
          <p className="mt-2 text-zinc-500">{error ?? 'Could not load this character.'}</p>
          <a href="/characters" className="mt-4 inline-block text-sm text-violet-400 hover:underline">
            Back to gallery
          </a>
        </main>
      </>
    );
  }

  const winRate = character.matchCount > 0
    ? Math.round((character.winCount / character.matchCount) * 100)
    : 0;

  return (
    <>
      <Nav />
      <main className="mx-auto max-w-4xl px-4 py-8">
        {/* Breadcrumb */}
        <div className="mb-6 flex items-center gap-2 text-sm text-zinc-500">
          <a href="/characters" className="hover:text-zinc-300">Characters</a>
          <span className="text-zinc-700">/</span>
          <span className="text-zinc-300">{character.name}</span>
        </div>

        {/* Character header */}
        <Card className="mb-8">
          <div className="flex flex-col gap-6 sm:flex-row">
            {/* Avatar */}
            <div className="shrink-0">
              {character.imageUrl ? (
                <img
                  src={character.imageUrl}
                  alt={character.name}
                  className="h-32 w-32 rounded-2xl object-cover ring-2 ring-violet-500/30"
                />
              ) : (
                <div className="flex h-32 w-32 items-center justify-center rounded-2xl bg-zinc-800 text-4xl font-bold text-zinc-500 ring-2 ring-violet-500/30">
                  {character.name.charAt(0).toUpperCase()}
                </div>
              )}
            </div>

            {/* Info */}
            <div className="flex-1">
              <div className="flex items-start justify-between">
                <div>
                  <h1 className="text-2xl font-black text-zinc-100">{character.name}</h1>
                  <p className="mt-1 text-sm text-zinc-400">{character.tagline}</p>
                </div>
                <div className="flex gap-2">
                  {canEdit && (
                    <a href={`/characters/${character.id}/edit`}>
                      <Button variant="secondary" size="sm">Edit</Button>
                    </a>
                  )}
                  {user && (
                    <Button variant="ghost" size="sm" onClick={() => setReportOpen(true)}>
                      Report
                    </Button>
                  )}
                </div>
              </div>

              {character.summary && (
                <p className="mt-4 text-sm leading-relaxed text-zinc-300">{character.summary}</p>
              )}

              {/* Stats row */}
              <div className="mt-4 flex gap-6">
                <div>
                  <span className="text-xs text-zinc-500">Matches</span>
                  <p className="text-lg font-bold text-zinc-100">{character.matchCount}</p>
                </div>
                <div>
                  <span className="text-xs text-zinc-500">Wins</span>
                  <p className="text-lg font-bold text-emerald-400">{character.winCount}</p>
                </div>
                <div>
                  <span className="text-xs text-zinc-500">Win Rate</span>
                  <p className="text-lg font-bold text-violet-400">{winRate}%</p>
                </div>
              </div>
            </div>
          </div>
        </Card>

        {/* Stat Radar */}
        {character.stats && (
          <Card className="mb-8">
            <h2 className="mb-4 text-sm font-bold uppercase tracking-wider text-zinc-400">
              Combat Stats
            </h2>
            <StatRadar stats={character.stats} />

            {/* Stat values */}
            <div className="mt-4 grid grid-cols-5 gap-2 text-center">
              {(['power', 'speed', 'range', 'durability', 'precision'] as const).map((key) => (
                <div key={key}>
                  <p className="text-xs uppercase text-zinc-500">{key.slice(0, 3)}</p>
                  <p className="text-sm font-bold text-zinc-200">{character.stats[key]}</p>
                </div>
              ))}
            </div>
          </Card>
        )}

        {/* Match history */}
        <div>
          <h2 className="mb-4 text-sm font-bold uppercase tracking-wider text-zinc-400">
            Match History
          </h2>

          {matches.length === 0 && !matchesLoading ? (
            <p className="py-8 text-center text-sm text-zinc-600">No matches yet.</p>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              {matches.map((m) => (
                <MatchCard key={m.id} match={m} />
              ))}
              {matchesLoading &&
                Array.from({ length: 2 }).map((_, i) => (
                  <div key={i} className="h-48 animate-pulse rounded-2xl bg-zinc-900/40" />
                ))}
            </div>
          )}

          <Pagination
            nextCursor={matchCursor}
            loading={matchesLoading}
            onLoadMore={(cursor) => fetchMatches(cursor)}
          />
        </div>

        {/* Report dialog */}
        {reportOpen && (
          <ReportDialog
            targetType="character"
            targetId={character.id}
            onClose={() => setReportOpen(false)}
          />
        )}
      </main>
    </>
  );
}
