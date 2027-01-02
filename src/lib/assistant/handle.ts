import type { Bot } from '@/core/bot';
import { passAnswer, peekNudge } from '@/lib/chat/answer-from-app';
import { getKvRedis } from '@/lib/kv/kv-runtime';
import { findLinks } from '@/lib/groups/text';
import { troubleOf } from '@/lib/notices/send-errors';
import { storage } from '@/lib/persistence';
import { allowStrangerReply } from '@/lib/security/rate-limit';
import { errorForLog } from '@/lib/shared/log-privacy';
import { withoutMarks } from '@/lib/shared/plain-marks';
import type { MessageEvent } from '@/types';
import { keepLang, linkLang, readLang, savedLang, speaks, usesChinese } from './lang';
import { ASK_TAP, askByWords, useAsk } from './asks';
import { think } from './brain';
import { isNotice, toMessage } from './message';
import { accountOf, getPerson, isOn, stillTheirs, type Person } from './people';
import { inLine } from './queue';
import { featureOf, FEATURES, type Ctx, type Said } from './registry';
import { findSecret, hideSecrets, type Secret } from './secrets';
import { beginTurn, endTurn, eventKey, savePlan, type Plan } from './turns';
import type { Mine } from './who';

/** 归助手管的一条消息，从头处理到回话。每一步都能重来：出错时让平台重发，不会重发的就在这里再试 */

/** 合进来的那条里有密码这些：什么都还没发给 AI */
class SecretFound extends Error {
  constructor(readonly secret: Secret) {
    super('secret found');
  }
}

const LONG = 120;
const RETRY_MS = 5 * 60_000;
const TRY_AGAIN_MS = [1000, 5000];
/** 多半是别人那里来的。语音是他自己说的，不算 */
const MEDIA = ['image', 'video', 'file', 'share', 'custom'];

export async function handleMine(bot: Bot, mine: Mine): Promise<void> {
  const following: MessageEvent[] = [];
  const work = () => (mine.who === 'person' ? inLine(mine.person.id, mine.event, (take) => answer(bot, mine, following, take)) : greet(bot, mine));
  for (let n = 0; ; n++) {
    try {
      return await work();
    } catch (e) {
      // 断开了、换了账号、关掉了：到此为止。让平台重发的话，这句会被当成客人说的
      if (mine.who === 'person' && !(await stillMine(mine.person).catch(() => true))) return;
      console.error('[assistant] message failed', errorForLog(e));
      // 别的平台早就收到了响应，不会再发来，就在这里多试两次
      const again = bot.platform === 'telegram' ? !(await isOld(bot, mine.event)) : n < TRY_AGAIN_MS.length;
      if (again && bot.platform === 'telegram') throw e;
      if (again) await new Promise((resolve) => setTimeout(resolve, TRY_AGAIN_MS[n]));
      else return mine.who === 'person' ? giveUp(bot, mine) : undefined;
    }
  }
}

async function stillMine({ id }: Person): Promise<boolean> {
  const person = await getPerson(id);
  const config = person && (await storage.getBot(person.botId));
  return Boolean(config && stillTheirs(person, config) && (await isOn(config.id)));
}

/** 第一次没处理成是不是很久以前了。一直不成的不能让平台一直重发：后面的消息都在等这一条。点按钮时平台给的时间每次都是新的，所以自己记 */
async function isOld(bot: Bot, event: MessageEvent): Promise<boolean> {
  const key = `assistant:failed:${bot.id}:${eventKey(event.id)}`;
  try {
    const kv = getKvRedis();
    await kv.set(key, Date.now(), { ex: 24 * 3600, nx: true });
    return Date.now() - Number(await kv.get(key)) >= RETRY_MS;
  } catch {
    return Date.now() - event.timestamp >= RETRY_MS;
  }
}

