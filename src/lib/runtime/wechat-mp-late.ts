import { getKvRedis } from '@/lib/data-layer';

/** 来不及随响应发出、又不能用客服消息补发的回复：先存下，对方下次发消息时送达 */

const KEEP_SEC = 48 * 60 * 60;
/** 超过这个时间还没答完，就不再让对方等 */
const WORKING_SEC = 5 * 60;
const CAN_SEND_SEC = { yes: 7 * 24 * 60 * 60, no: 60 * 60 };

const lateKey = (botId: string, openid: string) => `wechat:late:${botId}:${openid}`;
const workingKey = (botId: string, openid: string) => `wechat:working:${botId}:${openid}`;
const canSendKey = (botId: string) => `wechat:can-send:${botId}`;

async function quietly<T>(fallback: T, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    console.warn('[WechatMp] late reply store failed', e);
    return fallback;
  }
}

/** 存下的内容加前缀，免得纯数字读出来时变成数字 */
export async function saveLate(botId: string, openid: string, text: string): Promise<void> {
  const kv = getKvRedis();
  const key = lateKey(botId, openid);
  const before = await kv.get<string>(key);
  await kv.set(key, before ? `${before}\n${text}` : `m:${text}`, { ex: KEEP_SEC });
}

export const takeLate = (botId: string, openid: string) =>
  quietly<string | null>(null, async () => {
    const kv = getKvRedis();
    const saved = await kv.get<string>(lateKey(botId, openid));
    if (!saved) return null;
    await kv.del(lateKey(botId, openid));
    return saved.slice(2);
  });

/** 已经告诉对方“还在整理”，答案还没出来 */
export const setWorking = (botId: string, openid: string, working: boolean) =>
  quietly<unknown>(null, () =>
    working
      ? getKvRedis().set(workingKey(botId, openid), 'yes', { ex: WORKING_SEC })
      : getKvRedis().del(workingKey(botId, openid)),
  );

/** 对方来取还没出来的答案：等它出来。没有在整理的，或者最后没有答案时返回 null */
export async function waitForLate(botId: string, openid: string): Promise<string | null> {
  for (;;) {
    const working = await quietly<string | null>(null, () => getKvRedis().get<string>(workingKey(botId, openid)));
    const late = await takeLate(botId, openid);
    if (late || !working) return late;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

/** 客服消息接口能不能用；还没试过时返回 null */
export const canSendLater = (botId: string) =>
  quietly<'yes' | 'no' | null>(null, () => getKvRedis().get<'yes' | 'no'>(canSendKey(botId)));

export const rememberCanSend = (botId: string, can: 'yes' | 'no') =>
  quietly<unknown>(null, () => getKvRedis().set(canSendKey(botId), can, { ex: CAN_SEND_SEC[can] }));
