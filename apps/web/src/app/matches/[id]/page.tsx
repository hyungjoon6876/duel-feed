'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { Nav } from '@/components/nav';
import { VotePanel } from '@/components/vote-panel';
import { CommentSection } from '@/components/comment-section';
import { ReportDialog } from '@/components/report-dialog';
import { Card } from '@/components/card';
import { Button } from '@/components/button';
import { apiFetch } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import type { Match, MatchStatus } from '@/lib/types';

// ── Status badge ────────────────────────────────────────────────

const statusColors: Record<MatchStatus, string> = {
  draft: 'bg-zinc-700/50 text-zinc-400',
  evaluating: 'bg-amber-500/20 text-amber-400',
  evaluated: 'bg-emerald-500/20 text-emerald-400',
  evaluation_failed: 'bg-red-500/20 text-red-400',
  limited: 'bg-orange-500/20 text-orange-400',
  archived: 'bg-zinc-700/50 text-zinc-500',
};

// ── Character display ───────────────────────────────────────────

function CharacterPanel({
  name,
  tagline,
  imageUrl,
  id,
  side,
}: {
  name: string;
  tagline: string;
  imageUrl: string | null;
  id: string;
  side: 'left' | 'right';
}) {
  const borderColor = side === 'left' ? 'ring-violet-500/30' : 'ring-fuchsia-500/30';
  return (
    <a href={`/characters/${id}`} className="group flex-1">
      <div className="flex flex-col items-center gap-3 rounded-2xl border border-zinc-800 bg-zinc-900/40 p-6 transition-colors hover:border-zinc-700">
        {imageUrl ? (
          <img
            src={imageUrl}
            alt={name}
            className={`h-24 w-24 rounded-2xl object-cover ring-2 ${borderColor}`}
          />
        ) : (
          <div
            className={`flex h-24 w-24 items-center justify-center rounded-2xl bg-zinc-800 text-3xl font-bold text-zinc-500 ring-2 ${borderColor}`}
          >
            {name.charAt(0).toUpperCase()}
          </div>
        )}
        <h3 className="text-lg font-bold text-zinc-100">{name}</h3>
        <p className="text-center text-sm text-zinc-400">{tagline}</p>
      </div>
    </a>
  );
}

// ── Main page ───────────────────────────────────────────────────

export default function MatchDetailPage() {
  const params = useParams<{ id: string }>();
  const { user } = useAuth();

  const [match, setMatch] = useState<Match | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reportOpen, setReportOpen] = useState(false);

  const fetchMatch = useCallback(async () => {
    setLoading(true);
    const res = await apiFetch<Match>(`/matches/${params.id}`);
    if (res.ok) {
      setMatch(res.data);
    } else {
      setError(res.error.message);
    }
    setLoading(false);
  }, [params.id]);

  useEffect(() => {
    fetchMatch();
  }, [fetchMatch]);

  if (loading) {
    return (
      <>
        <Nav />
        <main className="mx-auto max-w-4xl px-4 py-12">
          <div className="space-y-6">
            <div className="h-8 w-48 animate-pulse rounded-lg bg-zinc-800" />
            <div className="flex gap-4">
              <div className="h-64 flex-1 animate-pulse rounded-2xl bg-zinc-900/40" />
              <div className="h-64 flex-1 animate-pulse rounded-2xl bg-zinc-900/40" />
            </div>
          </div>
        </main>
      </>
    );
  }

  if (error || !match) {
    return (
      <>
        <Nav />
        <main className="mx-auto max-w-4xl px-4 py-12 text-center">
          <h1 className="text-2xl font-bold text-zinc-100">Match not found</h1>
          <p className="mt-2 text-zinc-500">{error ?? 'The match could not be loaded.'}</p>
          <a href="/matches" className="mt-4 inline-block text-sm text-violet-400 hover:underline">
            Back to matches
          </a>
        </main>
      </>
    );
  }

  return (
    <>
      <Nav />
      <main className="mx-auto max-w-4xl px-4 py-8">
        {/* Header */}
        <div className="mb-6 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <a href="/matches" className="text-sm text-zinc-500 hover:text-zinc-300">
              Matches
            </a>
            <span className="text-zinc-700">/</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${statusColors[match.status]}`}
            >
              {match.status.replace('_', ' ')}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-zinc-600">
              {new Date(match.createdAt).toLocaleDateString()}
            </span>
            {user && (
              <Button variant="ghost" size="sm" onClick={() => setReportOpen(true)}>
                Report
              </Button>
            )}
          </div>
        </div>

        {/* VS Layout */}
        <div className="mb-8 flex flex-col gap-4 sm:flex-row">
          <CharacterPanel
            name={match.characterA.name}
            tagline={match.characterA.tagline}
            imageUrl={match.characterA.imageUrl}
            id={match.characterA.id}
            side="left"
          />

          <div className="flex items-center justify-center sm:px-2">
            <span className="text-3xl font-black tracking-wider text-transparent bg-clip-text bg-gradient-to-b from-violet-400 to-fuchsia-400">
              VS
            </span>
          </div>

          <CharacterPanel
            name={match.characterB.name}
            tagline={match.characterB.tagline}
            imageUrl={match.characterB.imageUrl}
            id={match.characterB.id}
            side="right"
          />
        </div>

        {/* AI Judgment */}
        {match.evaluation && (
          <Card className="mb-8">
            <div className="mb-2 flex items-center gap-2">
              <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-violet-500/20 text-xs text-violet-400">
                AI
              </div>
              <h3 className="text-sm font-bold uppercase tracking-wider text-zinc-400">
                AI Judgment
              </h3>
            </div>
            <p className="whitespace-pre-wrap text-sm leading-relaxed text-zinc-300">
              {match.evaluation}
            </p>
            {match.winnerId && (
              <p className="mt-3 text-sm font-semibold text-emerald-400">
                Winner:{' '}
                {match.winnerId === match.characterA.id
                  ? match.characterA.name
                  : match.characterB.name}
              </p>
            )}
          </Card>
        )}

        {/* Vote panel */}
        <div className="mb-8">
          <VotePanel
            match={match}
            currentUserId={user?.id ?? null}
            onVoted={fetchMatch}
          />
        </div>

        {/* Comments */}
        <CommentSection
          matchId={match.id}
          currentUserId={user?.id ?? null}
          currentUserRole={user?.role ?? null}
        />

        {/* Report dialog */}
        {reportOpen && (
          <ReportDialog
            targetType="match"
            targetId={match.id}
            onClose={() => setReportOpen(false)}
          />
        )}
      </main>
    </>
  );
}
