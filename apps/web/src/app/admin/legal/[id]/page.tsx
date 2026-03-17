'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { Card } from '@/components/card';
import { Button } from '@/components/button';
import { apiFetch } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import type { LegalRequest, LegalRequestStatus } from '@/lib/types';

// ── Constants ─────────────────────────────────────────────────────

const statusBadge: Record<LegalRequestStatus, string> = {
  received: 'bg-amber-500/20 text-amber-400',
  limited: 'bg-blue-500/20 text-blue-400',
  resolved: 'bg-emerald-500/20 text-emerald-400',
  rejected: 'bg-zinc-600/20 text-zinc-400',
};

// ── Component ─────────────────────────────────────────────────────

export default function LegalRequestDetailPage() {
  const params = useParams<{ id: string }>();
  const { user } = useAuth();

  const [request, setRequest] = useState<LegalRequest | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [resolveReason, setResolveReason] = useState('');
  const [resolving, setResolving] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);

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
      headers: { 'X-Confirm-Action': 'true' },
      body: JSON.stringify({ reason: resolveReason.trim() }),
    });

    if (res.ok) {
      setRequest(res.data);
    } else {
      setResolveError(res.error.message);
    }
    setResolving(false);
  }

  // ── Loading / error states ────────────────────────────────────

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-8 w-48 animate-pulse rounded bg-zinc-800" />
        <div className="h-64 animate-pulse rounded-2xl bg-zinc-900/40" />
      </div>
    );
  }

  if (error || !request) {
    return (
      <div className="py-16 text-center">
        <h1 className="text-xl font-bold text-zinc-100">Request not found</h1>
        <p className="mt-2 text-sm text-zinc-500">{error}</p>
        <a
          href="/admin/legal"
          className="mt-4 inline-block text-sm text-violet-400 hover:text-violet-300"
        >
          Back to legal requests
        </a>
      </div>
    );
  }

  // ── Render ────────────────────────────────────────────────────

  return (
    <div>
      {/* Breadcrumb */}
      <div className="mb-4 flex items-center gap-2 text-sm text-zinc-500">
        <a href="/admin/legal" className="hover:text-zinc-300">
          Legal Requests
        </a>
        <span className="text-zinc-700">/</span>
        <span className="text-zinc-300">Detail</span>
      </div>

      <div className="mb-6 flex items-center gap-3">
        <h1 className="text-xl font-black text-zinc-100">Legal Request Detail</h1>
        <span
          className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase ${statusBadge[request.status]}`}
        >
          {request.status}
        </span>
        {request.legalHold && (
          <span className="rounded bg-red-500/20 px-2 py-0.5 text-[10px] font-bold uppercase text-red-400">
            Legal Hold
          </span>
        )}
      </div>

      {/* Request info */}
      <Card className="mb-6">
        <div className="space-y-3">
          <h2 className="text-xs font-bold uppercase tracking-wider text-zinc-500">
            Request Info
          </h2>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <span className="text-[10px] uppercase text-zinc-500">Type</span>
              <p className="text-sm font-medium text-zinc-200">
                {request.type.replace('_', ' ')}
              </p>
            </div>
            <div>
              <span className="text-[10px] uppercase text-zinc-500">Target</span>
              <p className="text-sm font-medium text-zinc-200">
                {request.targetType} / {request.targetId}
              </p>
            </div>
            <div>
              <span className="text-[10px] uppercase text-zinc-500">Requester</span>
              <p className="text-sm font-medium text-zinc-200">{request.requesterName}</p>
            </div>
            <div>
              <span className="text-[10px] uppercase text-zinc-500">Filed</span>
              <p className="text-sm font-medium text-zinc-200">
                {new Date(request.createdAt).toLocaleString()}
              </p>
            </div>
            {request.dueAt && (
              <div>
                <span className="text-[10px] uppercase text-zinc-500">Due Date</span>
                <p
                  className={[
                    'text-sm font-medium',
                    new Date(request.dueAt) < new Date()
                      ? 'text-red-400'
                      : 'text-zinc-200',
                  ].join(' ')}
                >
                  {new Date(request.dueAt).toLocaleDateString()}
                  {new Date(request.dueAt) < new Date() && ' (OVERDUE)'}
                </p>
              </div>
            )}
          </div>

          <div>
            <span className="text-[10px] uppercase text-zinc-500">Reason</span>
            <p className="mt-1 whitespace-pre-wrap text-sm text-zinc-300">
              {request.reason}
            </p>
          </div>
        </div>
      </Card>

      {/* Resolution */}
      {request.status === 'resolved' || request.status === 'rejected' ? (
        <Card>
          <h2 className="mb-2 text-xs font-bold uppercase tracking-wider text-zinc-500">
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
          <h2 className="mb-4 text-xs font-bold uppercase tracking-wider text-zinc-500">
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
    </div>
  );
}
