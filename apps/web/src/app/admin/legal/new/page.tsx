'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Card } from '@/components/card';
import { Button } from '@/components/button';
import { apiFetch } from '@/lib/api-client';
import type { LegalRequest, LegalRequestType } from '@/lib/types';

// ── Constants ─────────────────────────────────────────────────────

const TYPE_OPTIONS: { value: LegalRequestType; label: string; description: string }[] = [
  { value: 'dmca', label: 'DMCA', description: 'Digital Millennium Copyright Act takedown' },
  { value: 'court_order', label: 'Court Order', description: 'Legally binding court order' },
  { value: 'privacy_request', label: 'Privacy Request', description: 'GDPR / data privacy request' },
  { value: 'other', label: 'Other', description: 'Other legal request' },
];

const TARGET_TYPES = ['character', 'match', 'comment', 'user'] as const;

// ── Component ─────────────────────────────────────────────────────

export default function NewLegalRequestPage() {
  const router = useRouter();

  const [type, setType] = useState<LegalRequestType>('dmca');
  const [requester, setRequester] = useState('');
  const [targetType, setTargetType] = useState<string>('character');
  const [targetId, setTargetId] = useState('');
  const [note, setNote] = useState('');
  const [dueAt, setDueAt] = useState('');
  const [legalHold, setLegalHold] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);

    const res = await apiFetch<LegalRequest>('/admin/legal-requests', {
      method: 'POST',
      headers: { 'X-Confirm-Action': 'true' },
      body: JSON.stringify({
        type,
        requesterName: requester.trim(),
        targetType,
        targetId: targetId.trim(),
        reason: note.trim(),
        dueAt: dueAt || undefined,
        legalHold,
      }),
    });

    if (res.ok) {
      router.push(`/admin/legal/${res.data.id}`);
    } else {
      setError(res.error.message);
    }
    setSubmitting(false);
  }

  return (
    <div>
      {/* Breadcrumb */}
      <div className="mb-4 flex items-center gap-2 text-sm text-zinc-500">
        <a href="/admin/legal" className="hover:text-zinc-300">
          Legal Requests
        </a>
        <span className="text-zinc-700">/</span>
        <span className="text-zinc-300">New</span>
      </div>

      <h1 className="mb-6 text-xl font-black text-zinc-100">New Legal Request</h1>

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Type */}
        <Card>
          <h2 className="mb-3 text-xs font-bold uppercase tracking-wider text-zinc-500">
            Request Type
          </h2>
          <div className="grid gap-2 sm:grid-cols-2">
            {TYPE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setType(opt.value)}
                className={[
                  'rounded-xl border px-4 py-3 text-left transition-colors',
                  type === opt.value
                    ? 'border-violet-500/50 bg-violet-500/10'
                    : 'border-zinc-800 bg-zinc-900/40 hover:border-zinc-700',
                ].join(' ')}
              >
                <p
                  className={[
                    'text-sm font-semibold',
                    type === opt.value ? 'text-violet-300' : 'text-zinc-200',
                  ].join(' ')}
                >
                  {opt.label}
                </p>
                <p className="mt-0.5 text-xs text-zinc-500">{opt.description}</p>
              </button>
            ))}
          </div>
        </Card>

        {/* Requester + Target */}
        <Card>
          <h2 className="mb-3 text-xs font-bold uppercase tracking-wider text-zinc-500">
            Details
          </h2>
          <div className="space-y-4">
            {/* Requester */}
            <div>
              <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                Requester Name *
              </label>
              <input
                type="text"
                value={requester}
                onChange={(e) => setRequester(e.target.value)}
                required
                placeholder="Law firm, individual, or agency..."
                className="w-full rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-2.5 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50"
              />
            </div>

            {/* Target type + ID */}
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Target Type *
                </label>
                <select
                  value={targetType}
                  onChange={(e) => setTargetType(e.target.value)}
                  className="w-full rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-2.5 text-sm text-zinc-100 outline-none transition-colors focus:border-violet-500/50"
                >
                  {TARGET_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t.charAt(0).toUpperCase() + t.slice(1)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Target ID *
                </label>
                <input
                  type="text"
                  value={targetId}
                  onChange={(e) => setTargetId(e.target.value)}
                  required
                  placeholder="UUID of the target resource..."
                  className="w-full rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-2.5 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50"
                />
              </div>
            </div>

            {/* Note */}
            <div>
              <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                Note / Description *
              </label>
              <textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={5}
                required
                minLength={10}
                maxLength={5000}
                placeholder="Describe the legal request, reference numbers, etc..."
                className="w-full resize-none rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-3 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50"
              />
              <p className="mt-1 text-right text-xs text-zinc-600">
                {note.length}/5000
              </p>
            </div>
          </div>
        </Card>

        {/* Due date + Legal hold */}
        <Card>
          <h2 className="mb-3 text-xs font-bold uppercase tracking-wider text-zinc-500">
            Compliance
          </h2>
          <div className="space-y-4">
            <div>
              <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                Due Date
              </label>
              <input
                type="date"
                value={dueAt}
                onChange={(e) => setDueAt(e.target.value)}
                className="rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-2.5 text-sm text-zinc-100 outline-none transition-colors focus:border-violet-500/50"
              />
              <p className="mt-1 text-xs text-zinc-500">
                Leave blank if no specific deadline
              </p>
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                role="switch"
                aria-checked={legalHold}
                onClick={() => setLegalHold((v) => !v)}
                className={[
                  'relative inline-flex h-6 w-11 shrink-0 rounded-full transition-colors',
                  legalHold ? 'bg-red-600' : 'bg-zinc-700',
                ].join(' ')}
              >
                <span
                  className={[
                    'inline-block h-5 w-5 translate-y-0.5 rounded-full bg-white shadow transition-transform',
                    legalHold ? 'translate-x-5.5' : 'translate-x-0.5',
                  ].join(' ')}
                />
              </button>
              <div>
                <p className="text-sm font-medium text-zinc-200">Legal Hold</p>
                <p className="text-xs text-zinc-500">
                  Prevents deletion of related data until resolved
                </p>
              </div>
            </div>
          </div>
        </Card>

        {error && (
          <p className="text-sm text-red-400">{error}</p>
        )}

        <div className="flex justify-end gap-3">
          <a href="/admin/legal">
            <Button type="button" variant="ghost" size="md">
              Cancel
            </Button>
          </a>
          <Button
            type="submit"
            variant="primary"
            size="md"
            loading={submitting}
            disabled={
              requester.trim().length < 1 ||
              targetId.trim().length < 1 ||
              note.trim().length < 10
            }
          >
            Create Request
          </Button>
        </div>
      </form>
    </div>
  );
}
