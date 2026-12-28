import { db, resolvePrimarySqlConfig, getDatabaseEngine } from '@/lib/database/db';
import { getBotSettings } from '@/lib/bots/bot-settings';
import { readDocuments } from '@/lib/bots/knowledge';
import { loadCanvasFlows } from '@/lib/canvas/store';
import { storage } from '@/lib/persistence';
import { warmLlmAgent } from '@/lib/persistence/data';
import { getPlatformSettings } from '@/lib/platform-settings';
import type { BotConfig } from '@/types';

/** 远端隔一会儿没有查询就会断开，下一条消息要多等四五次往返才能重新连上 */
const PING_MS = 20_000;
const WARM_BOTS_MAX = 50;

/** 先读一遍处理消息要用的设置，读过的会记在内存里（src/lib/database/config-cache.ts） */
async function warmBot({ id, platform, ownerId }: BotConfig): Promise<void> {
  const [snapshot] = await Promise.all([
    storage.getWebhookFlowRuntimeSnapshot(ownerId),
    storage.getBot(id),
    getBotSettings(id),
    readDocuments(id),
    ownerId ? loadCanvasFlows(ownerId, { id, platform }) : null,
  ]);
  if (!ownerId) return;
  const agents = new Set(snapshot.flows.flatMap((f) => (f.enabled && f.llmAgentId ? [f.llmAgentId] : [])));
  await Promise.all([...agents].map((agent) => warmLlmAgent(agent, ownerId)));
}

/** 只在常驻进程里用：让重启或安静了一阵以后的第一条消息也不用多等 */
export async function stayReady(): Promise<void> {
  if (getDatabaseEngine() === 'libsql' && resolvePrimarySqlConfig()?.isFile === false) {
    setInterval(() => void db.queryOne('SELECT 1 AS ok').catch(() => {}), PING_MS).unref();
  }
  try {
    await getPlatformSettings();
    const bots = (await storage.getBots()).filter((b) => b.enabled).slice(0, WARM_BOTS_MAX);
    // 一个一个来，不和刚启动时的消息抢
    for (const bot of bots) await warmBot(bot);
  } catch (e) {
    console.warn('[ready] 提前读取设置失败，收到消息时再读', (e as Error).message);
  }
}
