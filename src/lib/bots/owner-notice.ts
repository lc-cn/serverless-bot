import type { Bot } from '@/core/bot';
import { howToAnswer, nameForOwner, noticeButtons, rememberNotice } from '@/lib/chat/answer-from-app';
import type { WaitingReason } from '@/lib/chat/waiting';
import { getKvRedis } from '@/lib/data-layer';
import { outboundFetch } from '@/lib/http/outbound-fetch';
import { allowBotAction } from '@/lib/security/rate-limit';
import type { SendResult, SendTarget } from '@/types';
import { type BotSettings, type ChatPeer } from './bot-settings';
import { withoutCheck } from '@/lib/groups/outgoing';
import { splitText, utf8Bytes } from '@/lib/shared/split-text';
import { groupHookKind, hookBody, hookError, hookKind, type GroupHook } from './hook-notice';
import { botOf, ownerPlace } from './owner-place';
import { sendWechat } from './wechat-notice';

type Where = Pick<BotSettings, 'notifyTo' | 'notifyUrl' | 'notifyAuto'>;
export const targetOf = ({ type, id }: NonNullable<Where['notifyTo']>): SendTarget => (type === 'group' ? { type, groupId: id } : { type, userId: id });

/**
 * 太长的分成几条。企业微信一条最多 2048 个字节，飞书和钉钉按整个请求约 20 KB 算。
 * 钉钉的每一条后面可能还要加上机器人的名字，留出余地
 */
export const hookParts = (kind: GroupHook, text: string): string[] => (kind === 'wecom' ? splitText(text, 2000, utf8Bytes) : splitText(text, 4000));

/** 发到主人填的地址：个人微信，或飞书、企业微信、钉钉的群。太长时只发前面一条；没成时抛出那边说的原因 */
export async function sendHook(address: string, text: string, /** 个人微信今天发不出去时，替这个机器人存着以后补发 */ keepFor?: string): Promise<'sent' | 'kept'> {
  const kind = hookKind(address);
  if (!kind) throw new Error('unknown address');
  if (kind === 'wechat') return sendWechat(address, text, keepFor);
  await post(address, kind, hookParts(kind, text)[0]);
  return 'sent';
}

async function post(address: string, kind: GroupHook, text: string): Promise<void> {
  const res = await outboundFetch(address.trim(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(hookBody(kind, text)),
    // Workers 不支持 error；跳转的状态码不是 2xx，下面会当成出错
    redirect: 'manual',
    signal: AbortSignal.timeout(8000),
  });
  // 说成功了但没收完回应：可能已经发到，不能当成没发出去再发一遍
  const reply = res.ok
    ? await res.json().catch(() => {
        throw new Error('the reply was terminated');
      })
    : null;
  const error = res.ok ? hookError(kind, reply) : `HTTP ${res.status}`;
  if (error) throw new Error(error);
}

/** 发到飞书、企业微信、钉钉的群，太长的分成几条 */
export async function sendToHook(bot: Pick<Bot, 'name'>, address: string, text: string): Promise<SendResult> {
  const kind = groupHookKind(address);
  if (!kind) return { success: false, error: 'unknown address' };
  const parts = hookParts(kind, text);
  for (const [i, part] of parts.entries()) {
    // 钉钉要求内容里有设好的关键词，我们让主人填的是“机器人”
    const signed = kind === 'dingtalk' && !part.includes('机器人') ? `\n（来自机器人「${bot.name}」）` : '';
    try {
      await post(address, kind, part + signed);
    } catch (e) {
      return { success: false, error: String(e), ...(i ? { partial: { sent: parts.slice(0, i).join('\n'), unsent: parts.slice(i).join('\n') } } : {}) };
    }
  }
  return { success: true };
}

