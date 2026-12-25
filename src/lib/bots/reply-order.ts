import type { Flow } from '@/types';

/** 主人排过先后的，按排的来；没排过的（多半是后来加的）：说到某些词的放前面，不挑内容的放后面 */
export function inOrder<T>(items: T[], order: string[], look: (item: T) => { id: string; early: boolean }): T[] {
  if (order.length === 0) return items;
  const at = new Map(order.map((id, i) => [id, i]));
  const rank = (item: T) => {
    const { id, early } = look(item);
    return at.get(id) ?? (early ? -1 : order.length);
  };
  return [...items].sort((a, b) => rank(a) - rank(b));
}

/** 从这个数开始的不挑内容：处理所有消息的画布、只管私聊或群的回复、平时的回答 */
const LATE = 790;
export const isEarly = (flow: Pick<Flow, 'priority'>) => flow.priority < LATE;

/** 运行时按主人排的先后重新编号。同一个流程可能还用在别的机器人上，所以不改存着的 */
export function withOrder(flows: Flow[], order: string[]): Flow[] {
  if (order.length === 0) return flows;
  const messages = flows.filter((f) => f.eventType === 'message').sort((a, b) => a.priority - b.priority);
  const ranked = new Map(inOrder(messages, order, (f) => ({ id: f.id, early: isEarly(f) })).map((f, i) => [f.id, i]));
  return flows.map((f) => ({ ...f, priority: ranked.get(f.id) ?? f.priority }));
}
