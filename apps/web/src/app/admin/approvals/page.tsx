'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Nav } from '@/components/nav';
import { Card } from '@/components/card';
import { Pagination } from '@/components/pagination';
import { ApprovalDialog } from '@/components/approval-dialog';
import { Button } from '@/components/button';
import { apiFetch } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import type { ChangeApproval, ApprovalStatus } from '@/lib/types';

const statusColors: Record<ApprovalStatus, string> = {
  pending: 'bg-amber-500/20 text-amber-400',
  approved: 'bg-emerald-500/20 text-emerald-400',
  rejected: 'bg-red-500/20 text-red-400',
};

export default function ApprovalsPage() {
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();

  const [approvals, setApprovals] = useState<ChangeApproval[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const [selectedApproval, setSelectedApproval] = useState<ChangeApproval | null>(null);

  // Admin guard
  useEffect(() => {
    if (!authLoading && (!user || user.role !== 'ADMIN')) {
      router.replace('/me');
    }
  }, [user, authLoading, router]);

  const fetchApprovals = useCallback(async (cursor?: string, reset = false) => {
    setLoading(true);
    const params = new URLSearchParams();
    if (cursor) params.set('cursor', cursor);
    params.set('limit', '20');
    params.set('status', 'pending');

    const qs = params.toString();
    const res = await apiFetch<ChangeApproval[]>(`/admin/approvals?${qs}`);

    if (res.ok) {
      setApprovals((prev) => (reset ? res.data : [...prev, ...res.data]));
      setNextCursor(res.meta?.nextCursor);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (user?.role === 'ADMIN') fetchApprovals(undefined, true);
  }, [fetchApprovals, user]);

  function handleApproved() {
    setSelectedApproval(null);
    fetchApprovals(undefined, true);
  }

  if (authLoading || !user) {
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
        <div className="mb-6 flex items-center gap-2 text-sm text-zinc-500">
          <a href="/me" className="hover:text-zinc-300">Profile</a>
          <span className="text-zinc-700">/</span>
          <span className="text-zinc-300">Pending Approvals</span>
        </div>

        <h1 className="mb-6 text-2xl font-black text-zinc-100">Pending Approvals</h1>

        {!loading && approvals.length === 0 ? (
          <div className="py-16 text-center">
            <p className="text-zinc-500">No pending approvals.</p>
          </div>
        ) : (
          <div className="space-y-3">
            {approvals.map((a) => (
              <Card key={a.id} className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-zinc-100">{a.actionType}</span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${statusColors[a.status]}`}
                    >
                      {a.status}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-zinc-500">
                    {a.targetType} / {a.targetId}
                  </p>
                  <p className="mt-0.5 text-xs text-zinc-500">
                    By {a.requestedByName} on {new Date(a.createdAt).toLocaleDateString()}
                  </p>
                </div>

                {a.status === 'pending' && a.requestedBy !== user.id && (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => setSelectedApproval(a)}
                  >
                    Review
                  </Button>
                )}

                {a.requestedBy === user.id && (
                  <span className="text-xs text-zinc-500 italic">Your request</span>
                )}
              </Card>
            ))}

            {loading && (
              <div className="space-y-3">
                {Array.from({ length: 3 }).map((_, i) => (
                  <div key={i} className="h-16 animate-pulse rounded-2xl bg-zinc-900/40" />
                ))}
              </div>
            )}
          </div>
        )}

        <Pagination
          nextCursor={nextCursor}
          loading={loading}
          onLoadMore={(cursor) => fetchApprovals(cursor)}
        />

        {/* Approval dialog */}
        {selectedApproval && (
          <ApprovalDialog
            approval={selectedApproval}
            onClose={() => setSelectedApproval(null)}
            onApproved={handleApproved}
          />
        )}
      </main>
    </>
  );
}
