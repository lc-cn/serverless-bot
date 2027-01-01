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
      for (const dropped of this.queue.splice(Math.max(this.queue.findIndex(this.options.isChat), 0), 1)) this.pending.delete(dropped);
      this.options.onDrop();
    }
    this.pump();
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
