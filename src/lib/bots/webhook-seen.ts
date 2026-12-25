import { getKvRedis } from '@/lib/data-layer';

const key = (botId: string) => `bots:webhook-seen:${botId}`;
/** 本进程已经记过的，不必每条消息都写一次。启动代码和接口是分开打包的，放在全局才是同一份 */
const recorded = ((globalThis as { __webhookSeen?: Set<string> }).__webhookSeen ??= new Set<string>());

/** 平台带着正确的签名访问过接收地址，说明地址已经填好。失败不影响处理消息 */
export async function markWebhookSeen(botId: string): Promise<void> {
  if (recorded.has(botId)) return;
  try {
    await getKvRedis().set(key(botId), 1);
    recorded.add(botId);
  } catch (e) {
    console.warn('[Webhook] mark seen failed', e);
  }
}

/** 收不到消息了，重新请主人去填地址 */
export async function forgetWebhookSeen(botId: string): Promise<void> {
  recorded.delete(botId);
  await getKvRedis().del(key(botId)).catch((e) => console.warn('[Webhook] forget seen failed', e));
}

export async function isWebhookSeen(botId: string): Promise<boolean> {
  return Boolean(await getKvRedis().get(key(botId)).catch(() => null));
}

/** 接收地址有没有填好：记录过，或者（记录功能上线前接入的）最近收到过消息 */
export async function isBotReached(botId: string, received: number): Promise<boolean> {
  return received > 0 || isWebhookSeen(botId);
}
