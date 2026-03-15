'use client';

import { useCallback, useEffect, useState } from 'react';
import { Pagination } from '@/components/pagination';
import { apiFetch } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import type { Report, ReportStatus, ReportType } from '@/lib/types';

// ── Filter options ────────────────────────────────────────────────

const STATUS_OPTIONS: { value: ReportStatus | 'all'; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'open', label: 'Open' },
  { value: 'in_review', label: 'In Review' },
  { value: 'dismissed', label: 'Dismissed' },
  { value: 'action_taken', label: 'Action Taken' },
  { value: 'escalated', label: 'Escalated' },
];

const TYPE_OPTIONS: { value: ReportType | 'all'; label: string }[] = [
  { value: 'all', label: 'All Types' },
  { value: 'copyright', label: 'Copyright' },
  { value: 'harassment', label: 'Harassment' },
  { value: 'spam', label: 'Spam' },
  { value: 'other', label: 'Other' },
];

const TARGET_OPTIONS: { value: string; label: string }[] = [
  { value: 'all', label: 'All Targets' },
  { value: 'character', label: 'Character' },
  { value: 'comment', label: 'Comment' },
  { value: 'match', label: 'Match' },
];

const statusBadge: Record<ReportStatus, string> = {
  open: 'bg-amber-500/20 text-amber-400',
  in_review: 'bg-blue-500/20 text-blue-400',
  dismissed: 'bg-zinc-600/20 text-zinc-400',
  action_taken: 'bg-emerald-500/20 text-emerald-400',
  escalated: 'bg-red-500/20 text-red-400',
};

const typeBadge: Record<ReportType, string> = {
  copyright: 'bg-violet-500/20 text-violet-400',
  harassment: 'bg-red-500/20 text-red-400',
  spam: 'bg-amber-500/20 text-amber-400',
  other: 'bg-zinc-600/20 text-zinc-400',
};

// ── Component ─────────────────────────────────────────────────────

export default function ReportsPage() {
  const { user } = useAuth();

  const [reports, setReports] = useState<Report[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);

  const [statusFilter, setStatusFilter] = useState<ReportStatus | 'all'>('open');
  const [typeFilter, setTypeFilter] = useState<ReportType | 'all'>('all');
  const [targetFilter, setTargetFilter] = useState<string>('all');

  const fetchReports = useCallback(
    async (cursor?: string, reset = false) => {
      setLoading(true);
      const params = new URLSearchParams();
      if (cursor) params.set('cursor', cursor);
      params.set('limit', '20');
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (typeFilter !== 'all') params.set('type', typeFilter);
      if (targetFilter !== 'all') params.set('targetType', targetFilter);

      const res = await apiFetch<Report[]>(`/admin/reports?${params.toString()}`);
      if (res.ok) {
        setReports((prev) => (reset ? res.data : [...prev, ...res.data]));
        setNextCursor(res.meta?.nextCursor);
      }
      setLoading(false);
    },
    [statusFilter, typeFilter, targetFilter],
  );

  // Refetch when filters change
  useEffect(() => {
    if (user && (user.role === 'MODERATOR' || user.role === 'ADMIN')) {
      fetchReports(undefined, true);
    }
  }, [fetchReports, user]);

  return (
    <div>
      <h1 className="mb-6 text-xl font-black text-zinc-100">Reports</h1>

      {/* Filters */}
      <div className="mb-6 space-y-3">
        {/* Status chips */}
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

        {/* Type + target filters row */}
        <div className="flex flex-wrap gap-3">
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

          <div>
            <span className="mr-2 text-[10px] font-bold uppercase tracking-wider text-zinc-500">
              Target
            </span>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {TARGET_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setTargetFilter(opt.value)}
                  className={[
                    'rounded-lg px-2.5 py-1 text-xs font-medium transition-colors',
                    targetFilter === opt.value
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
      </div>

      {/* Table */}
      <div className="overflow-x-auto rounded-xl border border-zinc-800">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-zinc-800 bg-zinc-900/60">
              <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider text-zinc-500">
                Target
              </th>
              <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider text-zinc-500">
                Type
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
            {reports.map((r) => (
              <tr
                key={r.id}
                className="transition-colors hover:bg-zinc-900/40"
              >
                <td className="px-4 py-3">
                  <div>
                    <span className="text-xs font-medium uppercase text-zinc-500">
                      {r.targetType}
                    </span>
                    <p className="truncate text-sm text-zinc-200">
                      {r.targetId.slice(0, 12)}...
                    </p>
                  </div>
                </td>
                <td className="px-4 py-3">
                  <span
                    className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${typeBadge[r.type]}`}
                  >
                    {r.type}
                  </span>
                </td>
                <td className="px-4 py-3">
                  <span
                    className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${statusBadge[r.status]}`}
                  >
                    {r.status.replace('_', ' ')}
                  </span>
                </td>
                <td className="px-4 py-3 text-xs text-zinc-500">
                  {new Date(r.createdAt).toLocaleDateString()}
                </td>
                <td className="px-4 py-3 text-right">
                  <a
                    href={`/admin/reports/${r.id}`}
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
        {!loading && reports.length === 0 && (
          <div className="py-16 text-center">
            <p className="text-sm text-zinc-500">No reports match the current filters.</p>
          </div>
        )}

        {/* Loading skeleton */}
        {loading && reports.length === 0 && (
          <div className="space-y-0">
            {Array.from({ length: 5 }).map((_, i) => (
              <div
                key={i}
                className="flex items-center gap-4 border-b border-zinc-800/50 px-4 py-3"
              >
                <div className="h-4 w-24 animate-pulse rounded bg-zinc-800" />
                <div className="h-4 w-16 animate-pulse rounded bg-zinc-800" />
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
        onLoadMore={(cursor) => fetchReports(cursor)}
      />
    </div>
  );
}
