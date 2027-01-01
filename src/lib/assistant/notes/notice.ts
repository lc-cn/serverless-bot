import { chatWithImages } from '@/llm/images';
import { loadImages } from '@/lib/chat/images';
import { chatAs } from '@/lib/customers/assistant';
import { findLinks } from '@/lib/groups/text';
import { allowAiRequest } from '@/lib/security/rate-limit';
import type { BotConfig, MessageEvent } from '@/types';
import { isNotice } from '../message';
import { withBrain, words } from '../brain';
import { MAX_TEXT } from '../prompt-text';
import type { Ctx } from '../registry';
import { hideSecrets } from '../secrets';
import { eventKey, justBefore, type Plan } from '../turns';
import { MAX_TOKENS, promptFor, readOutput, type Notice, type Reading } from './prompt';
import { readLink } from './page';

/** 转来的通知：读出要做的事，列成清单给他确认。这里什么都不改 */

const MAX_IMAGES = 4;
/** 转发和说明常常分成两条，平台又不等的，等这么久合在一起 */
const GATHER_MS = 3000;
/** 先说一句再转过来的，这么久以内算在一起 */
const JUST_SAID_MS = 2 * 60_000;
/** 这么短的是他自己说的话，长的当成贴过来的通知 */
const SHORT = 120;

/** 只看文字段：图片、文件的“[图片]”这种占位不算他说的 */
const textIn = (event: MessageEvent) =>
  event.content
    .filter((s) => s.type === 'text' && !s.data.quoted)
    .map((s) => String(s.data.text ?? ''))
    .join('')
    .trim();

/** 哪些是别人写的，哪些是他说的 */
function split(ctx: Ctx): { source: string[]; own: string[]; sentAt: number | null } {
  const source: string[] = [];
  const own: string[] = [];
  let sentAt: number | null = null;
  for (const event of [ctx.event, ...ctx.following]) {
    const text = textIn(event);
    if (event.forwarded) sentAt ??= event.forwarded.at ?? null;
    if (text) (event.forwarded || text.length > SHORT || isNotice(text) ? source : own).push(text);
  }
  if (ctx.quoted && !ctx.quoted.ours && ctx.quoted.text) source.unshift(ctx.quoted.text);
  // 藏起来的东西，这里也不能漏出来
  return { source: source.map(hideSecrets), own: own.map(hideSecrets), sentAt };
}

const has = (ctx: Ctx, types: string[]) => [ctx.event, ...ctx.following].some((e) => e.content.some((s) => types.includes(s.type)));

