'use client';

import { useCallback, useEffect, useState } from 'react';
import { Pagination } from '@/components/pagination';
import { apiFetch } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import type { AppealDetail, AppealStatus } from '@/lib/types';

// ── Filter options ────────────────────────────────────────────────

const STATUS_OPTIONS: { value: AppealStatus | 'all'; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'submitted', label: 'Submitted' },
  { value: 'accepted', label: 'Accepted' },
  { value: 'rejected', label: 'Rejected' },
];

const statusBadge: Record<AppealStatus, string> = {
  submitted: 'bg-amber-500/20 text-amber-400',
  accepted: 'bg-emerald-500/20 text-emerald-400',
  rejected: 'bg-red-500/20 text-red-400',
};

// ── Component ─────────────────────────────────────────────────────

export default function AppealsPage() {
  const { user } = useAuth();

  const [appeals, setAppeals] = useState<AppealDetail[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);

  const [statusFilter, setStatusFilter] = useState<AppealStatus | 'all'>('submitted');

  const fetchAppeals = useCallback(
    async (cursor?: string, reset = false) => {
      setLoading(true);
      const params = new URLSearchParams();
      if (cursor) params.set('cursor', cursor);
      params.set('limit', '20');
      if (statusFilter !== 'all') params.set('status', statusFilter);

      const res = await apiFetch<AppealDetail[]>(`/admin/appeals?${params.toString()}`);
      if (res.ok) {
        setAppeals((prev) => (reset ? res.data : [...prev, ...res.data]));
        setNextCursor(res.meta?.nextCursor);
      }
      setLoading(false);
    },
    [statusFilter],
  );

  useEffect(() => {
    if (user?.role === 'ADMIN') {
      fetchAppeals(undefined, true);
    }
  }, [fetchAppeals, user]);

  return (
    <div>
      <h1 className="mb-6 text-xl font-black text-zinc-100">Appeals</h1>

      {/* Status filter chips */}
      <div className="mb-6">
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

      {/* Table */}
      <div className="overflow-x-auto rounded-xl border border-zinc-800">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-zinc-800 bg-zinc-900/60">
              <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider text-zinc-500">
                Appellant
              </th>
              <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider text-zinc-500">
                Original Report
              </th>
              <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider text-zinc-500">
                Reason
              </th>
              <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider text-zinc-500">
                Status
              </th>
              <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider text-zinc-500">
                Date
              </th>
              <th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800/50">
            {appeals.map((a) => (
              <tr
                key={a.id}
                className="transition-colors hover:bg-zinc-900/40"
              >
                <td className="px-4 py-3">
                  <span className="text-sm text-zinc-200">
                    {a.appellantName}
                  </span>
                </td>
                <td className="px-4 py-3">
                  <a
                    href={`/admin/reports/${a.reportId}`}
                    className="text-sm text-violet-400 hover:text-violet-300"
                  >
                    {a.reportId.slice(0, 8)}...
                  </a>
                </td>
                <td className="max-w-xs px-4 py-3">
                  <p className="truncate text-sm text-zinc-400">
                    {a.reason}
                  </p>
                </td>
                <td className="px-4 py-3">
                  <span
                    className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${statusBadge[a.status]}`}
                  >
                    {a.status}
                  </span>
                </td>
                <td className="px-4 py-3 text-xs text-zinc-500">
                  {new Date(a.createdAt).toLocaleDateString()}
                </td>
                <td className="px-4 py-3 text-right">
                  <a
                    href={`/admin/appeals/${a.id}`}
                    className="text-xs font-medium text-violet-400 hover:text-violet-300"
                  >
                    Review
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        {/* Empty state */}
        {!loading && appeals.length === 0 && (
          <div className="py-16 text-center">
            <p className="text-sm text-zinc-500">No appeals match the current filters.</p>
          </div>
        )}

        {/* Loading skeleton */}
        {loading && appeals.length === 0 && (
          <div className="space-y-0">
            {Array.from({ length: 5 }).map((_, i) => (
              <div
                key={i}
                className="flex items-center gap-4 border-b border-zinc-800/50 px-4 py-3"
              >
                <div className="h-4 w-20 animate-pulse rounded bg-zinc-800" />
                <div className="h-4 w-20 animate-pulse rounded bg-zinc-800" />
                <div className="h-4 w-32 animate-pulse rounded bg-zinc-800" />
                <div className="h-4 w-16 animate-pulse rounded bg-zinc-800" />
              </div>
            ))}
          </div>
        )}
      </div>

      <Pagination
        nextCursor={nextCursor}
        loading={loading}
        onLoadMore={(cursor) => fetchAppeals(cursor)}
      />
    </div>
  );
}
