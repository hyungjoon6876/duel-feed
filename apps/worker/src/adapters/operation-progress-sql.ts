import type { SqlExecutor } from './sql-executor.ts';
import type { OperationProgressReporter } from '../handlers/match-evaluation-handler.ts';

export class SqlOperationProgressAdapter implements OperationProgressReporter {
  constructor(private readonly db: SqlExecutor) {}

  async report(operationId: string, update: {
    status: 'running' | 'succeeded' | 'failed';
    progress: number;
    result?: Record<string, unknown>;
    errorCode?: string;
    errorMessage?: string;
  }): Promise<void> {
    if (update.status === 'running') {
      await this.db.execute(
        `UPDATE background_operations
            SET status = 'running',
                progress = $1,
                updated_at = now()
          WHERE id = $2
            AND status IN ('queued', 'running')`,
        [update.progress, operationId]
      );
      return;
    }

    if (update.status === 'succeeded') {
      await this.db.execute(
        `UPDATE background_operations
            SET status = 'succeeded',
                progress = 100,
                result = $1::jsonb,
                error_code = NULL,
                error_message = NULL,
                completed_at = now(),
                updated_at = now()
          WHERE id = $2
            AND status = 'running'`,
        [JSON.stringify(update.result ?? {}), operationId]
      );
      return;
    }

    await this.db.execute(
      `UPDATE background_operations
          SET status = 'failed',
              progress = 100,
              error_code = $1,
              error_message = $2,
              completed_at = now(),
              updated_at = now()
        WHERE id = $3
          AND status IN ('queued', 'running')`,
      [update.errorCode ?? null, update.errorMessage ?? null, operationId]
    );
  }
}
