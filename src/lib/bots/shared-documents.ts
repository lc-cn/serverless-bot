import { db } from '@/lib/data-layer';
import type { BotConfig } from '@/types';
import { getBotSettings, updateBotSettings } from './bot-settings';

/** 主人的另一个机器人的资料；used：这个机器人也在参考 */
export type DocumentSource = { id: string; name: string; platform: string; documents: number; chars: number; used: boolean };

/** 有资料可以一起用的其他机器人；已经在用的，资料删光了也列出来，方便关掉 */
export async function listSources(bot: BotConfig): Promise<DocumentSource[]> {
  if (!bot.ownerId) return [];
  const [rows, { sharedDocs }] = await Promise.all([
    db.query<{ id: string; name: string; platform: string; n: number; chars: number | null }>(
      `SELECT b.id, b.name, b.platform, COUNT(d.id) AS n, SUM(d.chars) AS chars FROM bots b LEFT JOIN bot_documents d ON d.bot_id = b.id
       WHERE b.owner_id = ? AND b.id <> ? GROUP BY b.id, b.name, b.platform, b.created_at ORDER BY b.created_at, b.id`,
      [bot.ownerId, bot.id],
    ),
    getBotSettings(bot.id),
  ]);
  return rows
    .map((r) => ({ id: r.id, name: r.name, platform: r.platform, documents: Number(r.n), chars: Number(r.chars ?? 0), used: sharedDocs.includes(r.id) }))
    .filter((x) => x.used || x.documents > 0);
}

/** 开始或不再参考 from 的资料。调用前要确认两个机器人是同一个主人的 */
export async function shareDocuments(botId: string, from: string, on: boolean): Promise<void> {
  await updateBotSettings(botId, (old) => ({ ...old, sharedDocs: [...old.sharedDocs.filter((id) => id !== from), ...(on ? [from] : [])].slice(-20) }));
}
