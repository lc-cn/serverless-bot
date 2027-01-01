import { after, NextRequest, NextResponse } from 'next/server';
import { writeAuditLog } from '@/lib/audit';
import { deliverOutgoing } from '@/lib/notices/deliver';
import { whyInactive } from '@/lib/notices/inbox';
import { failed, loadNotice, refuse } from '@/lib/notices/input';
import { resendUnsent } from '@/lib/notices/outbox';
import { LATE_MS } from '@/lib/runtime/cron-due';
import { allowBotAction } from '@/lib/security/rate-limit';

/** 现在补发一天里没发成的。连点几下也只发一次 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const found = await loadNotice((await params).id, 'update');
    if (found.error) return found.error;
    const { notice, userId } = found;
    const why = await whyInactive(notice);
    if (why === 'stopped') return refuse('notices.stopped', 403);
    if (why && why !== 'off') return refuse('schedule.botMissing', 409);
    if (!(await allowBotAction(userId))) return refuse('tooManyRequests', 429);
    if (!(await resendUnsent({ kind: 'notice', id: notice.id }, notice.botId, LATE_MS))) return refuse('schedule.nothingToResend', 409);
    after(deliverOutgoing);
    await writeAuditLog({ actorUserId: userId, action: 'notice.resend', entityType: 'notice', entityId: notice.id, request: req });
    return NextResponse.json({ success: true });
  } catch (e) {
    return failed('notices retry', e);
  }
}
