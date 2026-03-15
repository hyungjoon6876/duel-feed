import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  getPersistedReportAppealById,
  getPersistedReportAppealForAppellant,
  listPersistedReportAppeals,
  listReportAppealReviews,
  type ReportAppealReviewRecord
} from './report-appeal-db.js';

describe('persisted report appeal query helpers', () => {
  const persistedRow = {
    id: '11111111-1111-1111-1111-111111111111',
    report_id: '22222222-2222-2222-2222-222222222222',
    appellant_user_id: '33333333-3333-3333-3333-333333333333',
    reason: 'Persisted appeal row should normalize db column names and JSON evidence.',
    evidence_urls: '["https://evidence.duel-feed.local/appeals/persisted-row"]',
    status: 'submitted' as const,
    reviewed_by_user_id: null,
    review_note: null,
    reviewed_at: null,
    created_at: new Date('2026-03-11T09:00:00.000Z')
  };

  it('lists persisted appeals with normalized field names', () => {
    const appeals = listPersistedReportAppeals({
      query: () => [persistedRow],
      execute: () => 1
    });

    assert.deepEqual(appeals, [
      {
        id: persistedRow.id,
        reportId: persistedRow.report_id,
        appellantUserId: persistedRow.appellant_user_id,
        reason: persistedRow.reason,
        evidenceUrls: ['https://evidence.duel-feed.local/appeals/persisted-row'],
        status: 'submitted',
        reviewedByUserId: null,
        reviewNote: null,
        reviewedAt: null,
        createdAt: '2026-03-11T09:00:00.000Z'
      }
    ]);
  });

  it('gets persisted appeal by id and by appellant/report pair', () => {
    const executor = {
      query: (_sql: string, params: readonly unknown[]) => {
        if (params.length === 1 && params[0] === persistedRow.id) {
          return [persistedRow];
        }

        if (params.length === 2 && params[0] === persistedRow.report_id && params[1] === persistedRow.appellant_user_id) {
          return [persistedRow];
        }

        return [];
      },
      execute: () => 1
    };

    const byId = getPersistedReportAppealById(executor, persistedRow.id);
    const byAppellant = getPersistedReportAppealForAppellant(executor, persistedRow.report_id, persistedRow.appellant_user_id);

    assert.equal(byId?.id, persistedRow.id);
    assert.equal(byId?.createdAt, '2026-03-11T09:00:00.000Z');
    assert.equal(byAppellant?.reportId, persistedRow.report_id);
    assert.deepEqual(byAppellant?.evidenceUrls, ['https://evidence.duel-feed.local/appeals/persisted-row']);
  });
});

describe('listReportAppealReviews', () => {
  it('matches db ordering for in-memory reviews when createdAt ties', () => {
    const reviews: ReportAppealReviewRecord[] = [
      {
        id: '00000000-0000-0000-0000-000000000001',
        appealId: '11111111-1111-1111-1111-111111111111',
        reportId: '22222222-2222-2222-2222-222222222222',
        reviewerUserId: '33333333-3333-3333-3333-333333333333',
        decision: 'accepted',
        action: 'restore',
        note: 'First review row inserted with the same timestamp as the second row.',
        evidenceUrls: ['https://evidence.duel-feed.local/appeals/review-1'],
        createdAt: '2026-03-11T07:00:00.000Z'
      },
      {
        id: '00000000-0000-0000-0000-000000000002',
        appealId: '11111111-1111-1111-1111-111111111111',
        reportId: '22222222-2222-2222-2222-222222222222',
        reviewerUserId: '33333333-3333-3333-3333-333333333333',
        decision: 'rejected',
        action: 'none',
        note: 'Second review row shares the timestamp and should sort ahead by id.',
        evidenceUrls: ['https://evidence.duel-feed.local/appeals/review-2'],
        createdAt: '2026-03-11T07:00:00.000Z'
      },
      {
        id: '00000000-0000-0000-0000-000000000003',
        appealId: '44444444-4444-4444-4444-444444444444',
        reportId: '55555555-5555-5555-5555-555555555555',
        reviewerUserId: '33333333-3333-3333-3333-333333333333',
        decision: 'accepted',
        action: 'archive',
        note: 'Different appeal id should be excluded from the filtered result set.',
        evidenceUrls: ['https://evidence.duel-feed.local/appeals/review-3'],
        createdAt: '2026-03-11T08:00:00.000Z'
      }
    ];

    const ordered = listReportAppealReviews(undefined, reviews, '11111111-1111-1111-1111-111111111111');

    assert.deepEqual(
      ordered.map((review) => review.id),
      [
        '00000000-0000-0000-0000-000000000002',
        '00000000-0000-0000-0000-000000000001'
      ]
    );
  });
});
