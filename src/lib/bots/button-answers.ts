import { startOf, takesAll, type Graph, type StartData } from '@/lib/canvas/graph';
import type { Match } from './match-words';
import type { AutoReply } from './auto-reply';

type Flow = { id: string; enabled: boolean; graph: Graph };

/**
 * 点了按钮以后，有没有专门的一条来回答。没有的话，对方只会收到平时那句固定的话，或者又收到带按钮的这一句。
 * from：按钮写在哪一条里；words：那一条自己的词
 */
export function answersButton(text: string, { replies, flows }: { replies: AutoReply[]; flows: Flow[] }, from: { id?: string; words?: string[] } = {}): boolean {
  const said = (words: string[], how: Match = 'contains') => {
    const it = text.trim().toLowerCase();
    if (how === 'regex') {
      try {
        return words.some((w) => new RegExp(w, 'i').test(it));
      } catch {
        return false;
      }
    }
    return words.some((w) => (how === 'exact' ? it === w.toLowerCase() : how === 'prefix' ? it.startsWith(w.toLowerCase()) : it.includes(w.toLowerCase())));
  };
  const starts = ({ event, words, match }: StartData) => event === 'message' && said(words, match);
  const on = replies.filter((r) => r.enabled && r.id !== from.id);
  if (flows.some((flow) => flow.enabled && flow.id !== from.id && (takesAll(flow.graph) || starts(startOf(flow.graph).data)))) return true;
  // 看不出复杂配置会怎么答，不提醒
  if (on.some((r) => r.kind === 'advanced' || said(r.words))) return true;
  if (said(from.words ?? [])) return false;
  return on.some((r) => r.kind === 'ai' && r.words.length === 0);
}
