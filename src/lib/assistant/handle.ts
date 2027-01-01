import type { Bot } from '@/core/bot';
import { passAnswer } from '@/lib/chat/answer-from-app';
import { findLinks } from '@/lib/groups/text';
import { troubleOf } from '@/lib/notices/send-errors';
import { allowStrangerReply } from '@/lib/security/rate-limit';
import { withoutMarks } from '@/lib/shared/plain-marks';
import type { MessageEvent } from '@/types';
import { ASK_TAP, askByWords, useAsk } from './asks';
import { think } from './brain';
import { toMessage } from './message';
import { accountOf, type Person } from './people';
import { inLine } from './queue';
import { featureOf, FEATURES, type Ctx, type Said } from './registry';
import { findSecret, type Secret } from './secrets';
import { beginTurn, endTurn, eventKey, savePlan, type Plan } from './turns';
import type { Mine } from './who';

/** 归助手管的一条消息，从头处理到回话。这里出错会抛出，让平台重发 */

const LONG = 120;
const RETRY_MS = 5 * 60_000;
/** 多半是别人那里来的。语音是他自己说的，不算 */
const MEDIA = ['image', 'video', 'file', 'share', 'custom'];

export async function handleMine(bot: Bot, mine: Mine): Promise<void> {
  const { event } = mine;
  if (mine.who === 'person') return inLine(mine.person.id, event, (take) => answer(bot, mine, take));
  const zh = readsChinese(event.rawContent, bot.name);
  if (mine.who === 'group') return say(bot, event, { text: zh ? '请私聊我。' : 'Please message me privately.' });
  if (mine.who === 'code') {
    return say(bot, event, {
      text: mine.ok
        ? zh ? '收到了。请回到网页，看看上面显示的是不是你，是的话点“是我”。' : 'Got it. Go back to the website, check that it shows you, then choose “That’s me”.'
        : zh ? '这个链接过期了，或者已经用过。请到网页上重新点一次。' : 'This link has expired or was already used. Please get a new one on the website.',
    });
  }
  // 点按钮、改消息、发图片都算来找过
  if (event.edited || event.tapped !== undefined || !(await allowStrangerReply(bot.id, event.sender.userId))) return;
  return say(bot, event, { text: zh ? '这是私人助手，只有主人能用。你就是主人的话，请到网页上连上你的账号。' : 'This is a private assistant. If you are the owner, connect your account on the website.' });
}

/** 命令、网址和数字看不出他说什么话，看机器人的名字 */
const readsChinese = (text: string, name: string) => {
  const words = text.replace(/\/start\s+\S+|\/\w+|https?:\S+/g, '');
  return /\p{Script=Han}/u.test(/\p{L}/u.test(words) ? words : name);
};

async function answer(bot: Bot, mine: Extract<Mine, { who: 'person' }>, take: (wanted: (event: MessageEvent) => boolean) => MessageEvent[]): Promise<void> {
  const { event, person, settings } = mine;
  if (event.edited) return;
  // 引用了客人来消息的提醒：是要回客人的话，不是对助手说的
  if (quoteOf(event)?.messageId && (await passAnswer(bot, event, { quiet: true }))) return;

  const ctx: Ctx = { bot, person, settings, event, following: [], text: '', quoted: null, external: false, zh: true, gather };
  const read = () => {
    const events = [event, ...ctx.following];
    ctx.text = events.map(textOf).filter(Boolean).join('\n');
    const quote = quoteOf(event);
    ctx.quoted = quote ? { text: quote.text ?? '', ours: isOurs(event, person) } : null;
    ctx.external ||= events.some((x) => isExternal(x, person));
    ctx.zh = readsChinese(ctx.text || (quote?.text ?? ''), bot.name);
  };
  async function gather(ms: number) {
    await new Promise((resolve) => setTimeout(resolve, ms));
    // 点按钮和改消息不是接着说的话，照样排队
    ctx.following.push(...take((x) => x.tapped === undefined && !x.edited));
    read();
  }
  read();
  const reply = (said: Said) => say(bot, event, said);

  if (!person.agreedAt) return reply({ text: ctx.zh ? '还差一步：请回到网页，点“同意”以后就能用了。' : 'One more step: go back to the website and choose “Agree”.' });
  if (settings.paused) return reply({ text: ctx.zh ? '机器人现在停着，到点也不会叫你。请到网页上打开自动回复。' : 'The bot is paused, so reminders will not go out. Please turn auto reply back on.' });
  const secret = findSecret(`${ctx.text}\n${ctx.quoted?.text ?? ''}`);
  if (secret) return reply({ text: aboutSecret(secret, ctx.zh) });

  const key = eventKey(event.id);
  const begun = await beginTurn(person.id, key, ctx.text, ctx.external);
  if (begun.answered) return;
  let plan = begun.plan;
  if (!plan) {
    plan = await decide(ctx, key);
    // 合进来的那条可能也有
    const late = ctx.following.length ? findSecret(ctx.text) : null;
    if (late) plan = { actions: [], say: aboutSecret(late, ctx.zh) };
    plan = await savePlan(person.id, key, plan, ctx.external);
  }
  // 合进来的几条跟着这一条算答过了，平台再发也不另外处理
  for (const x of ctx.following) await endTurn(person.id, eventKey(x.id), '', true);

  const said = await carryOut(ctx, key, plan);
  if (said) await reply(said);
  // 回执里的清单也可能是照着别人写的内容列的；只说了话、没做事的，整句都可能是
  await endTurn(person.id, key, said?.text ?? '', ctx.external && !plan.actions.length);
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
  return { text: done.map((x) => x.text).filter(Boolean).join('\n'), buttons: done.flatMap((x) => x.buttons ?? []) };
}

/** 直接发，不写聊天记录。发不出去时抛出，平台重发后会照着做过的再说一遍；被拉黑、不确定有没有送到的不再说 */
async function say(bot: Bot, event: MessageEvent, { text, buttons = [] }: Said): Promise<void> {
  if (!text) return;
  const shown = bot.platform === 'telegram' ? text : withoutMarks(text);
  const result = await bot.reply(event, toMessage({ text: shown, buttons }));
  if (result.success) return;
  const trouble = troubleOf(result.error ?? '');
  // 一直发不出去的不能让平台一直重发：后面的消息都在等这一条
  if ((trouble === 'limited' || trouble === 'failed') && Date.now() - event.timestamp < RETRY_MS) throw new Error('assistant reply was not sent');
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

/** 引用的是不是助手自己说的。只有 Telegram 说得清是谁发的 */
function isOurs(event: MessageEvent, person: Person): boolean {
  const { from } = (event.raw as { reply_to_message?: { from?: { id?: number } } } | undefined)?.reply_to_message ?? {};
  return event.platform === 'telegram' && from?.id !== undefined && accountOf({ platform: 'telegram', config: { accessToken: String(from.id) } }) === person.account;
}

/** 有别人写的内容。QQ、LINE 认不出转发，带链接、图片、引用或很长的都当成是 */
function isExternal(event: MessageEvent, person: Person): boolean {
  const text = textOf(event);
  return Boolean(event.forwarded) || text.length > LONG || findLinks(text).length > 0 || event.content.some((s) => MEDIA.includes(s.type)) || (quoteOf(event) !== undefined && !isOurs(event, person));
}
