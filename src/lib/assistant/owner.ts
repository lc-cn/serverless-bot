import { NextResponse } from 'next/server';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { listReplyModels } from '@/lib/bots/reply-options';
import { isManagedModelRef } from '@/lib/billing/managed-llm-settings';
import { findBrain } from '@/lib/customers/assistant';
import { db } from '@/lib/data-layer';
import { isMissingTable } from '@/lib/groups/missing-tables';
import { usableBot } from '@/lib/notices/deliver';
import { refuse } from '@/lib/notices/input';
import { getConfiguredModelRuntimeSource } from '@/lib/persistence/data';
import { errorForLog } from '@/lib/shared/log-privacy';
import { LLM_VENDOR_OPTIONS } from '@/llm/vendor-catalog';
import type { BotConfig } from '@/types';
import { usesChinese, savedLang } from './lang';
import { toMessage } from './message';
import type { Person } from './people';

/** 网页上的助手。里面是主人的私事：同事和管理员都看不到 */

type Mine = { bot: BotConfig; userId: string };

/** 每个接口都从这里进：查是不是主人，不让浏览器存，没升级数据库时说清楚 */
export async function asOwner(params: Promise<{ bot_id: string }>, level: 'read' | 'write', run: (mine: Mine) => Promise<object | NextResponse>): Promise<NextResponse> {
  const { error, session, bot } = await apiRequireBotAccess((await params).bot_id, level);
  if (error) return error;
  const userId = session!.user.id;
  if (bot!.ownerId !== userId) return refuse('botInaccessible', 403);
  let res: NextResponse;
  try {
    const done = await run({ bot: bot!, userId });
    res = done instanceof NextResponse ? done : NextResponse.json(done);
  } catch (e) {
    if (isMissingTable(e)) return refuse('notices.needUpgrade', 503);
    console.error('[assistant] request failed', errorForLog(e));
    res = NextResponse.json({ error: 'Failed' }, { status: 500 });
  }
  res.headers.set('Cache-Control', 'private, no-store');
  return res;
}

/** 说的话会发给哪家。同意之前要看得到 */
export async function whichAi(bot: BotConfig): Promise<{ model: string; vendor: string | null; managed: boolean } | null> {
  const brain = await findBrain(bot);
  if (!brain) return null;
  const managed = isManagedModelRef(brain.modelRef);
  const [models, source] = await Promise.all([listReplyModels(bot.ownerId!), managed ? null : getConfiguredModelRuntimeSource(brain.modelRef, bot.ownerId!)]);
  return { model: models.find((m) => m.id === brain.modelRef)?.name ?? '', vendor: LLM_VENDOR_OPTIONS.find((v) => v.id === source?.vendorKind)?.label ?? null, managed };
}

/** 最近一条提醒没发出去的话，是什么时候。后来又发成了就不算 */
export async function lastTrouble(person: Person): Promise<{ at: number; /** 说不准有没有送到 */ unsure: boolean } | null> {
  const row = await db.queryOne<{ state: string; created_at: number }>(
    "SELECT t.state, o.created_at FROM outgoing o JOIN outgoing_targets t ON t.outgoing_id = o.id WHERE o.source_kind = 'assistant' AND o.source_id = ? AND (t.state IN ('sent', 'failed', 'blocked', 'late', 'partial', 'unknown') OR (t.state = 'skipped' AND t.error LIKE 'unsure %' AND o.reason <> 'edited')) ORDER BY o.created_at DESC, o.id DESC LIMIT 1",
    [person.id],
  );
  return row && row.state !== 'sent' ? { at: Number(row.created_at), unsure: row.state === 'unknown' || row.state === 'skipped' } : null;
}

/** 换了账号，告诉原来那个一声。发不出去也不耽误 */
export async function tellMoved(bot: BotConfig, peerId: string): Promise<void> {
  const ready = await usableBot(bot, bot.ownerId!);
  if (typeof ready === 'string') return;
  await ready.sendMessage({ type: 'private', userId: peerId }, toMessage({ text: '这个助手刚在网页上换成了另一个账号，以后不再叫你。不是你换的话，请检查你的网站账号。\nThis assistant was just moved to another account on the website. If this was not you, please check your website account.' }));
}

/** 连好了，在聊天里也说一声。他多半正看着网页，所以告诉他下一步。发不出去也不耽误 */
export async function sayHello(bot: BotConfig, person: Person): Promise<void> {
  try {
    const ready = await usableBot(bot, bot.ownerId!);
    if (typeof ready === 'string') return;
    const text = usesChinese(savedLang(person), bot.name)
      ? '连好了，以后要提醒什么直接跟我说。先试一次：发“1 分钟后提醒我喝水”，再锁上屏幕，看手机响不响。'
      : 'You are connected. Just tell me what to remind you about. Try it now: send “remind me to drink water in 1 minute”, lock your phone and see if it rings.';
    await ready.sendMessage({ type: 'private', userId: person.peerId }, toMessage({ text }));
  } catch (e) {
    console.warn('[assistant] hello not sent', errorForLog(e));
  }
}