/** 说一声就算了。事情可能做了，只是没说成，所以请他先看看 */
async function giveUp(bot: Bot, { event, person }: Extract<Mine, { who: 'person' }>): Promise<void> {
  const zh = usesChinese(speaks(ownWords(event), savedLang(person)), bot.name);
  const text = zh ? '刚才那条没处理好。请到网页的“助手”里看看有没有，没有的话再说一遍。' : 'I had trouble with that last message. Check the Assistant tab on the website, and say it again if it is not there.';
  await bot.reply(event, toMessage({ text })).catch((e) => console.warn('[assistant] give up', errorForLog(e)));
}

/** 不是认得的主人：说一句就完 */
async function greet(bot: Bot, mine: Exclude<Mine, { who: 'person' }>): Promise<void> {
  const { event } = mine;
  const zh = usesChinese(speaks(ownWords(event), mine.who === 'stale' ? savedLang(mine.person) : mine.who === 'code' ? await linkLang(bot.id) : null), bot.name);
  if (mine.who === 'group') return say(bot, event, { text: zh ? '请私聊我。' : 'Please message me privately.' });
  if (mine.who === 'code') {
    return say(bot, event, {
      text: mine.ok
        ? zh ? '收到了。请回到网页，看看上面显示的是不是你，是的话点“是我”。' : 'Got it. Go back to the website, check that it shows you, then choose “That’s me”.'
        : zh ? '这个链接过期了，或者已经用过。请到网页上重新点一次。' : 'This link has expired or was already used. Please get a new one on the website.',
    });
  }
  if (mine.who === 'stale') {
    if (event.edited || (await passQuoted(bot, event))) return;
    return say(bot, event, { text: zh ? '这个机器人换过账号，请到网页上重新连一次。要做的和记下的都还在。' : 'This bot now uses a different account. Please connect again on the website. Your reminders and notes are still there.' });
  }
  // 点按钮、改消息、发图片都算来找过
  if (event.edited || event.tapped !== undefined || !(await allowStrangerReply(bot.id, event.sender.userId))) return;
  return say(bot, event, { text: zh ? '这是私人助手，只有主人能用，刚才这句没有设，也没有记。你就是主人的话，请到网页上这个机器人的“助手”里连上你的账号。' : 'This is a private assistant, so nothing was set or saved. If you are the owner, open this bot’s Assistant page on the website and connect your account.' });
}

/** 引用了客人来消息的提醒，或者发“回复 …”：是要回客人的话，不是对助手说的 */
const passQuoted = (bot: Bot, event: MessageEvent) => passAnswer(bot, event, { quiet: true });

/** 他自己说的字，用来看是什么话。点按钮送来的是编号，转来的是别人写的，都不算 */
const ownWords = (event: MessageEvent) => (event.tapped !== undefined || event.forwarded ? '' : textOf(event));

