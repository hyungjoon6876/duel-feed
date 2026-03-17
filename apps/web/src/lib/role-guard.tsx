'use client';

import { useEffect, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from './auth-context';
import type { UserRole } from './types';

// ── Role hierarchy ────────────────────────────────────────────────

const ROLE_LEVEL: Record<UserRole, number> = {
  USER: 0,
  CREATOR: 1,
  MODERATOR: 2,
  ADMIN: 3,
};

// ── Hook ──────────────────────────────────────────────────────────

/**
 * Redirects to `/` if the authenticated user does not have the
 * required minimum role.  Returns `{ authorized, loading }`.
 */
export function useRoleGuard(minRole: 'MODERATOR' | 'ADMIN') {
  const { user, loading } = useAuth();
  const router = useRouter();

  const authorized =
    !loading && !!user && ROLE_LEVEL[user.role] >= ROLE_LEVEL[minRole];

  useEffect(() => {
    if (!loading && !authorized) {
      router.replace('/');
    }
  }, [loading, authorized, router]);

  return { authorized, loading };
}

// ── Wrapper component ─────────────────────────────────────────────

export interface RoleGuardProps {
  minRole: 'MODERATOR' | 'ADMIN';
  children: ReactNode;
}

/**
 * Renders children only when the current user meets the minimum role.
 * Shows a loading skeleton while auth state is resolving, then
 * redirects unauthorized users.
 */
export function RoleGuard({ minRole, children }: RoleGuardProps) {
  const { authorized, loading } = useRoleGuard(minRole);

  if (loading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-violet-500 border-t-transparent" />
      </div>
    );
  }

  if (!authorized) {
    return null;
  }

  return <>{children}</>;
}
