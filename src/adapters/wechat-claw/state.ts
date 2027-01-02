import { createHash } from 'node:crypto';
import { getKvRedis } from '@/lib/data-layer';
import type { Credentials } from './ilink';

/** 收到哪里了，以及回话时要带的凭证。都跟着这次扫码，重新扫过以后旧的不能再用 */

const DAYS_30 = 30 * 24 * 60 * 60;
const keys = (botId: string) => ({ cursor: `bots:claw-cursor:${botId}`, chat: `bots:claw-chat:${botId}` });
export const clawKeys = (botId: string) => Object.values(keys(botId));

type Kept = { of: string; value: string };
const idOf = ({ token }: Credentials) => createHash('sha256').update(token).digest('hex').slice(0, 16);

async function read(key: string, login: Credentials): Promise<string> {
  const kept = await getKvRedis().get<Kept>(key);
  return kept?.of === idOf(login) ? kept.value : '';
}
const save = async (key: string, login: Credentials, value: string): Promise<void> => void (await getKvRedis().set(key, { of: idOf(login), value } satisfies Kept, { ex: DAYS_30 }));

export const readCursor = (botId: string, login: Credentials) => read(keys(botId).cursor, login);
export const saveCursor = (botId: string, login: Credentials, cursor: string) => save(keys(botId).cursor, login, cursor);
/** 他最近一条消息带来的凭证，发消息时要还给微信。空的是他还没说过话 */
export const readChatToken = (botId: string, login: Credentials) => read(keys(botId).chat, login);
export const saveChatToken = (botId: string, login: Credentials, token: string) => save(keys(botId).chat, login, token);
