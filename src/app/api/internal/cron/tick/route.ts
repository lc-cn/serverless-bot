import { errorForLog } from '@/lib/shared/log-privacy';
import { after, NextRequest, NextResponse } from 'next/server';
import { assertCronTickAuthorized } from '@/lib/runtime/cron-tick-env';
import { runBilling } from '@/lib/billing/run';
import { resumeBroadcasts } from '@/lib/broadcast/send';
import { sendDigestsIfDue } from '@/lib/bots/digest';
import { runDueCanvases } from '@/lib/canvas/run';
import { purgeOldChatsIfDue } from '@/lib/chat/retention';
import { sendSummariesIfDue } from '@/lib/groups/summary';
import { runDueFollowUps } from '@/lib/follow-ups/run';
import { deliverOutgoing } from '@/lib/notices/deliver';
import { runPipelines, startDueTasks } from '@/lib/runtime/due-tasks';

export const maxDuration = 300;

/** 到点的画布，响应之后再运行 */
async function runCanvases(): Promise<void> {
  try {
    const { errors } = await runDueCanvases();
    for (const { id, error } of errors) console.warn(JSON.stringify({ event: 'cron_tick_canvas', outcome: 'error', canvasId: id, error: errorForLog(error) }));
  } catch (e) {
    console.error('[cron] canvases failed', errorForLog(e));
  }
}

export async function POST(request: NextRequest) {
  if (!assertCronTickAuthorized(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // 都在响应之后各做各的，哪个慢了都不耽误到点的消息
  after(resumeBroadcasts);
  after(purgeOldChatsIfDue);
  after(runDueFollowUps);
  after(() => sendDigestsIfDue());
  after(() => sendSummariesIfDue().catch((e) => console.error('[groups] summaries failed', e)));
  after(runCanvases);
  const billing = runBilling();
  const { checked, queued, late, skipped, errors, pipelines, notices } = await startDueTasks();
  after(deliverOutgoing);
  if (pipelines.length) after(() => runPipelines(pipelines));
  for (const tell of notices) after(tell);
  await billing;

  return NextResponse.json({ ok: true, checked, queued: queued.length, late: late.length, skipped: skipped.length, pipelines: pipelines.length, errors });
}
