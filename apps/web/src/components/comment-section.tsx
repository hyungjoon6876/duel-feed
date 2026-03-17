'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button } from './button';
import { apiFetch } from '@/lib/api-client';
import { Pagination } from './pagination';
import type { Comment, UserRole } from '@/lib/types';

export interface CommentSectionProps {
  matchId: string;
  currentUserId: string | null;
  currentUserRole: UserRole | null;
}

export function CommentSection({ matchId, currentUserId, currentUserRole }: CommentSectionProps) {
  const [comments, setComments] = useState<Comment[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const [body, setBody] = useState('');
  const [posting, setPosting] = useState(false);
  const [postError, setPostError] = useState<string | null>(null);

  const canModerate = currentUserRole === 'MODERATOR' || currentUserRole === 'ADMIN';

  const fetchComments = useCallback(async (cursor?: string, reset = false) => {
    setLoading(true);
    const params = new URLSearchParams();
    if (cursor) params.set('cursor', cursor);
    params.set('limit', '20');

    const qs = params.toString();
    const res = await apiFetch<Comment[]>(`/matches/${matchId}/comments${qs ? `?${qs}` : ''}`);

    if (res.ok) {
      setComments((prev) => (reset ? res.data : [...prev, ...res.data]));
      setNextCursor(res.meta?.nextCursor);
    }
    setLoading(false);
  }, [matchId]);

  useEffect(() => {
    fetchComments(undefined, true);
  }, [fetchComments]);

  async function handlePost(e: React.FormEvent) {
    e.preventDefault();
    if (!body.trim() || !currentUserId) return;

    setPosting(true);
    setPostError(null);

    const res = await apiFetch<Comment>(`/matches/${matchId}/comments`, {
      method: 'POST',
      body: JSON.stringify({ body: body.trim() }),
    });

    if (res.ok) {
      setBody('');
      // Refresh to show the new comment
      fetchComments(undefined, true);
    } else {
      setPostError(res.error.message);
    }
    setPosting(false);
  }

  async function handleDelete(commentId: string) {
    const res = await apiFetch<void>(`/matches/${matchId}/comments/${commentId}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      setComments((prev) => prev.filter((c) => c.id !== commentId));
    }
  }

  return (
    <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-6">
      <h3 className="mb-4 text-sm font-bold uppercase tracking-wider text-zinc-400">
        Comments ({comments.length})
      </h3>

      {/* Post form */}
      {currentUserId ? (
        <form onSubmit={handlePost} className="mb-6">
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder="Share your thoughts..."
            rows={3}
            maxLength={2000}
            className="w-full resize-none rounded-xl border border-zinc-700 bg-zinc-800/50 px-4 py-3 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition-colors focus:border-violet-500/50"
          />
          {postError && (
            <p className="mt-1 text-xs text-red-400">{postError}</p>
          )}
          <div className="mt-2 flex justify-end">
            <Button
              type="submit"
              variant="primary"
              size="sm"
              loading={posting}
              disabled={!body.trim()}
            >
              Post Comment
            </Button>
          </div>
        </form>
      ) : (
        <p className="mb-6 text-sm text-zinc-500">
          <a href="/login" className="text-violet-400 hover:underline">Sign in</a> to comment.
        </p>
      )}

      {/* Comment list */}
      <div className="space-y-4">
        {comments.map((comment) => (
          <div key={comment.id} className="rounded-xl bg-zinc-800/40 px-4 py-3">
            <div className="mb-1 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-zinc-200">
                  {comment.userDisplayName}
                </span>
                <span className="text-xs text-zinc-600">
                  {new Date(comment.createdAt).toLocaleDateString()}
                </span>
              </div>
              {(comment.userId === currentUserId || canModerate) && (
                <button
                  onClick={() => handleDelete(comment.id)}
                  className="text-xs text-zinc-600 transition-colors hover:text-red-400"
                  title="Delete comment"
                >
                  Delete
                </button>
              )}
            </div>
            <p className="text-sm text-zinc-300">{comment.body}</p>
          </div>
        ))}

        {loading && (
          <div className="space-y-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="h-16 animate-pulse rounded-xl bg-zinc-800/40" />
            ))}
          </div>
        )}

        {!loading && comments.length === 0 && (
          <p className="py-6 text-center text-sm text-zinc-600">
            No comments yet. Be the first!
          </p>
        )}
      </div>

      <Pagination
        nextCursor={nextCursor}
        loading={loading}
        onLoadMore={(cursor) => fetchComments(cursor)}
      />
    </div>
  );
}
