import type { Graph } from '@/lib/canvas/graph';

const KEY = 'canvas-draft';

/** 从表单去画布时，把表单里还没保存的内容带过去。target 是要打开的地址 */
export function carryDraft(target: string, graph: Graph) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ target, graph }));
  } catch {
    /* 存不下时画布里就是原来的内容 */
  }
}

/** 是带给这个地址的才用。换页时浏览器的网址还没变，所以由页面自己说是哪个 */
export function carriedDraft(page: string): Graph | null {
  if (typeof window === 'undefined') return null;
  try {
    const { target, graph } = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') ?? {};
    return target === page ? (graph as Graph) : null;
  } catch {
    return null;
  }
}

export function dropDraft() {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}
