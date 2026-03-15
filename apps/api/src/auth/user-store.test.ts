import test from 'node:test';
import assert from 'node:assert/strict';
import { DbUserStore, type AppUser, type DbUserStoreAdapter } from './user-store.js';

class FakeDbUserStoreAdapter implements DbUserStoreAdapter {
  private readonly byId = new Map<string, AppUser>();
  private readonly byEmail = new Map<string, string>();
  private readonly bySubject = new Map<string, string>();

  constructor(seed: AppUser[] = []) {
    for (const user of seed) {
      this.persist(user);
    }
  }

  getById(id: string): AppUser | undefined {
    return this.byId.get(id);
  }

  findByOauthSubject(subject: string): AppUser | undefined {
    const id = this.bySubject.get(subject);
    return id ? this.byId.get(id) : undefined;
  }

  findByEmail(email: string): AppUser | undefined {
    const id = this.byEmail.get(email.trim().toLowerCase());
    return id ? this.byId.get(id) : undefined;
  }

  insert(user: AppUser): AppUser {
    this.persist(user);
    return user;
  }

  update(user: AppUser): AppUser {
    this.persist(user);
    return user;
  }

  private persist(user: AppUser) {
    const previous = this.byId.get(user.id);
    if (previous) {
      this.byEmail.delete(previous.email.toLowerCase());
      this.bySubject.delete(previous.oauthSubject);
    }

    this.byId.set(user.id, user);
    this.byEmail.set(user.email.toLowerCase(), user.id);
    this.bySubject.set(user.oauthSubject, user.id);
  }
}

test('DbUserStore upsert normalizes email and updates existing user by subject', () => {
  const adapter = new FakeDbUserStoreAdapter([
    {
      id: 'u1',
      email: 'old@example.com',
      displayName: 'Old Name',
      oauthSubject: 'sub-1',
      role: 'USER',
      status: 'active',
      isPrivacyOfficer: false
    }
  ]);
  const store = new DbUserStore(adapter);

  const updated = store.upsertGoogleUser({
    subject: 'sub-1',
    email: ' New@Example.com ',
    displayName: 'New Name'
  });

  assert.equal(updated.id, 'u1');
  assert.equal(updated.email, 'new@example.com');
  assert.equal(updated.displayName, 'New Name');
});

test('DbUserStore detects identity conflict between email and subject', () => {
  const adapter = new FakeDbUserStoreAdapter([
    {
      id: 'u1',
      email: 'one@example.com',
      displayName: 'One',
      oauthSubject: 'sub-1',
      role: 'USER',
      status: 'active',
      isPrivacyOfficer: false
    },
    {
      id: 'u2',
      email: 'two@example.com',
      displayName: 'Two',
      oauthSubject: 'sub-2',
      role: 'USER',
      status: 'active',
      isPrivacyOfficer: false
    }
  ]);
  const store = new DbUserStore(adapter);

  assert.throws(
    () =>
      store.upsertGoogleUser({
        subject: 'sub-1',
        email: 'two@example.com',
        displayName: 'Conflict'
      }),
    /user_store_identity_conflict/
  );
});

test('DbUserStore anonymize hashes email and sets deleted status', () => {
  const adapter = new FakeDbUserStoreAdapter([
    {
      id: 'deadbeef-0000-0000-0000-000000000000',
      email: 'pii@example.com',
      displayName: 'PII User',
      oauthSubject: 'oauth-subject',
      role: 'USER',
      status: 'active',
      isPrivacyOfficer: false
    }
  ]);
  const store = new DbUserStore(adapter);

  const anonymized = store.anonymize('deadbeef-0000-0000-0000-000000000000');
  assert.ok(anonymized);
  assert.equal(anonymized?.status, 'deleted');
  assert.match(anonymized!.email, /^[a-f0-9]{64}@deleted\.local$/);
  assert.equal(anonymized?.displayName, 'deleted-user-deadbeef');
  assert.notEqual(anonymized?.oauthSubject, 'oauth-subject');
});
