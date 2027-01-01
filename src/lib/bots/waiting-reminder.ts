import { adapterRegistry } from '@/core';
import { askingKey } from '@/lib/customers/asking-key';
import { AskingSchema, withAnswers, type Asking } from '@/lib/customers/ask';
import { rememberNotice } from '@/lib/chat/answer-from-app';
import { listThreads, type ChatThread } from '@/lib/chat/threads';
import { db, getKvRedis } from '@/lib/data-layer';
import { storage } from '@/lib/persistence';
import { getPublicAppUrl } from '@/lib/runtime/public-url';
import { allowBotAction } from '@/lib/security/rate-limit';
import { localHour } from '@/lib/shared/schedule-time';
import type { BotConfig } from '@/types';
import { getBotSettings, type BotSettings } from './bot-settings';
import { isBotOn } from './is-bot-on';
import { ownerReadsChinese, sendHook, targetOf, tellHalfway } from './owner-notice';
import { botOf, ownerPlace } from './owner-place';
import { withoutCheck } from '@/lib/groups/outgoing';
import '@/adapters';

/** 客人等了很久还没人回：再告诉主人两次。以后的在每天、每周的总结里说 */

const HOUR = 3_600_000;
const STAGES = [24 * HOUR, 3 * HOUR];
/** 更早的不再单独提醒 */
const OLDEST = 48 * HOUR;
/** 只在白天说 */
const FROM_HOUR = 9;
const TO_HOUR = 21;
const CHECK_MS = 10 * 60_000;
const BUDGET_MS = 60_000;
/** 一次最多写几位 */
const SHOWN = 5;
/** 问资料问到一半，这么久没有下文就告诉主人 */
const QUIET_MS = 30 * 60_000;
/** asking 里的记录两小时后就没了 */
const QUIET_UNTIL_MS = 110 * 60_000;

/** 每十分钟看一次 */
export async function remindWaitingIfDue(now = Date.now()): Promise<void> {
  if ((await getKvRedis().set(`bots:waiting-check:${Math.floor(now / CHECK_MS)}`, 1, { nx: true, ex: 3600 })) == null) return;
  const until = Date.now() + BUDGET_MS;
  await Promise.all([remindWaiting(now, until), tellAbandoned(now, until)].map((x) => x.catch((e) => console.error('[waiting] check failed', e))));
}

async function eachBot(rows: { bot_id: string }[], until: number, work: (config: BotConfig, settings: BotSettings) => Promise<void>): Promise<void> {
  for (const id of new Set(rows.map((x) => x.bot_id))) {
    // 没轮到的下次接着看
    if (Date.now() > until) return;
    try {
      const config = await storage.getBot(id);
      if (isBotOn(config) && adapterRegistry.get(config.platform)) await work(config, await getBotSettings(id));
    } catch (e) {
      console.warn('[waiting] failed', { botId: id }, e);
    }
  }
}

