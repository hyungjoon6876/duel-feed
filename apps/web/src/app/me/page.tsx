'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Nav } from '@/components/nav';
import { Card } from '@/components/card';
import { Button } from '@/components/button';
import { useAuth } from '@/lib/auth-context';
import type { UserRole } from '@/lib/types';

const roleBadge: Record<UserRole, string> = {
  ADMIN: 'bg-red-500/20 text-red-400 ring-red-500/30',
  MODERATOR: 'bg-amber-500/20 text-amber-400 ring-amber-500/30',
  CREATOR: 'bg-violet-500/20 text-violet-400 ring-violet-500/30',
  USER: 'bg-zinc-700/50 text-zinc-400 ring-zinc-600/30',
};

export default function ProfilePage() {
  const router = useRouter();
  const { user, loading } = useAuth();

  useEffect(() => {
    if (!loading && !user) {
      router.replace('/login');
    }
  }, [user, loading, router]);

  if (loading || !user) {
    return (
      <>
        <Nav />
        <main className="mx-auto max-w-3xl px-4 py-12">
          <div className="h-48 animate-pulse rounded-2xl bg-zinc-900/40" />
        </main>
      </>
    );
  }

  return (
    <>
      <Nav />
      <main className="mx-auto max-w-3xl px-4 py-8">
        <h1 className="mb-6 text-2xl font-black text-zinc-100">My Profile</h1>

        {/* Profile card */}
        <Card className="mb-8">
          <div className="flex items-center gap-4">
            {/* Avatar placeholder */}
            <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-violet-500/20 to-fuchsia-500/20 text-2xl font-bold text-violet-400 ring-2 ring-violet-500/20">
              {user.displayName.charAt(0).toUpperCase()}
            </div>

            <div className="flex-1">
              <h2 className="text-xl font-bold text-zinc-100">{user.displayName}</h2>
              <div className="mt-1 flex items-center gap-3">
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-bold uppercase ring-1 ${roleBadge[user.role]}`}
                >
                  {user.role}
                </span>
                <span className="text-xs text-zinc-500">
                  Joined {new Date(user.createdAt).toLocaleDateString()}
                </span>
              </div>
            </div>
          </div>
        </Card>

        {/* Quick links */}
        <div className="grid gap-4 sm:grid-cols-2">
          <a href="/me/characters" className="block">
            <Card className="group cursor-pointer">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-500/10 text-violet-400">
                  <svg className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                    <path fillRule="evenodd" d="M10 9a3 3 0 100-6 3 3 0 000 6zm-7 9a7 7 0 1114 0H3z" clipRule="evenodd" />
                  </svg>
                </div>
                <div>
                  <h3 className="font-semibold text-zinc-100 group-hover:text-violet-300 transition-colors">
                    My Characters
                  </h3>
                  <p className="text-xs text-zinc-500">View and manage your characters</p>
                </div>
              </div>
            </Card>
          </a>

          <a href="/me/matches" className="block">
            <Card className="group cursor-pointer">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-fuchsia-500/10 text-fuchsia-400">
                  <svg className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                    <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
                  </svg>
                </div>
                <div>
                  <h3 className="font-semibold text-zinc-100 group-hover:text-fuchsia-300 transition-colors">
                    My Matches
                  </h3>
                  <p className="text-xs text-zinc-500">View and publish your matches</p>
                </div>
              </div>
            </Card>
          </a>
        </div>

        {/* Admin links */}
        {(user.role === 'ADMIN' || user.role === 'MODERATOR') && (
          <div className="mt-8">
            <h2 className="mb-3 text-sm font-bold uppercase tracking-wider text-zinc-500">
              Admin Tools
            </h2>
            <div className="grid gap-4 sm:grid-cols-2">
              {user.role === 'ADMIN' && (
                <>
                  <a href="/admin/legal" className="block">
                    <Card className="group cursor-pointer">
                      <h3 className="font-semibold text-zinc-100 group-hover:text-amber-300 transition-colors">
                        Legal Requests
                      </h3>
                      <p className="text-xs text-zinc-500">Review and resolve legal requests</p>
                    </Card>
                  </a>
                  <a href="/admin/approvals" className="block">
                    <Card className="group cursor-pointer">
                      <h3 className="font-semibold text-zinc-100 group-hover:text-amber-300 transition-colors">
                        Pending Approvals
                      </h3>
                      <p className="text-xs text-zinc-500">Dual-control approval queue</p>
                    </Card>
                  </a>
                </>
              )}
            </div>
          </div>
        )}
      </main>
    </>
  );
}
