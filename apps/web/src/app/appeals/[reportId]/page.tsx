'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { Nav } from '@/components/nav';
import { Card } from '@/components/card';
import { Button } from '@/components/button';
import { apiFetch } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import type { Appeal, Report } from '@/lib/types';

const APPEAL_WINDOW_DAYS = 7;

export default function AppealPage() {
  const params = useParams<{ reportId: string }>();
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();

  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [reason, setReason] = useState('');
  const [evidenceUrls, setEvidenceUrls] = useState<string[]>(['']);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [windowExpired, setWindowExpired] = useState(false);

  useEffect(() => {
    if (!authLoading && !user) {
      router.replace('/login');
      return;
    }

    async function fetchReport() {
      setLoading(true);
      const res = await apiFetch<Report>(`/reports/${params.reportId}`);
      if (res.ok) {
        setReport(res.data);

        // Check 7-day appeal window
        const reportDate = new Date(res.data.createdAt);
        const windowEnd = new Date(reportDate.getTime() + APPEAL_WINDOW_DAYS * 24 * 60 * 60 * 1000);
        if (new Date() > windowEnd) {
          setWindowExpired(true);
        }
      } else {
        setError(res.error.message);
      }
      setLoading(false);
    }

    if (!authLoading && user) {
      fetchReport();
    }
  }, [params.reportId, user, authLoading, router]);

  function addEvidenceUrl() {
    setEvidenceUrls((prev) => [...prev, '']);
  }

  function removeEvidenceUrl(index: number) {
    setEvidenceUrls((prev) => prev.filter((_, i) => i !== index));
  }

  function updateEvidenceUrl(index: number, value: string) {
    setEvidenceUrls((prev) => prev.map((url, i) => (i === index ? value : url)));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);

    const validUrls = evidenceUrls.filter((u) => u.trim().length > 0);

    const res = await apiFetch<Appeal>(`/reports/${params.reportId}/appeal`, {
      method: 'POST',
      body: JSON.stringify({
        reason: reason.trim(),
        evidenceUrls: validUrls,
      }),
    });

    if (res.ok) {
      setSuccess(true);
    } else {
      setError(res.error.message);
    }
    setSubmitting(false);
  }

  if (loading || authLoading) {
    return (
      <>
        <Nav />
        <main className="mx-auto max-w-2xl px-4 py-12">
          <div className="h-64 animate-pulse rounded-2xl bg-zinc-900/40" />
        </main>
      </>
    );
  }

  if (success) {
    return (
      <>
        <Nav />
        <main className="mx-auto max-w-2xl px-4 py-12 text-center">
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-emerald-500/10">
            <svg className="h-8 w-8 text-emerald-400" viewBox="0 0 20 20" fill="currentColor">
              <path
                fillRule="evenodd"
                d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"
                clipRule="evenodd"
              />
            </svg>
          </div>
          <h1 className="mb-2 text-2xl font-bold text-zinc-100">Appeal Submitted</h1>
          <p className="mb-6 text-zinc-400">Your appeal has been submitted and will be reviewed by our team.</p>
          <a href="/me">
            <Button variant="secondary" size="md">Back to Profile</Button>
          </a>
        </main>
      </>
    );
  }

  return (
    <>
      <Nav />
      <main className="mx-auto max-w-2xl px-4 py-8">
        <h1 className="mb-6 text-2xl font-black text-zinc-100">File an Appeal</h1>

        {/* Report info */}
        {report && (
          <Card className="mb-6">
            <h2 className="mb-2 text-sm font-bold uppercase tracking-wider text-zinc-400">
              Report Details
            </h2>
            <div className="space-y-1 text-sm text-zinc-300">
              <p><span className="text-zinc-500">Type:</span> {report.type}</p>
              <p><span className="text-zinc-500">Target:</span> {report.targetType} ({report.targetId})</p>
              <p><span className="text-zinc-500">Status:</span> {report.status}</p>
              <p><span className="text-zinc-500">Filed:</span> {new Date(report.createdAt).toLocaleDateString()}</p>
            </div>
          </Card>
        )}

        {windowExpired ? (
          <Card>
            <div className="text-center py-6">
              <h2 className="mb-2 text-lg font-bold text-red-400">Appeal Window Expired</h2>
              <p className="text-sm text-zinc-400">
                Appeals must be filed within {APPEAL_WINDOW_DAYS} days of the report.
              </p>
            </div>
          </Card>
        ) : (
          <form onSubmit={handleSubmit}>
            {/* Reason */}
            <Card className="mb-6">
              <div className="mb-4">
                <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Reason for Appeal *
                </label>
                <textarea
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  rows={5}
                  required
                  minLength={20}
                  maxLength={2000}
                  placeholder="Explain why you believe this report should be reconsidered..."
                  className="w-full resize-none rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-3 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50"
                />
                <p className="mt-1 text-right text-xs text-zinc-600">{reason.length}/2000</p>
              </div>

              {/* Evidence URLs */}
              <div>
                <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Evidence URLs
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
                  + Add another URL
                </button>
              </div>
            </Card>

            {error && (
              <p className="mb-4 text-sm text-red-400">{error}</p>
            )}

            <div className="flex justify-end gap-3">
              <Button type="button" variant="ghost" size="md" onClick={() => router.back()}>
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="md"
                loading={submitting}
                disabled={reason.trim().length < 20}
              >
                Submit Appeal
              </Button>
            </div>
          </form>
        )}
      </main>
    </>
  );
}