async function remindWaiting(now: number, until: number): Promise<void> {
  const rows = await db.query<{ bot_id: string }>(
    "SELECT DISTINCT bot_id FROM waiting_chats WHERE peer_type = 'contact' AND reason <> 'done' AND marked_at > ? AND marked_at <= ?",
    [now - OLDEST, now - STAGES.at(-1)!],
  );
  await eachBot(rows, until, async (config, settings) => {
    const hour = localHour(settings.timezone, now);
    if (hour === null || hour < FROM_HOUR || hour >= TO_HOUR) return;
    const place = await ownerPlace(config.id, settings);
    if (!place && !settings.notifyUrl) return;
    const kv = getKvRedis();
    const found: ChatThread[] = [];
    let threads = await listThreads(config, '', 'zh-CN');
    const zh = ownerReadsChinese(config.name, settings) || threads.some((x) => x.waiting && /\p{Script=Han}/u.test(x.asked ?? ''));
    if (!zh) threads = await listThreads(config, '', 'en');
    for (const x of threads) {
      const since = x.waitingSince ?? now;
      const stage = STAGES.find((ms) => now - since >= ms);
      if (x.type !== 'contact' || !x.waiting || x.waiting === 'new' || !stage || now - since > OLDEST) continue;
      if ((await kv.set(`bots:still-waiting:${config.id}:${x.id}:${since}:${stage}`, 1, { nx: true, ex: 3 * 86_400 })) != null) found.push(x);
    }
    if (!found.length || !(await allowBotAction(config.ownerId || 'global'))) return;
    const text = writeReminder(config, found, now, zh);
    if (place) {
      const target = targetOf(place.to);
      const via = botOf(place.via);
      const how = place.to.type !== 'private' ? '' : zh ? '\n\n发“回复：你要说的话”就能回，不止一位时会先问你发给谁。' : '\n\nSend “reply: your message” to answer. With several people, I ask who it is for first.';
      const sent = await withoutCheck(() => via.sendMessage(target, [{ type: 'text', data: { text: text + how } }]));
      if (!sent.success) console.warn('[waiting] tell owner failed', { botId: config.id }, String(sent.error).slice(0, 120));
      // 一条里有几位，引用它说不清是回谁，所以不记消息编号
      for (const x of found.slice(0, SHOWN).reverse()) await rememberNotice(via, target, { success: sent.success }, { peerType: 'contact', peerId: x.id, name: x.name, said: x.asked }, config.id);
    }
    if (settings.notifyUrl) await sendHook(settings.notifyUrl, text);
  });
}

function writeReminder(bot: BotConfig, found: ChatThread[], now: number, zh: boolean): string {
  const ago = (at: number) => {
    const hours = Math.floor((now - at) / HOUR);
    return zh ? `等了 ${hours} 小时` : `waiting ${hours} hours`;
  };
  const lines = found.slice(0, SHOWN).map((x) => `· ${x.name}${zh ? '（' : ' ('}${ago(x.waitingSince!)}${zh ? '）' : ')'}${x.asked ? `${zh ? '：' : ': '}${x.asked.slice(0, 60)}` : ''}`);
  if (found.length > SHOWN) lines.push(zh ? `还有 ${found.length - SHOWN} 位` : `and ${found.length - SHOWN} more`);
  const site = getPublicAppUrl();
  const url = site && `${site}/${zh ? 'zh-CN' : 'en'}/adapter/${bot.platform}/${bot.id}?tab=chat`;
  return [
    zh ? `⏰ 机器人「${bot.name}」有 ${found.length} 位客人还在等你回：` : `⏰ Still waiting for you on “${bot.name}” (机器人):`,
    ...lines,
    url ? (zh ? `已经处理过的，在这里点“不用回了”：${url}` : `Already handled? Mark it here: ${url}`) : '',
  ].filter(Boolean).join('\n');
}

/** 客人答了几项资料就没有下文：多半还想订，告诉主人去问一句 */
async function tellAbandoned(now: number, until: number): Promise<void> {
  const rows = await db.query<{ bot_id: string; chatter_id: string }>(
    `SELECT c.bot_id, c.chatter_id FROM bot_chatters c
     WHERE c.last_at > ? AND c.last_at <= ? AND EXISTS (SELECT 1 FROM bot_canvases g WHERE g.bot_id = c.bot_id AND g.enabled = 1 AND g.graph LIKE '%"kind":"ask"%') LIMIT 500`,
    [now - QUIET_UNTIL_MS, now - QUIET_MS],
  );
  const kv = getKvRedis();
  await eachBot(rows, until, async (config, settings) => {
    for (const { chatter_id: id } of rows.filter((x) => x.bot_id === config.id)) {
      const raw = await kv.get<string | { asking: Asking }>(askingKey(config.id, id));
      const asking = AskingSchema.safeParse((typeof raw === 'string' ? JSON.parse(raw) : raw)?.asking).data;
      if (!asking?.got.length) continue;
      if ((await kv.set(`bots:halfway:${config.id}:${id}`, 1, { nx: true, ex: 12 * 3600 })) == null) continue;
      await tellHalfway(botOf(config), settings, { peerType: 'contact', peerId: id, name: id, said: withAnswers(asking), left: asking.left.map((x) => x.label) });
    }
  });
}
