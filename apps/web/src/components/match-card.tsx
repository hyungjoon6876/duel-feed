'use client';

import { Card } from './card';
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

function StatusBadge({ status }: { status: MatchStatus }) {
  return (
    <span
      className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${statusColors[status]}`}
    >
      {status.replace('_', ' ')}
    </span>
  );
}

// ── Character avatar ────────────────────────────────────────────

function CharacterAvatar({ name, imageUrl }: { name: string; imageUrl: string | null }) {
  return (
    <div className="flex flex-col items-center gap-2">
      {imageUrl ? (
        <img
          src={imageUrl}
          alt={name}
          className="h-16 w-16 rounded-xl object-cover ring-2 ring-zinc-700"
        />
      ) : (
        <div className="flex h-16 w-16 items-center justify-center rounded-xl bg-zinc-800 text-xl font-bold text-zinc-500 ring-2 ring-zinc-700">
          {name.charAt(0).toUpperCase()}
        </div>
      )}
      <span className="max-w-[100px] truncate text-sm font-semibold text-zinc-200">
        {name}
      </span>
    </div>
  );
}

// ── Main component ──────────────────────────────────────────────

export interface MatchCardProps {
  match: MatchSummary;
}

export function MatchCard({ match }: MatchCardProps) {
  const totalVotes = match.voteCountA + match.voteCountB;
  const pctA = totalVotes > 0 ? Math.round((match.voteCountA / totalVotes) * 100) : 50;
  const pctB = 100 - pctA;

  return (
    <a href={`/matches/${match.id}`} className="block">
      <Card className="group cursor-pointer">
        {/* Header: status + date */}
        <div className="mb-4 flex items-center justify-between">
          <StatusBadge status={match.status} />
          <span className="text-xs text-zinc-500">
            {new Date(match.createdAt).toLocaleDateString()}
          </span>
        </div>

        {/* VS Layout */}
        <div className="flex items-center justify-between gap-4">
          <CharacterAvatar name={match.characterAName} imageUrl={match.characterAImage} />

          <div className="flex flex-col items-center">
            <span className="text-xl font-black tracking-wider text-transparent bg-clip-text bg-gradient-to-r from-violet-400 to-fuchsia-400">
              VS
            </span>
          </div>

          <CharacterAvatar name={match.characterBName} imageUrl={match.characterBImage} />
        </div>

        {/* Vote bar */}
        {totalVotes > 0 && (
          <div className="mt-4">
            <div className="flex justify-between text-xs text-zinc-500 mb-1">
              <span>{match.voteCountA} votes ({pctA}%)</span>
              <span>{match.voteCountB} votes ({pctB}%)</span>
            </div>
            <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
              <div
                className="bg-violet-500 transition-all"
                style={{ width: `${pctA}%` }}
              />
              <div
                className="bg-fuchsia-500 transition-all"
                style={{ width: `${pctB}%` }}
              />
            </div>
          </div>
        )}

        {/* Footer: comment count */}
        <div className="mt-3 flex items-center gap-1 text-xs text-zinc-500">
          <svg className="h-3.5 w-3.5" viewBox="0 0 20 20" fill="currentColor">
            <path
              fillRule="evenodd"
              d="M18 10c0 3.866-3.582 7-8 7a8.841 8.841 0 01-4.083-.98L2 17l1.338-3.123C2.493 12.767 2 11.434 2 10c0-3.866 3.582-7 8-7s8 3.134 8 7zM7 9H5v2h2V9zm8 0h-2v2h2V9zm-4 0H9v2h2V9z"
              clipRule="evenodd"
            />
          </svg>
          <span>{match.commentCount}</span>
        </div>
      </Card>
    </a>
  );
}
