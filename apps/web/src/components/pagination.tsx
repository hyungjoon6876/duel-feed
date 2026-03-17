'use client';

import { Button } from './button';

export interface PaginationProps {
  /** Cursor from the previous API response's `meta.nextCursor` */
  nextCursor: string | undefined;
  /** Whether a page fetch is currently in-flight */
  loading: boolean;
  /** Called when the user clicks "Load More" */
  onLoadMore: (cursor: string) => void;
}

export function Pagination({ nextCursor, loading, onLoadMore }: PaginationProps) {
  if (!nextCursor) return null;

  return (
    <div className="flex justify-center py-8">
      <Button
        variant="secondary"
        size="md"
        loading={loading}
        onClick={() => onLoadMore(nextCursor)}
      >
        Load More
      </Button>
    </div>
  );
}
