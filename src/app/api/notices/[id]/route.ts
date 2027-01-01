import { after, NextRequest, NextResponse } from 'next/server';
import { writeAuditLog } from '@/lib/audit';
import { isBotOn } from '@/lib/bots/is-bot-on';
import { checkSoon } from '@/lib/notices/feed/poll';
import { checkConfig, checkTargets, failed, loadNotice, NoticeInputSchema, ownBot, reaches, refuse } from '@/lib/notices/input';
import { clearProblem, deleteNotice, publicNotice, setSigning, updateNotice, type Notice } from '@/lib/notices/store';
import { allowFeedLook } from '@/lib/security/rate-limit';

/** 保存以后马上看一次网站，有新的就发 */
export const maxDuration = 300;

type Route = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Route) {
  try {
    const found = await loadNotice((await params).id, 'read');
    return found.error ?? NextResponse.json({ notice: publicNotice(found.notice) });
  } catch (e) {
    return failed('notices GET', e);
  }
}

/** 只交改过的项。种类不能改 */
export async function PATCH(req: NextRequest, { params }: Route) {
  try {
    const found = await loadNotice((await params).id, 'update');
    if (found.error) return found.error;
    const { notice, userId } = found;
    // words 有默认值，没交时不能当成清空
    const raw = await req.json().catch(() => null);
    const body = NoticeInputSchema.partial().safeParse(raw).data;
    if (!body) return refuse('notices.incomplete', 400);

    const enabled = body.enabled ?? notice.enabled;
    const bot = await ownBot(body.botId ?? notice.botId, userId);
    // 机器人停用后，仍然可以把它关掉
    if (!bot || (enabled && !isBotOn(bot))) return refuse('schedule.botMissing', 404);
    if (enabled && notice.stopped) return refuse('notices.stopped', 403);

    const next: Notice = { ...notice, botId: bot.id, enabled, name: body.name ?? notice.name, words: raw.words === undefined ? notice.words : (body.words ?? []), updatedAt: Date.now() };
    if (body.targets) {
      const to = await checkTargets(bot.platform, body.targets, notice.targets);
      if ('error' in to) return to.error;
      next.targets = to.targets;
    } else if (!notice.targets.every((x) => reaches(bot.platform, x)) || (bot.id !== notice.botId && notice.targets.some((x) => x.type !== 'hook'))) {
      // 别的机器人的群和人用不了
      return refuse('notices.incomplete', 400);
    }
    if (body.config !== undefined) {
      const settings = await checkConfig(notice.kind, body.config);
      if ('error' in settings) return settings.error;
      next.config = settings.config;
    }
    if (body.signing !== undefined) {
      await setSigning(notice.id, body.signing);
      next.signed = Boolean(body.signing);
      // 以前说的密钥对不上，换过就不算了
      await clearProblem(notice.id);
    }
    await updateNotice(notice, next);
    await writeAuditLog({ actorUserId: userId, action: 'notice.update', entityType: 'notice', entityId: notice.id, payload: { enabled, botId: bot.id }, request: req });
    const restarted = enabled && (!notice.enabled || JSON.stringify(notice.config) !== JSON.stringify(next.config));
    if (notice.kind === 'feed' && restarted && (await allowFeedLook(userId))) after(() => checkSoon(notice.id));
    return NextResponse.json({ success: true, notice: publicNotice(next) });
  } catch (e) {
    return failed('notices PATCH', e);
  }
}

export async function DELETE(req: NextRequest, { params }: Route) {
  try {
    const found = await loadNotice((await params).id, 'delete');
    if (found.error) return found.error;
    await deleteNotice(found.notice.id);
    await writeAuditLog({ actorUserId: found.userId, action: 'notice.delete', entityType: 'notice', entityId: found.notice.id, request: req });
    return NextResponse.json({ success: true });
  } catch (e) {
    return failed('notices DELETE', e);
  }
}
