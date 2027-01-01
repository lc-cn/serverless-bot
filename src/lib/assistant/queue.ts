/** 同一个人的消息一条条来：前一条改完，后一条才看得到结果。只在一个进程里有效，别处同时来的靠 seq 挡住 */

type Waiting<E> = { event: E; taken: boolean; done: Promise<void>; settle: (work: Promise<void>) => void };
type Line = { waiting: Waiting<unknown>[]; tail: Promise<unknown> };

const lines = ((globalThis as { __assistantLines?: Map<string, Line> }).__assistantLines ??= new Map<string, Line>());

/**
 * 轮到这条时运行 run。take 把排在后面、符合条件的拿过来一起处理，它们跟着这一条成功或失败。
 */
export async function inLine<E>(personId: string, event: E, run: (take: (wanted: (event: E) => boolean) => E[]) => Promise<void>): Promise<void> {
  let line = lines.get(personId);
  if (!line) lines.set(personId, (line = { waiting: [], tail: Promise.resolve() }));
  const mine = line;
  let settle!: Waiting<E>['settle'];
  const done = new Promise<void>((resolve) => (settle = resolve));
  done.catch(() => undefined);
  const me: Waiting<E> = { event, taken: false, done, settle };
  mine.waiting.push(me);
  const turn = mine.tail.then(async () => {
    if (me.taken) return;
    mine.waiting.splice(mine.waiting.indexOf(me), 1);
    const taken: Waiting<E>[] = [];
    const work = run((wanted) => {
      const more = (mine.waiting as Waiting<E>[]).filter((x) => wanted(x.event));
      mine.waiting = mine.waiting.filter((x) => !more.includes(x as Waiting<E>));
      for (const x of more) x.taken = true;
      taken.push(...more);
      return more.map((x) => x.event);
    });
    await work.catch(() => undefined);
    for (const x of [me, ...taken]) x.settle(work);
  });
  mine.tail = turn;
  try {
    await done;
  } finally {
    if (mine.tail === turn) lines.delete(personId);
  }
}
