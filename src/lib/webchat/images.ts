import { randomBytes } from 'node:crypto';
import { ImageIdSchema } from '@/lib/bots/reply-extras';
import { getKvRedis } from '@/lib/data-layer';

/** 访客发来的图片，只留几天；编号猜不到，拿到地址就能看 */
const KEEP_SEC = 3 * 24 * 60 * 60;
/** 每个机器人一天最多收这么多张，免得把存储占满 */
const MAX_PER_DAY = 200;
const keyOf = (botId: string, id: string) => `webchat:image:${botId}:${id}`;

export async function saveVisitorImage(botId: string, data: Uint8Array): Promise<string | null> {
  const kv = getKvRedis();
  const day = Math.floor(Date.now() / 86_400_000);
  if ((await kv.incr(`webchat:images:${botId}:${day}`, 86_400)) > MAX_PER_DAY) return null;
  const id = `${randomBytes(16).toString('hex')}.jpg`;
  await kv.set(keyOf(botId, id), Buffer.from(data).toString('base64'), { ex: KEEP_SEC });
  return id;
}

export async function readVisitorImage(botId: string, id: string): Promise<Buffer | null> {
  if (!ImageIdSchema.safeParse(id).success) return null;
  const data = await getKvRedis().get<string>(keyOf(botId, id));
  return data ? Buffer.from(data, 'base64') : null;
}

export const visitorImagePath = (botId: string, id: string) => `/api/webchat/${encodeURIComponent(botId)}/images/${id}`;
