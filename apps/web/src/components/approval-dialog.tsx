'use client';

import { useState } from 'react';
import { Button } from './button';
import { apiFetch } from '@/lib/api-client';
import type { ChangeApproval } from '@/lib/types';

export interface ApprovalDialogProps {
  approval: ChangeApproval;
  onClose: () => void;
  onApproved: () => void;
}

export function ApprovalDialog({ approval, onClose, onApproved }: ApprovalDialogProps) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleAction(action: 'approve' | 'reject') {
    setSubmitting(true);
    setError(null);

    const res = await apiFetch<ChangeApproval>(`/admin/approvals/${approval.id}/${action}`, {
      method: 'POST',
      headers: {
        'X-Confirm-Action': 'true',
      },
    });

    if (res.ok) {
      onApproved();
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
        <h2 className="mb-4 text-lg font-bold text-zinc-100">Review Approval</h2>

        <div className="mb-4 space-y-2 rounded-xl bg-zinc-800/40 p-4">
          <div className="flex justify-between">
            <span className="text-xs text-zinc-500">Action</span>
            <span className="text-sm font-medium text-zinc-200">{approval.actionType}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-xs text-zinc-500">Target</span>
            <span className="text-sm font-medium text-zinc-200">
              {approval.targetType} / {approval.targetId}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-xs text-zinc-500">Requested by</span>
            <span className="text-sm font-medium text-zinc-200">{approval.requestedByName}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-xs text-zinc-500">Date</span>
            <span className="text-sm font-medium text-zinc-200">
              {new Date(approval.createdAt).toLocaleString()}
            </span>
          </div>
        </div>

        <p className="mb-4 text-xs text-zinc-500">
          This action requires dual-control approval from a different administrator.
        </p>

        {error && (
          <p className="mb-4 text-sm text-red-400">{error}</p>
        )}

        <div className="flex justify-end gap-3">
          <Button variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            size="sm"
            loading={submitting}
            onClick={() => handleAction('reject')}
          >
            Reject
          </Button>
          <Button
            variant="primary"
            size="sm"
            loading={submitting}
            onClick={() => handleAction('approve')}
          >
            Approve
          </Button>
        </div>
      </div>
    </div>
  );
}
