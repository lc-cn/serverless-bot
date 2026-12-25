import { mergeOf, nextOf, startOf, type CanvasLink, type CanvasNode } from './graph';

export const NODE_WIDTH = 248;
export const NODE_HEIGHT = 84;
const GAP_X = 116;
const GAP_Y = 84;

/** 从左到右排整齐：主线在一条水平线上，两条分支上下分开 */
export function tidy(nodes: CanvasNode[], links: CanvasLink[]): CanvasNode[] {
  const kinds = new Map(nodes.map((n) => [n.id, n.data.kind]));
  const placed = new Map<string, { x: number; y: number }>();
  const next = (id: string, out: 'out' | 'yes' | 'no') => nextOf(links, id, out);

  /** 从 id 到 stop 之前这一段占多高 */
  const heightOf = (id: string | undefined, stop?: string): number => {
    if (!id || id === stop) return NODE_HEIGHT;
    if (kinds.get(id) !== 'check') return heightOf(next(id, 'out'), stop);
    const merge = mergeOf(nodes, links, id);
    const until = merge ?? stop;
    const both = heightOf(next(id, 'yes'), until) + heightOf(next(id, 'no'), until) + GAP_Y;
    return merge && merge !== stop ? Math.max(both, heightOf(merge, stop)) : both;
  };
  /** x 是左边，y 是这一段的中线；返回最右边 */
  const place = (id: string | undefined, x: number, y: number, stop?: string): number => {
    if (!id || id === stop || placed.has(id)) return x;
    placed.set(id, { x, y: y - NODE_HEIGHT / 2 });
    const right = x + NODE_WIDTH + GAP_X;
    if (kinds.get(id) !== 'check') return place(next(id, 'out'), right, y, stop);
    const merge = mergeOf(nodes, links, id);
    const until = merge ?? stop;
    const [yes, no] = [next(id, 'yes'), next(id, 'no')];
    const [a, b] = [heightOf(yes, until), heightOf(no, until)];
    const top = y - (a + b + GAP_Y) / 2;
    const end = Math.max(place(yes, right, top + a / 2, until), place(no, right, top + a + GAP_Y + b / 2, until));
    return merge && merge !== stop ? place(merge, end, y, stop) : end;
  };
  place(startOf({ nodes }).id, 0, 0);

  // 没连上的放在下面，几步之间还连着的保持原来的样子
  let bottom = Math.max(...[...placed.values()].map((p) => p.y)) + NODE_HEIGHT * 2 + GAP_Y;
  const loose = nodes.filter((n) => !placed.has(n.id));
  const inside = new Set(links.filter((l) => !placed.has(l.from)).map((l) => l.to));
  for (const { id } of loose.filter((n) => !inside.has(n.id))) {
    if (placed.has(id)) continue;
    const height = heightOf(id);
    place(id, 0, bottom + height / 2);
    bottom += height + GAP_Y / 2;
  }
  return nodes.map((n) => ({ ...n, ...placed.get(n.id)! }));
}
