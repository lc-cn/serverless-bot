import { db } from '@/lib/data-layer';
import { generateId } from '@/lib/shared/utils';
import type { Flow, Job, Trigger } from '@/types';
import { toCron } from '@/lib/shared/schedule-time';
import { compileCanvas, type CompilableCanvas } from './compile';
import { GraphSchema, onlyPlans, startOf, type CanvasEvent, type Graph } from './graph';

export type Canvas = CompilableCanvas & { event: CanvasEvent; lastRunAt: number | null };

function toCanvas(row: Record<string, unknown>): Canvas | null {
  const graph = GraphSchema.safeParse(JSON.parse(String(row.graph)));
  if (!graph.success) {
    console.warn('[canvas] saved graph is not valid', { id: row.id });
    return null;
  }
  return {
    id: String(row.id),
    botId: String(row.bot_id),
    ownerId: String(row.owner_id),
    name: String(row.name),
    enabled: Boolean(Number(row.enabled)),
    event: startOf(graph.data).data.event,
    graph: graph.data,
    lastRunAt: row.last_run_at == null ? null : Number(row.last_run_at),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

async function query(where: string, params: (string | number)[]): Promise<Canvas[]> {
  const rows = await db.query<Record<string, unknown>>(`SELECT * FROM bot_canvases WHERE ${where} ORDER BY created_at DESC`, params);
  return rows.flatMap((row) => toCanvas(row) ?? []);
}

/** 刚升级、还没执行数据库迁移时没有这张表，按没有画布处理，原来的回复不受影响 */
const orNone = (list: Promise<Canvas[]>) =>
  list.catch((e) => {
    console.warn('[canvas] load failed', e);
    return [] as Canvas[];
  });

export const listBotCanvases = (botId: string) => query('bot_id = ?', [botId]);
export const listOwnerCanvases = (ownerId: string) => orNone(query('owner_id = ?', [ownerId]));

export async function getCanvas(id: string, botId: string): Promise<Canvas | null> {
  return (await query('id = ? AND bot_id = ?', [id, botId]))[0] ?? null;
}

const cronOf = (graph: Graph) => {
  const { event, at, timezone } = startOf(graph).data;
  return event === 'time' ? `${toCron(at)} ${timezone}` : '';
};

export function newCanvas(input: Pick<Canvas, 'botId' | 'ownerId' | 'name' | 'enabled' | 'graph'>): Canvas {
  const now = Date.now();
  return { ...input, id: generateId(), event: startOf(input.graph).data.event, lastRunAt: null, createdAt: now, updatedAt: now };
}

export async function insertCanvas(c: Canvas): Promise<void> {
  await db.execute(
    'INSERT INTO bot_canvases (id, bot_id, owner_id, name, enabled, event, graph, last_run_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [c.id, c.botId, c.ownerId, c.name, c.enabled ? 1 : 0, c.event, JSON.stringify(c.graph), c.lastRunAt, c.createdAt, c.updatedAt],
  );
}

export async function updateCanvas(old: Canvas, change: Partial<Pick<Canvas, 'name' | 'enabled' | 'graph'>>): Promise<Canvas> {
  const next = { ...old, ...change, updatedAt: Date.now() };
  next.event = startOf(next.graph).data.event;
  // 刚开启或改了时间时从现在算起，不补发已经过去的那次
  const restart = (next.enabled && !old.enabled) || cronOf(next.graph) !== cronOf(old.graph);
  await db.execute(
    `UPDATE bot_canvases SET name = ?, enabled = ?, event = ?, graph = ?, updated_at = ?${restart ? ', last_run_at = ?' : ''} WHERE id = ? AND owner_id = ?`,
    [
      next.name,
      next.enabled ? 1 : 0,
      next.event,
      JSON.stringify(next.graph),
      next.updatedAt,
      ...(restart ? [next.updatedAt] : []),
      old.id,
      old.ownerId,
    ],
  );
  return next;
}

/** 主人的一张定时画布，不知道是哪个机器人时用 */
export async function getTimedCanvas(id: string, ownerId: string): Promise<Canvas | null> {
  return (await orNone(query("id = ? AND owner_id = ? AND event = 'time'", [id, ownerId])))[0] ?? null;
}

export async function deleteCanvas(id: string, ownerId: string): Promise<void> {
  await db.execute('DELETE FROM bot_canvases WHERE id = ? AND owner_id = ?', [id, ownerId]);
}

/** 通知会发到这个群：同事在群里议论时，不能当成客人回答 */
const notifies = ({ graph }: Canvas, groupId: string) =>
  graph.nodes.some(({ data }) => (data.kind === 'notify' || data.kind === 'human' || data.kind === 'forward') && data.to.type === 'group' && data.to.id.trim() === groupId);

/** 收到事件时要运行的画布，变成引擎认识的流程。bot 是收到事件的机器人，groupId 是事件所在的群 */
export async function loadCanvasFlows(ownerId: string, bot: { id: string; platform: string }, groupId?: string): Promise<{ flows: Flow[]; jobs: Job[]; triggers: Trigger[]; /** 只约时间、不回话的流程 */ plans: Set<string> }> {
  const canvases = (await orNone(query("owner_id = ? AND bot_id = ? AND enabled = 1 AND event <> 'time'", [ownerId, bot.id])))
    .filter((c) => c.event !== 'message' || !groupId || !notifies(c, String(groupId)));
  const compiled = canvases.flatMap((c) => compileCanvas(c, bot.platform) ?? []);
  return {
    flows: compiled.map((c) => c.flow),
    jobs: compiled.map((c) => c.job),
    triggers: compiled.map((c) => c.trigger),
    plans: new Set(canvases.filter((c) => onlyPlans(c.graph)).map((c) => c.id)),
  };
}

export const listTimedCanvases = () => orNone(query("event = 'time' AND enabled = 1", []));

/** 同一次到点只让一个检查进程运行 */
export async function claimTimedRun(canvas: Canvas, at: number): Promise<boolean> {
  const { changes } = await db.execute('UPDATE bot_canvases SET last_run_at = ? WHERE id = ? AND COALESCE(last_run_at, 0) = ?', [
    at,
    canvas.id,
    canvas.lastRunAt ?? 0,
  ]);
  return changes > 0;
}
