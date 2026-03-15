export type VoteSide = 'left' | 'right';

export type VoteRecord = {
  matchId: string;
  userId: string;
  side: VoteSide;
  createdAt: string;
};

export class VoteStore {
  private readonly byMatchUser = new Map<string, VoteRecord>();

  constructor(seed: VoteRecord[] = []) {
    for (const vote of seed) {
      this.byMatchUser.set(this.key(vote.matchId, vote.userId), vote);
    }
  }

  create(input: { matchId: string; userId: string; side: VoteSide; now?: Date }):
    | { ok: true; vote: VoteRecord }
    | { ok: false; code: 'ALREADY_VOTED' } {
    const key = this.key(input.matchId, input.userId);
    if (this.byMatchUser.has(key)) {
      return { ok: false, code: 'ALREADY_VOTED' };
    }

    const vote: VoteRecord = {
      matchId: input.matchId,
      userId: input.userId,
      side: input.side,
      createdAt: (input.now ?? new Date()).toISOString()
    };

    this.byMatchUser.set(key, vote);
    return { ok: true, vote };
  }

  summarize(matchId: string) {
    let left = 0;
    let right = 0;

    for (const vote of this.byMatchUser.values()) {
      if (vote.matchId !== matchId) continue;
      if (vote.side === 'left') left += 1;
      if (vote.side === 'right') right += 1;
    }

    return { left, right, total: left + right };
  }

  private key(matchId: string, userId: string) {
    return `${matchId}:${userId}`;
  }
}
