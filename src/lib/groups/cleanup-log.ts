import type { Bot } from '@/core/bot';
import { db } from '@/lib/data-layer';
import { listSavedMessages } from '@/lib/persistence/chat-store';
import type { ActionResult } from '@/types';
import { getAction, listActions, undoAction, type GroupAction } from './actions';
import type { CleanupRule } from './cleanup-settings';
import { listCommunities, peersOf } from './communities';
import { listTrusted } from './members';
import { contentHit } from './rules';
import { getGroupSettings, listGroupSettings, saveGroupSettings, SHARED } from './settings';

/** 控制台里的处理记录，和“按现在的设置，最近哪几条会被处理” */

export type LogItem = Omit<GroupAction, 'messageId'> & { name: string | null };
export type CleanupLog = { items: LogItem[]; /** 还有更早的时，从这一条往前读：时间_编号 */ next: string | null };

export const LOG_PAGE = 20;

async function namesOf(botId: string, actions: GroupAction[]): Promise<(x: GroupAction) => string | null> {
  const ids = [...new Set(actions.map((x) => x.userId))];
  if (!ids.length) return () => null;
  const marks = ids.map(() => '?').join(', ');
  const [members, contacts] = await Promise.all([
    db.query<{ community_id: string; user_id: string; name: string }>(`SELECT community_id, user_id, name FROM community_members WHERE bot_id = ? AND name IS NOT NULL AND user_id IN (${marks})`, [botId, ...ids]),
    db.query<{ peer_id: string; name: string }>(`SELECT peer_id, name FROM contacts WHERE bot_id = ? AND name IS NOT NULL AND peer_id IN (${marks})`, [botId, ...ids]),
  ]);
  const inGroup = new Map(members.map((r) => [`${r.community_id}\n${r.user_id}`, r.name]));
  const known = new Map(contacts.map((r) => [r.peer_id, r.name]));
  return ({ communityId, userId }) => inGroup.get(`${communityId}\n${userId}`) ?? known.get(userId) ?? null;
}

export async function readLog(botId: string, { communityId, before }: { communityId?: string; before?: string }): Promise<CleanupLog> {
  const from = /^(\d{1,15})_(.+)$/.exec(before ?? '');
  const found = await listActions(botId, { communityId, before: from ? { at: Number(from[1]), id: from[2] } : undefined, limit: LOG_PAGE + 1 });
  const page = found.slice(0, LOG_PAGE);
  const nameOf = await namesOf(botId, page);
  const last = page.at(-1);
  return { items: page.map(({ messageId: _, ...x }) => ({ ...x, name: nameOf({ ...x, messageId: '' }) })), next: found.length > LOG_PAGE && last ? `${last.at}_${last.id}` : null };
}

/** 他后来又被禁言过，没有撤销：解除会把那次也放掉 */
const mutedLater = async (botId: string, x: GroupAction) =>
  Boolean(await db.queryOne("SELECT id FROM community_actions WHERE bot_id = ? AND community_id = ? AND user_id = ? AND at > ? AND mute_result = 'ok' AND undone_at IS NULL LIMIT 1", [botId, x.communityId, x.userId, x.at]));

/**
 * “弄错了”：扣回次数、解除禁言，可以顺手信任他、放行那个网站。
 * 返回 unmute：没禁言过、或后来又因为别的禁言了的，是 null
 */
export async function undo(bot: Bot, id: string, { trust, site, word, here = false }: { trust: boolean; site?: string; /** 以后不再算违禁的词 */ word?: string; /** 网站、词只在这个群改 */ here?: boolean }): Promise<{ unmute: ActionResult | null } | null> {
  const action = await getAction(bot.id, id);
  if (!action) return null;
  const mine = !action.undoneAt && (action.muteResult === 'ok' || action.muteResult === 'removed') && !(await mutedLater(bot.id, action));
  await undoAction(bot.id, action, trust);
  if (site) await allowSite(bot.id, action.communityId, site, here);
  if (word) await dropWord(bot.id, action.communityId, word, here);
  const unmute = mine ? await bot.tryMute(action.communityId, action.userId, 0) : null;
  // 已经移出群的，不用解除
  return { unmute: action.muteResult === 'removed' && !unmute?.ok ? null : unmute };
}

/** 主人在看单独这个群，或者这个群单独改过这一项，就改它那里；不然改共用的 */
async function placeOf(botId: string, communityId: string, field: 'sites' | 'words', here: boolean): Promise<string> {
  const { own } = await listGroupSettings(botId);
  return here || own.find((x) => x.communityId === communityId)?.changed.cleanup?.includes(field) ? communityId : SHARED;
}

async function dropWord(botId: string, communityId: string, word: string, here: boolean): Promise<void> {
  const where = await placeOf(botId, communityId, 'words', here);
  const { words } = (await getGroupSettings(botId, where)).cleanup;
  if (words.includes(word)) await saveGroupSettings(botId, where, 'cleanup', { words: words.filter((x) => x !== word) });
}

async function allowSite(botId: string, communityId: string, site: string, here: boolean): Promise<void> {
  const where = await placeOf(botId, communityId, 'sites', here);
  const { sites } = (await getGroupSettings(botId, where)).cleanup;
  if (!sites.includes(site)) await saveGroupSettings(botId, where, 'cleanup', { sites: [...sites, site].slice(-200) });
}

export type Preview = { /** 看了多少条 */ looked: number; samples: { communityId: string; name: string | null; text: string; rule: CleanupRule }[] };

const LOOK_GROUPS = 10;
const LOOK_PEERS = 20;
const LOOK_MESSAGES = 100;
const SAMPLES = 5;
const SAMPLE_TEXT = 120;

/** 拿还在试运行的群最近的消息试一遍。只看文字，看不出谁是管理员，也不算刷屏 */
export async function previewRecent(bot: { id: string; platform: string }, communityId?: string): Promise<Preview> {
  const groups = (await listCommunities(bot.id)).filter((c) => c.liveAt === null && (!communityId || c.id === communityId)).slice(0, LOOK_GROUPS);
  const found: (Preview['samples'][number] & { at: number })[] = [];
  let looked = 0;
  for (const { id } of groups) {
    const [{ cleanup }, trusted, peers] = await Promise.all([getGroupSettings(bot.id, id), listTrusted(bot.id, id), peersOf(bot, id)]);
    if (!cleanup.enabled) continue;
    const skip = new Set(trusted.map((x) => x.userId));
    const chats = await Promise.all(peers.slice(0, LOOK_PEERS).map((peerId) => listSavedMessages({ platform: bot.platform, botId: bot.id, peerType: 'group', peerId, limit: LOOK_MESSAGES })));
    for (const m of chats.flat()) {
      if (m.role !== 'user') continue;
      looked += 1;
      if (m.uid && skip.has(m.uid)) continue;
      const hit = contentHit({ text: m.text }, cleanup);
      if (hit) found.push({ communityId: id, name: m.from ?? null, text: Array.from(m.text).slice(0, SAMPLE_TEXT).join(''), rule: hit.rule, at: m.timestamp });
    }
  }
  return { looked, samples: found.sort((a, b) => b.at - a.at).slice(0, SAMPLES).map(({ at: _, ...x }) => x) };
}
