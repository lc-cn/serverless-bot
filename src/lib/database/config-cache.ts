import type { DbClient } from './db-types';

/**
 * 每条消息都要读、只有主人在控制台里才会改的表。
 * 权限和登录相关的表（users、bot_members、auth_settings 等）不放进来：撤销后要马上生效。
 */
const CONFIG_TABLES = new Set([
  'bots',
  'bot_settings',
  'bot_canvases',
  'bot_documents',
  'community_settings',
  'notices',
  'flows',
  'flow_jobs',
  'flow_triggers',
  'triggers',
  'jobs',
  'steps',
  'platform_settings',
  'llm_agents',
  'llm_agent_mcp',
  'llm_agent_skills',
  'llm_agent_tools',
  'llm_mcp_servers',
  'llm_skills',
  'llm_tools',
  'llm_tool_steps',
  'llm_vendor_models',
  'llm_vendor_profiles',
]);

/**
 * 本进程的修改会马上清掉；这两个时间只管进程外的修改（直接改库、部署时还没退出的旧进程）。
 * 过了 FRESH_MS 先用着并在后台更新：很久才来一条消息的机器人也不用等，进程外的修改要到下一条消息过后才用上。
 */
const FRESH_MS = 60_000;
const STALE_MS = 24 * 3_600_000;
const REFRESH_AFTER_MS = 2_000;
const SHARE_MS = 3_000;
const MAX_CHARS = 4_000_000;
const MAX_ENTRY_CHARS = 1_000_000;

type Row = Record<string, unknown>;
type Entry = { at: number; rows: Row[]; chars: number };

const words = (sql: string) => sql.toLowerCase().match(/[a-z_][a-z0-9_]*/g) ?? [];

/** 只有全部内容都来自设置表的查询才记住 */
function readsOnlyConfig(sql: string): boolean {
  if (!/^\s*SELECT\b/i.test(sql)) return false;
  // “FROM a, b” 这种写法认不出第二张表，不记
  if (/\bFROM\s+[\w`"]+(\s+(AS\s+)?\w+)?\s*,/i.test(sql)) return false;
  const tables = [...sql.matchAll(/\b(?:FROM|JOIN)\s+[`"]?(\w+)/gi)].map((m) => m[1]!.toLowerCase());
  return tables.length > 0 && tables.every((t) => CONFIG_TABLES.has(t));
}

/** 删除用户会连带删掉他的机器人和流程；改表结构也算 */
const changesConfig = (sql: string): boolean =>
  /^\s*(CREATE|ALTER|DROP|PRAGMA)\b/i.test(sql) ||
  /^\s*DELETE\s+FROM\s+[`"]?users\b/i.test(sql) ||
  words(sql).some((w) => CONFIG_TABLES.has(w));

const copy = (rows: Row[]) => rows.map((row) => ({ ...row }));

/**
 * 数据库在远端，每次往返几十毫秒，而一条消息要读十几项设置。只在常驻的单个进程里使用：
 * 所有写入都经过这里，改了设置就全部清掉，下一次读到的一定是新的。
 */
export class ConfigCachedDb implements DbClient {
  private saved = new Map<string, Entry>();
  private loading = new Map<string, { at: number; work: Promise<Row[]> }>();
  private waiting = new Set<string>();
  private chars = 0;
  private version = 0;
  private known = new Map<string, boolean>();

  constructor(public inner: DbClient) {}

  connected(): boolean {
    return this.inner.connected?.() ?? true;
  }

  private clear(): void {
    this.version++;
    this.saved.clear();
    this.loading.clear();
    this.chars = 0;
  }

  private isConfig(sql: string): boolean {
    let is = this.known.get(sql);
    if (is === undefined) {
      if (this.known.size >= 2_000) this.known.clear();
      this.known.set(sql, (is = readsOnlyConfig(sql)));
    }
    return is;
  }

  private load(key: string, sql: string, args: unknown[]): Promise<Row[]> {
    const running = this.loading.get(key);
    // 连接可能卡住了，不跟着一直等，重新读一次
    if (running && Date.now() - running.at < SHARE_MS) return running.work;
    const version = this.version;
    const work: Promise<Row[]> = this.inner
      .query<Row>(sql, args)
      .then((rows) => {
        // 等不及重新读过的，后回来的这份可能更旧；读的时候设置被改过，读到的可能是旧的；没连上数据库时读到的是空的。都不记
        if (version === this.version && this.loading.get(key)?.work === work && this.inner.connected?.() !== false) this.keep(key, copy(rows));
        return rows;
      })
      .finally(() => {
        if (this.loading.get(key)?.work === work) this.loading.delete(key);
      });
    this.loading.set(key, { at: Date.now(), work });
    return work;
  }

  /** 十几项一起更新会占满连接，等正在处理的消息先用完 */
  private refreshLater(key: string, sql: string, args: unknown[]): void {
    if (this.waiting.has(key)) return;
    this.waiting.add(key);
    setTimeout(() => {
      this.waiting.delete(key);
      this.load(key, sql, args).catch((e) => console.warn('[DB] 后台更新设置失败，先用原来的', (e as Error).message));
    }, REFRESH_AFTER_MS).unref();
  }

  private keep(key: string, rows: Row[]): void {
    let chars = key.length + 100;
    for (const row of rows) for (const v of Object.values(row)) chars += typeof v === 'string' ? v.length : 16;
    this.chars -= this.saved.get(key)?.chars ?? 0;
    this.saved.delete(key);
    if (chars > MAX_ENTRY_CHARS) return;
    for (const [oldest, entry] of this.saved) {
      if (this.chars + chars <= MAX_CHARS) break;
      this.saved.delete(oldest);
      this.chars -= entry.chars;
    }
    this.saved.set(key, { at: Date.now(), rows, chars });
    this.chars += chars;
  }

  async query<T = any>(sql: string, args: any[] = []): Promise<T[]> {
    if (!this.isConfig(sql)) return this.inner.query<T>(sql, args);
    const key = JSON.stringify([sql, args]);
    const old = this.saved.get(key);
    const age = old ? Date.now() - old.at : Infinity;
    if (old && age < FRESH_MS) return copy(old.rows) as T[];
    if (!old || age >= STALE_MS) return copy(await this.load(key, sql, args)) as T[];
    this.refreshLater(key, sql, args);
    return copy(old.rows) as T[];
  }

  async queryOne<T = any>(sql: string, args: any[] = []): Promise<T | null> {
    if (!this.isConfig(sql)) return this.inner.queryOne<T>(sql, args);
    return (await this.query<T>(sql, args))[0] ?? null;
  }

  async execute(sql: string, args: any[] = []): Promise<{ changes: number }> {
    if (!changesConfig(sql)) return this.inner.execute(sql, args);
    this.clear();
    try {
      return await this.inner.execute(sql, args);
    } finally {
      // 写入期间读到的也可能是旧的，再清一次；没改成（别人先改了）也清，重试时才能读到新的
      this.clear();
    }
  }
}
