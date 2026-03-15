'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { Card } from '@/components/card';
import { Button } from '@/components/button';
import { apiFetch } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import type { AppealDetail, AppealStatus, ReportStatus } from '@/lib/types';

// ── Constants ─────────────────────────────────────────────────────

const appealStatusBadge: Record<AppealStatus, string> = {
  submitted: 'bg-amber-500/20 text-amber-400',
  accepted: 'bg-emerald-500/20 text-emerald-400',
  rejected: 'bg-red-500/20 text-red-400',
};

const reportStatusBadge: Record<ReportStatus, string> = {
  open: 'bg-amber-500/20 text-amber-400',
  in_review: 'bg-blue-500/20 text-blue-400',
  dismissed: 'bg-zinc-600/20 text-zinc-400',
  action_taken: 'bg-emerald-500/20 text-emerald-400',
  escalated: 'bg-red-500/20 text-red-400',
};

// ── Component ─────────────────────────────────────────────────────

export default function AppealDetailPage() {
  const params = useParams<{ id: string }>();
  const { user } = useAuth();

  const [appeal, setAppeal] = useState<AppealDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Review form
  const [decision, setDecision] = useState<'accepted' | 'rejected'>('accepted');
  const [note, setNote] = useState('');
  const [evidenceUrls, setEvidenceUrls] = useState<string[]>(['']);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const fetchAppeal = useCallback(async () => {
    setLoading(true);
    const res = await apiFetch<AppealDetail>(`/admin/appeals/${params.id}`);
    if (res.ok) {
      setAppeal(res.data);
    } else {
      setError(res.error.message);
    }
    setLoading(false);
  }, [params.id]);

  useEffect(() => {
    if (user?.role === 'ADMIN') {
      fetchAppeal();
    }
  }, [fetchAppeal, user]);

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

    const res = await apiFetch<AppealDetail>(`/admin/appeals/${params.id}/review`, {
      method: 'POST',
      headers: { 'X-Confirm-Action': 'true' },
      body: JSON.stringify({
        decision,
        note: note.trim(),
        evidenceUrls: validUrls.length > 0 ? validUrls : undefined,
      }),
    });

    if (res.ok) {
      setAppeal(res.data);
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

  if (error || !appeal) {
    return (
      <div className="py-16 text-center">
        <h1 className="text-xl font-bold text-zinc-100">Appeal not found</h1>
        <p className="mt-2 text-sm text-zinc-500">{error}</p>
        <a
          href="/admin/appeals"
          className="mt-4 inline-block text-sm text-violet-400 hover:text-violet-300"
        >
          Back to appeals
        </a>
      </div>
    );
  }

  const canReview = appeal.status === 'submitted';

  // ── Render ────────────────────────────────────────────────────

  return (
    <div>
      {/* Breadcrumb */}
      <div className="mb-4 flex items-center gap-2 text-sm text-zinc-500">
        <a href="/admin/appeals" className="hover:text-zinc-300">
          Appeals
        </a>
        <span className="text-zinc-700">/</span>
        <span className="text-zinc-300">{params.id?.slice(0, 8)}...</span>
      </div>

      <div className="mb-6 flex items-center gap-3">
        <h1 className="text-xl font-black text-zinc-100">Appeal Detail</h1>
        <span
          className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase ${appealStatusBadge[appeal.status]}`}
        >
          {appeal.status}
        </span>
      </div>

      <div className="space-y-6">
        {/* Original report info */}
        <Card>
          <h2 className="mb-3 text-xs font-bold uppercase tracking-wider text-zinc-500">
            Original Report
          </h2>
          {appeal.report ? (
            <div className="space-y-2">
              <div className="flex items-center gap-3">
                <a
                  href={`/admin/reports/${appeal.reportId}`}
                  className="text-sm text-violet-400 hover:text-violet-300"
                >
                  View Report
                </a>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${reportStatusBadge[appeal.report.status]}`}
                >
                  {appeal.report.status.replace('_', ' ')}
                </span>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <span className="text-[10px] uppercase text-zinc-500">Type</span>
                  <p className="text-sm text-zinc-200">{appeal.report.type}</p>
                </div>
                <div>
                  <span className="text-[10px] uppercase text-zinc-500">Target</span>
                  <p className="text-sm text-zinc-200">
                    {appeal.report.targetType} / {appeal.report.targetId.slice(0, 12)}...
                  </p>
                </div>
              </div>
              <div>
                <span className="text-[10px] uppercase text-zinc-500">Report Reason</span>
                <p className="mt-1 text-sm text-zinc-400">{appeal.report.reason}</p>
              </div>
            </div>
          ) : (
            <p className="text-sm text-zinc-500">
              Report {appeal.reportId.slice(0, 8)}...
            </p>
          )}
        </Card>

        {/* Appeal details */}
        <Card>
          <h2 className="mb-3 text-xs font-bold uppercase tracking-wider text-zinc-500">
            Appeal
          </h2>
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <span className="text-[10px] uppercase text-zinc-500">Appellant</span>
                <p className="text-sm text-zinc-200">{appeal.appellantName}</p>
              </div>
              <div>
                <span className="text-[10px] uppercase text-zinc-500">Submitted</span>
                <p className="text-sm text-zinc-200">
                  {new Date(appeal.createdAt).toLocaleString()}
                </p>
              </div>
            </div>
            <div>
              <span className="text-[10px] uppercase text-zinc-500">Appeal Reason</span>
              <p className="mt-1 whitespace-pre-wrap text-sm text-zinc-300">
                {appeal.reason}
              </p>
            </div>
            {appeal.evidenceUrls.length > 0 && (
              <div>
                <span className="text-[10px] uppercase text-zinc-500">Evidence</span>
                <ul className="mt-1 space-y-1">
                  {appeal.evidenceUrls.map((url, i) => (
                    <li key={i}>
                      <a
                        href={url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-sm text-violet-400 hover:text-violet-300"
                      >
                        {url}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </Card>

        {/* Review result (if already reviewed) */}
        {appeal.reviewNote && (
          <Card>
            <h2 className="mb-3 text-xs font-bold uppercase tracking-wider text-zinc-500">
              Review Result
            </h2>
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${appealStatusBadge[appeal.status]}`}
                >
                  {appeal.status}
                </span>
                {appeal.reviewedBy && (
                  <span className="text-xs text-zinc-500">
                    by {appeal.reviewedBy}
                  </span>
                )}
                {appeal.reviewedAt && (
                  <span className="text-xs text-zinc-500">
                    on {new Date(appeal.reviewedAt).toLocaleDateString()}
                  </span>
                )}
              </div>
              <p className="text-sm text-zinc-300">{appeal.reviewNote}</p>
            </div>
          </Card>
        )}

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
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setDecision('accepted')}
                    className={[
                      'rounded-lg px-4 py-2 text-sm font-medium transition-colors',
                      decision === 'accepted'
                        ? 'bg-emerald-600 text-white'
                        : 'bg-zinc-800 text-zinc-400 hover:bg-zinc-700',
                    ].join(' ')}
                  >
                    Accept Appeal
                  </button>
                  <button
                    type="button"
                    onClick={() => setDecision('rejected')}
                    className={[
                      'rounded-lg px-4 py-2 text-sm font-medium transition-colors',
                      decision === 'rejected'
                        ? 'bg-red-600 text-white'
                        : 'bg-zinc-800 text-zinc-400 hover:bg-zinc-700',
                    ].join(' ')}
                  >
                    Reject Appeal
                  </button>
                </div>
              </div>

              {/* Note */}
              <div>
                <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Review Note
                </label>
                <textarea
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  rows={4}
                  required
                  minLength={10}
                  maxLength={2000}
                  placeholder="Explain the decision..."
                  className="w-full resize-none rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-3 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50"
                />
                <p className="mt-1 text-right text-xs text-zinc-600">
                  {note.length}/2000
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
                  disabled={note.trim().length < 10}
                >
                  Submit Review
                </Button>
              </div>
            </form>
          </Card>
        )}
      </div>
    </div>
  );
}