async function answer(bot: Bot, mine: Extract<Mine, { who: 'person' }>, following: MessageEvent[], take: (wanted: (event: MessageEvent) => boolean) => MessageEvent[]): Promise<void> {
  const { event, person, settings } = mine;
  if (event.edited) return;
  if (await passQuoted(bot, event)) return;

  const ctx: Ctx = { bot, person, settings, event, following, text: '', quoted: null, external: false, masked: false, zh: true, gather };
  const read = () => {
    const events = [event, ...ctx.following];
    ctx.text = events.map(textOf).filter(Boolean).join('\n');
    const quote = quoteOf(event);
    ctx.quoted = quote ? { text: quote.text ?? '', ours: isOurs(event, person) } : null;
    ctx.external ||= events.some((x) => isExternal(x, person));
    ctx.zh = usesChinese(speaks(events.map(ownWords).join('\n'), savedLang(person)) ?? readLang(ctx.text || (quote?.text ?? '')), bot.name);
    if (!ctx.external) return;
    // 通知里夹着收款账号这些很常见：去掉以后接着看，不整条拒绝
    for (const part of [ctx, ctx.quoted]) {
      if (!part || !findSecret(part.text)) continue;
      part.text = hideSecrets(part.text);
      ctx.masked = true;
    }
  };
  async function gather(ms: number) {
    await new Promise((resolve) => setTimeout(resolve, ms));
    // 点按钮和改消息不是接着说的话，照样排队
    // 点了“回他”以后说的那句是给客人的，点按钮以后的都不合进来
    let tapped = false;
    for (const x of take((x) => !(tapped ||= x.tapped !== undefined) && !x.edited)) if (!ctx.following.some((y) => y.id === x.id)) ctx.following.push(x);
    read();
    const secret = findSecret(ctx.text);
    if (secret) throw new SecretFound(secret);
  }
  read();
  const reply = (said: Said) => say(bot, event, said);

  if (!person.agreedAt) return reply({ text: ctx.zh ? '还差一步：请回到网页，点“同意”以后就能用了。' : 'One more step: go back to the website and choose “Agree”.' });
  if (settings.paused) return reply({ text: ctx.zh ? '机器人现在停着，刚才这句没有处理，什么都没设、没记。请到网页上打开机器人名字旁边的开关，再说一遍。以前设好的还在，打开后会补上错过的。' : 'The bot is paused, so I did nothing with that message: nothing was set or saved. Turn on the switch next to the bot’s name on the website, then say it again. Reminders you set earlier are still there and will catch up.' });
  const secret = findSecret(`${ctx.text}\n${ctx.quoted?.text ?? ''}`);
  if (secret) return reply({ text: aboutSecret(secret, ctx.zh) });

  if (!ctx.external && event.tapped === undefined) await keepLang(person, ctx.text);

  const key = eventKey(event.id);
  const begun = await beginTurn(person.id, key, ctx.text, ctx.external);
  if (begun.answered) return;
  let plan = begun.plan;
  if (!plan) {
    plan = await decide(ctx, key).catch((e): Plan => {
      if (e instanceof SecretFound) return { actions: [], say: aboutSecret(e.secret, ctx.zh) };
      throw e;
    });
    plan = await savePlan(person.id, key, plan, ctx.external);
  }
  // 合进来的几条跟着这一条算答过了，平台再发也不另外处理
  for (const x of ctx.following) await endTurn(person.id, eventKey(x.id), '', true);

  const said = await carryOut(ctx, key, plan);
  // 刚有客人来找过：没听懂的话多半是要回客人
  if (said && !plan.actions.length && !ctx.external && event.tapped === undefined && (await peekNudge(bot, event)) === 'told') {
    said.text += ctx.zh ? '\n（这句没有发给客人。要回客人，发“回复：你要说的话”。）' : '\n(This was not sent to your customer. To answer them, send “reply: your message”.)';
  }
  if (said) await reply(said);
  // 回执里可能有别人写的字，带进后面的对话就成了“它自己说过的”
  await endTurn(person.id, key, said?.text ?? '', ctx.external || said?.external === true);
}

/** 决定要做什么，还什么都没做 */
async function decide(ctx: Ctx, key: string): Promise<Plan> {
  const { event, person, zh, text } = ctx;
  const expired: Plan = { actions: [], say: zh ? '这个按钮过期了，或者已经点过。' : 'This button has expired or was already used.' };
  const choose = async (id: string, choice: number): Promise<Plan> => {
    const actions = await useAsk(person.id, id, choice, key);
    return actions ? { actions } : expired;
  };
  if (event.tapped !== undefined) {
    const [, name, data] = /^([^:]*):([\s\S]*)$/.exec(event.tapped) ?? [];
    if (name === ASK_TAP) {
      const [id, choice] = data.split(':');
      return choose(id, Number(choice));
    }
    return (await featureOf(name)?.tap?.(ctx, data)) ?? expired;
  }
  const named = text.trim() && !event.forwarded ? await askByWords(person.id, text) : null;
  if (named) return choose(named.id, named.choice);
  if (!ctx.external) {
    for (const feature of FEATURES) {
      const plan = await feature.read?.(ctx);
      if (plan) return plan;
    }
  } else {
    for (const feature of FEATURES) {
      const plan = await feature.readExternal?.(ctx);
      if (plan) return plan;
    }
  }
  if (!ctx.text.trim()) return { actions: [], say: zh ? '这个我还看不了，请用文字告诉我。' : 'I cannot read this yet. Please tell me in words.' };
  return think(ctx);
}

