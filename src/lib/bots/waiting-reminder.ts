import { adapterRegistry } from '@/core';
import { withAnswers } from '@/lib/customers/ask';
import { listAbandoned } from '@/lib/customers/asking';
import { noticeButtons, rememberNotice } from '@/lib/chat/answer-from-app';
import { labelOf } from '@/lib/chat/notice-buttons';
import { keyOfPeer, lookOfPeers } from '@/lib/chat/peer-name';
import { db, getKvRedis } from '@/lib/data-layer';
import { storage } from '@/lib/persistence';
import { getPublicAppUrl } from '@/lib/runtime/public-url';
import { allowBotAction } from '@/lib/security/rate-limit';
import { localHour } from '@/lib/shared/schedule-time';
import type { BotConfig, Message } from '@/types';
import { getBotSettings, type BotSettings } from './bot-settings';
import { isBotOn } from './is-bot-on';
import { ownerReadsChinese, sendHook, targetOf, tellHalfway } from './owner-notice';
import { hookKind } from './hook-notice';
import { sendMissedWechat, wechatSpent } from './wechat-notice';
import { botOf, ownerPlace, ownersPeers } from './owner-place';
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
const AT_ONCE = 50;
/** 一次最多写几位 */
const SHOWN = 5;
/** 问资料问到一半，这么久没有下文就告诉主人 */
const QUIET_MS = 30 * 60_000;
/** 一处都没送到时，隔十分钟再试，最多这么多次 */
const TRIES = 3;

/** 只能发到个人微信，今天的次数又用完了：先不占，明天接着说 */
const isSpent = async (place: unknown, { notifyUrl }: BotSettings) => !place && hookKind(notifyUrl) === 'wechat' && (await wechatSpent(notifyUrl)) !== null;

/** 每十分钟看一次 */
export async function remindWaitingIfDue(now = Date.now()): Promise<void> {
  if ((await getKvRedis().set(`bots:waiting-check:${Math.floor(now / CHECK_MS)}`, 1, { nx: true, ex: 3600 })) == null) return;
  const until = Date.now() + BUDGET_MS;
  await Promise.all([remindWaiting(now, until), tellAbandoned(now, until), sendMissedWechat(now, until)].map((x) => x.catch((e) => console.error('[waiting] check failed', e))));
}

