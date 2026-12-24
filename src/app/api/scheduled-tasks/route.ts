import { NextRequest, NextResponse } from 'next/server';
import { storage } from '@/lib/persistence';
import { createWithinLimit } from '@/lib/security/resource-limits';
import { apiRequireAuth, apiRequireWrite, userCanAccessBot } from '@/lib/auth/permissions';
import { writeAuditLog } from '@/lib/audit';
import { apiMessage } from '@/lib/i18n/api-message';
import { validateCronExpression } from '@/lib/runtime/cron-due';
import { generateId } from '@/lib/shared/utils';
import { toPublicBot } from '@/lib/bots/bot-secrets';
import type { ScheduledTask } from '@/types';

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

    return NextResponse.json({ tasks, jobs, bots: bots.map(toPublicBot) });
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
    const name = String(body.name ?? '').trim();
    const cronExpr = String(body.cronExpr ?? body.cron_expr ?? '').trim();
    const timezone = String(body.timezone ?? 'UTC').trim() || 'UTC';
    const jobId = String(body.jobId ?? body.job_id ?? '').trim();
    const botId = String(body.botId ?? body.bot_id ?? '').trim();

    if (!name || !cronExpr || !jobId || !botId) {
      return NextResponse.json({ error: await apiMessage('schedule.incomplete') }, { status: 400 });
    }

    const cronOk = validateCronExpression(cronExpr, timezone);
    if (!cronOk.ok) {
      return NextResponse.json({ error: await apiMessage('schedule.invalidCron', { reason: cronOk.error }) }, { status: 400 });
    }

    const job = await storage.getJobForUser(jobId, userId);
    if (!job) return NextResponse.json({ error: await apiMessage('schedule.jobMissing') }, { status: 404 });

    const bot = await storage.getBot(botId);
    if (!bot?.enabled) return NextResponse.json({ error: await apiMessage('schedule.botMissing') }, { status: 404 });
    if (!userCanAccessBot(session!, bot)) {
      return NextResponse.json({ error: await apiMessage('botInaccessible') }, { status: 403 });
    }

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

    const limited = await createWithinLimit({
      user: session!.user,
      resource: 'scheduled_tasks',
      save: () => storage.insertScheduledTask(task),
      undo: () => storage.deleteScheduledTaskForUser(task.id, userId),
    });
    if (limited) return limited;

    await writeAuditLog({
      actorUserId: userId,
      action: 'scheduled_task.create',
      entityType: 'scheduled_task',
      entityId: task.id,
      payload: { name: task.name, cronExpr: task.cronExpr, jobId, botId },
      request: req,
    });

    return NextResponse.json({ success: true, task });
  } catch (e) {
    console.error('scheduled-tasks POST', e);
    return NextResponse.json({ error: 'Failed to create scheduled task' }, { status: 500 });
  }
}
