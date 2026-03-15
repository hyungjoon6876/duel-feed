'use client';

import { useState } from 'react';
import { Button } from './button';
import { apiFetch } from '@/lib/api-client';
import type { Vote, Match } from '@/lib/types';

export interface VotePanelProps {
  match: Match;
  currentUserId: string | null;
  onVoted: () => void;
}

export function VotePanel({ match, currentUserId, onVoted }: VotePanelProps) {
  const [voting, setVoting] = useState(false);
  const [voted, setVoted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const totalVotes = match.voteCountA + match.voteCountB;
  const pctA = totalVotes > 0 ? Math.round((match.voteCountA / totalVotes) * 100) : 50;
  const pctB = 100 - pctA;

  const canVote = currentUserId && match.status === 'evaluated' && !voted;

  async function handleVote(characterId: string) {
    if (!canVote) return;
    setVoting(true);
    setError(null);

    const res = await apiFetch<Vote>(`/matches/${match.id}/votes`, {
      method: 'POST',
      body: JSON.stringify({ characterId }),
    });

    if (res.ok) {
      setVoted(true);
      onVoted();
    } else {
      if (res.error.code === 'ALREADY_VOTED') {
        setVoted(true);
      } else {
        setError(res.error.message);
      }
    }
    setVoting(false);
  }

  return (
    <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-6">
      <h3 className="mb-4 text-center text-sm font-bold uppercase tracking-wider text-zinc-400">
        Cast Your Vote
      </h3>

      <div className="flex items-stretch gap-4">
        {/* Character A */}
        <div className="flex-1">
          <Button
            variant="secondary"
            size="lg"
            className="w-full border-2 border-transparent hover:border-violet-500/50"
            disabled={!canVote}
            loading={voting}
            onClick={() => handleVote(match.characterA.id)}
          >
            <span className="truncate">{match.characterA.name}</span>
          </Button>
        </div>

        <div className="flex items-center">
          <span className="text-sm font-black text-zinc-600">OR</span>
        </div>

        {/* Character B */}
        <div className="flex-1">
          <Button
            variant="secondary"
            size="lg"
            className="w-full border-2 border-transparent hover:border-fuchsia-500/50"
            disabled={!canVote}
            loading={voting}
            onClick={() => handleVote(match.characterB.id)}
          >
            <span className="truncate">{match.characterB.name}</span>
          </Button>
        </div>
      </div>

      {/* Vote bar */}
      <div className="mt-4">
        <div className="mb-1 flex justify-between text-xs text-zinc-500">
          <span>{match.voteCountA} ({pctA}%)</span>
          <span>{match.voteCountB} ({pctB}%)</span>
        </div>
        <div className="flex h-2 w-full overflow-hidden rounded-full bg-zinc-800">
          <div className="bg-violet-500 transition-all duration-500" style={{ width: `${pctA}%` }} />
          <div className="bg-fuchsia-500 transition-all duration-500" style={{ width: `${pctB}%` }} />
        </div>
        <p className="mt-1 text-center text-xs text-zinc-600">{totalVotes} total votes</p>
      </div>

      {voted && (
        <p className="mt-3 text-center text-xs font-semibold text-emerald-400">
          Vote recorded!
        </p>
      )}

      {error && (
        <p className="mt-3 text-center text-xs text-red-400">{error}</p>
      )}

      {!currentUserId && (
        <p className="mt-3 text-center text-xs text-zinc-500">
          <a href="/login" className="text-violet-400 hover:underline">Sign in</a> to vote.
        </p>
      )}
    </div>
  );
}
