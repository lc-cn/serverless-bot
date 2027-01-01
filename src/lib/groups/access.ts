import type { Bot } from '@/core/bot';
import { getBotSettings } from '@/lib/bots/bot-settings';
import { ownerReadsChinese, tellOwner } from '@/lib/bots/owner-notice';
import { db, getKvRedis } from '@/lib/data-layer';
import type { GroupAbility, GroupAccess } from '@/types';
import { CARDS, needsOf } from './cards';
import { getCommunity, noteLeft } from './communities';
import { getGroupSettings } from './settings';

const NAMES: Record<GroupAbility, { zh: string; en: string }> = {
  hear: { zh: '收到全部群消息', en: 'read all group messages' },
  speak: { zh: '主动发言', en: 'send messages' },
  delete: { zh: '删除别人的消息', en: 'delete messages' },
  mute: { zh: '禁言', en: 'mute members' },
  remove: { zh: '移出成员', en: 'remove members' },
  approve: { zh: '审批入群申请', en: 'approve join requests' },
  join: { zh: '知道谁进了群', en: 'see who joins' },
};

/**
 * 重新检查机器人在一个群里的权限并记下。打开着的卡片因此做不了事时告诉主人。
 * refused：刚才做这件事时平台说没有权限，QQ 查不到权限时只能靠它知道
 */
export function recheckAccess(bot: Bot, communityId: string, refused?: GroupAbility): Promise<GroupAccess> {
  // 一波广告里好几条同时删不掉：一个个来，后面的看到已经记下了就不再查、不再通知
  const key = `${bot.id}\n${communityId}`;
  const mine = (checking.get(key) ?? Promise.resolve()).catch(() => undefined).then(() => check(bot, communityId, refused));
  checking.set(key, mine);
  const done = () => void (checking.get(key) === mine && checking.delete(key));
  mine.then(done, done);
  return mine;
}

const checking = new Map<string, Promise<unknown>>();
const FRESH_MS = 60_000;

async function check(bot: Bot, communityId: string, refused?: GroupAbility): Promise<GroupAccess> {
  const before = await getCommunity(bot.id, communityId);
  if (refused && before?.access?.can[refused] === false && Date.now() - (before.accessAt ?? 0) < FRESH_MS) return before.access;
  const found = await bot.checkAccess(communityId);
  if (found.state === 'out') {
    await noteLeft(bot.id, communityId);
    return found;
  }
  // 平台不让查时，以前碰壁知道的还算数；查得到时以查到的为准
  const can = refused ? { ...(found.state === 'unknown' ? before?.access?.can : {}), ...found.can, ...(found.can[refused] ? {} : { [refused]: false }) } : found.can;
  const access: GroupAccess = { ...found, can };
  await db.execute('UPDATE communities SET access_json = ?, access_at = ? WHERE bot_id = ? AND community_id = ?', [JSON.stringify(access), Date.now(), bot.id, communityId]);
  const lost = (Object.keys(can) as GroupAbility[]).filter((x) => can[x] === false && before?.access?.can[x] !== false);
  // 第一次检查是主人正在设置，页面上就看得到
  if (before && lost.length && (before.access || refused)) await tellLost(bot, before, lost);
  return access;
}

const DAY_SEC = 24 * 60 * 60;
const PER_DAY = 10;
/** 谁都能把机器人拉进自己的群，反复改权限来刷通知：一个群一天只说一次，所有群一天最多十次 */
async function mayTell(botId: string, communityId: string): Promise<boolean> {
  const kv = getKvRedis();
  if ((await kv.set(`groups:lost:${botId}:${communityId}`, 1, { nx: true, ex: DAY_SEC })) == null) return false;
  return (await kv.incr(`groups:lost:${botId}:${Math.floor(Date.now() / DAY_SEC / 1000)}`, DAY_SEC)) <= PER_DAY;
}

/** 群名是别人起的，里面可能有网址、@ 和排版符号 */
const plainName = (name: string) => Array.from(name.replace(/[\n\r@＠<>[\]()*_~`|]/g, ' ').replace(/\./g, '·')).slice(0, 40).join('').trim();

async function tellLost(bot: Bot, { id, name }: { id: string; name: string }, lost: GroupAbility[]): Promise<void> {
  const cards = await getGroupSettings(bot.id, id);
  const needed = new Set(CARDS.filter((c) => cards[c].enabled).flatMap((c) => Object.values(needsOf(bot.platform, c)).flat()));
  const missing = lost.filter((x) => needed.has(x));
  if (!missing.length || !(await mayTell(bot.id, id))) return;
  const settings = await getBotSettings(bot.id);
  const zh = ownerReadsChinese(bot.name, settings);
  const list = missing.map((x) => NAMES[x][zh ? 'zh' : 'en']).join(zh ? '、' : ', ');
  const where = plainName(name) || id;
  await tellOwner(
    bot,
    settings,
    zh
      ? `⚠️ 机器人「${bot.name}」在「${where}」里没有这些权限了：${list}。群管理有一部分做不了，去控制台的「群管理」看怎么打开。`
      : `⚠️ Your bot (机器人) “${bot.name}” no longer has these permissions in “${where}”: ${list}. Part of group management has stopped working. See Groups in the console for how to turn them back on.`,
  );
}
