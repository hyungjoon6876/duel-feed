import { randomUUID } from 'node:crypto';

export type CharacterVisibility = 'public' | 'limited' | 'hidden';

export type CharacterRecord = {
  id: string;
  creatorUserId: string;
  name: string;
  summary: string;
  avatarUrl: string;
  coreStats: {
    power: number;
    speed: number;
    range: number;
    durability: number;
  };
  traits: Record<string, unknown>;
  isOriginalConfirmed: boolean;
  visibility: CharacterVisibility;
  createdAt: string;
  updatedAt: string;
};

export class CharacterStore {
  private readonly records = new Map<string, CharacterRecord>();

  canView(input: {
    character: CharacterRecord;
    actorUserId?: string;
    actorRole?: 'USER' | 'CREATOR' | 'MODERATOR' | 'ADMIN';
  }): boolean {
    if (input.character.visibility === 'public' && input.character.isOriginalConfirmed) {
      return true;
    }

    const privileged = input.actorRole === 'MODERATOR' || input.actorRole === 'ADMIN';
    return privileged || input.character.creatorUserId === input.actorUserId;
  }

  constructor(seed: CharacterRecord[] = []) {
    for (const item of seed) this.records.set(item.id, item);
  }

  create(input: Omit<CharacterRecord, 'id' | 'createdAt' | 'updatedAt' | 'visibility'>): CharacterRecord {
    const now = new Date().toISOString();
    const visibility: CharacterVisibility = input.isOriginalConfirmed ? 'public' : 'hidden';
    const record: CharacterRecord = { ...input, id: randomUUID(), createdAt: now, updatedAt: now, visibility };
    this.records.set(record.id, record);
    return record;
  }

  get(id: string) {
    return this.records.get(id) ?? null;
  }

  listVisible(input: {
    visibility: CharacterVisibility;
    actorUserId?: string;
    actorRole?: 'USER' | 'CREATOR' | 'MODERATOR' | 'ADMIN';
  }) {
    return [...this.records.values()]
      .filter((character) => character.visibility === input.visibility)
      .filter((character) => this.canView({ character, actorUserId: input.actorUserId, actorRole: input.actorRole }))
      .sort((a, b) => (a.createdAt === b.createdAt ? b.id.localeCompare(a.id) : b.createdAt.localeCompare(a.createdAt)));
  }

  listPublic() {
    return this.listVisible({ visibility: 'public' });
  }

  patch(input: {
    id: string;
    actorUserId: string;
    actorRole: 'USER' | 'CREATOR' | 'MODERATOR' | 'ADMIN';
    name?: string;
    summary?: string;
    avatarUrl?: string;
    coreStats?: CharacterRecord['coreStats'];
    traits?: Record<string, unknown>;
    visibility?: CharacterVisibility;
  }): { ok: true; character: CharacterRecord } | { ok: false; code: 'RESOURCE_NOT_FOUND' | 'FORBIDDEN' } {
    const existing = this.records.get(input.id);
    if (!existing) return { ok: false, code: 'RESOURCE_NOT_FOUND' };

    const privileged = input.actorRole === 'MODERATOR' || input.actorRole === 'ADMIN';
    if (!privileged && existing.creatorUserId !== input.actorUserId) {
      return { ok: false, code: 'FORBIDDEN' };
    }

    const updated: CharacterRecord = {
      ...existing,
      name: input.name ?? existing.name,
      summary: input.summary ?? existing.summary,
      avatarUrl: input.avatarUrl ?? existing.avatarUrl,
      coreStats: input.coreStats ?? existing.coreStats,
      traits: input.traits ?? existing.traits,
      visibility: input.visibility ?? existing.visibility,
      updatedAt: new Date().toISOString()
    };

    this.records.set(updated.id, updated);
    return { ok: true, character: updated };
  }
}
