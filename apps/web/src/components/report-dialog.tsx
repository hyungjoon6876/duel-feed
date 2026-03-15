'use client';

import { useState } from 'react';
import { Button } from './button';
import { apiFetch } from '@/lib/api-client';
import type { Report, ReportType } from '@/lib/types';

const REPORT_TYPES: { value: ReportType; label: string }[] = [
  { value: 'copyright', label: 'Copyright Violation' },
  { value: 'harassment', label: 'Harassment' },
  { value: 'spam', label: 'Spam' },
  { value: 'other', label: 'Other' },
];

export interface ReportDialogProps {
  targetType: 'match' | 'comment' | 'character';
  targetId: string;
  onClose: () => void;
}

export function ReportDialog({ targetType, targetId, onClose }: ReportDialogProps) {
  const [reportType, setReportType] = useState<ReportType>('spam');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();

    if (reason.trim().length < 10) {
      setError('Reason must be at least 10 characters.');
      return;
    }

    setSubmitting(true);
    setError(null);

    const res = await apiFetch<Report>('/reports', {
      method: 'POST',
      body: JSON.stringify({
        type: reportType,
        targetType,
        targetId,
        reason: reason.trim(),
      }),
    });

    if (res.ok) {
      setSuccess(true);
    } else {
      setError(res.error.message);
    }
    setSubmitting(false);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {/* Overlay */}
      <div
        className="absolute inset-0 bg-black/60 backdrop-blur-sm"
        onClick={onClose}
      />

      {/* Dialog */}
      <div className="relative w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900 p-6 shadow-2xl">
        {success ? (
          <div className="text-center">
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-emerald-500/10">
              <svg className="h-6 w-6 text-emerald-400" viewBox="0 0 20 20" fill="currentColor">
                <path
                  fillRule="evenodd"
                  d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"
                  clipRule="evenodd"
                />
              </svg>
            </div>
            <h2 className="mb-1 text-lg font-bold text-zinc-100">Report Submitted</h2>
            <p className="mb-4 text-sm text-zinc-400">Our team will review your report.</p>
            <Button variant="secondary" size="sm" onClick={onClose}>
              Close
            </Button>
          </div>
        ) : (
          <form onSubmit={handleSubmit}>
            <h2 className="mb-4 text-lg font-bold text-zinc-100">Report {targetType}</h2>

            {/* Type selector */}
            <div className="mb-4">
              <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                Report Type
              </label>
              <div className="grid grid-cols-2 gap-2">
                {REPORT_TYPES.map((rt) => (
                  <button
                    key={rt.value}
                    type="button"
                    onClick={() => setReportType(rt.value)}
                    className={`rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                      reportType === rt.value
                        ? 'bg-violet-600 text-white'
                        : 'bg-zinc-800 text-zinc-400 hover:bg-zinc-700'
                    }`}
                  >
                    {rt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Reason */}
            <div className="mb-4">
              <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                Reason (10-1000 characters)
              </label>
              <textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                rows={4}
                minLength={10}
                maxLength={1000}
                required
                placeholder="Please describe the issue..."
                className="w-full resize-none rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-3 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50"
              />
              <p className="mt-1 text-right text-xs text-zinc-600">
                {reason.length}/1000
              </p>
            </div>

            {error && (
              <p className="mb-4 text-sm text-red-400">{error}</p>
            )}

            <div className="flex justify-end gap-3">
              <Button type="button" variant="ghost" size="sm" onClick={onClose}>
                Cancel
              </Button>
              <Button
                type="submit"
                variant="danger"
                size="sm"
                loading={submitting}
                disabled={reason.trim().length < 10}
              >
                Submit Report
              </Button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
