import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import '@/adapters';
import { adapterRegistry } from '@/core';
import { apiRequireWrite } from '@/lib/auth/permissions';
import { isOptedOut } from '@/lib/broadcast/store';
import { isBotOn, whyOff } from '@/lib/bots/is-bot-on';
import { apiMessage } from '@/lib/i18n/api-message';
import { readsChinese } from '@/lib/notices/compose';
import { sendTo } from '@/lib/notices/deliver';
import { bodyOf } from '@/lib/notices/fill';
import type { HookConfig } from '@/lib/notices/hook/config';
import { lastItems } from '@/lib/notices/hook/last';
import { isStopped } from '@/lib/notices/stops';
import { checkConfig, checkTargets, failed, ownBot, refuse } from '@/lib/notices/input';
import { isNoticeReady, NOTICE_KINDS, NoticeBasicsSchema, sampleOf } from '@/lib/notices/settings';
import { getNoticeForUser, listEvents } from '@/lib/notices/store';
import { TargetInputSchema } from '@/lib/notices/targets';
import { allowBotAction, allowTestSend } from '@/lib/security/rate-limit';

const Body = NoticeBasicsSchema.pick({ name: true }).extend({
  botId: z.string().min(1).max(200),
  kind: z.enum(NOTICE_KINDS),
  config: z.unknown(),
  /** 改已有的一条时带上，用它找到存过的群地址和收到过的内容 */
  noticeId: z.string().max(200).optional(),
  to: TargetInputSchema,
});

/** 照还没保存的设置发一条试试：只发给选中的一个，开头写“试发”，不算进结果，也不影响以后发什么 */
export async function POST(req: NextRequest) {
  try {
    const { error, session } = await apiRequireWrite('flows', 'create');
    if (error) return error;
    const userId = session!.user.id;
    const body = Body.safeParse(await req.json().catch(() => null)).data;
    if (!body || !isNoticeReady(body.kind)) return refuse('notices.incomplete', 400);
    const config = await ownBot(body.botId, userId);
    if (!config) return refuse('schedule.botMissing', 404);
    if (!isBotOn(config)) return refuse(whyOff(config), 409);
    const notice = body.noticeId ? await getNoticeForUser(body.noticeId, userId) : null;
    const [to, settings] = await Promise.all([checkTargets(config.platform, [body.to], notice?.targets), checkConfig(body.kind, body.config)]);
    if ('error' in to) return to.error;
    if ('error' in settings) return settings.error;
    if (await isStopped(userId, notice)) return refuse('notices.stopped', 403);
    if (to.targets[0].type === 'private' && (await isOptedOut(config.id, to.targets[0].id))) return refuse('notices.optedOut', 409);
    if (!(await allowTestSend(userId)) || !(await allowBotAction(userId))) return refuse('tooManyRequests', 429);
    const bot = adapterRegistry.get(config.platform)?.getOrCreateBot(config);
    if (!bot) return refuse('schedule.botMissing', 404);

    // 收到过真的，就用最近一件
    const zh = readsChinese(body.name);
    const events = notice ? await listEvents(notice.id, body.kind === 'hook' ? 10 : 1) : [];
    const last = body.kind === 'hook' ? lastItems(settings.config as HookConfig, events, zh) : events[0];
    const items = last?.items.length ? last.items : sampleOf(body.kind, settings.config, zh);
    const { message, full, note } = bodyOf(body.name, items, last?.more);
    const prefix = { type: 'text' as const, data: { text: await apiMessage('schedule.testPrefix') } };
    const sent = await sendTo(bot, to.targets[0], { message: [prefix, ...message], full: full && [prefix, ...full], note, quiet: true }).catch((e) => ({ success: false, error: e instanceof Error ? e.message : String(e) }));
    if (!sent.success) return refuse('notify.failed', 400, { reason: (sent.error || 'send failed').slice(0, 200) });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return failed('notices test', e);
  }
}
