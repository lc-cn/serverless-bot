import type { Graph } from '@/lib/canvas/graph';

const KEY = 'canvas-draft';
/** 没能换页时留下的，过一会儿就不算数了 */
const LASTS_MS = 60_000;

type Carried = { graph: Graph; /** 新建时用的名称 */ name?: string };

/** 从表单去画布时，把表单里还没保存的内容带过去。target 是要打开的地址 */
export function carryDraft(target: string, draft: Carried) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ target, at: Date.now(), ...draft }));
  } catch {
    /* 存不下时画布里就是原来的内容 */
  }
}

/** 是带给这个地址的才用。换页时浏览器的网址还没变，所以由页面自己说是哪个 */
export function carriedDraft(page: string): Carried | null {
  if (typeof window === 'undefined') return null;
  try {
    const { target, at, ...draft } = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') ?? {};
    return target === page && Date.now() - at < LASTS_MS ? (draft as Carried) : null;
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
