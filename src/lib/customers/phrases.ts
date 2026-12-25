import { z } from 'zod';
import { db } from '@/lib/data-layer';

/** 人工回复时用的话术。{称呼} 会换成对方的称呼，【】里的要主人自己填 */

export const MAX_PHRASES = 200;

export const PhraseSchema = z.object({
  group: z.string().trim().max(20).default(''),
  title: z.string().trim().min(1).max(40),
  content: z.string().trim().min(1).max(2000),
});
export type PhraseInput = z.infer<typeof PhraseSchema>;
export type Phrase = PhraseInput & { id: string };

export async function listPhrases(botId: string): Promise<Phrase[]> {
  const rows = await db.query<{ id: string; group_name: string; title: string; content: string }>(
    'SELECT id, group_name, title, content FROM quick_phrases WHERE bot_id = ? ORDER BY created_at, id',
    [botId],
  );
  return rows.map(({ id, group_name, title, content }) => ({ id, group: group_name, title, content }));
}

/** 放不下时返回 false，一条也不加 */
export async function addPhrases(botId: string, phrases: PhraseInput[]): Promise<boolean> {
  const row = await db.queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM quick_phrases WHERE bot_id = ?', [botId]);
  if (Number(row?.n ?? 0) + phrases.length > MAX_PHRASES) return false;
  const now = Date.now();
  for (const [i, { group, title, content }] of phrases.entries()) {
    await db.execute('INSERT INTO quick_phrases (id, bot_id, group_name, title, content, created_at) VALUES (?, ?, ?, ?, ?, ?)', [
      crypto.randomUUID(),
      botId,
      group,
      title,
      content,
      now + i,
    ]);
  }
  return true;
}

export const updatePhrase = (botId: string, id: string, { group, title, content }: PhraseInput) =>
  db.execute('UPDATE quick_phrases SET group_name = ?, title = ?, content = ? WHERE bot_id = ? AND id = ?', [group, title, content, botId, id]);

export const deletePhrase = (botId: string, id: string) => db.execute('DELETE FROM quick_phrases WHERE bot_id = ? AND id = ?', [botId, id]);
