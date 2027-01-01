/**
 * QQ 群里的主动消息：每个群一分钟最多 20 条，所有群合计 60 条，没认证的机器人 30 条。
 * 查不到有没有认证，按少的算。超出的排队，排不下就不发了。
 * https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/send-receive/send.html
 */
const MINUTE_MS = 60_000;
const PER_GROUP = 20;
const PER_BOT = 30;
/** 最多让几条一起等；再多的等轮到时也没用了 */
const MAX_WAITING = 60;

export class ProactivePace {
  /** 一分钟内每条是什么时候、往哪里发的 */
  private sent: { at: number; to: string }[] = [];
  private waiting = 0;
  /** 同一个群里先来的先发；一个群发满了不耽误别的群 */
  private last = new Map<string, Promise<void>>();

  /** 轮到时返回 */
  async turn(to: string): Promise<void> {
    if (this.waiting >= MAX_WAITING) throw new Error('QQ 群里一分钟能主动发的条数用完了，排队的也满了 (rate limit)');
    this.waiting += 1;
    const mine = (this.last.get(to) ?? Promise.resolve()).then(() => this.pass(to));
    this.last.set(to, mine);
    await mine;
    this.waiting -= 1;
    if (this.last.get(to) === mine) this.last.delete(to);
  }

  private async pass(to: string): Promise<void> {
    for (;;) {
      const now = Date.now();
      this.sent = this.sent.filter((x) => now - x.at < MINUTE_MS);
      const here = this.sent.filter((x) => x.to === to);
      const full = this.sent.length >= PER_BOT ? this.sent[0] : here.length >= PER_GROUP ? here[0] : null;
      if (!full) break;
      await new Promise((resolve) => setTimeout(resolve, full.at + MINUTE_MS - now));
    }
    this.sent.push({ at: Date.now(), to });
  }
}
