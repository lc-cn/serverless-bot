import { errorForLog } from '@/lib/shared/log-privacy';
import { after } from 'next/server';
import type { WechatMpPassiveReplyStore } from '@/lib/runtime/wechat-mp-passive-context';
import { canSendLater, startWorking, stopWorking } from '@/lib/runtime/wechat-mp-late';

/**
 * 微信 5 秒收不到响应会断开，并用同一个编号重发，一共发三次。没有客服消息权限的公众号只能随响应回复，
 * 所以来不及时前两次不响应，让重发的请求接着等同一个答案，一共能等约 14 秒。
 */

/** 微信一共发几次 */
const DELIVERIES = 3;
/** 超过时限后再等这么久才结束请求，确保微信已经断开，不会把它当成回复 */
const PAST_DEADLINE_MS = 1500;
/** 答案出来后等重发的请求来取；一直没来就改用别的办法送达 */
const PICKUP_MS = 8000;

interface Held {
  store: WechatMpPassiveReplyStore;
  /** 要对对方说的都说完了，或者处理中途出错 */
  answered: Promise<void>;
  deliveries: number;
  done: boolean;
  /** 已经有一次请求带着回复响应了 */
  taken: boolean;
  onTaken: () => void;
}

/** 只在本进程内有效。重发的请求到了别的进程时，会先响应，答案改用别的办法送达 */
const heldByKey = new Map<string, Held>();

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, ms)));

export interface Delivery {
  key: string;
  botId: string;
  openid: string;
  receivedAt: number;
  ackWithinMs: number;
  /** 带上 store 里的回复 */
  respond: (store: WechatMpPassiveReplyStore) => Response;
}

/** 是重发的请求时，接着等上一次的答案；不是时返回 null */
export function joinHeld(delivery: Delivery): Promise<Response> | null {
  const held = heldByKey.get(delivery.key);
  return held ? waitInDelivery(held, delivery) : null;
}

export async function holdFirst(
  delivery: Delivery,
  store: WechatMpPassiveReplyStore,
  /** answered：要对对方说的都说完了，不用等后面的记录和提醒做完就能响应；出错时只有 work 会知道 */
  { answered, work }: { answered: Promise<void>; work: Promise<void> },
  /** 没有请求来取答案时，用别的办法送达 */
  sendLater: (text: string) => Promise<unknown>,
): Promise<Response> {
  let onTaken = () => {};
  const picked = new Promise<void>((resolve) => (onTaken = resolve));
  const held: Held = { store, answered: Promise.race([answered, work]), deliveries: 0, done: false, taken: false, onTaken };
  heldByKey.set(delivery.key, held);

  // 只有请对方稍后来取时才会有这个标记
  const finishWorking = async () => {
    if (store.hint === 'slow') await stopWorking(delivery.botId, delivery.openid, delivery.key);
  };

  const settled = work.then(
    async () => {
      held.done = true;
      await finishWorking();
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([picked, new Promise((resolve) => (timer = setTimeout(resolve, PICKUP_MS)))]);
      clearTimeout(timer);
      const text = store.text;
      if (!held.taken && text) {
        held.taken = true;
        store.open = false;
        store.unclaimed = true;
        store.text = undefined;
        await sendLater(text);
      }
      // 微信没收到这次响应时还会重发，留一会儿
      setTimeout(() => forget(delivery.key, held), PICKUP_MS).unref?.();
    },
    async (error) => {
      // 让重发的请求重新处理
      held.done = true;
      forget(delivery.key, held);
      await finishWorking();
      throw error;
    },
  );
  after(settled.catch((error) => console.error('[Webhook] background processing failed', { platform: 'wechat_mp', botId: delivery.botId, error: errorForLog(error) })));
  return waitInDelivery(held, delivery);
}

const success = () => new Response('success', { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

function forget(key: string, held: Held): void {
  if (heldByKey.get(key) === held) heldByKey.delete(key);
}

async function waitInDelivery(held: Held, delivery: Delivery): Promise<Response> {
  const { store } = held;
  const number = ++held.deliveries;
  const isLast = number >= DELIVERIES;
  // 读机器人配置就用掉了这次的时间，微信已经断开：留给重发的请求，都没赶上时再用别的办法送达。
  // 要在开始等之前算，等完再算会把刚好等满的也算进来
  const missed = Date.now() - delivery.receivedAt > delivery.ackWithinMs;
  const take = () => {
    held.taken = true;
    held.onTaken();
    store.open = false;
    return delivery.respond(store);
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const finished = await Promise.race([
    held.answered.then(
      () => true,
      (error) => {
        // 重发的请求再返回错误，微信会对用户说“服务故障”
        if (number === 1) throw error;
        return null;
      },
    ),
    new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), Math.max(0, delivery.ackWithinMs - (Date.now() - delivery.receivedAt)));
    }),
  ]).finally(() => clearTimeout(timer));
  if (finished === null) return success();
  if ((finished || held.taken) && !missed) return take();

  if (!isLast || missed) {
    await sleep(PAST_DEADLINE_MS);
    return success();
  }

  // 能补发的公众号不用打扰对方，答案出来后直接发
  if ((await canSendLater(delivery.botId)) !== 'yes') {
    await startWorking(delivery.botId, delivery.openid, delivery.key);
    if (held.done) await stopWorking(delivery.botId, delivery.openid, delivery.key);
    else store.hint = 'slow';
  }
  return take();
}
