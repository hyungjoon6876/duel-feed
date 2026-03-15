'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Nav } from '@/components/nav';
import { Card } from '@/components/card';
import { Button } from '@/components/button';
import { useAuth } from '@/lib/auth-context';

/**
 * Character creation is now admin-only.
 * This page redirects admins to the admin tool and shows a message to others.
 */
export default function NewCharacterPage() {
  const router = useRouter();
  const { user, loading } = useAuth();

  // Redirect admins to the admin character creation page
  useEffect(() => {
    if (!loading && user && (user.role === 'ADMIN' || user.role === 'MODERATOR')) {
      router.replace('/admin/characters/new');
    }
  }, [user, loading, router]);

  if (loading) {
    return (
      <>
        <Nav />
        <main className="mx-auto max-w-2xl px-4 py-12">
          <div className="h-48 animate-pulse rounded-2xl bg-zinc-900/40" />
        </main>
      </>
    );
  }

  return (
    <>
      <Nav />
      <main className="mx-auto max-w-2xl px-4 py-16 text-center">
        <Card>
          <div className="py-8">
            <svg className="mx-auto mb-4 h-12 w-12 text-zinc-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z" />
            </svg>
            <h1 className="mb-2 text-xl font-black text-zinc-100">
              Characters are Managed by Admins
            </h1>
            <p className="mb-6 text-sm text-zinc-400">
              Character creation and editing is handled by the admin team.
              Browse the existing roster to find characters for your matches.
            </p>
            <a href="/characters">
              <Button variant="primary" size="md">
                Browse Characters
              </Button>
            </a>
          </div>
        </Card>
      </main>
    </>
  );
}
