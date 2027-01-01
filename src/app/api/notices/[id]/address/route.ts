import { NextRequest, NextResponse } from 'next/server';
import { writeAuditLog } from '@/lib/audit';
import { failed, loadNotice } from '@/lib/notices/input';
import { clearProblem, noticeSecret, rotateSecret } from '@/lib/notices/store';
import { getPublicAppUrl } from '@/lib/runtime/public-url';

type Route = { params: Promise<{ id: string }> };

/** 地址就是钥匙，不让浏览器和中间的代理留一份 */
/** since：这以前收到的是旧地址的 */
const reply = (id: string, secret: string | null, since = 0) =>
  secret ? NextResponse.json({ address: `${getPublicAppUrl()}/api/hook/${id}/${secret}`, since }, { headers: { 'Cache-Control': 'no-store' } }) : NextResponse.json({ error: 'Not found' }, { status: 404 });

/** 给别的软件填的接收地址，只给主人看 */
export async function GET(_req: NextRequest, { params }: Route) {
  try {
    const found = await loadNotice((await params).id, 'update');
    return found.error ?? reply(found.notice.id, await noticeSecret(found.notice.id), found.notice.addressAt);
  } catch (e) {
    return failed('notices address', e);
  }
}

/** 换一个地址，旧的马上失效 */
export async function POST(req: NextRequest, { params }: Route) {
  try {
    const found = await loadNotice((await params).id, 'update');
    if (found.error) return found.error;
    const secret = await rotateSecret(found.notice.id);
    // 以前说的是旧地址收到的
    await clearProblem(found.notice.id);
    await writeAuditLog({ actorUserId: found.userId, action: 'notice.rotate', entityType: 'notice', entityId: found.notice.id, request: req });
    return reply(found.notice.id, secret, Date.now());
  } catch (e) {
    return failed('notices rotate', e);
  }
}
