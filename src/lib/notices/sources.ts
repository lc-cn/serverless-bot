import { assistant } from '@/lib/assistant/source';
import { db } from '@/lib/data-layer';
import { fillNotice } from './fill';
import type { Body, Outgoing, SourceKind } from './outbox';
import { isStopped } from './stops';
import { getNotice } from './store';
import type { Target } from './targets';

/**
 * 主动消息从哪里来，每种一行。新增一种时在这里加，不用改发送的部分。
 * 写死在这里而不是运行时登记：启动代码和接口是分开打包的，登记了另一边看不到。
 */

export type SourceRow = { ownerId: string; botId: string; enabled: boolean; /** 管理员停掉的，补发也不行 */ stopped?: boolean; name: string };

type Words = { zh: string; en: string };

export type SourceDef = {
  /** 主人、机器人、开没开。没有了返回 null */
  load(id: string): Promise<SourceRow | null>;
  /** 正文和收件人等关上以后才写的 */
  fill?(row: Outgoing): Promise<void>;
  /** 发给每个人之前问一次，row.key 是排的时候给的编号，主人点“现在补发”的是 retry: 加原来那条的 id。返回原因就整条取消，null 表示照发。出错时过一分钟再问 */
  check?(row: Outgoing, target: Target): Promise<string | null>;
  /** 发之前才写正文，例如要写晚了多久。返回 null 时用排的时候存的。出错时过一分钟再写 */
  compose?(row: Outgoing, target: Target): Promise<Pick<Body, 'message' | 'full'> | null>;
  /** 只能用主人自己的机器人 */
  ownBot?: boolean;
  /** 回复过“退订”的人不发 */
  respectsOptOut?: boolean;
  /** 每一条说的都是不同的事，晚了没发的不能只留最近一次 */
  keepsLate?: boolean;
  /** 说不准有没有送到时再发一次：多发一遍没关系，没发到会误事。别的来源宁可少发，也不重复 */
  repeatsUnsure?: boolean;
  /** 送不到收件人时，换个地方告诉他。告诉了就返回 true，不再另外说没发成 */
  otherwise?(row: Outgoing): Promise<boolean>;
  /** 没发成时怎么说。email 表示只发邮件，不发到“有事通知哪里”，那里可能是群 */
  tell: { what: Words; subject: string; path: string; by?: 'email' };
};

/** 到点发的和有新情况才发的，在页面上都叫自动消息 */
const TELL: SourceDef['tell'] = { what: { zh: '自动消息', en: 'Automatic message' }, subject: 'Serverless Bot：自动消息没有发成 / An automatic message was not sent', path: '/schedule' };

/** 定时的画布只用来记晚了没运行，不经过这里发 */
const canvas: SourceDef = {
  load: async () => null,
  tell: TELL,
};

const schedule: SourceDef = {
  async load(id) {
    const row = await db.queryOne<Record<string, unknown>>('SELECT owner_id, bot_id, enabled, name FROM scheduled_tasks WHERE id = ?', [id]);
    return row && { ownerId: String(row.owner_id), botId: String(row.bot_id), enabled: Number(row.enabled) === 1, name: String(row.name) };
  },
  respectsOptOut: true,
  tell: TELL,
};

const notice: SourceDef = {
  async load(id) {
    const found = await getNotice(id);
    return found && { ownerId: found.ownerId, botId: found.botId, enabled: found.enabled, name: found.name, stopped: await isStopped(found.ownerId, found) };
  },
  fill: fillNotice,
  // 主人刚换了收件人，排着的还没来得及取消
  async check({ source }, target) {
    const found = await getNotice(source.id);
    if (!found) throw new Error('notice was not read');
    return found.targets.some((t) => JSON.stringify(t) === JSON.stringify(target)) ? null : 'edited';
  },
  ownBot: true,
  respectsOptOut: true,
  keepsLate: true,
  tell: TELL,
};

export const SOURCES: Record<SourceKind, SourceDef> = { schedule, canvas, notice, assistant };

/** 退回旧版本时，数据库里可能有这里还不认识的来源：当成没有了，取消掉，不能堵住这个机器人 */
export const sourceOf = (kind: SourceKind): SourceDef => SOURCES[kind] ?? canvas;