const WHY: Record<WaitingReason, { zh: string; en: string }> = {
  upset: { zh: '有点着急', en: 'seems upset' },
  human: { zh: '要找你', en: 'asks for you' },
  filled: { zh: '的资料问齐了', en: 'filled in the details' },
  left: { zh: '在非工作时间留言', en: 'left a message outside working hours' },
  due: { zh: '该跟进了', en: 'is due for a follow-up' },
  unsent: { zh: '没收到约好发给他的消息', en: 'did not get the message you planned' },
  unsure: { zh: '问的事机器人没答上来', en: 'asked something the bot could not answer' },
  failed: { zh: '的消息机器人没有回成功', en: 'did not get an answer because of an error' },
  missed: { zh: '发来消息，机器人停着', en: 'sent a message while the bot is off' },
};

/** 个人微信一天只有几条：同一位客人三小时内、群里同一个人一小时内接着说的不再发，留给别的客人 */
const WECHAT_AGAIN_SEC = { contact: 3 * 60 * 60, group: 60 * 60 };
async function hasRoom(botId: string, { notifyUrl }: Where, { peerType, peerId, name, again }: ChatPeer & { name: string; again?: boolean }): Promise<boolean> {
  if (hookKind(notifyUrl) !== 'wechat') return true;
  const first = (await getKvRedis().set(`bots:wechat-told:${botId}:${peerId}:${peerType === 'group' ? name : ''}`, 1, { nx: true, ex: WECHAT_AGAIN_SEC[peerType] }).catch(() => 1)) != null;
  return first || (peerType !== 'group' && !again);
}

/** 有人在等主人回：告诉主人。told：流程里已经通知过的人，不再重复说。这里出错不影响别的 */
export async function tellWaiting(bot: Bot, settings: Where, who: ChatPeer & { name: string; reason: WaitingReason; said: string; /** 代替平常的说法 */ why?: string; /** 早就在等，又来说话 */ again?: boolean }, told: ReadonlySet<string>): Promise<void> {
  const found = await ownerPlace(bot.id, settings);
  const place = (found?.via.id === bot.id || (found?.via.platform === 'telegram' && bot.platform === 'telegram')) && told.has(`${found.to.type === 'group' ? 'group' : 'contact'}:${found.to.id}`) ? null : found;
  if (!place && !settings.notifyUrl) return;
  if (!(await allowBotAction(bot.ownerId || 'global'))) return;
  // 网页访客这些没有名字的，编号看不出是谁
  const about = who.peerType === 'contact' ? { ...who, name: await nameForOwner(bot, who, who.name, who.said + bot.name) } : who;
  const zh = /\p{Script=Han}/u.test(about.said + about.name + bot.name);
  const why = about.why ?? WHY[about.reason][zh ? 'zh' : 'en'];
  const head = zh ? `🔔 ${about.name}${/^[的]/.test(why) ? '' : ' '}${why}` : `🔔 ${about.name} ${why}`;
  const text = `${head}\n${about.said.slice(0, 1200)}`;
  const jobs: Promise<unknown>[] = [];
  if (place) {
    jobs.push(
      (async () => {
        const target = targetOf(place.to);
        const via = place.via.id === bot.id ? bot : botOf(place.via);
        const buttons = await noticeButtons(via, target, about, bot);
        const notice = (via === bot ? text : `${zh ? '来自' : 'From'}「${bot.name}」\n${text}`) + (await howToAnswer(bot, place.to.type, about, about.said, { via, buttons: buttons.length > 0 }));
        const sent = await withoutCheck(() => via.sendMessage(target, [{ type: 'text', data: { text: notice } }, ...buttons]));
        if (!sent.success) throw new Error(sent.error || 'send failed');
        await rememberNotice(via, target, sent, about, bot.id);
      })(),
    );
  }
  // 群机器人发到的群里可能有好几个机器人的提醒，写上是哪个。钉钉要求内容里有设好的关键词“机器人”，英文里也带上
  if (settings.notifyUrl && (await hasRoom(bot.id, settings, about))) jobs.push((async () => sendHook(settings.notifyUrl, `${zh ? '机器人' : 'Bot (机器人)'}「${bot.name}」\n${text}${await howToAnswer(bot, 'group', about, about.said)}`, about.peerType === 'group' || about.why || about.again ? bot.id : undefined))());
  for (const x of await Promise.allSettled(jobs)) if (x.status === 'rejected') console.warn('[notice] tell owner failed', { botId: bot.id }, String(x.reason).slice(0, 120));
}

