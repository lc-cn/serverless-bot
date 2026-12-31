import type { NextResponse } from 'next/server';
import { storage } from '@/lib/persistence';
import { createWithinLimit } from '@/lib/security/resource-limits';
import type { buildRecords } from './auto-reply';

type Undo = (() => Promise<unknown>)[];

/** 在数量上限内存好一条回复的触发器、步骤和流程，每存一项就登记撤销方法。超过上限时返回要给浏览器的响应 */
export async function saveRecords(
  user: { id: string; permissions?: string[] },
  { trigger, job, flow }: ReturnType<typeof buildRecords>,
  undo: Undo,
): Promise<NextResponse | null> {
  const steps = [
    { resource: 'triggers' as const, save: () => storage.saveTrigger(trigger), undo: () => storage.deleteTrigger(trigger.id, user.id) },
    ...(job ? [{ resource: 'jobs' as const, save: () => storage.saveJob(job), undo: () => storage.deleteJob(job.id, user.id) }] : []),
    { resource: 'flows' as const, save: () => storage.saveFlow(flow), undo: () => storage.deleteFlow(flow.id, user.id) },
  ];
  for (const step of steps) {
    const limited = await createWithinLimit({ user, ...step });
    if (limited) return limited;
    undo.push(step.undo);
  }
  return null;
}

/** 后建的先撤 */
export async function undoAll(undo: Undo): Promise<void> {
  for (const step of undo.reverse()) await step().catch((e) => console.error('[auto-reply] rollback failed', e));
}
