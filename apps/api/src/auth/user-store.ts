import { createHash, randomUUID } from 'node:crypto';

export type AppUserRole = 'USER' | 'CREATOR' | 'MODERATOR' | 'ADMIN';
export type AppUserStatus = 'active' | 'suspended' | 'deleted';

export type AppUser = {
  id: string;
  email: string;
  displayName: string;
  oauthSubject: string;
  role: AppUserRole;
  status: AppUserStatus;
  isPrivacyOfficer: boolean;
};

export interface UserStorePort {
  getById(id: string): AppUser | undefined;
  getOrCreateGuest(id: string): AppUser;
  upsertGoogleUser(params: { subject: string; email: string; displayName: string }): AppUser;
  setStatus(id: string, status: AppUserStatus): AppUser | undefined;
  anonymize(id: string): AppUser | undefined;
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export class InMemoryUserStore implements UserStorePort {
  private readonly byId = new Map<string, AppUser>();
  private readonly byOauthSubject = new Map<string, string>();
  private readonly byEmail = new Map<string, string>();

  constructor(seedUsers: AppUser[] = []) {
    for (const user of seedUsers) {
      this.save({ ...user });
    }
  }

  getById(id: string): AppUser | undefined {
    return this.byId.get(id);
  }

  getOrCreateGuest(id: string): AppUser {
    const existing = this.byId.get(id);
    if (existing) {
      return existing;
    }

    const created: AppUser = {
      id,
      email: `${id}@example.local`,
      displayName: 'Guest User',
      oauthSubject: `oauth-${id}`,
      role: 'USER',
      status: 'active',
      isPrivacyOfficer: false
    };
    this.save(created);
    return created;
  }

  upsertGoogleUser(params: { subject: string; email: string; displayName: string }): AppUser {
    const email = normalizeEmail(params.email);
    const existingBySubjectId = this.byOauthSubject.get(params.subject);
    const existingByEmailId = this.byEmail.get(email);

    if (
      existingBySubjectId &&
      existingByEmailId &&
      existingBySubjectId !== existingByEmailId
    ) {
      throw new Error('user_store_identity_conflict');
    }

    const existing =
      (existingBySubjectId ? this.byId.get(existingBySubjectId) : undefined) ??
      (existingByEmailId ? this.byId.get(existingByEmailId) : undefined);

    if (existing) {
      const updated: AppUser = {
        ...existing,
        email,
        displayName: params.displayName,
        oauthSubject: params.subject
      };
      this.save(updated, existing);
      return updated;
    }

    const created: AppUser = {
      id: randomUUID(),
      email,
      displayName: params.displayName,
      oauthSubject: params.subject,
      role: 'USER',
      status: 'active',
      isPrivacyOfficer: false
    };
    this.save(created);
    return created;
  }

  setStatus(id: string, status: AppUserStatus): AppUser | undefined {
    const existing = this.byId.get(id);
    if (!existing) {
      return undefined;
    }

    const updated: AppUser = { ...existing, status };
    this.save(updated, existing);
    return updated;
  }

  anonymize(id: string): AppUser | undefined {
    const existing = this.byId.get(id);
    if (!existing) {
      return undefined;
    }

    const emailHash = createHash('sha256').update(existing.email.toLowerCase()).digest('hex');
    const updated: AppUser = {
      ...existing,
      email: `${emailHash}@deleted.local`,
      displayName: `deleted-user-${existing.id.slice(0, 8)}`,
      oauthSubject: createHash('sha256').update(existing.oauthSubject).digest('hex'),
      status: 'deleted'
    };
    this.save(updated, existing);
    return updated;
  }

  private save(user: AppUser, previous?: AppUser) {
    if (previous) {
      this.byOauthSubject.delete(previous.oauthSubject);
      this.byEmail.delete(normalizeEmail(previous.email));
    }

    this.byId.set(user.id, user);
    this.byOauthSubject.set(user.oauthSubject, user.id);
    this.byEmail.set(normalizeEmail(user.email), user.id);
  }
}

export interface DbUserStoreAdapter {
  getById(id: string): AppUser | undefined;
  findByOauthSubject(subject: string): AppUser | undefined;
  findByEmail(email: string): AppUser | undefined;
  insert(user: AppUser): AppUser;
  update(user: AppUser): AppUser;
}

export class DbUserStore implements UserStorePort {
  constructor(private readonly adapter: DbUserStoreAdapter) {}

  getById(id: string): AppUser | undefined {
    return this.adapter.getById(id);
  }

  getOrCreateGuest(id: string): AppUser {
    const existing = this.adapter.getById(id);
    if (existing) {
      return existing;
    }

    const created: AppUser = {
      id,
      email: `${id}@example.local`,
      displayName: 'Guest User',
      oauthSubject: `oauth-${id}`,
      role: 'USER',
      status: 'active',
      isPrivacyOfficer: false
    };
    return this.adapter.insert(created);
  }

  upsertGoogleUser(params: { subject: string; email: string; displayName: string }): AppUser {
    const email = normalizeEmail(params.email);
    const existingBySubject = this.adapter.findByOauthSubject(params.subject);
    const existingByEmail = this.adapter.findByEmail(email);

    if (existingBySubject && existingByEmail && existingBySubject.id !== existingByEmail.id) {
      throw new Error('user_store_identity_conflict');
    }

    const existing = existingBySubject ?? existingByEmail;
    if (existing) {
      return this.adapter.update({
        ...existing,
        email,
        displayName: params.displayName,
        oauthSubject: params.subject
      });
    }

    return this.adapter.insert({
      id: randomUUID(),
      email,
      displayName: params.displayName,
      oauthSubject: params.subject,
      role: 'USER',
      status: 'active',
      isPrivacyOfficer: false
    });
  }

  setStatus(id: string, status: AppUserStatus): AppUser | undefined {
    const existing = this.adapter.getById(id);
    if (!existing) {
      return undefined;
    }

    return this.adapter.update({ ...existing, status });
  }

  anonymize(id: string): AppUser | undefined {
    const existing = this.adapter.getById(id);
    if (!existing) {
      return undefined;
    }

    const emailHash = createHash('sha256').update(existing.email.toLowerCase()).digest('hex');
    return this.adapter.update({
      ...existing,
      email: `${emailHash}@deleted.local`,
      displayName: `deleted-user-${existing.id.slice(0, 8)}`,
      oauthSubject: createHash('sha256').update(existing.oauthSubject).digest('hex'),
      status: 'deleted'
    });
  }
}
