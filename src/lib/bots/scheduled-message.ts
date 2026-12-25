import { z } from 'zod';
import { storage } from '@/lib/persistence';
import { generateId } from '@/lib/shared/utils';
import type { Job, ScheduledTask } from '@/types';

/** 为定时消息自动建立的流水线，用编号前缀区分，不和用户自己写的混在一起 */
const JOB_PREFIX = 'job_sched_';

export const ScheduledMessageSchema = z.object({
  type: z.enum(['private', 'group']),
  /** 平台上的用户或群编号 */
  id: z.string().trim().min(1).max(200),
  /** 只用来显示 */
  name: z.string().trim().max(200).default(''),
  text: z.string().trim().min(1).max(4000),
});
export type ScheduledMessage = z.infer<typeof ScheduledMessageSchema>;
/** message 为 null 表示执行的是用户自己写的流水线 */
export type ScheduledItem = ScheduledTask & { message: ScheduledMessage | null };

export const scheduledMessageName = (text: string) => Array.from(text.replace(/\s+/g, ' ')).slice(0, 30).join('');

export function buildMessageJob(ownerId: string, { text, ...target }: ScheduledMessage, existing?: Job): Job {
  const now = Date.now();
  const name = scheduledMessageName(text);
  return {
    id: existing?.id ?? `${JOB_PREFIX}${generateId()}`,
    name,
    enabled: true,
    ownerId,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    steps: [
      {
        id: `step_${generateId()}`,
        type: 'send_message',
        name,
        order: 0,
        config: { messageType: 'text', content: text, target },
      },
    ],
  };
}

/** 取出定时消息的内容；用户在流水线页面改复杂了就不再当成定时消息 */
export function readMessageJob(job: Job | null | undefined): ScheduledMessage | null {
  if (!job?.id.startsWith(JOB_PREFIX) || job.steps.length !== 1 || job.steps[0].type !== 'send_message') return null;
  const { target, content } = job.steps[0].config as { target?: object; content?: unknown };
  return ScheduledMessageSchema.safeParse({ ...target, text: content }).data ?? null;
}

/** 除了 taskId 这个定时任务，还有别的定时任务或流程在用这条流水线 */
export async function isJobUsedElsewhere(jobId: string, ownerId: string, taskId?: string): Promise<boolean> {
  const [flows, tasks] = await Promise.all([storage.listFlowsForUser(ownerId), storage.listScheduledTasksForUser(ownerId)]);
  return flows.some((f) => f.jobIds.includes(jobId)) || tasks.some((t) => t.jobId === jobId && t.id !== taskId);
}

/** 删掉定时消息自动建立的流水线；别处也在用时留下 */
export async function deleteMessageJob(jobId: string, ownerId: string): Promise<void> {
  if (!jobId.startsWith(JOB_PREFIX) || (await isJobUsedElsewhere(jobId, ownerId))) return;
  await storage.deleteJob(jobId, ownerId);
}
