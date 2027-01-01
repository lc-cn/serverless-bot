import { errorForLog } from '@/lib/shared/log-privacy';
import { after, NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'crypto';
import { assertCronTickAuthorized } from '@/lib/runtime/cron-tick-env';
import { isScheduledTaskDue } from '@/lib/runtime/cron-due';
import { runBilling } from '@/lib/billing/run';
import { resumeBroadcasts } from '@/lib/broadcast/send';
import { sendDigestsIfDue } from '@/lib/bots/digest';
import { runDueCanvases } from '@/lib/canvas/run';
import { purgeOldChatsIfDue } from '@/lib/chat/retention';
import { sendSummariesIfDue } from '@/lib/groups/summary';
import { runDueFollowUps } from '@/lib/follow-ups/run';
import { storage } from '@/lib/persistence';
import { runScheduledTaskExecution } from '@/lib/runtime/scheduled-task-runner';
import { generateId } from '@/lib/shared/utils';

export const maxDuration = 300;

export async function POST(request: NextRequest) {
  if (!assertCronTickAuthorized(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // 群发可能要几分钟，不耽误到点的消息
  after(resumeBroadcasts);
  after(purgeOldChatsIfDue);
  after(runDueFollowUps);
  after(() => sendDigestsIfDue());
  after(() => sendSummariesIfDue().catch((e) => console.error('[groups] summaries failed', e)));
  const billing = runBilling();
  const tasks = await storage.listEnabledScheduledTasks();
  const ran: string[] = [];
  const skippedNotDue: string[] = [];
  const errors: { id: string; error: string }[] = [];

  for (const task of tasks) {
    if (
      !isScheduledTaskDue(task.cronExpr, task.timezone, task.lastRunAt, task.createdAt)
    ) {
      skippedNotDue.push(task.id);
      continue;
    }

    if (!(await storage.claimScheduledTaskRun(task.id, task.lastRunAt, Date.now()))) continue;

    const traceId = randomUUID();
    const runId = generateId();
    const startedAt = Date.now();
    let runLogId: string | null = null;
    try {
      await storage.insertScheduledTaskRun({
        id: runId,
        taskId: task.id,
        ownerId: task.ownerId,
        traceId,
        startedAt,
      });
      runLogId = runId;
    } catch (e) {
      console.warn(
        JSON.stringify({
          event: 'cron_tick_task_run_log_insert_failed',
          taskId: task.id,
          error: e instanceof Error ? e.message : String(e),
        }),
      );
    }

    const outcome = await runScheduledTaskExecution(task, traceId);
    if (runLogId) {
      try {
        await storage.finishScheduledTaskRun(runLogId, {
          finishedAt: Date.now(),
          outcome: outcome.ok ? 'ok' : 'error',
          errorMessage: outcome.ok ? undefined : (outcome.error ?? 'unknown'),
        });
      } catch (e) {
        console.warn(
          JSON.stringify({
            event: 'cron_tick_task_run_log_finish_failed',
            taskId: task.id,
            runId: runLogId,
            error: e instanceof Error ? e.message : String(e),
          }),
        );
      }
    }

    if (outcome.ok) {
      ran.push(task.id);
      console.info(
        JSON.stringify({
          event: 'cron_tick_task',
          outcome: 'ok',
          traceId,
          taskId: task.id,
          jobId: task.jobId,
          botId: task.botId,
        }),
      );
    } else {
      errors.push({ id: task.id, error: outcome.error ?? 'unknown' });
      console.warn(
        JSON.stringify({
          event: 'cron_tick_task',
          outcome: 'error',
          traceId,
          taskId: task.id,
          error: errorForLog(outcome.error),
        }),
      );
    }
  }

  const canvases = await runDueCanvases();
  for (const { id, error } of canvases.errors) console.warn(JSON.stringify({ event: 'cron_tick_canvas', outcome: 'error', canvasId: id, error: errorForLog(error) }));

  await billing;

  return NextResponse.json({
    ok: true,
    checked: tasks.length,
    ran: ran.length,
    ranIds: ran,
    skippedNotDue: skippedNotDue.length,
    errors,
    canvases: { checked: canvases.checked, ran: canvases.ran.length, errors: canvases.errors.length },
  });
}
