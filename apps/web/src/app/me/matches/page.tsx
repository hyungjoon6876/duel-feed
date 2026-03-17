'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Nav } from '@/components/nav';
import { Card } from '@/components/card';
import { Button } from '@/components/button';
import { Pagination } from '@/components/pagination';
import { OperationStatus } from '@/components/operation-status';
import { apiFetch } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import type { MatchSummary, MatchStatus } from '@/lib/types';

// ── Status badge ────────────────────────────────────────────────

const statusColors: Record<MatchStatus, string> = {
  draft: 'bg-zinc-700/50 text-zinc-400',
  evaluating: 'bg-amber-500/20 text-amber-400',
  evaluated: 'bg-emerald-500/20 text-emerald-400',
  evaluation_failed: 'bg-red-500/20 text-red-400',
  limited: 'bg-orange-500/20 text-orange-400',
  archived: 'bg-zinc-700/50 text-zinc-500',
};

export default function MyMatchesPage() {
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();

  const [matches, setMatches] = useState<MatchSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const [publishingId, setPublishingId] = useState<string | null>(null);
  const [operationId, setOperationId] = useState<string | null>(null);

  useEffect(() => {
    if (!authLoading && !user) {
      router.replace('/login');
    }
  }, [user, authLoading, router]);

  const fetchMatches = useCallback(async (cursor?: string, reset = false) => {
    if (!user) return;
    setLoading(true);
    const params = new URLSearchParams();
    if (cursor) params.set('cursor', cursor);
    params.set('limit', '20');
    params.set('creatorId', user.id);

    const qs = params.toString();
    const res = await apiFetch<MatchSummary[]>(`/matches?${qs}`);

    if (res.ok) {
      setMatches((prev) => (reset ? res.data : [...prev, ...res.data]));
      setNextCursor(res.meta?.nextCursor);
    }
    setLoading(false);
  }, [user]);

  useEffect(() => {
    if (user) fetchMatches(undefined, true);
  }, [fetchMatches, user]);

  async function handlePublish(matchId: string) {
    setPublishingId(matchId);

    const res = await apiFetch<{ operationId: string }>(`/matches/${matchId}/publish`, {
      method: 'POST',
      headers: {
        'X-Confirm-Action': 'true',
      },
    });

    if (res.ok) {
      setOperationId(res.data.operationId);
    }
    setPublishingId(null);
  }

  const canPublish = (status: MatchStatus) =>
    status === 'evaluated' || status === 'evaluation_failed';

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
          <span className="text-zinc-300">My Matches</span>
        </div>

        <div className="mb-6 flex items-center justify-between">
          <h1 className="text-2xl font-black text-zinc-100">My Matches</h1>
          <a href="/matches/new">
            <Button variant="primary" size="sm">+ New</Button>
          </a>
        </div>

        {/* Operation status */}
        {operationId && (
          <div className="mb-6">
            <OperationStatus
              operationId={operationId}
              onComplete={() => {
                setOperationId(null);
                fetchMatches(undefined, true);
              }}
            />
          </div>
        )}

        {!loading && matches.length === 0 ? (
          <div className="py-16 text-center">
            <p className="text-zinc-500">You haven&apos;t created any matches yet.</p>
            <a href="/matches/new" className="mt-2 inline-block text-sm text-violet-400 hover:underline">
              Create your first match
            </a>
          </div>
        ) : (
          <div className="space-y-3">
            {matches.map((m) => (
              <Card key={m.id} className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <a href={`/matches/${m.id}`} className="flex items-center gap-3 min-w-0 flex-1">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-semibold text-zinc-100">
                        {m.characterAName}
                      </span>
                      <span className="text-xs font-black text-zinc-600">VS</span>
                      <span className="truncate font-semibold text-zinc-100">
                        {m.characterBName}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center gap-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${statusColors[m.status]}`}
                      >
                        {m.status.replace('_', ' ')}
                      </span>
                      <span className="text-xs text-zinc-600">
                        {m.voteCountA + m.voteCountB} votes
                      </span>
                    </div>
                  </div>
                </a>

                <div className="flex items-center gap-2 sm:shrink-0">
                  {canPublish(m.status) && (
                    <Button
                      variant="primary"
                      size="sm"
                      loading={publishingId === m.id}
                      onClick={() => handlePublish(m.id)}
                    >
                      Publish
                    </Button>
                  )}
                  <a href={`/matches/${m.id}`}>
                    <Button variant="ghost" size="sm">View</Button>
                  </a>
                </div>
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
          onLoadMore={(cursor) => fetchMatches(cursor)}
        />
      </main>
    </>
  );
}
