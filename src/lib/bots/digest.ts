import { adapterRegistry } from '@/core';
import { listWaiting, WAITING_MS } from '@/lib/chat/waiting';
import { db, getKvRedis } from '@/lib/data-layer';
import { storage } from '@/lib/persistence';
import { getPublicAppUrl } from '@/lib/runtime/public-url';
import { dateIn, zonedTime } from '@/lib/shared/schedule-time';
import type { BotConfig } from '@/types';
import { parseRow, type BotSettings } from './bot-settings';
import { getBotStats } from './bot-stats';
import { ownerReadsChinese, tellOwner } from './owner-notice';
import { sumStats } from './stats-sum';
import { ownerPlace } from './owner-place';
import { weekOf } from '@/lib/groups/overview';
import { listUnanswered } from './unanswered';
import '@/adapters';
import { isBotOn } from '@/lib/bots/is-bot-on';

/** 当地时间早上几点以后发；服务停过一会儿的，晚上以前补上 */
const FROM_HOUR = 9;
const TO_HOUR = 21;
const CHECK_MS = 10 * 60 * 1000;
const QUESTIONS = 3;
/** 一个都没送到时，隔十分钟再试，最多这么多次 */
const TRIES = 3;
const BUDGET_MS = 60_000;

const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** 今天该总结哪一段；不到时候返回 null */
export function digestPeriod({ digest, timezone }: Pick<BotSettings, 'digest' | 'timezone'>, now: number): { today: string; days: number; from: string } | null {
  if (digest === 'off') return null;
  let today: string;
  try {
    today = dateIn(timezone, 0, now);
  } catch {
    return null; // 时区写错了
  }
  const at = (hour: number) => zonedTime(today, `${String(hour).padStart(2, '0')}:00`, timezone) ?? Infinity;
  if (now < at(FROM_HOUR) || now >= at(TO_HOUR)) return null;
  if (digest === 'weekly' && new Date(`${today}T00:00:00Z`).getUTCDay() !== 1) return null;
  const days = digest === 'weekly' ? 7 : 1;
  return { today, days, from: addDays(today, -days) };
}

