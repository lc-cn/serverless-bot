import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequireWrite, userCanAccessBot } from '@/lib/auth/permissions';
import { isOptedOut } from '@/lib/broadcast/store';
import { isBotOn, whyOff } from '@/lib/bots/is-bot-on';
import { ReplyExtrasSchema } from '@/lib/bots/reply-extras';
import { readMessageJob, renderScheduled } from '@/lib/bots/scheduled-message';
import { apiMessage } from '@/lib/i18n/api-message';
import { sendTo } from '@/lib/notices/deliver';
import { sealTargets, TargetInputSchema } from '@/lib/notices/targets';
import { storage } from '@/lib/persistence';
import { buildCronSyntheticNotice } from '@/lib/runtime/scheduled-task-runner';
import { allowBotAction, allowTestSend } from '@/lib/security/rate-limit';
import { adapterRegistry } from '@/core';
import type { ScheduledTask } from '@/types';
import '@/adapters';

const Body = z.object({
  botId: z.string().min(1).max(200),
  /** 改已有的一条时带上，用它找到存过的群地址 */
  taskId: z.string().max(200).optional(),
  to: TargetInputSchema,
  text: z.string().trim().min(1).max(4000),
  extras: ReplyExtrasSchema.optional(),
});

/** 照还没保存的内容发一条试试：只发给选中的一个，开头写“试发”，不算进发送记录 */
export async function POST(req: NextRequest) {
  const { error, session } = await apiRequireWrite('flows', 'create');
  if (error) return error;
  const userId = session!.user.id;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: await apiMessage('schedule.incomplete') }, { status: 400 });
  const { botId, taskId, to, text, extras } = parsed.data;

  const config = await storage.getBot(botId);
  if (!config) return NextResponse.json({ error: await apiMessage('schedule.botMissing') }, { status: 404 });
  if (!userCanAccessBot(session!, config)) return NextResponse.json({ error: await apiMessage('botInaccessible') }, { status: 403 });
  if (!isBotOn(config)) return NextResponse.json({ error: await apiMessage(whyOff(config)) }, { status: 409 });
  const task = taskId ? await storage.getScheduledTaskForUser(taskId, userId) : null;
  const saved = task ? readMessageJob(await storage.getJobForUser(task.jobId, userId)) : null;
  const target = sealTargets([to], saved?.targets)?.[0];
  if (!target) return NextResponse.json({ error: await apiMessage('notify.badAddress') }, { status: 400 });
  if (target.type === 'private' && (await isOptedOut(botId, target.id))) return NextResponse.json({ error: await apiMessage('notices.optedOut') }, { status: 409 });
  if (!(await allowTestSend(userId)) || !(await allowBotAction(config.ownerId || userId))) return NextResponse.json({ error: await apiMessage('tooManyRequests') }, { status: 429 });

  const bot = adapterRegistry.get(config.platform)?.getOrCreateBot(config);
  if (!bot) return NextResponse.json({ error: await apiMessage('schedule.botMissing') }, { status: 404 });
  const now = Date.now();
  const event = buildCronSyntheticNotice({ id: taskId ?? 'test', botId } as ScheduledTask, config.platform);
  const message = renderScheduled({ text: `${await apiMessage('schedule.testPrefix')}${text}`, extras }, { id: 'test', name: 'test', enabled: true, steps: [], createdAt: now, updatedAt: now }, bot, event, { scheduledTaskId: taskId ?? '', cronFiredAt: now });
  const sent = await sendTo(bot, target, { message, byOwner: true, quiet: true }).catch((e) => ({ success: false, error: e instanceof Error ? e.message : String(e) }));
  if (!sent.success) return NextResponse.json({ error: await apiMessage('notify.failed', { reason: (sent.error || 'send failed').slice(0, 200) }) }, { status: 400 });
  return NextResponse.json({ ok: true });
}
