import { NextRequest, NextResponse } from 'next/server';
import { storage } from '@/lib/persistence';
import { createWithinLimit } from '@/lib/security/resource-limits';
import { apiRequireAuth, apiRequireWrite, userCanAccessBot } from '@/lib/auth/permissions';
import { writeAuditLog } from '@/lib/audit';
import { trackOneTrackServerEvent } from '@/lib/analytics/onetrack';
import { apiMessage } from '@/lib/i18n/api-message';
import { nextRunAt, validateCronExpression } from '@/lib/runtime/cron-due';
import { readOnce } from '@/lib/shared/schedule-time';
import { sealTargets } from '@/lib/notices/targets';
import { generateId } from '@/lib/shared/utils';
import { toPublicBot } from '@/lib/bots/bot-secrets';
import {
  buildMessageJob,
  publicMessage,
  readMessageJob,
  scheduledMessageName,
  ScheduledMessageSchema,
} from '@/lib/bots/scheduled-message';
import type { ScheduledTask } from '@/types';
import { isBotOn } from '@/lib/bots/is-bot-on';

export async function GET() {
  try {
    const { error, session } = await apiRequireAuth();
    if (error) return error;

    const userId = session!.user.id;
    const [tasks, jobs, bots] = await Promise.all([
      storage.listScheduledTasksForUser(userId),
      storage.listJobsForUser(userId),
      storage.getBots(userId),
    ]);

    const byId = new Map(jobs.map((j) => [j.id, j]));
    const items = tasks.map((task) => ({ ...task, message: publicMessage(readMessageJob(byId.get(task.jobId))) }));
    return NextResponse.json({ tasks: items, jobs, bots: bots.map(toPublicBot) });
  } catch (e) {
    console.error('scheduled-tasks GET', e);
    return NextResponse.json({ error: 'Failed to list scheduled tasks' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const { error, session } = await apiRequireWrite('flows', 'create');
    if (error) return error;

    const userId = session!.user.id;
    const body = await req.json();
    // 定时消息直接给出发给谁和内容，流水线自动建立；也可以指定已有的流水线
    const input = body.message ? ScheduledMessageSchema.safeParse(body.message).data : undefined;
    const targets = input && sealTargets(input.targets);
    if (input && !targets) return NextResponse.json({ error: await apiMessage('notify.badAddress') }, { status: 400 });
    const message = input && targets ? { text: input.text, targets } : undefined;
    const name = String(body.name ?? '').trim() || (message ? scheduledMessageName(message.text) : '');
    const cronExpr = String(body.cronExpr ?? body.cron_expr ?? '').trim();
    const timezone = String(body.timezone ?? 'UTC').trim() || 'UTC';
    const existingJobId = String(body.jobId ?? body.job_id ?? '').trim();
    const botId = String(body.botId ?? body.bot_id ?? '').trim();

    if (!name || !cronExpr || !(message || existingJobId) || !botId) {
      return NextResponse.json({ error: await apiMessage('schedule.incomplete') }, { status: 400 });
    }

    const cronOk = validateCronExpression(cronExpr, timezone);
    if (!cronOk.ok) {
      return NextResponse.json({ error: await apiMessage('schedule.invalidCron', { reason: cronOk.error }) }, { status: 400 });
    }

    if (readOnce(cronExpr) && nextRunAt(cronExpr, timezone, Date.now()) === null) {
      return NextResponse.json({ error: await apiMessage('schedule.past') }, { status: 400 });
    }

    if (!message && !(await storage.getJobForUser(existingJobId, userId))) {
      return NextResponse.json({ error: await apiMessage('schedule.jobMissing') }, { status: 404 });
    }

    const bot = await storage.getBot(botId);
    if (!isBotOn(bot)) return NextResponse.json({ error: await apiMessage('schedule.botMissing') }, { status: 404 });
    if (!userCanAccessBot(session!, bot)) {
      return NextResponse.json({ error: await apiMessage('botInaccessible') }, { status: 403 });
    }

    const job = message ? buildMessageJob(userId, message) : null;
    const jobId = job?.id ?? existingJobId;
    const now = Date.now();
    const task: ScheduledTask = {
      id: `sched_${generateId()}`,
      name,
      description: body.description != null ? String(body.description) : undefined,
      enabled: body.enabled !== false,
      ownerId: userId,
      jobId,
      botId,
      cronExpr,
      timezone,
      lastRunAt: null,
      createdAt: now,
      updatedAt: now,
    };

    if (job) {
      const limited = await createWithinLimit({
        user: session!.user,
        resource: 'jobs',
        save: () => storage.saveJob(job),
        undo: () => storage.deleteJob(job.id, userId),
      });
      if (limited) return limited;
    }
    let saved = false;
    try {
      const limited = await createWithinLimit({
        user: session!.user,
        resource: 'scheduled_tasks',
        save: () => storage.insertScheduledTask(task),
        undo: () => storage.deleteScheduledTaskForUser(task.id, userId),
      });
      if (limited) return limited;
      saved = true;
    } finally {
      if (!saved && job) await storage.deleteJob(job.id, userId);
    }

    await writeAuditLog({
      actorUserId: userId,
      action: 'scheduled_task.create',
      entityType: 'scheduled_task',
      entityId: task.id,
      payload: { name: task.name, cronExpr: task.cronExpr, jobId, botId },
      request: req,
    });
    trackOneTrackServerEvent({
      event: 'schedule_created',
      userId,
      properties: {
        mode: message ? 'direct_message' : 'job_pipeline',
        timezone,
        enabled: Boolean(task.enabled),
      },
    });

    return NextResponse.json({ success: true, task });
  } catch (e) {
    console.error('scheduled-tasks POST', e);
    return NextResponse.json({ error: 'Failed to create scheduled task' }, { status: 500 });
  }
}
