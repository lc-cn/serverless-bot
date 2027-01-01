import { getKvRedis } from '@/lib/data-layer';

/** 点按钮的通知 */
export const INTERACTION = 1 << 26;

export const qqSessionKey = (botId: string) => `bots:qq-socket:${botId}`;

/** 长连接登录时拿到了点按钮的权限。用接收地址的说不准主人有没有勾选，当成没有：点了没反应比多发一句话更糟 */
export async function hearsTaps(botId: string): Promise<boolean> {
  const session = await getKvRedis().get<{ intents?: number }>(qqSessionKey(botId)).catch(() => null);
  return Boolean((session?.intents ?? 0) & INTERACTION);
}
