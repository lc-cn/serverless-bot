import { errorForLog } from '@/lib/shared/log-privacy';
import { after, NextRequest, NextResponse } from 'next/server';
import { assertCronTickAuthorized } from '@/lib/runtime/cron-tick-env';
import { queueDueItems } from '@/lib/assistant/due';
import { runBilling } from '@/lib/billing/run';
import { resumeBroadcasts } from '@/lib/broadcast/send';
import { sendDigestsIfDue } from '@/lib/bots/digest';
import { remindWaitingIfDue } from '@/lib/bots/waiting-reminder';
import { runDueCanvases } from '@/lib/canvas/run';
import { purgeOldChatsIfDue } from '@/lib/chat/retention';
import { sendSummariesIfDue } from '@/lib/groups/summary';
import { runDueFollowUps } from '@/lib/follow-ups/run';
import { deliverOutgoing } from '@/lib/notices/deliver';
import { pollDueFeeds } from '@/lib/notices/feed/poll';
import { collectNotices } from '@/lib/notices/inbox';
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

/** 查到时间的网站；查出来的马上发。留出时间给已经开始的查完 */
async function pollFeeds(): Promise<void> {
  try {
    // 两样加起来要在 maxDuration 以内
    if (await pollDueFeeds(Date.now() + 120_000)) await deliverOutgoing(140_000);
  } catch (e) {
    console.error('[notices] feeds failed', String(e).slice(0, 300));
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
  after(() => remindWaitingIfDue().catch((e) => console.error('[waiting] check failed', e)));
  after(() => sendSummariesIfDue().catch((e) => console.error('[groups] summaries failed', e)));
  after(runCanvases);
  const billing = runBilling();
  const { checked, queued, late, skipped, errors, pipelines, notices } = await startDueTasks();
  // 到点的消息不等自动消息合并
  after(() => deliverOutgoing());
  after(async () => {
    if (await queueDueItems()) await deliverOutgoing();
  });
  after(async () => {
    await collectNotices();
    await deliverOutgoing(180_000);
  });
  after(pollFeeds);
  if (pipelines.length) after(() => runPipelines(pipelines));
  for (const tell of notices) after(tell);
  await billing;

  return NextResponse.json({ ok: true, checked, queued: queued.length, late: late.length, skipped: skipped.length, pipelines: pipelines.length, errors });
}
