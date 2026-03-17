'use client';

import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import type { Operation } from '@/lib/types';

const POLL_INTERVAL_MS = 2000;

export interface OperationStatusProps {
  operationId: string;
  onComplete?: () => void;
}

export function OperationStatus({ operationId, onComplete }: OperationStatusProps) {
  const [operation, setOperation] = useState<Operation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function poll() {
      const res = await apiFetch<Operation>(`/operations/${operationId}`);
      if (cancelled) return;

      if (res.ok) {
        setOperation(res.data);

        if (res.data.status === 'completed' || res.data.status === 'failed') {
          // Stop polling
          if (intervalRef.current) {
            clearInterval(intervalRef.current);
            intervalRef.current = null;
          }
          if (res.data.status === 'completed' && onComplete) {
            onComplete();
          }
        }
      } else {
        setError(res.error.message);
        if (intervalRef.current) {
          clearInterval(intervalRef.current);
          intervalRef.current = null;
        }
      }
    }

    // Initial fetch
    poll();

    // Start polling
    intervalRef.current = setInterval(poll, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
      }
    };
  }, [operationId, onComplete]);

  if (error) {
    return (
      <div className="rounded-xl border border-red-500/20 bg-red-500/5 px-4 py-3">
        <p className="text-sm text-red-400">Error checking operation status: {error}</p>
      </div>
    );
  }

  if (!operation) {
    return (
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 px-4 py-3">
        <div className="flex items-center gap-2">
          <div className="h-4 w-4 animate-spin rounded-full border-2 border-violet-500 border-t-transparent" />
          <span className="text-sm text-zinc-400">Loading operation status...</span>
        </div>
      </div>
    );
  }

  const statusColors = {
    pending: 'border-zinc-700 bg-zinc-900/40',
    running: 'border-violet-500/20 bg-violet-500/5',
    completed: 'border-emerald-500/20 bg-emerald-500/5',
    failed: 'border-red-500/20 bg-red-500/5',
  };

  const statusText = {
    pending: 'Pending',
    running: 'In Progress',
    completed: 'Completed',
    failed: 'Failed',
  };

  const statusTextColor = {
    pending: 'text-zinc-400',
    running: 'text-violet-400',
    completed: 'text-emerald-400',
    failed: 'text-red-400',
  };

  return (
    <div className={`rounded-xl border px-4 py-3 ${statusColors[operation.status]}`}>
      <div className="mb-2 flex items-center justify-between">
        <div className="flex items-center gap-2">
          {(operation.status === 'pending' || operation.status === 'running') && (
            <div className="h-4 w-4 animate-spin rounded-full border-2 border-violet-500 border-t-transparent" />
          )}
          <span className={`text-sm font-semibold ${statusTextColor[operation.status]}`}>
            {statusText[operation.status]}
          </span>
        </div>
        <span className="text-xs text-zinc-500">
          {operation.type}
        </span>
      </div>

      {/* Progress bar */}
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
        <div
          className={`h-full transition-all duration-500 ${
            operation.status === 'failed' ? 'bg-red-500' : 'bg-violet-500'
          }`}
          style={{ width: `${operation.progress}%` }}
        />
      </div>
      <p className="mt-1 text-right text-xs text-zinc-600">{operation.progress}%</p>

      {operation.result && (
        <p className="mt-2 text-xs text-zinc-400">{operation.result}</p>
      )}
    </div>
  );
}
