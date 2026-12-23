import { createHash } from 'node:crypto';
import { generateId } from '@/lib/shared/utils';

/**
 * 平台没有给出事件 ID 时，用事件内容生成稳定 ID：同一事件重发时结果相同，可用于去重。
 *
 * @param occurredAt 平台给出的事件时间。缺少时间就无法区分「重发」和「内容相同的新事件」，此时退回随机 ID，宁可不去重也不误丢。
 */
export function contentEventId(payload: unknown, occurredAt: unknown): string {
  if (occurredAt == null || occurredAt === '') return generateId();
  const digest = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  return `sha256:${digest.slice(0, 40)}`;
}
