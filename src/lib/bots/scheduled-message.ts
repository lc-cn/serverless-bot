import { z } from 'zod';
import { interpolate } from '@/core/flow/step-template';
import type { JobContext } from '@/core/flow/types';
import { publicTarget, targetsOf, TargetInputSchema, toStepConfig, MAX_TARGETS, type PublicTarget, type Target } from '@/lib/notices/targets';
import { storage } from '@/lib/persistence';
import { cleanExtras, DraftExtrasSchema, hasExtras, ReplyExtrasSchema, type ReplyExtras } from './reply-extras';
import { addExtras } from './reply-images';
import { generateId } from '@/lib/shared/utils';
import type { Bot } from '@/core/bot';
import type { Job, Message, NoticeEvent, ScheduledTask } from '@/types';

/** 为定时消息自动建立的流水线，用编号前缀区分，不和用户自己写的混在一起 */
const JOB_PREFIX = 'job_sched_';

const TextSchema = z.string().trim().min(1).max(4000);

/** 页面交上来的。以前只有一个收件人，写成 { type, id, name, text }，照样认 */
export const ScheduledMessageSchema = z.preprocess(
  (x) => {
    if (!x || typeof x !== 'object' || 'targets' in x) return x;
    const { text, ...target } = x as { text?: unknown };
    return { text, targets: [target] };
  },
  z.object({ targets: z.array(TargetInputSchema).min(1).max(MAX_TARGETS), text: TextSchema, extras: ReplyExtrasSchema.optional() }),
);

export type ScheduledMessage = { targets: Target[]; text: string; /** 带的图片和按钮，没有时不写 */ extras?: ReplyExtras };
/** 给页面看的，收件人里不带群地址 */
export type PublicMessage = { targets: PublicTarget[]; text: string; extras?: ReplyExtras };
/** message 为 null 表示执行的是用户自己写的流水线 */
export type ScheduledItem = ScheduledTask & { message: PublicMessage | null };

export const publicMessage = (message: ScheduledMessage | null): PublicMessage | null => message && { ...message, targets: message.targets.map(publicTarget) };

export const scheduledMessageName = (text: string) => Array.from(text.replace(/\s+/g, ' ')).slice(0, 30).join('');

export function buildMessageJob(ownerId: string, { text, targets, extras }: ScheduledMessage, existing?: Job): Job {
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
        config: { messageType: 'text', content: text, ...extras, ...toStepConfig(targets) },
      },
    ],
  };
}

/** 取出定时消息的内容；用户在流水线页面改复杂了就不再当成定时消息 */
export function readMessageJob(job: Job | null | undefined): ScheduledMessage | null {
  if (!job?.id.startsWith(JOB_PREFIX) || job.steps.length !== 1 || job.steps[0].type !== 'send_message') return null;
  const config = job.steps[0].config as { target?: unknown; targets?: unknown; content?: unknown; messageType?: unknown; image?: unknown; buttons?: unknown };
  const draft = DraftExtrasSchema.safeParse({ image: config.image || undefined, buttons: config.buttons ?? undefined }).data;
  const extras = draft && cleanExtras(draft);
  // 改成了模板的、图片或按钮认不出的，照原来的样子由流程引擎来发
  if ((config.messageType ?? 'text') !== 'text' || !extras) return null;
  const text = TextSchema.safeParse(config.content).data;
  const targets = targetsOf(config);
  return text && targets.length ? { text, targets, ...(hasExtras(extras) ? { extras } : {}) } : null;
}

/** 到点时把 ${…} 算出来，只算这一次；{名字} 留到发给每个人时再换 */
export function renderScheduled({ text, extras = {} }: Pick<ScheduledMessage, 'text' | 'extras'>, job: Job, bot: Bot, event: NoticeEvent, variables: Record<string, unknown>): Message {
  const context = { event, bot, job, variables, stepResults: [] } as unknown as JobContext;
  return addExtras([{ type: 'text', data: { text: interpolate(text, context) } }], extras);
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
