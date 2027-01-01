import { after, NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { writeAuditLog } from '@/lib/audit';
import { apiRequireWrite } from '@/lib/auth/permissions';
import { isBotOn } from '@/lib/bots/is-bot-on';
import { checkSoon } from '@/lib/notices/feed/poll';
import { checkConfig, checkTargets, failed, NoticeInputSchema, ownBot, refuse } from '@/lib/notices/input';
import { isNoticeReady, NOTICE_KINDS } from '@/lib/notices/settings';
import { deleteNotice, insertNotice, newNoticeId, publicNotice, setSigning, type Notice } from '@/lib/notices/store';
import { allowFeedLook } from '@/lib/security/rate-limit';
import { createWithinLimit } from '@/lib/security/resource-limits';

/** 保存以后马上看一次网站，有新的就发 */
export const maxDuration = 300;

const Body = NoticeInputSchema.extend({ kind: z.enum(NOTICE_KINDS) });

/** 新建一条自动消息。和定时消息共用数量上限 */
export async function POST(req: NextRequest) {
  try {
    const { error, session } = await apiRequireWrite('flows', 'create');
    if (error) return error;
    const userId = session!.user.id;
    const body = Body.safeParse(await req.json().catch(() => null)).data;
    if (!body || !isNoticeReady(body.kind)) return refuse('notices.incomplete', 400);
    const bot = await ownBot(body.botId, userId);
    if (!isBotOn(bot)) return refuse('schedule.botMissing', 404);
    const [to, settings] = await Promise.all([checkTargets(bot.platform, body.targets), checkConfig(body.kind, body.config)]);
    if ('error' in to) return to.error;
    if ('error' in settings) return settings.error;

    const now = Date.now();
    const { name, kind, words } = body;
    const notice: Notice = { id: newNoticeId(), botId: bot.id, ownerId: userId, name, kind, words, enabled: body.enabled !== false, stopped: false, config: settings.config, targets: to.targets, signed: Boolean(body.signing), createdAt: now, updatedAt: now };
    const limited = await createWithinLimit({ user: session!.user, resource: 'scheduled_tasks', save: async () => {
      await insertNotice(notice);
      if (body.signing) await setSigning(notice.id, body.signing);
    }, undo: () => deleteNotice(notice.id) });
    if (limited) return limited;
    await writeAuditLog({ actorUserId: userId, action: 'notice.create', entityType: 'notice', entityId: notice.id, payload: { kind, botId: bot.id }, request: req });
    if (kind === 'feed' && notice.enabled && (await allowFeedLook(userId))) after(() => checkSoon(notice.id));
    return NextResponse.json({ success: true, notice: publicNotice(notice) });
  } catch (e) {
    return failed('notices POST', e);
  }
}