/** 照着定下来的做。重来时每件事的 op 都一样，做过的不会再做一遍 */
async function carryOut({ bot, person, settings, zh }: Ctx, key: string, plan: Plan): Promise<Said | null> {
  if (!plan.actions.length) return plan.say ? { text: plan.say } : null;
  const done: Said[] = [];
  for (const [i, action] of plan.actions.entries()) {
    const feature = featureOf(action.do.split('.')[0]);
    if (!feature) throw new Error(`unknown assistant action ${action.do}`);
    done.push(await feature.execute({ bot, person, settings, zh, op: `${key}:${i}` }, action));
  }
  return { text: [...done.map((x) => x.text), plan.say].filter(Boolean).join('\n'), buttons: done.flatMap((x) => x.buttons ?? []), external: done.some((x) => x.external) };
}

/** 直接发，不写聊天记录。发不出去时抛出，平台重发后会照着做过的再说一遍；被拉黑、不确定有没有送到的不再说 */
async function say(bot: Bot, event: MessageEvent, { text, buttons = [] }: Said): Promise<void> {
  if (!text) return;
  const shown = bot.platform === 'telegram' ? text : withoutMarks(text);
  const result = await bot.reply(event, toMessage({ text: shown, buttons }));
  if (result.success) return;
  const trouble = troubleOf(result.error ?? '');
  if (trouble === 'limited' || trouble === 'failed') throw new Error('assistant reply was not sent');
  console.warn('[assistant] reply not sent', { botId: bot.id, trouble });
}

const aboutSecret = (secret: Secret, zh: boolean): string => {
  const what = { idCard: zh ? '身份证号' : 'an ID number', bankCard: zh ? '银行卡号' : 'a card number', password: zh ? '密码' : 'a password' }[secret];
  return zh ? `里面像是有${what}，我没有存，也没有发给 AI。可以只记它放在哪里。` : `This looks like it contains ${what}. I did not save it or send it to the AI. You could note where you keep it instead.`;
};

const textOf = (event: MessageEvent): string => {
  const parts = event.content.filter((s) => s.type === 'text' && !s.data.quoted).map((s) => String(s.data.text ?? ''));
  return (parts.length ? parts.join('') : event.content.length ? '' : event.rawContent).trim();
};

const quoteOf = (event: MessageEvent) => event.content.find((s) => s.type === 'reply')?.data as { messageId?: string; text?: string } | undefined;

/** 引用的是不是助手自己说的。Telegram 说得清是谁发的；Discord 私聊里的“继续说”只出现在机器人自己的消息下面 */
function isOurs(event: MessageEvent, person: Person): boolean {
  if (event.platform === 'discord') return event.inForm === true;
  const { from } = (event.raw as { reply_to_message?: { from?: { id?: number } } } | undefined)?.reply_to_message ?? {};
  return event.platform === 'telegram' && from?.id !== undefined && accountOf({ platform: 'telegram', config: { accessToken: String(from.id) } }) === person.account;
}

/** 有别人写的内容。QQ、LINE 认不出转发，带链接、图片、引用或很长的都当成是 */
function isExternal(event: MessageEvent, person: Person): boolean {
  const text = textOf(event);
  return Boolean(event.forwarded) || text.length > LONG || isNotice(text) || findLinks(text).length > 0 || event.content.some((s) => MEDIA.includes(s.type)) || (quoteOf(event) !== undefined && !isOurs(event, person));
}