/** 资料填到一半就没有下文了。left：还没填的几项 */
export function tellHalfway(bot: Bot, settings: Where, { left, said, ...peer }: ChatPeer & { name: string; said: string; left: string[] }): Promise<void> {
  const zh = /\p{Script=Han}/u.test(said + left.join());
  return tellWaiting(bot, settings, { ...peer, reason: 'filled', why: zh ? '的资料填到一半，没有下文了' : 'stopped halfway through the questions', said: `${said}\n${zh ? '还没填：' : 'Not filled in: '}${left.join(zh ? '、' : ', ')}` }, new Set());
}

/** 直接说一段话，有一处收到就返回 true；都没收到，但存着以后补发时返回 kept。钉钉要求内容里有“机器人” */
export async function tellOwner(bot: Bot, settings: Where, text: string): Promise<boolean | 'kept'> {
  let told: boolean | 'kept' = false;
  const place = await ownerPlace(bot.id, settings).catch((e) => (console.warn('[notice] find owner failed', { botId: bot.id }, e), null));
  const jobs = [place ? withoutCheck(() => (place.via.id === bot.id ? bot : botOf(place.via)).sendMessage(targetOf(place.to), [{ type: 'text', data: { text } }])) : null, settings.notifyUrl ? sendHook(settings.notifyUrl, text, bot.id).then((how) => ({ success: true, error: undefined, kept: how === 'kept' })) : null];
  for (const x of await Promise.allSettled(jobs)) {
    const error = x.status === 'rejected' ? x.reason : x.value && !x.value.success ? x.value.error : null;
    if (error) console.warn('[notice] tell owner failed', { botId: bot.id }, String(error).slice(0, 120));
    else if (x.status === 'fulfilled' && x.value !== null) told = 'kept' in x.value && x.value.kept ? told || 'kept' : true;
  }
  return told;
}

/** 主人看中文还是英文 */
export const ownerReadsChinese = (name: string, { notifyTo, notifyUrl }: Where) => /\p{Script=Han}/u.test(name + (notifyTo?.name ?? '')) || Boolean(notifyUrl && !notifyUrl.includes('larksuite'));

/** 机器人坏了会让每个人都等着，一小时说一次就够 */
const BROKEN_SEC = 60 * 60;
/** 个人微信一天只有几条，留给在等的客人 */
const BROKEN_WECHAT_SEC = 24 * 60 * 60;

export async function tellBroken(bot: Bot, settings: Where): Promise<void> {
  const kv = getKvRedis();
  if ((await kv.set(`bots:broken-notice:${bot.id}`, 1, { nx: true, ex: BROKEN_SEC })) == null) return;
  const quiet = hookKind(settings.notifyUrl) === 'wechat' && (await kv.set(`bots:broken-wechat:${bot.id}`, 1, { nx: true, ex: BROKEN_WECHAT_SEC })) == null;
  const zh = ownerReadsChinese(bot.name, settings);
  const text = zh
    ? `⚠️ 机器人「${bot.name}」刚才有一条消息没有回成功，客人可能还在等。原因和办法在控制台里这个机器人的「概览」里。`
    : `⚠️ Your bot (机器人) “${bot.name}” just failed to answer a message, and the customer may still be waiting. See the reason under Overview on the bot’s page.`;
  // 填着地址就不找自动的收件人，所以微信不说时只剩选好的那个人
  await tellOwner(bot, quiet ? { ...settings, notifyUrl: '', notifyAuto: false } : settings, text);
}
