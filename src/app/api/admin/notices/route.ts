import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { writeAuditLog } from '@/lib/audit';
import { apiRequirePermission } from '@/lib/auth/permissions';
import { failed, refuse } from '@/lib/notices/input';
import { listForAdmin, listNotices, cancelPending, stopNotice } from '@/lib/notices/store';
import { MAX_STOPPED, readPlatformSettings, savePlatformSettings } from '@/lib/platform-settings';
import { isMissingTable } from '@/lib/groups/missing-tables';

const Body = z.union([z.object({ id: z.string().min(1).max(200), stopped: z.boolean() }), z.object({ userId: z.string().min(1).max(255), stopped: z.boolean() })]);

/** 最近建的自动消息，不含内容、收件人和地址 */
export async function GET(req: NextRequest) {
  const { error } = await apiRequirePermission('system:platform_settings');
  if (error) return error;
  try {
    const [notices, settings] = await Promise.all([
      listForAdmin((req.nextUrl.searchParams.get('q') ?? '').trim().slice(0, 100)).catch((e) => {
        if (isMissingTable(e)) return [];
        throw e;
      }),
      readPlatformSettings(),
    ]);
    return NextResponse.json({ notices, stoppedUsers: settings.noticesStoppedUsers });
  } catch (e) {
    return failed('admin notices GET', e);
  }
}

/** 停掉或恢复某一条，或某个用户的全部。排着的也不再发 */
export async function POST(req: NextRequest) {
  const { error, session } = await apiRequirePermission('system:platform_settings');
  if (error) return error;
  const body = Body.safeParse(await req.json().catch(() => null)).data;
  if (!body) return refuse('notices.incomplete', 400);
  try {
    if ('id' in body) {
      if (!(await stopNotice(body.id, body.stopped))) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    } else {
      const settings = await readPlatformSettings();
      const others = settings.noticesStoppedUsers.filter((x) => x !== body.userId);
      // 超过能存的数量时整份设置都会读不出来
      if (body.stopped && others.length >= MAX_STOPPED) return refuse('notices.tooManyStopped', 409);
      await savePlatformSettings({ ...settings, noticesStoppedUsers: body.stopped ? [...others, body.userId] : others });
      if (body.stopped) for (const { id } of await listNotices(body.userId)) await cancelPending(id, 'stopped');
    }
    await writeAuditLog({ actorUserId: session!.user.id, action: body.stopped ? 'notice.stop' : 'notice.allow', entityType: 'id' in body ? 'notice' : 'user', entityId: 'id' in body ? body.id : body.userId, request: req });
    return NextResponse.json({ success: true });
  } catch (e) {
    return failed('admin notices POST', e);
  }
}
