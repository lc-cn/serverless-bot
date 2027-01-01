import { NextRequest, NextResponse } from 'next/server';
import { writeAuditLog } from '@/lib/audit';
import { cleanUrl } from '@/lib/notices/clean';
import { failed, loadNotice } from '@/lib/notices/input';
import { forgetEvents, listEvents } from '@/lib/notices/store';

type Route = { params: Promise<{ id: string }> };

/** 最近收到的，最多 50 件、7 天。网址不合格的不给，免得点进去 */
export async function GET(_req: NextRequest, { params }: Route) {
  try {
    const found = await loadNotice((await params).id, 'read');
    if (found.error) return found.error;
    const events = (await listEvents(found.notice.id)).map(({ id, at, items, more = 0 }) => ({ id, at, more, items: items.map(({ url, ...item }) => ({ ...item, url: cleanUrl(url) })) }));
    return NextResponse.json({ events }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return failed('notices events', e);
  }
}

/** 马上删掉收到的内容，排着没发的也不发 */
export async function DELETE(req: NextRequest, { params }: Route) {
  try {
    const found = await loadNotice((await params).id, 'update');
    if (found.error) return found.error;
    await forgetEvents(found.notice.id);
    await writeAuditLog({ actorUserId: found.userId, action: 'notice.forget', entityType: 'notice', entityId: found.notice.id, request: req });
    return NextResponse.json({ success: true });
  } catch (e) {
    return failed('notices forget', e);
  }
}
