'use client';

import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Nav } from '@/components/nav';
import { MatchCard } from '@/components/match-card';
import { Pagination } from '@/components/pagination';
import { Button } from '@/components/button';
import { apiFetch } from '@/lib/api-client';
import type { MatchSummary, MatchStatus } from '@/lib/types';

const STATUSES: MatchStatus[] = ['draft', 'evaluating', 'evaluated', 'evaluation_failed', 'limited', 'archived'];

export default function MatchesPage() {
  const searchParams = useSearchParams();
  const initialStatus = searchParams.get('status') as MatchStatus | null;

  const [matches, setMatches] = useState<MatchSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<MatchStatus | null>(initialStatus);

  const fetchMatches = useCallback(async (cursor?: string, reset = false) => {
    setLoading(true);
    const params = new URLSearchParams();
    if (cursor) params.set('cursor', cursor);
    if (statusFilter) params.set('status', statusFilter);
    params.set('limit', '12');

    const qs = params.toString();
    const res = await apiFetch<MatchSummary[]>(`/matches${qs ? `?${qs}` : ''}`);

    if (res.ok) {
      setMatches((prev) => (reset ? res.data : [...prev, ...res.data]));
      setNextCursor(res.meta?.nextCursor);
    }
    setLoading(false);
  }, [statusFilter]);

  useEffect(() => {
    setMatches([]);
    fetchMatches(undefined, true);
  }, [fetchMatches]);

  const handleLoadMore = (cursor: string) => {
    fetchMatches(cursor);
  };

  return (
    <>
      <Nav />
      <main className="mx-auto max-w-5xl px-4 py-8">
        <div className="mb-8 flex items-center justify-between">
          <h1 className="text-3xl font-black tracking-tight">
            <span className="text-violet-400">Match</span>{' '}
            <span className="text-zinc-100">Feed</span>
          </h1>
          <a href="/matches/new">
            <Button variant="primary" size="sm">
              + New Match
            </Button>
          </a>
        </div>

        {/* Status filter */}
        <div className="mb-6 flex flex-wrap gap-2">
          <button
            onClick={() => setStatusFilter(null)}
            className={`rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
              statusFilter === null
                ? 'bg-violet-600 text-white'
                : 'bg-zinc-800 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200'
            }`}
          >
            All
          </button>
          {STATUSES.map((s) => (
            <button
              key={s}
              onClick={() => setStatusFilter(s)}
              className={`rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
                statusFilter === s
                  ? 'bg-violet-600 text-white'
                  : 'bg-zinc-800 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200'
              }`}
            >
              {s.replace('_', ' ')}
            </button>
          ))}
        </div>

        {/* Grid */}
        {!loading && matches.length === 0 ? (
          <div className="py-20 text-center">
            <p className="text-lg text-zinc-500">No matches found.</p>
            <p className="mt-2 text-sm text-zinc-600">
              {statusFilter ? 'Try a different filter.' : 'Create the first match!'}
            </p>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {matches.map((m) => (
              <MatchCard key={m.id} match={m} />
            ))}
            {loading &&
              Array.from({ length: 3 }).map((_, i) => (
                <div
                  key={`skeleton-${i}`}
                  className="h-52 animate-pulse rounded-2xl border border-zinc-800 bg-zinc-900/40"
                />
              ))}
          </div>
        )}

        <Pagination
          nextCursor={nextCursor}
          loading={loading}
          onLoadMore={handleLoadMore}
        />
      </main>
    </>
  );
}
