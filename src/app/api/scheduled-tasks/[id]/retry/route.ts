import { after, NextRequest, NextResponse } from 'next/server';
import { writeAuditLog } from '@/lib/audit';
import { apiRequireWrite } from '@/lib/auth/permissions';
import { runTimed } from '@/lib/canvas/run';
import { getTimedCanvas } from '@/lib/canvas/store';
import { apiMessage } from '@/lib/i18n/api-message';
import { deliverOutgoing, usableBot } from '@/lib/notices/deliver';
import { resend } from '@/lib/notices/outbox';
import { storage } from '@/lib/persistence';
import { LATE_MS } from '@/lib/runtime/cron-due';
import { runPipelines } from '@/lib/runtime/due-tasks';
import { allowBotAction } from '@/lib/security/rate-limit';
import { errorForLog } from '@/lib/shared/log-privacy';

/** 现在补发：晚了没发的整条补上，发失败的只补没收到的。连点几下也只发一次 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { error, session } = await apiRequireWrite('flows', 'update');
    if (error) return error;
    const userId = session!.user.id;
    const { id } = await params;
    const task = await storage.getScheduledTaskForUser(id, userId);
    const canvas = task ? null : await getTimedCanvas(id, userId);
    const botId = task?.botId ?? canvas?.botId;
    if (!botId) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    if (typeof (await usableBot(await storage.getBot(botId), userId)) === 'string') return NextResponse.json({ error: await apiMessage('schedule.botMissing') }, { status: 409 });
    if (!(await allowBotAction(userId))) return NextResponse.json({ error: await apiMessage('tooManyRequests') }, { status: 429 });

    const done = await resend({ kind: task ? 'schedule' : 'canvas', id }, LATE_MS);
    if (!done) return NextResponse.json({ error: await apiMessage('schedule.nothingToResend') }, { status: 409 });
    if (done === 'queued') after(deliverOutgoing);
    else if (task) after(() => runPipelines([{ task }]));
    else after(() => runTimed(canvas!).catch((e) => console.error('[canvas] resend failed', { id }, errorForLog(e))));

    await writeAuditLog({ actorUserId: userId, action: 'scheduled_task.resend', entityType: 'scheduled_task', entityId: id, request: req });
    return NextResponse.json({ success: true });
  } catch (e) {
    console.error('scheduled-tasks retry', e);
    return NextResponse.json({ error: 'Failed' }, { status: 500 });
  }
}
