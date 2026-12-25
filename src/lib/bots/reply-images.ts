import { randomBytes } from 'node:crypto';
import { db } from '@/lib/data-layer';
import { getPublicAppUrl } from '@/lib/runtime/public-url';
import type { BotConfig, Message } from '@/types';
import { imagePath, MAX_IMAGE_BYTES, withExtras, type ReplyExtras } from './reply-extras';

/** 回复里带的图片。存在数据库里，聊天平台按网址来取，所以地址不用登录就能打开，编号猜不到 */

const MAX_IMAGES = 30;
/** 刚传上来、还没保存进回复的先留着 */
const KEEP_UNUSED_MS = 24 * 60 * 60 * 1000;

export const isJpeg = (data: Uint8Array) => data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;

/** 保存过、现在哪里都没用到的图片 */
async function deleteUnused(bot: BotConfig): Promise<void> {
  const old = await db.query<{ id: string }>('SELECT id FROM reply_images WHERE bot_id = ? AND created_at < ?', [bot.id, Date.now() - KEEP_UNUSED_MS]);
  for (const { id } of old) {
    const like = `%${id}%`;
    const used = await db.queryOne(
      `SELECT 1 AS used FROM steps s JOIN jobs j ON j.id = s.job_id WHERE j.owner_id = ? AND s.config LIKE ?
       UNION ALL SELECT 1 AS used FROM bot_canvases WHERE bot_id = ? AND graph LIKE ?
       UNION ALL SELECT 1 AS used FROM bot_settings WHERE bot_id = ? AND settings_json LIKE ?`,
      [bot.ownerId ?? '', like, bot.id, like, bot.id, like],
    );
    if (!used) await db.execute('DELETE FROM reply_images WHERE id = ?', [id]);
  }
}

export async function saveReplyImage(bot: BotConfig, data: Uint8Array): Promise<string | 'full'> {
  if (data.length > MAX_IMAGE_BYTES || !isJpeg(data)) throw new Error('not a usable image');
  const count = async () => Number((await db.queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM reply_images WHERE bot_id = ?', [bot.id]))?.n ?? 0);
  if ((await count()) >= MAX_IMAGES) {
    await deleteUnused(bot);
    if ((await count()) >= MAX_IMAGES) return 'full';
  }
  const id = `${randomBytes(16).toString('hex')}.jpg`;
  await db.execute('INSERT INTO reply_images (id, bot_id, data, created_at) VALUES (?, ?, ?, ?)', [id, bot.id, Buffer.from(data).toString('base64'), Date.now()]);
  return id;
}

export async function readReplyImage(id: string): Promise<Buffer | null> {
  const row = await db.queryOne<{ data: string }>('SELECT data FROM reply_images WHERE id = ?', [id]);
  return row ? Buffer.from(row.data, 'base64') : null;
}

/** 还没执行数据库迁移时没有这张表，页面上先不提供图片 */
export const canStoreImages = (): Promise<boolean> =>
  db.queryOne('SELECT id FROM reply_images LIMIT 1').then(
    () => true,
    () => false,
  );

export const addExtras = (message: Message, extras: ReplyExtras) => withExtras(message, extras, (id) => `${getPublicAppUrl()}${imagePath(id)}`);
