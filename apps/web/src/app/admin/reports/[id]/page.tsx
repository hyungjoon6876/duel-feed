'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { Card } from '@/components/card';
import { Button } from '@/components/button';
import { apiFetch } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import type {
  ReportDetail,
  ReportStatus,
  ReportType,
  ReportAction,
} from '@/lib/types';

// ── Constants ─────────────────────────────────────────────────────

const DECISIONS: { value: 'dismissed' | 'action_taken' | 'escalated'; label: string }[] = [
  { value: 'dismissed', label: 'Dismissed' },
  { value: 'action_taken', label: 'Action Taken' },
  { value: 'escalated', label: 'Escalated' },
];

const ACTIONS: { value: ReportAction; label: string }[] = [
  { value: 'limit', label: 'Limit visibility' },
  { value: 'hide', label: 'Hide content' },
  { value: 'restore', label: 'Restore content' },
  { value: 'suspend_user', label: 'Suspend user' },
  { value: 'warn_user', label: 'Warn user' },
  { value: 'archive', label: 'Archive' },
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

export default function ReportDetailPage() {
  const params = useParams<{ id: string }>();
  const { user } = useAuth();

  const [report, setReport] = useState<ReportDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Review form
  const [decision, setDecision] = useState<'dismissed' | 'action_taken' | 'escalated'>('dismissed');
  const [action, setAction] = useState<ReportAction | ''>('');
  const [note, setNote] = useState('');
  const [evidenceUrls, setEvidenceUrls] = useState<string[]>(['']);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [assignLoading, setAssignLoading] = useState(false);

  const fetchReport = useCallback(async () => {
    setLoading(true);
    const res = await apiFetch<ReportDetail>(`/admin/reports/${params.id}`);
    if (res.ok) {
      setReport(res.data);
    } else {
      setError(res.error.message);
    }
    setLoading(false);
  }, [params.id]);

  useEffect(() => {
    if (user && (user.role === 'MODERATOR' || user.role === 'ADMIN')) {
      fetchReport();
    }
  }, [fetchReport, user]);

  // Assign to self
  async function handleAssign() {
    setAssignLoading(true);
    const res = await apiFetch<ReportDetail>(`/admin/reports/${params.id}/assign`, {
      method: 'POST',
    });
    if (res.ok) {
      setReport(res.data);
    }
    setAssignLoading(false);
  }

  // Evidence URL helpers
  function addEvidenceUrl() {
    setEvidenceUrls((prev) => [...prev, '']);
  }

  function removeEvidenceUrl(index: number) {
    setEvidenceUrls((prev) => prev.filter((_, i) => i !== index));
  }

  function updateEvidenceUrl(index: number, value: string) {
    setEvidenceUrls((prev) => prev.map((url, i) => (i === index ? value : url)));
  }

  // Submit review
  async function handleSubmitReview(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setSubmitError(null);

    const validUrls = evidenceUrls.filter((u) => u.trim().length > 0);

    const res = await apiFetch<ReportDetail>(`/admin/reports/${params.id}/review`, {
      method: 'POST',
      headers: { 'X-Confirm-Action': 'true' },
      body: JSON.stringify({
        decision,
        action: decision === 'action_taken' ? action : undefined,
        note: note.trim(),
        evidenceUrls: validUrls.length > 0 ? validUrls : undefined,
      }),
    });

    if (res.ok) {
      setReport(res.data);
      setNote('');
      setEvidenceUrls(['']);
    } else {
      setSubmitError(res.error.message);
    }
    setSubmitting(false);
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

  if (error || !report) {
    return (
      <div className="py-16 text-center">
        <h1 className="text-xl font-bold text-zinc-100">Report not found</h1>
        <p className="mt-2 text-sm text-zinc-500">{error}</p>
        <a
          href="/admin/reports"
          className="mt-4 inline-block text-sm text-violet-400 hover:text-violet-300"
        >
          Back to reports
        </a>
      </div>
    );
  }

  const canReview =
    report.status === 'open' || report.status === 'in_review';

  // ── Render ────────────────────────────────────────────────────

  return (
    <div>
      {/* Breadcrumb */}
      <div className="mb-4 flex items-center gap-2 text-sm text-zinc-500">
        <a href="/admin/reports" className="hover:text-zinc-300">
          Reports
        </a>
        <span className="text-zinc-700">/</span>
        <span className="text-zinc-300">{params.id?.slice(0, 8)}...</span>
      </div>

      <div className="mb-6 flex items-center gap-3">
        <h1 className="text-xl font-black text-zinc-100">Report Detail</h1>
        <span
          className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase ${statusBadge[report.status]}`}
        >
          {report.status.replace('_', ' ')}
        </span>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Main column */}
        <div className="space-y-6 lg:col-span-2">
          {/* Target preview */}
          <Card>
            <h2 className="mb-3 text-xs font-bold uppercase tracking-wider text-zinc-500">
              Target Content
            </h2>
            <div className="rounded-lg bg-zinc-800/40 p-4">
              <div className="flex items-center gap-2">
                <span className="rounded bg-zinc-700/60 px-2 py-0.5 text-[10px] font-bold uppercase text-zinc-300">
                  {report.targetType}
                </span>
                <a
                  href={
                    report.targetType === 'match'
                      ? `/matches/${report.targetId}`
                      : report.targetType === 'character'
                        ? `/characters/${report.targetId}`
                        : '#'
                  }
                  className="text-sm text-violet-400 hover:text-violet-300"
                >
                  {report.targetId}
                </a>
              </div>
            </div>
          </Card>

          {/* Report instances */}
          <Card>
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-xs font-bold uppercase tracking-wider text-zinc-500">
                Report Instances
              </h2>
              <span className="text-xs text-zinc-500">
                {report.instances?.length ?? 0} reports
              </span>
            </div>
            <div className="divide-y divide-zinc-800/50">
              {report.instances?.map((inst) => (
                <div key={inst.id} className="py-3 first:pt-0 last:pb-0">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-zinc-200">
                        {inst.reporterName}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${typeBadge[inst.type]}`}
                      >
                        {inst.type}
                      </span>
                    </div>
                    <span className="text-xs text-zinc-500">
                      {new Date(inst.createdAt).toLocaleDateString()}
                    </span>
                  </div>
                  <p className="mt-1 text-sm text-zinc-400">{inst.reason}</p>
                </div>
              )) ?? (
                <div className="py-3 text-center text-sm text-zinc-500">
                  Original report by {report.reporterId.slice(0, 8)}...
                  <p className="mt-1 text-zinc-400">{report.reason}</p>
                </div>
              )}
            </div>
          </Card>

          {/* Review history */}
          <Card>
            <h2 className="mb-3 text-xs font-bold uppercase tracking-wider text-zinc-500">
              Review History
            </h2>
            {report.reviewHistory && report.reviewHistory.length > 0 ? (
              <div className="divide-y divide-zinc-800/50">
                {report.reviewHistory.map((review) => (
                  <div key={review.id} className="py-3 first:pt-0 last:pb-0">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium text-zinc-200">
                          {review.reviewerName}
                        </span>
                        <span className="rounded bg-zinc-700/60 px-2 py-0.5 text-[10px] font-bold uppercase text-zinc-300">
                          {review.decision}
                        </span>
                        {review.action && (
                          <span className="rounded bg-zinc-700/60 px-2 py-0.5 text-[10px] uppercase text-zinc-400">
                            {review.action}
                          </span>
                        )}
                      </div>
                      <span className="text-xs text-zinc-500">
                        {new Date(review.createdAt).toLocaleDateString()}
                      </span>
                    </div>
                    <p className="mt-1 text-sm text-zinc-400">{review.note}</p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-zinc-500">No reviews yet.</p>
            )}
          </Card>

          {/* Review form */}
          {canReview && (
            <Card>
              <h2 className="mb-4 text-xs font-bold uppercase tracking-wider text-zinc-500">
                Submit Review
              </h2>
              <form onSubmit={handleSubmitReview} className="space-y-4">
                {/* Decision */}
                <div>
                  <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                    Decision
                  </label>
                  <div className="flex flex-wrap gap-2">
                    {DECISIONS.map((d) => (
                      <button
                        key={d.value}
                        type="button"
                        onClick={() => setDecision(d.value)}
                        className={[
                          'rounded-lg px-3 py-1.5 text-xs font-medium transition-colors',
                          decision === d.value
                            ? 'bg-violet-600 text-white'
                            : 'bg-zinc-800 text-zinc-400 hover:bg-zinc-700',
                        ].join(' ')}
                      >
                        {d.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Action (only for action_taken) */}
                {decision === 'action_taken' && (
                  <div>
                    <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                      Action
                    </label>
                    <div className="flex flex-wrap gap-2">
                      {ACTIONS.map((a) => (
                        <button
                          key={a.value}
                          type="button"
                          onClick={() => setAction(a.value)}
                          className={[
                            'rounded-lg px-3 py-1.5 text-xs font-medium transition-colors',
                            action === a.value
                              ? 'bg-violet-600 text-white'
                              : 'bg-zinc-800 text-zinc-400 hover:bg-zinc-700',
                          ].join(' ')}
                        >
                          {a.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Note */}
                <div>
                  <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                    Note (10-1000 characters)
                  </label>
                  <textarea
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    rows={4}
                    required
                    minLength={10}
                    maxLength={1000}
                    placeholder="Describe your reasoning..."
                    className="w-full resize-none rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-3 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50"
                  />
                  <p className="mt-1 text-right text-xs text-zinc-600">
                    {note.length}/1000
                  </p>
                </div>

                {/* Evidence URLs */}
                <div>
                  <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                    Evidence URLs (optional)
                  </label>
                  <div className="space-y-2">
                    {evidenceUrls.map((url, i) => (
                      <div key={i} className="flex gap-2">
                        <input
                          type="url"
                          value={url}
                          onChange={(e) => updateEvidenceUrl(i, e.target.value)}
                          placeholder="https://..."
                          className="flex-1 rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-2 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50"
                        />
                        {evidenceUrls.length > 1 && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => removeEvidenceUrl(i)}
                          >
                            Remove
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={addEvidenceUrl}
                    className="mt-2 text-xs text-violet-400 hover:text-violet-300"
                  >
                    + Add URL
                  </button>
                </div>

                {submitError && (
                  <p className="text-sm text-red-400">{submitError}</p>
                )}

                <div className="flex justify-end">
                  <Button
                    type="submit"
                    variant="primary"
                    size="md"
                    loading={submitting}
                    disabled={note.trim().length < 10 || (decision === 'action_taken' && !action)}
                  >
                    Submit Review
                  </Button>
                </div>
              </form>
            </Card>
          )}
        </div>

        {/* Sidebar */}
        <div className="space-y-4">
          {/* Info card */}
          <Card>
            <h2 className="mb-3 text-xs font-bold uppercase tracking-wider text-zinc-500">
              Info
            </h2>
            <div className="space-y-2.5">
              <div>
                <span className="text-[10px] uppercase text-zinc-500">Type</span>
                <p>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${typeBadge[report.type]}`}
                  >
                    {report.type}
                  </span>
                </p>
              </div>
              <div>
                <span className="text-[10px] uppercase text-zinc-500">Reporter</span>
                <p className="text-sm text-zinc-200">
                  {report.reporterName ?? report.reporterId.slice(0, 8) + '...'}
                </p>
              </div>
              <div>
                <span className="text-[10px] uppercase text-zinc-500">Report Count</span>
                <p className="text-sm font-semibold text-zinc-200">
                  {report.reportCount ?? 1}
                </p>
              </div>
              <div>
                <span className="text-[10px] uppercase text-zinc-500">Filed</span>
                <p className="text-sm text-zinc-200">
                  {new Date(report.createdAt).toLocaleString()}
                </p>
              </div>
            </div>
          </Card>

          {/* Assignment card */}
          <Card>
            <h2 className="mb-3 text-xs font-bold uppercase tracking-wider text-zinc-500">
              Assignment
            </h2>
            {report.assignedModeratorName ? (
              <div className="flex items-center gap-2">
                <div className="flex h-7 w-7 items-center justify-center rounded-full bg-violet-500/10 text-xs font-bold text-violet-400">
                  {report.assignedModeratorName.charAt(0).toUpperCase()}
                </div>
                <span className="text-sm text-zinc-200">
                  {report.assignedModeratorName}
                </span>
              </div>
            ) : (
              <div>
                <p className="mb-2 text-sm text-zinc-500">Unassigned</p>
                {canReview && (
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={assignLoading}
                    onClick={handleAssign}
                  >
                    Assign to me
                  </Button>
                )}
              </div>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
