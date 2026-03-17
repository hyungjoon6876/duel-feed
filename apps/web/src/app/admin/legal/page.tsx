'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/button';
import { Pagination } from '@/components/pagination';
import { apiFetch } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import type { LegalRequest, LegalRequestStatus, LegalRequestType } from '@/lib/types';

// ── Filter options ────────────────────────────────────────────────

const STATUS_OPTIONS: { value: LegalRequestStatus | 'all'; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'received', label: 'Received' },
  { value: 'limited', label: 'Limited' },
  { value: 'resolved', label: 'Resolved' },
  { value: 'rejected', label: 'Rejected' },
];

const TYPE_OPTIONS: { value: LegalRequestType | 'all'; label: string }[] = [
  { value: 'all', label: 'All Types' },
  { value: 'dmca', label: 'DMCA' },
  { value: 'court_order', label: 'Court Order' },
  { value: 'privacy_request', label: 'Privacy Request' },
  { value: 'other', label: 'Other' },
];

const statusBadge: Record<LegalRequestStatus, string> = {
  received: 'bg-amber-500/20 text-amber-400',
  limited: 'bg-blue-500/20 text-blue-400',
  resolved: 'bg-emerald-500/20 text-emerald-400',
  rejected: 'bg-zinc-600/20 text-zinc-400',
};

const typeBadge: Record<LegalRequestType, string> = {
  dmca: 'bg-red-500/20 text-red-400',
  court_order: 'bg-amber-500/20 text-amber-400',
  privacy_request: 'bg-violet-500/20 text-violet-400',
  other: 'bg-zinc-600/20 text-zinc-400',
};

// ── Helpers ───────────────────────────────────────────────────────

function isDueDateOverdue(dueAt: string | null): boolean {
  if (!dueAt) return false;
  return new Date(dueAt) < new Date();
}

function isDueDateSoon(dueAt: string | null): boolean {
  if (!dueAt) return false;
  const due = new Date(dueAt);
  const threeDays = new Date();
  threeDays.setDate(threeDays.getDate() + 3);
  return due <= threeDays && due >= new Date();
}

// ── Component ─────────────────────────────────────────────────────

export default function LegalRequestsPage() {
  const { user } = useAuth();

  const [requests, setRequests] = useState<LegalRequest[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);

  const [statusFilter, setStatusFilter] = useState<LegalRequestStatus | 'all'>('received');
  const [typeFilter, setTypeFilter] = useState<LegalRequestType | 'all'>('all');

  const fetchRequests = useCallback(
    async (cursor?: string, reset = false) => {
      setLoading(true);
      const params = new URLSearchParams();
      if (cursor) params.set('cursor', cursor);
      params.set('limit', '20');
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (typeFilter !== 'all') params.set('type', typeFilter);

      const res = await apiFetch<LegalRequest[]>(
        `/admin/legal-requests?${params.toString()}`,
      );
      if (res.ok) {
        setRequests((prev) => (reset ? res.data : [...prev, ...res.data]));
        setNextCursor(res.meta?.nextCursor);
      }
      setLoading(false);
    },
    [statusFilter, typeFilter],
  );

  useEffect(() => {
    if (user?.role === 'ADMIN') {
      fetchRequests(undefined, true);
    }
  }, [fetchRequests, user]);

  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-xl font-black text-zinc-100">Legal Requests</h1>
        <a href="/admin/legal/new">
          <Button variant="primary" size="sm">
            New Request
          </Button>
        </a>
      </div>

      {/* Filters */}
      <div className="mb-6 space-y-3">
        <div>
          <span className="mr-2 text-[10px] font-bold uppercase tracking-wider text-zinc-500">
            Status
          </span>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {STATUS_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setStatusFilter(opt.value)}
                className={[
                  'rounded-lg px-2.5 py-1 text-xs font-medium transition-colors',
                  statusFilter === opt.value
                    ? 'bg-violet-600 text-white'
                    : 'bg-zinc-800 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200',
                ].join(' ')}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div>
          <span className="mr-2 text-[10px] font-bold uppercase tracking-wider text-zinc-500">
            Type
          </span>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {TYPE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setTypeFilter(opt.value)}
                className={[
                  'rounded-lg px-2.5 py-1 text-xs font-medium transition-colors',
                  typeFilter === opt.value
                    ? 'bg-violet-600 text-white'
                    : 'bg-zinc-800 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200',
                ].join(' ')}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="overflow-x-auto rounded-xl border border-zinc-800">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-zinc-800 bg-zinc-900/60">
              <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider text-zinc-500">
                Type
              </th>
              <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider text-zinc-500">
                Requester
              </th>
              <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider text-zinc-500">
                Target
              </th>
              <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider text-zinc-500">
                Status
              </th>
              <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider text-zinc-500">
                Due Date
              </th>
              <th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800/50">
            {requests.map((r) => {
              const overdue = isDueDateOverdue(r.dueAt);
              const soon = isDueDateSoon(r.dueAt);

              return (
                <tr
                  key={r.id}
                  className="transition-colors hover:bg-zinc-900/40"
                >
                  <td className="px-4 py-3">
                    <span
                      className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${typeBadge[r.type]}`}
                    >
                      {r.type.replace('_', ' ')}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-sm text-zinc-200">
                    {r.requesterName}
                  </td>
                  <td className="px-4 py-3">
                    <span className="text-xs font-medium uppercase text-zinc-500">
                      {r.targetType}
                    </span>
                    <span className="ml-1 text-sm text-zinc-300">
                      {r.targetId.slice(0, 8)}...
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${statusBadge[r.status]}`}
                    >
                      {r.status}
                    </span>
                    {r.legalHold && (
                      <span className="ml-1 rounded bg-red-500/20 px-1.5 py-0.5 text-[9px] font-bold uppercase text-red-400">
                        Hold
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {r.dueAt ? (
                      <span
                        className={[
                          'text-xs font-medium',
                          overdue
                            ? 'text-red-400'
                            : soon
                              ? 'text-amber-400'
                              : 'text-zinc-400',
                        ].join(' ')}
                      >
                        {overdue && 'OVERDUE '}
                        {new Date(r.dueAt).toLocaleDateString()}
                      </span>
                    ) : (
                      <span className="text-xs text-zinc-600">--</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <a
                      href={`/admin/legal/${r.id}`}
                      className="text-xs font-medium text-violet-400 hover:text-violet-300"
                    >
                      View
                    </a>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {/* Empty state */}
        {!loading && requests.length === 0 && (
          <div className="py-16 text-center">
            <p className="text-sm text-zinc-500">No legal requests match the current filters.</p>
          </div>
        )}

        {/* Loading skeleton */}
        {loading && requests.length === 0 && (
          <div className="space-y-0">
            {Array.from({ length: 5 }).map((_, i) => (
              <div
                key={i}
                className="flex items-center gap-4 border-b border-zinc-800/50 px-4 py-3"
              >
                <div className="h-4 w-16 animate-pulse rounded bg-zinc-800" />
                <div className="h-4 w-24 animate-pulse rounded bg-zinc-800" />
                <div className="h-4 w-20 animate-pulse rounded bg-zinc-800" />
                <div className="h-4 w-16 animate-pulse rounded bg-zinc-800" />
                <div className="h-4 w-20 animate-pulse rounded bg-zinc-800" />
              </div>
            ))}
          </div>
        )}
      </div>

      <Pagination
        nextCursor={nextCursor}
        loading={loading}
        onLoadMore={(cursor) => fetchRequests(cursor)}
      />
    </div>
  );
}
