'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { Nav } from '@/components/nav';
import { Card } from '@/components/card';
import { Button } from '@/components/button';
import { apiFetch } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import type { LegalRequest } from '@/lib/types';

export default function LegalRequestDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();

  const [request, setRequest] = useState<LegalRequest | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [resolveReason, setResolveReason] = useState('');
  const [resolving, setResolving] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);

  // Admin guard
  useEffect(() => {
    if (!authLoading && (!user || user.role !== 'ADMIN')) {
      router.replace('/me');
    }
  }, [user, authLoading, router]);

  const fetchRequest = useCallback(async () => {
    setLoading(true);
    const res = await apiFetch<LegalRequest>(`/admin/legal-requests/${params.id}`);
    if (res.ok) {
      setRequest(res.data);
    } else {
      setError(res.error.message);
    }
    setLoading(false);
  }, [params.id]);

  useEffect(() => {
    if (user?.role === 'ADMIN') fetchRequest();
  }, [fetchRequest, user]);

  async function handleResolve(e: React.FormEvent) {
    e.preventDefault();
    setResolving(true);
    setResolveError(null);

    const res = await apiFetch<LegalRequest>(`/admin/legal-requests/${params.id}/resolve`, {
      method: 'POST',
      headers: {
        'X-Confirm-Action': 'true',
      },
      body: JSON.stringify({
        reason: resolveReason.trim(),
      }),
    });

    if (res.ok) {
      setRequest(res.data);
    } else {
      setResolveError(res.error.message);
    }
    setResolving(false);
  }

  if (loading || authLoading) {
    return (
      <>
        <Nav />
        <main className="mx-auto max-w-3xl px-4 py-12">
          <div className="h-64 animate-pulse rounded-2xl bg-zinc-900/40" />
        </main>
      </>
    );
  }

  if (error || !request) {
    return (
      <>
        <Nav />
        <main className="mx-auto max-w-3xl px-4 py-12 text-center">
          <h1 className="text-2xl font-bold text-zinc-100">Request not found</h1>
          <p className="mt-2 text-zinc-500">{error}</p>
        </main>
      </>
    );
  }

  return (
    <>
      <Nav />
      <main className="mx-auto max-w-3xl px-4 py-8">
        <div className="mb-6 flex items-center gap-2 text-sm text-zinc-500">
          <a href="/me" className="hover:text-zinc-300">Profile</a>
          <span className="text-zinc-700">/</span>
          <span className="text-zinc-300">Legal Request</span>
        </div>

        <h1 className="mb-6 text-2xl font-black text-zinc-100">Legal Request Detail</h1>

        {/* Request info */}
        <Card className="mb-6">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold uppercase tracking-wider text-zinc-400">
                Request Info
              </h2>
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-bold uppercase ${
                  request.status === 'open'
                    ? 'bg-amber-500/20 text-amber-400'
                    : 'bg-emerald-500/20 text-emerald-400'
                }`}
              >
                {request.status}
              </span>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <span className="text-xs text-zinc-500">Type</span>
                <p className="text-sm font-medium text-zinc-200">{request.type}</p>
              </div>
              <div>
                <span className="text-xs text-zinc-500">Target</span>
                <p className="text-sm font-medium text-zinc-200">
                  {request.targetType} / {request.targetId}
                </p>
              </div>
              <div>
                <span className="text-xs text-zinc-500">Requester</span>
                <p className="text-sm font-medium text-zinc-200">{request.requesterName}</p>
              </div>
              <div>
                <span className="text-xs text-zinc-500">Filed</span>
                <p className="text-sm font-medium text-zinc-200">
                  {new Date(request.createdAt).toLocaleString()}
                </p>
              </div>
            </div>

            <div>
              <span className="text-xs text-zinc-500">Reason</span>
              <p className="mt-1 whitespace-pre-wrap text-sm text-zinc-300">{request.reason}</p>
            </div>
          </div>
        </Card>

        {/* Resolution */}
        {request.status === 'resolved' ? (
          <Card>
            <h2 className="mb-2 text-sm font-bold uppercase tracking-wider text-zinc-400">
              Resolution
            </h2>
            <p className="text-sm text-zinc-300">{request.resolvedReason}</p>
            <div className="mt-3 flex items-center gap-3 text-xs text-zinc-500">
              <span>Resolved by: {request.resolvedBy}</span>
              {request.resolvedAt && (
                <span>{new Date(request.resolvedAt).toLocaleString()}</span>
              )}
            </div>
          </Card>
        ) : (
          <Card>
            <h2 className="mb-4 text-sm font-bold uppercase tracking-wider text-zinc-400">
              Resolve Request
            </h2>
            <form onSubmit={handleResolve}>
              <textarea
                value={resolveReason}
                onChange={(e) => setResolveReason(e.target.value)}
                rows={4}
                required
                minLength={10}
                maxLength={2000}
                placeholder="Describe the resolution and actions taken..."
                className="w-full resize-none rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-3 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50"
              />

              {resolveError && (
                <p className="mt-2 text-sm text-red-400">{resolveError}</p>
              )}

              <div className="mt-4 flex justify-end">
                <Button
                  type="submit"
                  variant="primary"
                  size="md"
                  loading={resolving}
                  disabled={resolveReason.trim().length < 10}
                >
                  Resolve Request
                </Button>
              </div>
            </form>
          </Card>
        )}
      </main>
    </>
  );
}