export async function readNotice(ctx: Ctx): Promise<Plan | null> {
  const { zh, person, event } = ctx;
  if (event.platform !== 'telegram') await ctx.gather(GATHER_MS);
  const { source, own, sentAt } = split(ctx);
  const pictures = has(ctx, ['image']);

  // 只有网址的才去读；已经有一大段字的，网址只是附带的
  const links = own.flatMap((text) => findLinks(text));
  const onlyLinks = source.every((text) => text.length <= SHORT && findLinks(text).length > 0);
  const link = pictures || !onlyLinks ? undefined : (links[0] ?? source.flatMap((text) => findLinks(text))[0]);
  let cut = source.join('\n').length > MAX_TEXT;
  if (link) {
    const page = await readLink(person.id, link.text);
    if (page === 'limit') return words(zh, '现在读的网页太多了，过一会儿再发，或者把文字复制给我。', 'Too many pages right now. Try again later, or paste the text.');
    if (!page) return words(zh, '这个网页打不开，或者要登录才能看。请发一张截图，或者把文字复制给我。', 'I could not open that page, or it needs a login. Please send a screenshot or paste the text.');
    cut = page.text.length > MAX_TEXT;
    source.push(hideSecrets(page.text));
    const i = own.findIndex((text) => text.includes(link.text));
    if (i >= 0) own[i] = own[i].replace(link.text, '').trim();
  }
  if (!source.length && !pictures) {
    if (has(ctx, ['file', 'video', 'custom', 'share'])) return words(zh, '这种内容我还看不了。请截图，或者把文字复制给我。', 'I cannot read this yet. Please send a screenshot or paste the text.');
    return null;
  }
  // 先说了一句，紧接着才转过来
  if (!own.some(Boolean)) {
    const before = await justBefore(person.id, eventKey(event.id), JUST_SAID_MS);
    if (before?.text) own.push(before.text);
  }
  return withBrain(ctx, async (modelRef, config) => {
    const loaded = pictures ? await loadImages(ctx.bot, { ...event, content: [event, ...ctx.following].flatMap((e) => e.content) }, { onlyOwn: true, max: MAX_IMAGES }) : null;
    try {
      if (pictures && !loaded?.images.length && !source.length) return words(zh, '图片没有取到，请再发一次。', 'I could not get the picture. Please send it again.');
      const notice: Notice = { source: source.join('\n\n'), images: loaded?.images ?? [], own: own.filter(Boolean).join('\n').slice(0, 500), sentAt, zone: person.timezone, now: Date.now(), zh };
      const read = await askAbout(notice, modelRef, config);
      if (read === 'busy') return words(zh, 'AI 这会儿有点忙，过一分钟再发一次。', 'The AI is busy. Please send it again in a minute.');
      if (read === 'blind') return words(zh, '现在选的 AI 看不了图片。请把文字复制给我，或者到网页上换一个能看图的 AI。', 'The chosen AI cannot see pictures. Paste the text, or pick another AI on the website.');
      if (!read) return words(zh, '这条我没整理出来。请再发一遍，或者直接说要提醒你什么、哪天几点。', 'I could not work that out. Send it again, or just tell me what to remind you about and when.');
      const { list, reply } = read;
      const notes = [
        ...(cut ? [zh ? '内容太长，只看了前面一部分。' : 'It was long, so I only read the first part.'] : []),
        ...(loaded?.missed ? [zh ? '有图片没取到，可能没列全。' : 'Some pictures did not load, so this may be incomplete.'] : []),
      ];
      if (!list.entries.length) {
        const nothing = list.past.length
          ? zh ? `里面要做的已经过了：${list.past.join('、')}。` : `Everything in it is already past: ${list.past.join(', ')}.`
          : zh ? '没看到要你做的事。' : 'I did not see anything you need to do.';
        const more = list.more.length ? (zh ? `里面写到 ${list.more.join('、')}，请自己看一眼。` : `It mentions ${list.more.join(', ')}. Please take a look.`) : '';
        return { actions: [], say: [reply ?? nothing, more, ...notes].filter(Boolean).join('\n') };
      }
      const original = notice.source ? notice.source.slice(0, MAX_TEXT) : zh ? '（来自图片）' : '(from a picture)';
      return { actions: [{ do: 'n.list', list, source: original, done: [], masked: ctx.masked, say: [reply, ...notes].filter(Boolean).join('\n') }] };
    } finally {
      loaded?.release();
    }
  });
}

/** 同一条读两遍再合起来：AI 偶尔漏一件，两遍漏同一件的少得多。有一遍没读成，就用另一遍 */
async function askAbout(notice: Notice, modelRef: string, config: BotConfig): Promise<Reading | 'busy' | 'blind' | null> {
  const once = async (again: boolean): Promise<string> => {
    const { system, user } = promptFor(notice, again);
    if (!(await allowAiRequest(config.ownerId!))) return 'busy';
    const { content } = await chatWithImages(
      [{ role: 'system', content: system }, { role: 'user', content: user, ...(notice.images.length ? { images: notice.images } : {}) }],
      { seen: '', unseen: notice.images.length ? '图片你看不到。没有 <转来的内容> 时只输出 {"blind": true}。' : '' },
      (messages) => chatAs(config, modelRef, { messages, maxTokens: MAX_TOKENS }),
    );
    return content;
  };
  const tries = await Promise.allSettled([once(false), once(true)]);
  const contents = tries.flatMap((t) => (t.status === 'fulfilled' ? [t.value] : []));
  if (!contents.length) throw (tries[0] as PromiseRejectedResult).reason;
  if (contents.some((c) => /"blind"\s*:\s*true/.test(c))) return 'blind';
  const answers = contents.filter((c) => c !== 'busy');
  return answers.length ? readOutput(answers, notice) : 'busy';
}