async function eachBot(rows: { bot_id: string }[], until: number, work: (config: BotConfig, settings: BotSettings) => Promise<void>): Promise<void> {
  // 每次顺序不同，没轮到的下次总会轮到
  const ids = [...new Set(rows.map((x) => x.bot_id))].sort(() => Math.random() - 0.5);
  for (const id of ids) {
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

type Waiting = { bot_id: string; peer_id: string; reason: string; marked_at: number };
type Late = { id: string; since: number; key: string; name: string; asked: string };

/** 占下 key，办成了才算；没办成放开，过十分钟再试 */
async function onceSent(keys: string[], work: () => Promise<boolean>): Promise<void> {
  const kv = getKvRedis();
  const sent = await work().catch((e) => (console.warn('[waiting] tell owner failed', String(e).slice(0, 120)), false));
  if (sent || (await kv.incr(`${keys[0]}:tries`, 86_400)) >= TRIES) return;
  await kv.del(...keys);
}

async function remindWaiting(now: number, until: number): Promise<void> {
  const kv = getKvRedis();
  const rows = (
    await db.query<Waiting>("SELECT bot_id, peer_id, reason, marked_at FROM waiting_chats WHERE peer_type = 'contact' AND reason <> 'done' AND marked_at > ? AND marked_at <= ?", [now - OLDEST, now - STAGES.at(-1)!])
  ).map((x) => ({ ...x, since: Number(x.marked_at), key: `bots:still-waiting:${x.bot_id}:${x.peer_id}:${x.marked_at}:${STAGES.find((ms) => now - Number(x.marked_at) >= ms)}` }));
  // 说过的先去掉，剩下的才去查名字和原话
  const fresh: typeof rows = [];
  for (let i = 0; i < rows.length; i += AT_ONCE) {
    const some = rows.slice(i, i + AT_ONCE);
    const seen = await Promise.all(some.map((x) => kv.get(x.key)));
    fresh.push(...some.filter((_, n) => seen[n] == null));
  }
  await eachBot(fresh, until, async (config, settings) => {
    const hour = localHour(settings.timezone, now);
    if (hour === null || hour < FROM_HOUR || hour >= TO_HOUR) return;
    const place = await ownerPlace(config.id, settings);
    if ((!place && !settings.notifyUrl) || (await isSpent(place, settings))) return;
    if (!(await allowBotAction(config.ownerId || 'global'))) return;
    const own = await ownersPeers(config.id);
    const mine = fresh.filter((x) => x.bot_id === config.id && !(own.has(x.peer_id) && (x.reason === 'unsure' || x.reason === 'missed')));
    const found: Late[] = [];
    for (const { peer_id: id, since, key } of mine) if ((await kv.set(key, 1, { nx: true, ex: 3 * 86_400 })) != null) found.push({ id, since, key, name: id, asked: '' });
    if (!found.length) return;
    await onceSent(found.map((x) => x.key), async () => {
      const shown = found.sort((a, b) => a.since - b.since).slice(0, SHOWN);
      await Promise.all(shown.map(async (x) => void (x.asked = await saidBefore(config, x.id, x.since))));
      const zh = ownerReadsChinese(config.name, settings) || shown.some((x) => /\p{Script=Han}/u.test(x.asked));
      const looks = await lookOfPeers(config, shown.map((x) => ({ type: 'contact' as const, id: x.id })), zh ? 'zh-CN' : 'en');
      for (const x of shown) x.name = looks.get(keyOfPeer({ type: 'contact', id: x.id }))?.name ?? x.name;
      const text = writeReminder(config, shown, found.length, now, zh);
      let told = false;
      if (place) {
        const target = targetOf(place.to);
        const via = botOf(place.via);
        const about = (x: Late) => ({ peerType: 'contact' as const, peerId: x.id, name: x.name, said: x.asked });
        const alone = found.length === 1;
        // 有好几位时按钮就是这几个字，点了再问是哪位
        const buttons: Message = alone ? await noticeButtons(via, target, about(shown[0]), config) : place.to.type === 'private' ? [{ type: 'buttons', data: { buttons: [{ text: labelOf('reply', zh) }, { text: labelOf('done', zh) }] } }] : [];
        const how = place.to.type !== 'private' ? '' : alone ? '' : zh ? '\n\n点下面的按钮，再选是哪一位。' : '\n\nTap a button below, then choose who.';
        const sent = await withoutCheck(() => via.sendMessage(target, [{ type: 'text', data: { text: text + how } }, ...buttons])).catch((e) => ({ success: false, error: String(e) }));
        told = sent.success;
        if (!sent.success) console.warn('[waiting] tell owner failed', { botId: config.id }, String(sent.error).slice(0, 120));
        // 一条里有几位，引用它说不清是回谁，所以不记消息编号
        for (const x of [...shown].reverse()) await rememberNotice(via, target, alone ? sent : { success: sent.success }, about(x), config.id);
      }
      if (settings.notifyUrl) await sendHook(settings.notifyUrl, text).then(() => (told = true), (e) => console.warn('[waiting] tell owner failed', { botId: config.id }, String(e).slice(0, 120)));
      return told;
    });
  });
}

/** 开始等的时候他说的那句 */
async function saidBefore(bot: BotConfig, peerId: string, at: number): Promise<string> {
  const row = await db
    .queryOne<{ content: string }>("SELECT content FROM messages WHERE platform = ? AND bot_id = ? AND peer_type = 'contact' AND peer_id = ? AND role = 'user' AND created_at <= ? ORDER BY created_at DESC LIMIT 1", [bot.platform, bot.id, peerId, new Date(at).toISOString()])
    .catch(() => null);
  return row?.content.slice(0, 200) ?? '';
}

function writeReminder(bot: BotConfig, shown: Late[], count: number, now: number, zh: boolean): string {
  const ago = (at: number) => {
    const hours = Math.floor((now - at) / HOUR);
    return zh ? `等了 ${hours} 小时` : `waiting ${hours} hours`;
  };
  const lines = shown.map((x) => `· ${x.name}${zh ? '（' : ' ('}${ago(x.since)}${zh ? '）' : ')'}${x.asked ? `${zh ? '：' : ': '}${x.asked.slice(0, 60)}` : ''}`);
  if (count > shown.length) lines.push(zh ? `还有 ${count - shown.length} 位` : `and ${count - shown.length} more`);
  const site = getPublicAppUrl();
  const url = site && `${site}/${zh ? 'zh-CN' : 'en'}/adapter/${bot.platform}/${bot.id}?tab=chat`;
  return [
    zh ? `⏰ 机器人「${bot.name}」有 ${count} 位客人还在等你回：` : `⏰ Still waiting for you on “${bot.name}” (机器人):`,
    ...lines,
    url ? (zh ? `已经处理过的，在这里点“不用回了”：${url}` : `Already handled? Mark it here: ${url}`) : '',
  ].filter(Boolean).join('\n');
}

/** 客人答了几项资料就没有下文：多半还想订，告诉主人去问一句 */
async function tellAbandoned(now: number, until: number): Promise<void> {
  const kv = getKvRedis();
  const open = (await listAbandoned(now, QUIET_MS)).map((x) => ({ ...x, bot_id: x.botId }));
  await eachBot(open, until, async (config, settings) => {
    for (const { peerId, asking } of open.filter((x) => x.bot_id === config.id)) {
      if ((await kv.set(`bots:halfway:${config.id}:${peerId}`, 1, { nx: true, ex: 12 * 3600 })) == null) continue;
      await tellHalfway(botOf(config), settings, { peerType: 'contact', peerId, name: peerId, said: withAnswers(asking), left: asking.left.map((x) => x.label) });
    }
  });
}
