import { startOf, type Graph } from '@/lib/canvas/graph';
import type { Card } from './cards';

type Flow = { id: string; name: string; enabled: boolean; graph: Graph };

/**
 * 主人自己搭的、和这张卡片做同一件事的流程，只算开着的。
 * 清理：要先停用，不然试运行时它会真的撤回。迎接新人：有流程的那件事由流程来做，卡片让开。
 */
export function ownFlows<F extends Flow>(flows: F[], card: Card): F[] {
  return flows.filter(({ enabled, graph }) => {
    if (!enabled) return false;
    const { event } = startOf(graph).data;
    if (card === 'welcome') return event === 'join' || event === 'request';
    return card === 'cleanup' && graph.nodes.some(({ data }) => data.kind === 'recall' || data.kind === 'moderate');
  });
}
