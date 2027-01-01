import { NextRequest, NextResponse } from 'next/server';
import { storage } from '@/lib/persistence';
import { apiRequireAuth, apiRequireWrite, userCanAccessBot } from '@/lib/auth/permissions';
import { writeAuditLog } from '@/lib/audit';
import { apiMessage } from '@/lib/i18n/api-message';
import { nextRunAt, validateCronExpression } from '@/lib/runtime/cron-due';
import {
  buildMessageJob,
  deleteMessageJob,
  isJobUsedElsewhere,
  readMessageJob,
  scheduledMessageName,
  ScheduledMessageSchema,
} from '@/lib/bots/scheduled-message';
import { isMissingTable } from '@/lib/groups/missing-tables';
import { cancelOutgoing, deleteOutgoing } from '@/lib/notices/outbox';
import { sealTargets } from '@/lib/notices/targets';
import { readOnce } from '@/lib/shared/schedule-time';
import type { ScheduledTask } from '@/types';
import { isBotOn } from '@/lib/bots/is-bot-on';

/** 刚升级、还没执行数据库迁移时没有这张表，也就没有排着的 */
const noTable = (e: unknown) => {
  if (!isMissingTable(e)) throw e;
};
const dropPending = (id: string) => cancelOutgoing({ kind: 'schedule', id }, 'edited').catch(noTable);

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(_req: NextRequest, { params }: RouteParams) {
  try {
    const { error, session } = await apiRequireAuth();
    if (error) return error;
    const { id } = await params;
    const task = await storage.getScheduledTaskForUser(id, session!.user.id);
    if (!task) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    return NextResponse.json({ task });
  } catch (e) {
    console.error('scheduled-tasks [id] GET', e);
    return NextResponse.json({ error: 'Failed' }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest, { params }: RouteParams) {
  try {
    const { error, session } = await apiRequireWrite('flows', 'update');
    if (error) return error;
    const userId = session!.user.id;
    const { id } = await params;

    const existing = await storage.getScheduledTaskForUser(id, userId);
    if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    const body = await req.json();
    const cronExpr = body.cronExpr != null ? String(body.cronExpr).trim() : existing.cronExpr;
    const timezone = body.timezone != null ? String(body.timezone).trim() : existing.timezone;
    const cronOk = validateCronExpression(cronExpr, timezone || 'UTC');
    if (!cronOk.ok) {
      return NextResponse.json({ error: await apiMessage('schedule.invalidCron', { reason: cronOk.error }) }, { status: 400 });
    }

    const jobId = body.jobId != null ? String(body.jobId).trim() : existing.jobId;
    const botId = body.botId != null ? String(body.botId).trim() : existing.botId;

    const job = await storage.getJobForUser(jobId, userId);
    if (!job) return NextResponse.json({ error: await apiMessage('schedule.jobMissing') }, { status: 404 });

    const input = body.message ? ScheduledMessageSchema.safeParse(body.message).data : undefined;
    // 只有定时消息自己的流水线可以在这里改内容
    const saved = readMessageJob(job);
    if (body.message && (!input || !saved)) {
      return NextResponse.json({ error: await apiMessage('schedule.incomplete') }, { status: 400 });
    }
    const targets = input && sealTargets(input.targets, saved?.targets);
    if (input && !targets) return NextResponse.json({ error: await apiMessage('notify.badAddress') }, { status: 400 });
    const message = input && targets ? { text: input.text, targets } : undefined;

    const enabled = body.enabled !== undefined ? Boolean(body.enabled) : existing.enabled;
    const bot = await storage.getBot(botId);
    // 机器人停用后，仍然可以把它的定时关掉
    if (!bot || (enabled && !isBotOn(bot))) return NextResponse.json({ error: await apiMessage('schedule.botMissing') }, { status: 404 });
    if (!userCanAccessBot(session!, bot)) {
      return NextResponse.json({ error: await apiMessage('botInaccessible') }, { status: 403 });
    }

    // 别处也在用这条流水线时另建一条，不改别处发的内容
    const messageJob = message && buildMessageJob(userId, message, (await isJobUsedElsewhere(jobId, userId, id)) ? undefined : job);

    const updated: ScheduledTask = {
      ...existing,
      name: message ? scheduledMessageName(message.text) : body.name != null ? String(body.name).trim() : existing.name,
      description: body.description !== undefined ? (body.description != null ? String(body.description) : undefined) : existing.description,
      enabled,
      jobId: messageJob?.id ?? jobId,
      botId,
      cronExpr,
      timezone: timezone || 'UTC',
      updatedAt: Date.now(),
    };

    // 已经发过的一次性定时，改别的内容时不拦
    const retimed = !existing.enabled || cronExpr !== existing.cronExpr || updated.timezone !== existing.timezone;
    if (enabled && retimed && readOnce(cronExpr) && nextRunAt(cronExpr, updated.timezone, updated.updatedAt) === null) {
      return NextResponse.json({ error: await apiMessage('schedule.past') }, { status: 400 });
    }

    if (messageJob) await (messageJob.id === job.id ? storage.updateJob(messageJob) : storage.saveJob(messageJob));
    const moved = (enabled && retimed) || botId !== existing.botId;
    const ok = await storage.updateScheduledTaskForUser(updated, userId, moved);
    // 改之前排好还没发的、晚了等补发的，都不算数了
    if (ok && (message || moved || !enabled)) await dropPending(id);
    if (!ok) return NextResponse.json({ error: 'Update failed' }, { status: 500 });

    await writeAuditLog({
      actorUserId: userId,
      action: 'scheduled_task.update',
      entityType: 'scheduled_task',
      entityId: id,
      payload: { name: updated.name, cronExpr: updated.cronExpr, jobId, botId },
      request: req,
    });

    return NextResponse.json({ success: true, task: updated });
  } catch (e) {
    console.error('scheduled-tasks PATCH', e);
    return NextResponse.json({ error: 'Failed' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, { params }: RouteParams) {
  try {
    const { error, session } = await apiRequireWrite('flows', 'delete');
    if (error) return error;
    const userId = session!.user.id;
    const { id } = await params;

    const task = await storage.getScheduledTaskForUser(id, userId);
    await storage.deleteScheduledTaskForUser(id, userId);
    if (task) {
      await deleteMessageJob(task.jobId, userId);
      await deleteOutgoing({ kind: 'schedule', id }).catch(noTable);
    }

    await writeAuditLog({
      actorUserId: userId,
      action: 'scheduled_task.delete',
      entityType: 'scheduled_task',
      entityId: id,
      request: req,
    });

    return NextResponse.json({ success: true });
  } catch (e) {
    console.error('scheduled-tasks DELETE', e);
    return NextResponse.json({ error: 'Failed' }, { status: 500 });
  }
}
