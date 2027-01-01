import { randomUUID } from 'node:crypto';
import { readMessageJob, renderScheduled, type ScheduledMessage } from '@/lib/bots/scheduled-message';
import { isMissingTable } from '@/lib/groups/missing-tables';
import { usableBot } from '@/lib/notices/deliver';
import { enqueue, saveLate, type Body } from '@/lib/notices/outbox';
import { tellTrouble } from '@/lib/notices/tell';
import { storage } from '@/lib/persistence';
import { errorForLog } from '@/lib/shared/log-privacy';
import { generateId } from '@/lib/shared/utils';
import type { Job, ScheduledTask } from '@/types';
import { latestDueAt, LATE_MS } from './cron-due';
import { buildCronSyntheticNotice, runScheduledTaskExecution } from './scheduled-task-runner';

/** 一次最多同时运行几个用户自己写的流程 */
const MAX_RUNNING = 5;

/** claim：轮到它时才占住，等着的时候程序停了，下一分钟还会再来 */
export type Pipeline = { task: ScheduledTask; claim?: () => Promise<boolean> };

export type DueTasks = {
  checked: number;
  /** 排好了，由 deliver.ts 发 */
  queued: string[];
  late: string[];
  /** 机器人停着，这次不发也不补 */
  skipped: string[];
  errors: { id: string; error: string }[];
  /** 到点的流程，响应之后再占住、运行 */
  pipelines: Pipeline[];
  /** 响应之后再告诉主人，平台慢时不耽误到点的消息 */
  notices: (() => Promise<void>)[];
};

/** 每分钟检查一次到点的定时消息。这里只排队，发送和运行流程都在响应之后，一个慢的不会拖住别的 */
export async function startDueTasks(now = Date.now()): Promise<DueTasks> {
  const tasks = await storage.listEnabledScheduledTasks();
  const out: DueTasks = { checked: tasks.length, queued: [], late: [], skipped: [], errors: [], pipelines: [], notices: [] };
  for (const task of tasks) {
    const dueAt = latestDueAt(task.cronExpr, task.timezone, task.lastRunAt ?? task.createdAt, now);
    if (dueAt === null) continue;
    try {
      await startOne(task, dueAt, now, out);
    } catch (e) {
      // 没写进数据库的没有往前推，下一分钟再来
      const error = errorForLog(e) ?? 'unknown';
      out.errors.push({ id: task.id, error });
      console.error(JSON.stringify({ event: 'cron_tick_task', outcome: 'error', taskId: task.id, error }));
    }
  }
  return out;
}

const bodyOf = (task: ScheduledTask, job: Job, scheduled: ScheduledMessage, bot: Parameters<typeof renderScheduled>[2], firedAt: number): Body => ({
  message: renderScheduled(scheduled, job, bot, buildCronSyntheticNotice(task, bot.platform), { scheduledTaskId: task.id, cronFiredAt: firedAt }),
  targets: scheduled.targets,
  byOwner: true,
});

async function startOne(task: ScheduledTask, dueAt: number, now: number, out: DueTasks): Promise<void> {
  /** 记下这次已经处理过；两个检查进程同时来时只有一个成功 */
  const pass = () => storage.claimScheduledTaskRun(task.id, task.lastRunAt, now);
  const job = await storage.getJobForUser(task.jobId, task.ownerId);
  const bot = await usableBot(await storage.getBot(task.botId), task.ownerId);
  if (!job?.enabled || typeof bot === 'string') {
    // 主人自己停的：不发、不提醒，恢复后也不补
    if (await pass()) out.skipped.push(task.id);
    return;
  }

  const message = readMessageJob(job);
  const entry = { botId: task.botId, source: { kind: 'schedule' as const, id: task.id }, key: String(dueAt), expiresAt: dueAt + LATE_MS };
  const tellLate = () => tellTrouble({ botId: task.botId, ownerId: task.ownerId, source: entry.source, name: task.name, trouble: 'late' });
  const body = message && bodyOf(task, job, message, bot, now);
  try {
    if (now - dueAt > LATE_MS) {
      const row = await saveLate({ ...entry, body });
      if (!(await pass())) return;
      out.late.push(task.id);
      if (row) out.notices.push(tellLate);
      return;
    }
    if (body) {
      // 先排好再往前推：中间断了，下一分钟用同一个编号再来，不会多发
      await enqueue({ ...entry, body });
      if (await pass()) out.queued.push(task.id);
      return;
    }
  } catch (e) {
    // 刚升级、还没执行数据库迁移时没有这张表，照以前的办法直接发
    if (!isMissingTable(e)) throw e;
    if (now - dueAt > LATE_MS) {
      if (await pass()) out.notices.push(tellLate);
      return;
    }
  }
  out.pipelines.push({ task, claim: pass });
}

/** 运行用户自己写的流程，写发送记录，出错时告诉主人 */
export async function runPipelines(pipelines: readonly Pipeline[]): Promise<void> {
  const rest = [...pipelines];
  const work = async () => {
    for (let next = rest.shift(); next; next = rest.shift()) {
      const { task, claim } = next;
      try {
        if (!claim || (await claim())) await runPipeline(task);
      } catch (e) {
        console.error('[cron] pipeline failed', { taskId: task.id }, errorForLog(e));
      }
    }
  };
  await Promise.all(Array.from({ length: MAX_RUNNING }, work));
}

async function runPipeline(task: ScheduledTask): Promise<void> {
  const traceId = randomUUID();
  const runId = generateId();
  await storage.insertScheduledTaskRun({ id: runId, taskId: task.id, ownerId: task.ownerId, traceId, startedAt: Date.now() }).catch((e) => console.warn('[cron] save run failed', { taskId: task.id }, errorForLog(e)));
  const { ok, error } = await runScheduledTaskExecution(task, traceId);
  await storage.finishScheduledTaskRun(runId, { finishedAt: Date.now(), outcome: ok ? 'ok' : 'error', errorMessage: ok ? undefined : (error ?? 'unknown') }).catch((e) => console.warn('[cron] save run failed', { taskId: task.id }, errorForLog(e)));
  const line = JSON.stringify({ event: 'cron_tick_task', outcome: ok ? 'ok' : 'error', traceId, taskId: task.id, jobId: task.jobId, botId: task.botId, error: errorForLog(error) });
  if (ok) return console.info(line);
  console.warn(line);
  await tellTrouble({ botId: task.botId, ownerId: task.ownerId, source: { kind: 'schedule', id: task.id }, name: task.name, trouble: 'error' });
}
