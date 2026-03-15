export interface SqlExecutor {
  queryOne(sql: string, params: readonly unknown[]): Promise<unknown>;
  execute(sql: string, params: readonly unknown[]): Promise<number>;
}
