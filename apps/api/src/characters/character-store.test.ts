import assert from 'node:assert/strict';
import test from 'node:test';
import { CharacterStore } from './character-store.js';

test('listPublic returns only original public characters', () => {
  const store = new CharacterStore([
    {
      id: '1',
      creatorUserId: 'u1',
      name: 'Public One',
      summary: 'summary text 111',
      avatarUrl: 'https://cdn.example.com/1.png',
      coreStats: { power: 10, speed: 20, range: 30, durability: 40 },
      traits: {},
      isOriginalConfirmed: true,
      visibility: 'public',
      createdAt: '2026-03-02T00:00:00.000Z',
      updatedAt: '2026-03-02T00:00:00.000Z'
    },
    {
      id: '2',
      creatorUserId: 'u2',
      name: 'Hidden One',
      summary: 'summary text 222',
      avatarUrl: 'https://cdn.example.com/2.png',
      coreStats: { power: 10, speed: 20, range: 30, durability: 40 },
      traits: {},
      isOriginalConfirmed: true,
      visibility: 'hidden',
      createdAt: '2026-03-02T01:00:00.000Z',
      updatedAt: '2026-03-02T01:00:00.000Z'
    }
  ]);

  const list = store.listPublic();
  assert.equal(list.length, 1);
  assert.equal(list[0]?.id, '1');
});

test('patch denies non-owner user edits', () => {
  const store = new CharacterStore([
    {
      id: 'c1',
      creatorUserId: 'owner',
      name: 'Original',
      summary: 'summary text 111',
      avatarUrl: 'https://cdn.example.com/1.png',
      coreStats: { power: 10, speed: 20, range: 30, durability: 40 },
      traits: {},
      isOriginalConfirmed: true,
      visibility: 'public',
      createdAt: '2026-03-02T00:00:00.000Z',
      updatedAt: '2026-03-02T00:00:00.000Z'
    }
  ]);

  const result = store.patch({
    id: 'c1',
    actorUserId: 'other',
    actorRole: 'USER',
    name: 'Hacked'
  });

  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, 'FORBIDDEN');
});
