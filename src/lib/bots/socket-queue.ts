import type { Payload } from './gateway-socket';

type Options = {
  /** 同时处理几条 */
  atOnce: number;
  /** 最多排几条，再多就丢 */
  max: number;
  /** 最多让几条在一旁等着重试，不占着位置 */
  maxAside: number;
  /** 同一个地方的一条条来，先后不变 */
  placeOf: (payload: Payload) => string;
  /** 普通消息才能丢；被移出群、点按钮这些不丢 */
  canDrop: (payload: Payload) => boolean;
  /** 太多时先丢这些：没有 @ 机器人、也看不出违规的闲聊 */
  isChat: (payload: Payload) => boolean;
  /** 交给本机处理；要等一会儿再试时调用 stepAside 让开 */
  run: (payload: Payload, stepAside: () => void) => Promise<void>;
  onDrop: () => void;
};

/** 长连接收到的事件排队处理。QQ 和 Discord 共用 */
export class SocketQueue {
  private queue: Payload[] = [];
  /** 还没处理完的，以及是哪次会话收到的 */
  private pending = new Map<Payload, string | undefined>();
  private busy = new Set<string>();
  private aside = 0;

  constructor(private readonly options: Options) {}

  add(payload: Payload, sessionId: string | undefined): void {
    this.queue.push(payload);
    this.pending.set(payload, sessionId);
    if (this.queue.length > this.options.max) {
      for (const dropped of this.queue.splice(this.toDrop(), 1)) this.pending.delete(dropped);
      this.options.onDrop();
    }
    this.pump();
  }

  /** 只判断一次：排满以后每来一条都要看一遍 */
  private chats = new WeakMap<Payload, boolean>();
  private isChat = (x: Payload): boolean => {
    let chat = this.chats.get(x);
    if (chat === undefined) this.chats.set(x, (chat = this.options.isChat(x)));
    return chat;
  };

  /** 先丢闲聊；没有闲聊时，丢排得最多的那个地方最早的一条，一个群刷屏不挤掉别的群 */
  private toDrop(): number {
    const { placeOf, canDrop } = this.options;
    const chat = this.queue.findIndex(this.isChat);
    if (chat >= 0) return chat;
    const counts = new Map<string, number>();
    for (const x of this.queue) if (canDrop(x)) counts.set(placeOf(x), (counts.get(placeOf(x)) ?? 0) + 1);
    const [most] = [...counts].sort((a, b) => b[1] - a[1]);
    return most ? this.queue.findIndex((x) => canDrop(x) && placeOf(x) === most[0]) : 0;
  }

  clear(): void {
    this.queue = [];
    this.pending.clear();
  }

  /** 这次会话里，重启后要从哪里接着收，才不会漏掉还没处理完的 */
  handledUpTo({ id, seq }: { id: string; seq: number }): number {
    let first = seq;
    for (const [x, session] of this.pending) if (session === id && x.s) first = Math.min(first, x.s - 1);
    return first;
  }

  private pump(): void {
    const { atOnce, maxAside, placeOf, run } = this.options;
    while (this.busy.size < atOnce) {
      const i = this.queue.findIndex((x) => !this.busy.has(placeOf(x)));
      if (i < 0) return;
      const [payload] = this.queue.splice(i, 1);
      const place = placeOf(payload);
      this.busy.add(place);
      let waiting = false;
      const stepAside = () => {
        if (waiting || this.aside >= maxAside) return;
        waiting = true;
        this.aside += 1;
        this.busy.delete(place);
        this.pump();
      };
      void run(payload, stepAside).finally(() => {
        if (waiting) this.aside -= 1;
        else this.busy.delete(place);
        this.pending.delete(payload);
        this.pump();
      });
    }
  }
}