/** 没有人来过、也没有人在等时返回 null，不打扰 */
export async function writeDigest(bot: BotConfig, settings: BotSettings, { today, days, from }: NonNullable<ReturnType<typeof digestPeriod>>): Promise<string | null> {
  const { timezone } = settings;
  const until = zonedTime(today, '00:00', timezone)!;
  const since = zonedTime(from, '00:00', timezone)!;
  const before = zonedTime(addDays(from, -days), '00:00', timezone)!;
  const [stats, last, marks, questions, groups] = await Promise.all([
    getBotStats(bot.id, since, until),
    getBotStats(bot.id, before, since),
    listWaiting(bot.id).catch(() => new Map()),
    listUnanswered(bot.id).catch(() => []),
    weekOf(bot.id, since, until).catch(() => []),
  ]);
  const sum = sumStats(stats.slots);
  const earlier = sumStats(last.slots).received;
  const waiting = [...marks.values()].filter((x) => x.reason !== 'done' && x.at > Date.now() - WAITING_MS).length;
  const inGroups = { deleted: 0, muted: 0, joined: 0 };
  for (const x of groups) for (const key of ['deleted', 'muted', 'joined'] as const) inGroups[key] += x[key];
  const busy = inGroups.deleted + inGroups.muted + inGroups.joined > 0;
  if (sum.received === 0 && !waiting && !busy) return null;
  const asked = questions.filter((q) => q.lastAt >= since);
  const share = Math.round((sum.solved / (sum.received || 1)) * 100);
  const change = earlier ? Math.round(((sum.received - earlier) / earlier) * 100) : 0;
  const zh = ownerReadsChinese(bot.name, settings);
  // 只记了每个人最近一次说话的时间，今天又来的老客人分不出那几天来没来过，至少不会比消息还多
  const people = Math.min(stats.chatters.active, sum.received);
  const day = (date: string) => new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en', { timeZone: 'UTC', month: zh ? 'long' : 'short', day: 'numeric' }).format(new Date(`${date}T00:00:00Z`));
  const when = days === 1 ? day(from) : `${day(from)}${zh ? '到' : ' – '}${day(addDays(today, -1))}`;
  const site = getPublicAppUrl();
  const lines = zh
    ? [
        `📊 机器人「${bot.name}」${days === 1 ? '昨天' : '上周'}（${when}）`,
        sum.received === 0 ? (busy ? '' : '没有新的消息') : `${people} 个人来找你${stats.chatters.new ? `，${stats.chatters.new} 个是新来的` : ''}，一共 ${sum.received} 条消息${change ? `，比${days === 1 ? '前一天' : '前一周'}${change > 0 ? '多' : '少'} ${Math.abs(change)}%` : ''}`,
        sum.received ? `机器人自己答好 ${sum.solved} 条，占 ${share}%` : '',
        sum.filled ? `${sum.filled} 份资料问齐了，在“客户”里看` : '',
        sum.needed ? `${sum.needed} 条要你来回` : '',
        busy ? `群里：删了 ${inGroups.deleted} 条，禁言或移出 ${inGroups.muted} 人，新来 ${inGroups.joined} 人` : '',
        waiting ? `现在还有 ${waiting} 个会话在等你` : '',
        sum.failed ? `${sum.failed} 条没有回成功，原因在“概览”里` : '',
        asked.length ? `没答上来的，补上答案下次就会了：\n${asked.slice(0, QUESTIONS).map((q) => `· ${q.question}`).join('\n')}` : '',
      ]
    : [
        `📊 Bot (机器人) “${bot.name}”, ${days === 1 ? 'yesterday' : 'last week'} (${when})`,
        sum.received === 0 ? (busy ? '' : 'No new messages') : `${people === 1 ? '1 person' : `${people} people`} wrote${stats.chatters.new ? `, ${stats.chatters.new} of them new` : ''}. Messages: ${sum.received}${change ? ` (${change > 0 ? '+' : ''}${change}% on the ${days === 1 ? 'day' : 'week'} before)` : ''}`,
        sum.received ? `Handled by the bot alone: ${sum.solved} (${share}%)` : '',
        sum.filled ? `Details collected: ${sum.filled}. See “Customers”` : '',
        sum.needed ? `Needed you: ${sum.needed}` : '',
        busy ? `In groups: ${inGroups.deleted} messages deleted, ${inGroups.muted} people muted or removed, ${inGroups.joined} new members` : '',
        waiting ? `Chats still waiting for you: ${waiting}` : '',
        sum.failed ? `Failed: ${sum.failed}. See the reason under “Overview”` : '',
        asked.length ? `Not answered yet. Add an answer and the bot will know next time:\n${asked.slice(0, QUESTIONS).map((q) => `· ${q.question}`).join('\n')}` : '',
      ];
  if (site) lines.push(`${site}/adapter/${bot.platform}/${bot.id}`);
  return lines.filter(Boolean).join('\n');
}

/** 每十分钟看一次，把总结发到主人收提醒的地方 */
export async function sendDigestsIfDue(now = Date.now()): Promise<void> {
  try {
    const kv = getKvRedis();
    if ((await kv.set(`bots:digest-check:${Math.floor(now / CHECK_MS)}`, 1, { nx: true, ex: 3600 })) == null) return;
    const started = Date.now();
    const rows = await db.query<{ id: string; settings_json: string }>(
      `SELECT b.id, s.settings_json FROM bot_settings s JOIN bots b ON b.id = s.bot_id
       WHERE b.enabled = 1 AND (s.settings_json LIKE '%"digest":"weekly"%' OR s.settings_json LIKE '%"digest":"daily"%')`,
    );
    for (const row of rows) {
      const { id } = row;
      // 没轮到的下次接着发
      if (Date.now() - started > BUDGET_MS) break;
      try {
        const settings = parseRow(row);
        const period = digestPeriod(settings, now);
        if (!period) continue;
        if (!settings.notifyUrl && !(await ownerPlace(id, settings))) continue;
        const key = `bots:digest:${id}:${period.today}`;
        if ((await kv.set(key, 1, { nx: true, ex: 2 * 86_400 })) == null) continue;
        const config = await storage.getBot(id);
        const adapter = isBotOn(config) && adapterRegistry.get(config.platform);
        if (!isBotOn(config) || !adapter) continue;
        const text = await writeDigest(config, settings, period);
        if (text && !(await tellOwner(adapter.getOrCreateBot(config), settings, text)) && (await kv.incr(`${key}:tries`, 86_400)) < TRIES) await kv.del(key);
      } catch (e) {
        console.warn('[digest] failed', { botId: id }, e);
      }
    }
  } catch (e) {
    console.error('[digest] check failed', e);
  }
}
