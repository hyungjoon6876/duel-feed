import type { AppUser, AppUserRole, AppUserStatus, DbUserStoreAdapter } from './user-store.js';

type UserRow = {
  id: string;
  email: string;
  display_name: string;
  oauth_subject: string;
  role: string;
  status: string;
  is_privacy_officer: boolean;
};

export interface UserStoreSqlExecutor {
  queryOne(sql: string, params: readonly unknown[]): unknown;
  execute(sql: string, params: readonly unknown[]): number;
}

function toAppUser(row: UserRow): AppUser {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    oauthSubject: row.oauth_subject,
    role: row.role as AppUserRole,
    status: row.status as AppUserStatus,
    isPrivacyOfficer: row.is_privacy_officer
  };
}

export class SqlDbUserStoreAdapter implements DbUserStoreAdapter {
  constructor(private readonly db: UserStoreSqlExecutor) {}

  getById(id: string): AppUser | undefined {
    const row = this.db.queryOne(
      `select id, email, display_name, oauth_subject, role, status, is_privacy_officer
         from users
        where id = $1`,
      [id]
    ) as UserRow | undefined;
    return row ? toAppUser(row) : undefined;
  }

  findByOauthSubject(subject: string): AppUser | undefined {
    const row = this.db.queryOne(
      `select id, email, display_name, oauth_subject, role, status, is_privacy_officer
         from users
        where oauth_provider = 'google'
          and oauth_subject = $1`,
      [subject]
    ) as UserRow | undefined;
    return row ? toAppUser(row) : undefined;
  }

  findByEmail(email: string): AppUser | undefined {
    const row = this.db.queryOne(
      `select id, email, display_name, oauth_subject, role, status, is_privacy_officer
         from users
        where lower(email) = lower($1)`,
      [email]
    ) as UserRow | undefined;
    return row ? toAppUser(row) : undefined;
  }

  insert(user: AppUser): AppUser {
    const affected = this.db.execute(
      `insert into users (id, oauth_provider, oauth_subject, email, display_name, role, status, is_privacy_officer, updated_at)
       values ($1, 'google', $2, $3, $4, $5, $6, $7, now())`,
      [user.id, user.oauthSubject, user.email, user.displayName, user.role, user.status, user.isPrivacyOfficer]
    );

    if (affected !== 1) {
      throw new Error('user_store_db_write_failed');
    }

    return user;
  }

  update(user: AppUser): AppUser {
    const affected = this.db.execute(
      `update users
          set oauth_subject = $2,
              email = $3,
              display_name = $4,
              role = $5,
              status = $6,
              is_privacy_officer = $7,
              updated_at = now()
        where id = $1`,
      [user.id, user.oauthSubject, user.email, user.displayName, user.role, user.status, user.isPrivacyOfficer]
    );

    if (affected !== 1) {
      throw new Error('user_store_db_write_failed');
    }

    return user;
  }
}
