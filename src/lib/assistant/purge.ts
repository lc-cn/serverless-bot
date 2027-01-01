import { db } from '@/lib/data-layer';
import { orMissing } from './people';
import { TALK_MS } from './turns';

const DAY_MS = 24 * 60 * 60_000;
/** 做完的留这么久，方便反悔 */
const KEEP_DONE_MS = 30 * DAY_MS;

/** 每小时清一次。记下的和没做完的一直留着，直到他自己删 */
export async function purgeAssistant(now = Date.now()): Promise<void> {
  const drop = (sql: string, before: number) => orMissing(db.execute(sql, [before]), { changes: 0 });
  await drop('DELETE FROM assistant_turns WHERE created_at < ?', now - TALK_MS);
  await drop('DELETE FROM assistant_asks WHERE expires_at < ?', now);
  await drop("DELETE FROM assistant_items WHERE state = 'done' AND done_at < ?", now - KEEP_DONE_MS);
  await drop('DELETE FROM assistant_links WHERE expires_at < ?', now);
}
