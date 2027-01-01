import { NextRequest, NextResponse } from 'next/server';
import { writeAuditLog } from '@/lib/audit';
import { cleanUrl } from '@/lib/notices/clean';
import { failed, loadNotice } from '@/lib/notices/input';
import { forgetEvents, listEvents, noticeState } from '@/lib/notices/store';

type Route = { params: Promise<{ id: string }> };

/** 最近收到的，最多 50 件、7 天。网址不合格的不给，免得点进去 */
export async function GET(req: NextRequest, { params }: Route) {
  try {
    const found = await loadNotice((await params).id, 'read');
    if (found.error) return found.error;
    // 原文只在认字段时要，平时不带
    const withRaw = req.nextUrl.searchParams.get('raw') === '1';
    const events = (await listEvents(found.notice.id)).map(({ id, at, items, more = 0, raw }) => ({ id, at, more, ...(withRaw ? { raw } : {}), items: items.map(({ url, ...item }) => ({ ...item, url: cleanUrl(url) })) }));
    // 接收地址的页面上要说接通了没有、出了什么问题
    const state = withRaw ? await noticeState(found.notice.id) : null;
    return NextResponse.json({ events, ...(state ? { problem: state.problem, receivedAt: state.lastOkAt } : {}) }, { headers: { 'Cache-Control': 'no-store' } });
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
