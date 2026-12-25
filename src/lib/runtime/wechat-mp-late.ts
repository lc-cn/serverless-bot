import { getKvRedis } from '@/lib/data-layer';

/** 来不及随响应发出、又不能用客服消息补发的回复：先存下，对方下次发消息时送达 */

const KEEP_SEC = 48 * 60 * 60;
/** 对方来取还没出来的答案时，最多等这么久 */
const MAX_WAIT_MS = 60_000;
const CAN_SEND_SEC = { yes: 7 * 24 * 60 * 60, no: 60 * 60 };

interface Pending {
  /** 存下的内容，按送达的先后排 */
  late: string[];
  /** 正在整理答案的消息 */
  working: string[];
  /** 请对方回复过「1」，还没有回应 */
  asked: boolean;
}

const pendingKey = (botId: string, openid: string) => `wechat:pending:${botId}:${openid}`;
const canSendKey = (botId: string) => `wechat:can-send:${botId}`;

async function quietly<T>(fallback: T, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    console.warn('[WechatMp] late reply store failed', e);
    return fallback;
  }
}

const queues = new Map<string, Promise<unknown>>();

/** 读出、修改、写回；同一个人的几条消息排队进行，免得互相覆盖 */
async function change<T>(botId: string, openid: string, edit: (pending: Pending) => T): Promise<T> {
  const key = pendingKey(botId, openid);
  const run = async () => {
    const kv = getKvRedis();
    const saved = await kv.get<Pending>(key);
    const pending = saved ?? { late: [], working: [], asked: false };
    const before = JSON.stringify(pending);
    const result = edit(pending);
    if (JSON.stringify(pending) !== before) {
      if (pending.late.length || pending.working.length || pending.asked) await kv.set(key, pending, { ex: KEEP_SEC });
      else await kv.del(key);
    }
    return result;
  };
  const mine = (queues.get(key) ?? Promise.resolve()).then(run, run);
  queues.set(key, mine);
  try {
    return await mine;
  } finally {
    if (queues.get(key) === mine) queues.delete(key);
  }
}

/** first：排在已经存下的前面 */
export const saveLate = (botId: string, openid: string, text: string, first = false) =>
  change(botId, openid, ({ late }) => void (first ? late.unshift(text) : late.push(text)));

const takeAll = (pending: Pending): string | null => {
  const text = pending.late.join('\n');
  if (!text) return null;
  pending.late = [];
  pending.asked = false;
  return text;
};

/** 对方说了别的：之后再说「1」就不一定是来取答案的 */
export const takeLate = (botId: string, openid: string) =>
  quietly<string | null>(null, () =>
    change(botId, openid, (pending) => {
      pending.asked = false;
      return takeAll(pending);
    }),
  );

/** 响应里请对方回复「1」看后面的部分 */
export const askToFetch = (botId: string, openid: string) =>
  quietly<unknown>(null, () => change(botId, openid, (pending) => void (pending.asked = true)));

/** 请对方稍后来取答案 */
export const startWorking = (botId: string, openid: string, messageKey: string) =>
  quietly<unknown>(null, () =>
    change(botId, openid, (pending) => {
      pending.working.push(messageKey);
      pending.asked = true;
    }),
  );

export const stopWorking = (botId: string, openid: string, messageKey: string) =>
  quietly<unknown>(null, () =>
    change(botId, openid, (pending) => {
      pending.working = pending.working.filter((key) => key !== messageKey);
    }),
  );

/**
 * 对方回复「1」来取剩下的内容；答案还没出来时等它出来。
 * expected 表示我们请对方这样回复过；答案已经补发过时没有内容可取，但也不该再问 AI。
 */
export async function fetchLate(
  botId: string,
  openid: string,
  messageKey: string,
): Promise<{ expected: boolean; text: string | null }> {
  const nothing = { expected: false, text: null };
  const until = Date.now() + MAX_WAIT_MS;
  let expected = false;
  for (;;) {
    const tooLong = Date.now() >= until;
    const step = await quietly<{ text: string | null; wait: boolean } | null>(null, () =>
      change(botId, openid, (pending) => {
        expected ||= pending.asked || pending.late.length > 0;
        const text = takeAll(pending);
        const wait = !text && pending.working.some((key) => key !== messageKey);
        // 等不到时保留标记，对方可能还会再来取
        if (!wait) pending.asked = false;
        // 服务重启过，答案不会再来了
        if (wait && tooLong) pending.working = [];
        return { text, wait: wait && !tooLong };
      }),
    );
    if (!step) return nothing;
    if (step.wait) expected = true;
    else return { expected, text: step.text };
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

/** 客服消息接口能不能用；还没试过时返回 null */
export const canSendLater = (botId: string) =>
  quietly<'yes' | 'no' | null>(null, () => getKvRedis().get<'yes' | 'no'>(canSendKey(botId)));

export const rememberCanSend = (botId: string, can: 'yes' | 'no') =>
  quietly<unknown>(null, () => getKvRedis().set(canSendKey(botId), can, { ex: CAN_SEND_SEC[can] }));
