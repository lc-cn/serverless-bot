export interface DbClient {
  query<T = any>(sql: string, args?: any[]): Promise<T[]>;
  queryOne<T = any>(sql: string, args?: any[]): Promise<T | null>;
  execute(sql: string, args?: any[]): Promise<{ changes: number }>;
  /** 没连上时查询返回空结果，不代表真的没有内容 */
  connected?(): boolean;
}
