import { createHash } from 'node:crypto';
import { db } from '@/lib/data-layer';
import {
  sqlUpsertAdapter,
  sqlUpsertBot,
  sqlUpsertFlow,
  sqlUpsertJob,
  sqlUpsertLlmAgent,
  sqlUpsertLlmSkill,
  sqlUpsertLlmTool,
  sqlUpsertSystemRole,
  sqlUpsertTrigger,
} from '@/lib/database/sql-upsert';
import {
  BotConfig,
  AdapterConfig,
  Flow,
  Job,
  Step,
  StepType,
  Trigger,
  LlmAgent,
  LlmSkill,
  LlmTool,
  LlmVendorModel,
  LlmVendorProfile,
  LlmMcpServer,
  ScheduledTask,
  ScheduledTaskRun,
} from '@/types';
import { SYSTEM_ROLES, User, Role } from '@/types/auth';
import { getKvRedis } from '@/lib/kv/kv-runtime';
import { generateId } from '@/lib/shared/utils';
import { verifyPassword } from '@/lib/auth/password-hash';
import { encryptAgentApiKey, decryptAgentApiKey } from '@/lib/crypto/agent-key-crypto';
import { parseVendorProfileExtraJson, type LlmVendorHttpOptions } from '@/llm/vendor-http-options';
import { normalizeTriggerScope } from '@/lib/trigger/trigger-scope';
import type { TriggerScope } from '@/types';
import { getSqlDialect } from '@/lib/database/sql-dialect';
import { openJson, openString, sealJson, sealString } from '@/lib/crypto/secret-box';
import { PRESET_LIBRARY_OWNER_ID } from '@/lib/preset-library';
import { parseAgentMemoryFromExtra } from '@/lib/llm/agent-memory-config';
import {
  getManagedLlmSettings,
  isManagedModelRef,
  stripManagedModelPrefix,
} from '@/lib/billing/managed-llm-settings';

// ==================== 归属校验 ====================
export class OwnershipError extends Error {
  constructor(entity: string) {
    super(`${entity} 已属于其他用户`);
    this.name = 'OwnershipError';
  }
}

function normalizeOwner(value: unknown): string | null {
  const owner = value == null ? '' : String(value).trim();
  return owner || null;
}

/** 写入会按编号覆盖已有行，所以先确认归属没有变化；全局数据也不能被某个用户认领 */
async function assertSameOwner(
  table: 'bots' | 'flows' | 'triggers' | 'jobs',
  id: string,
  ownerId: string | null | undefined
): Promise<void> {
  const row = await db.queryOne<{ owner_id: string | null }>(
    `SELECT owner_id FROM ${table} WHERE id = ?`,
    [id]
  );
  if (row && normalizeOwner(row.owner_id) !== normalizeOwner(ownerId)) {
    throw new OwnershipError(`${table}/${id}`);
  }
}

/**
 * 只更新已有的行，归属必须一致；行已被删除时返回 false。
 * 修改接口用它而不用 save*：后者会把刚删除的行重新建出来，绕过数量上限。
 */
async function updateOwned(
  table: 'bots' | 'flows' | 'triggers' | 'jobs',
  id: string,
  ownerId: string | null | undefined,
  values: Record<string, unknown>
): Promise<boolean> {
  const owner = normalizeOwner(ownerId);
  const columns = { ...values, updated_at: new Date().toISOString() };
  const r = await db.execute(
    `UPDATE ${table} SET ${Object.keys(columns).map((c) => `${c} = ?`).join(', ')}
     WHERE id = ? AND ${owner ? 'owner_id = ?' : "(owner_id IS NULL OR owner_id = '')"}`,
    [...Object.values(columns), id, ...(owner ? [owner] : [])]
  );
  return r.changes > 0;
}

// ==================== Bot 操作 ====================
function mapBotRow(row: any): BotConfig {
  let config: Record<string, unknown> = {};
  let configUnreadable = false;
  try {
    config = openJson(row.config, `bots:${row.id}`);
  } catch {
    // 一行读不出来不能让整个列表失败，也要允许重新填写或删除
    configUnreadable = true;
    console.error(`[Bots] 无法读取机器人 ${row.id} 的配置，加密密钥可能已更换，请重新填写`);
  }
  return {
    id: row.id,
    platform: row.platform,
    name: row.name,
    enabled: row.enabled === 1,
    config,
    ...(configUnreadable ? { configUnreadable } : {}),
    ownerId: row.owner_id || undefined,
    ...(row.plan_paused_at ? { planPausedAt: Number(row.plan_paused_at) } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** 不传 ownerId 会返回所有用户的机器人（含 token），只能用于平台内部任务 */
export async function getBots(ownerId?: string): Promise<BotConfig[]> {
  const sql = ownerId
    ? 'SELECT * FROM bots WHERE owner_id = ? ORDER BY created_at DESC'
    : 'SELECT * FROM bots ORDER BY created_at DESC';
  const rows = await db.query<any>(sql, ownerId ? [ownerId] : []);
  return rows.map(mapBotRow);
}

export async function getBot(id: string): Promise<BotConfig | null> {
  const row = await db.queryOne<any>('SELECT * FROM bots WHERE id = ?', [id]);
  return row ? mapBotRow(row) : null;
}

/** 不传 ownerId 会返回所有用户的机器人（含 token），只能用于平台内部任务 */
export async function getBotsByPlatform(platform: string, ownerId?: string): Promise<BotConfig[]> {
  const sql = ownerId
    ? 'SELECT * FROM bots WHERE platform = ? AND owner_id = ? ORDER BY created_at DESC'
    : 'SELECT * FROM bots WHERE platform = ? ORDER BY created_at DESC';
  const rows = await db.query<any>(sql, ownerId ? [platform, ownerId] : [platform]);
  return rows.map(mapBotRow);
}

/** 控制台页面用：自己的机器人；没有归属的旧数据只给管理员 */
export async function listBotsForConsole(
  userId: string,
  includeUnowned: boolean,
  platform?: string
): Promise<BotConfig[]> {
  const owner = includeUnowned ? "(owner_id = ? OR owner_id IS NULL OR owner_id = '')" : 'owner_id = ?';
  const rows = await db.query<any>(
    `SELECT * FROM bots WHERE ${owner}${platform ? ' AND platform = ?' : ''} ORDER BY created_at DESC`,
    platform ? [userId, platform] : [userId]
  );
  return rows.map(mapBotRow);
}

export async function saveBot(bot: BotConfig): Promise<void> {
  await assertSameOwner('bots', bot.id, bot.ownerId);
  const now = new Date().toISOString();
  await db.execute(sqlUpsertBot(), [
    bot.id,
    bot.platform,
    bot.name,
    bot.enabled ? 1 : 0,
    sealJson(bot.config, `bots:${bot.id}`),
    bot.ownerId || null,
    now,
    now,
  ]);
}

export async function updateBot(bot: BotConfig): Promise<boolean> {
  return updateOwned('bots', bot.id, bot.ownerId, {
    name: bot.name,
    enabled: bot.enabled ? 1 : 0,
    // 配置还没重新填写时保留存库的密文，换回原来的密钥后仍能读取
    ...(bot.configUnreadable ? {} : { config: sealJson(bot.config, `bots:${bot.id}`) }),
  });
}

/** 把没有归属的机器人交给某个用户，之后它会执行该用户的流程；已有归属时返回 false */
export async function claimUnownedBot(id: string, userId: string): Promise<boolean> {
  const r = await db.execute(
    "UPDATE bots SET owner_id = ? WHERE id = ? AND (owner_id IS NULL OR owner_id = '')",
    [userId, id]
  );
  return r.changes > 0;
}

export type OwnedResource = 'bots' | 'flows' | 'triggers' | 'jobs' | 'scheduled_tasks';

export async function countOwned(resource: OwnedResource, ownerId: string): Promise<number> {
  // 画布和流程、自动消息和定时消息各共用一个上限；刚升级、还没执行数据库迁移时没有这些表
  const sharing =
    resource === 'flows' || resource === 'scheduled_tasks'
      ? await db
          .queryOne<{ n: number }>(`SELECT COUNT(*) AS n FROM ${resource === 'flows' ? 'bot_canvases' : 'notices'} WHERE owner_id = ?`, [ownerId])
          .catch(() => null)
      : null;
  const row = await db.queryOne<{ n: number }>(
    `SELECT COUNT(*) AS n FROM ${resource} WHERE owner_id = ?`,
    [ownerId]
  );
  return Number(row?.n ?? 0) + Number(sharing?.n ?? 0);
}

export async function deleteBot(id: string): Promise<void> {
  await db.execute('DELETE FROM bots WHERE id = ?', [id]);
}

// ==================== Adapter 操作 ====================
export async function getAdapters(): Promise<AdapterConfig[]> {
  const rows = await db.query<any>('SELECT * FROM adapters ORDER BY created_at DESC');
  return rows.map(row => ({
    platform: row.platform,
    name: row.name,
    description: row.description,
    enabled: row.enabled === 1,
    config: openJson(row.config, `adapters:${row.platform}`),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

export async function getAdapter(platform: string): Promise<AdapterConfig | null> {
  const row = await db.queryOne<any>('SELECT * FROM adapters WHERE platform = ?', [platform]);
  if (!row) return null;
  return {
    platform: row.platform,
    name: row.name,
    description: row.description,
    enabled: row.enabled === 1,
    config: openJson(row.config, `adapters:${row.platform}`),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function saveAdapter(adapter: AdapterConfig): Promise<void> {
  const now = new Date().toISOString();
  await db.execute(sqlUpsertAdapter(), [
    adapter.platform,
    adapter.name,
    adapter.description,
    adapter.enabled ? 1 : 0,
    sealJson(adapter.config, `adapters:${adapter.platform}`),
    now,
    now,
  ]);
}

export async function deleteAdapter(platform: string): Promise<void> {
  await db.execute('DELETE FROM adapters WHERE platform = ?', [platform]);
}

// ==================== Flow 操作 ====================
function mapFlowTargetKind(row: { target_kind?: unknown }): Flow['targetKind'] {
  return String(row.target_kind ?? '') === 'agent' ? 'agent' : 'job';
}

function rowOwnerId(row: { owner_id?: unknown }): string | null {
  if (row.owner_id == null || row.owner_id === '') return null;
  return String(row.owner_id);
}

/** 主库 `created_at`/`updated_at` 多为 ISO 8601 文本；规范为毫秒时间戳以通过 Zod 与类型定义 */
function rowTimestampMs(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim()) {
    const ms = Date.parse(v);
    if (!Number.isNaN(ms)) return ms;
  }
  return Date.now();
}

async function assembleFlow(row: Record<string, unknown>): Promise<Flow> {
  const id = String(row.id);
  const [triggers, jobs] = await Promise.all([
    db.query<any>('SELECT trigger_id FROM flow_triggers WHERE flow_id = ?', [id]),
    db.query<any>('SELECT job_id FROM flow_jobs WHERE flow_id = ? ORDER BY job_order', [id]),
  ]);
  return toFlow(row, triggers, jobs);
}

function toFlow(row: Record<string, unknown>, triggers: any[], jobs: any[]): Flow {
  const id = String(row.id);
  const haltRaw = row.halt_lower_priority;
  const haltLowerPriorityAfterMatch =
    haltRaw === 1 || haltRaw === true || haltRaw === '1';
  return {
    id,
    name: row.name as string,
    description: (row.description as string | null) ?? undefined,
    enabled: row.enabled === 1,
    eventType: row.event_type as Flow['eventType'],
    priority: (row.priority as number) || 0,
    triggerIds: triggers.map((t) => t.trigger_id),
    targetKind: mapFlowTargetKind(row),
    llmAgentId:
      row.llm_agent_id != null && row.llm_agent_id !== '' ? String(row.llm_agent_id) : null,
    jobIds: jobs.map((j) => j.job_id),
    haltLowerPriorityAfterMatch,
    ownerId: rowOwnerId(row),
    createdAt: rowTimestampMs(row.created_at),
    updatedAt: rowTimestampMs(row.updated_at),
  };
}

/** 按上级编号分组，组内保持查询结果的顺序 */
function groupRows(rows: any[], key: string): (id: unknown) => any[] {
  const groups = new Map<string, any[]>();
  for (const row of rows) {
    const id = String(row[key]);
    const group = groups.get(id);
    if (group) group.push(row);
    else groups.set(id, [row]);
  }
  return (id) => groups.get(String(id)) ?? [];
}

/** Webhook / 直发通道：加载全局流程，以及 Bot 归属用户自己的流程 */
export async function getFlowsForWebhookBot(botOwnerId?: string | null): Promise<Flow[]> {
  const where = `WHERE owner_id IS NULL${botOwnerId ? ' OR owner_id = ?' : ''}`;
  const args = botOwnerId ? [botOwnerId] : [];
  const ofFlows = `WHERE flow_id IN (SELECT id FROM flows ${where})`;
  // 每条消息都要读，数据库在别处时一条条查很慢，所以一次查齐
  const [rows, triggers, jobs] = await Promise.all([
    db.query<any>(`SELECT * FROM flows ${where} ORDER BY created_at DESC`, args),
    db.query<any>(`SELECT flow_id, trigger_id FROM flow_triggers ${ofFlows}`, args),
    db.query<any>(`SELECT flow_id, job_id FROM flow_jobs ${ofFlows} ORDER BY flow_id, job_order`, args),
  ]);
  const [triggersOf, jobsOf] = [groupRows(triggers, 'flow_id'), groupRows(jobs, 'flow_id')];
  return rows.map((row) => toFlow(row, triggersOf(row.id), jobsOf(row.id)));
}

/** 控制台：当前用户可见全局 + 自己创建的流程 */
export async function listFlowsForUser(userId: string, eventType?: string | null): Promise<Flow[]> {
  let sql =
    'SELECT * FROM flows WHERE (owner_id IS NULL OR owner_id = ?)';
  const args: unknown[] = [userId];
  if (eventType != null && eventType !== '') {
    sql += ' AND event_type = ?';
    args.push(eventType);
  }
  sql += ' ORDER BY priority DESC';
  const rows = await db.query<any>(sql, args as any[]);
  const flows: Flow[] = [];
  for (const row of rows) {
    flows.push(await assembleFlow(row));
  }
  return flows;
}

export async function getFlowForUser(id: string, userId: string): Promise<Flow | null> {
  const row = await db.queryOne<any>(
    'SELECT * FROM flows WHERE id = ? AND (owner_id IS NULL OR owner_id = ?)',
    [id, userId]
  );
  if (!row) return null;
  return assembleFlow(row);
}

/** 流程表里可以修改的列 */
function flowColumns(flow: Flow): Record<string, unknown> {
  const isAgent = flow.targetKind === 'agent';
  return {
    name: flow.name,
    description: flow.description,
    enabled: flow.enabled ? 1 : 0,
    event_type: flow.eventType,
    priority: flow.priority,
    target_kind: isAgent ? 'agent' : 'job',
    llm_agent_id: (isAgent && String(flow.llmAgentId ?? '').trim()) || null,
    halt_lower_priority: flow.haltLowerPriorityAfterMatch ? 1 : 0,
  };
}

async function replaceFlowRelations(flow: Flow): Promise<void> {
  await db.execute('DELETE FROM flow_triggers WHERE flow_id = ?', [flow.id]);
  for (const triggerId of flow.triggerIds) {
    await db.execute('INSERT INTO flow_triggers (flow_id, trigger_id) VALUES (?, ?)', [
      flow.id,
      triggerId,
    ]);
  }

  await db.execute('DELETE FROM flow_jobs WHERE flow_id = ?', [flow.id]);
  const jobIds = flow.targetKind === 'agent' ? [] : flow.jobIds;
  for (let i = 0; i < jobIds.length; i++) {
    await db.execute('INSERT INTO flow_jobs (flow_id, job_id, job_order) VALUES (?, ?, ?)', [
      flow.id,
      jobIds[i],
      i,
    ]);
  }
}

export async function saveFlow(flow: Flow): Promise<void> {
  await assertSameOwner('flows', flow.id, flow.ownerId);
  const now = new Date().toISOString();
  const c = flowColumns(flow);

  await db.execute(sqlUpsertFlow(), [
    flow.id,
    c.name,
    c.description,
    c.enabled,
    c.event_type,
    c.priority,
    c.target_kind,
    c.llm_agent_id,
    normalizeOwner(flow.ownerId),
    c.halt_lower_priority,
    now,
    now,
  ]);
  await replaceFlowRelations(flow);
}

export async function updateFlow(flow: Flow): Promise<boolean> {
  if (!(await updateOwned('flows', flow.id, flow.ownerId, flowColumns(flow)))) return false;
  await replaceFlowRelations(flow);
  return true;
}

/**
 * 校验流程引用的触发器和作业存在，并且流程归属者可以使用：自己的、全局的，或预设作业。
 * 全局流程（ownerId 为空）只能引用全局数据和预设。不可用的按不存在处理，不透露别人的数据。
 */
export async function validateFlowRelationIds(
  triggerIds: string[],
  jobIds: string[],
  ownerId: string | null,
): Promise<{ missingTriggerIds: string[]; missingJobIds: string[] }> {
  const missingTriggerIds: string[] = [];
  for (const id of triggerIds) {
    const row = await db.queryOne<{ id: string }>(
      'SELECT id FROM triggers WHERE id = ? AND (owner_id IS NULL OR owner_id = ?)',
      [id, ownerId]
    );
    if (!row) missingTriggerIds.push(id);
  }
  const missingJobIds: string[] = [];
  for (const id of jobIds) {
    const row = await db.queryOne<{ id: string }>(
      'SELECT id FROM jobs WHERE id = ? AND (owner_id IS NULL OR owner_id = ? OR owner_id = ?)',
      [id, ownerId, PRESET_LIBRARY_OWNER_ID]
    );
    if (!row) missingJobIds.push(id);
  }
  return { missingTriggerIds, missingJobIds };
}

/** 按归属删除；ownerId 为空时只删除全局数据，调用前须确认是管理员 */
async function deleteOwned(
  table: 'flows' | 'triggers' | 'jobs',
  id: string,
  ownerId: string | null | undefined
): Promise<void> {
  const owner = normalizeOwner(ownerId);
  if (owner) await db.execute(`DELETE FROM ${table} WHERE id = ? AND owner_id = ?`, [id, owner]);
  else await db.execute(`DELETE FROM ${table} WHERE id = ? AND owner_id IS NULL`, [id]);
}

export async function deleteFlow(id: string, ownerId: string | null | undefined): Promise<void> {
  await deleteOwned('flows', id, ownerId);
}

// ==================== Trigger 操作 ====================
function mapTriggerRow(row: any): Trigger {
  let scope: TriggerScope | undefined;
  if (row.scope_json && String(row.scope_json).trim()) {
    try {
      scope = normalizeTriggerScope(JSON.parse(String(row.scope_json)) as TriggerScope);
    } catch {
      scope = undefined;
    }
  }
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    enabled: row.enabled === 1,
    eventType: row.event_type,
    match: {
      type: row.match_type,
      pattern: row.match_pattern,
      ignoreCase: row.match_ignore_case === 1,
    },
    permission: {
      allowRoles: JSON.parse(row.permission_allow_roles || '[]'),
      allowEnvironments: JSON.parse(row.permission_allow_environments || '[]'),
      allowGroups: row.permission_allow_groups ? JSON.parse(row.permission_allow_groups) : undefined,
      allowUsers: row.permission_allow_users ? JSON.parse(row.permission_allow_users) : undefined,
      denyGroups: row.permission_deny_groups ? JSON.parse(row.permission_deny_groups) : undefined,
      denyUsers: row.permission_deny_users ? JSON.parse(row.permission_deny_users) : undefined,
    },
    ...(scope ? { scope } : {}),
    ownerId: rowOwnerId(row),
    createdAt: rowTimestampMs(row.created_at),
    updatedAt: rowTimestampMs(row.updated_at),
  };
}

export async function getTriggersForWebhookBot(botOwnerId?: string | null): Promise<Trigger[]> {
  const rows = botOwnerId
    ? await db.query<any>(
        'SELECT * FROM triggers WHERE owner_id IS NULL OR owner_id = ? ORDER BY created_at DESC',
        [botOwnerId]
      )
    : await db.query<any>('SELECT * FROM triggers WHERE owner_id IS NULL ORDER BY created_at DESC');
  return rows.map(mapTriggerRow);
}

export async function listTriggersForUser(userId: string, eventType?: string | null): Promise<Trigger[]> {
  let sql =
    'SELECT * FROM triggers WHERE (owner_id IS NULL OR owner_id = ?)';
  const args: unknown[] = [userId];
  if (eventType != null && eventType !== '') {
    sql += ' AND event_type = ?';
    args.push(eventType);
  }
  sql += ' ORDER BY created_at DESC';
  const rows = await db.query<any>(sql, args as any[]);
  return rows.map(mapTriggerRow);
}

export async function getTriggerForUser(id: string, userId: string): Promise<Trigger | null> {
  const row = await db.queryOne<any>(
    'SELECT * FROM triggers WHERE id = ? AND (owner_id IS NULL OR owner_id = ?)',
    [id, userId]
  );
  if (!row) return null;
  return mapTriggerRow(row);
}

/** 触发器表里可以修改的列，顺序与 sqlUpsertTrigger 的参数一致 */
function triggerColumns(trigger: Trigger): Record<string, unknown> {
  const json = (value: unknown) => (value ? JSON.stringify(value) : null);
  return {
    name: trigger.name,
    description: trigger.description,
    enabled: trigger.enabled ? 1 : 0,
    event_type: trigger.eventType,
    match_type: trigger.match.type,
    match_pattern: trigger.match.pattern,
    match_ignore_case: trigger.match.ignoreCase ? 1 : 0,
    permission_allow_roles: JSON.stringify(trigger.permission.allowRoles),
    permission_allow_environments: JSON.stringify(trigger.permission.allowEnvironments),
    permission_allow_groups: json(trigger.permission.allowGroups),
    permission_allow_users: json(trigger.permission.allowUsers),
    permission_deny_groups: json(trigger.permission.denyGroups),
    permission_deny_users: json(trigger.permission.denyUsers),
    scope_json: json(normalizeTriggerScope(trigger.scope)),
  };
}

export async function saveTrigger(trigger: Trigger): Promise<void> {
  await assertSameOwner('triggers', trigger.id, trigger.ownerId);
  const now = new Date().toISOString();
  await db.execute(sqlUpsertTrigger(), [
    trigger.id,
    ...Object.values(triggerColumns(trigger)),
    normalizeOwner(trigger.ownerId),
    now,
    now,
  ]);
}

export async function updateTrigger(trigger: Trigger): Promise<boolean> {
  return updateOwned('triggers', trigger.id, trigger.ownerId, triggerColumns(trigger));
}

export async function deleteTrigger(id: string, ownerId: string | null | undefined): Promise<void> {
  await deleteOwned('triggers', id, ownerId);
}

// ==================== Job 操作 ====================
async function assembleJob(row: Record<string, unknown>): Promise<Job> {
  const id = String(row.id);
  return toJob(row, await db.query<any>('SELECT * FROM steps WHERE job_id = ? ORDER BY step_order', [id]));
}

function toJob(row: Record<string, unknown>, steps: any[]): Job {
  return {
    id: String(row.id),
    name: row.name as string,
    description: row.description as string | undefined,
    enabled: row.enabled === 1,
    steps: steps.map((s) => ({
      id: s.id,
      type: s.type,
      name: s.name,
      description: s.description,
      config: JSON.parse(s.config || '{}'),
      order: s.step_order,
    })),
    ownerId: rowOwnerId(row),
    createdAt: rowTimestampMs(row.created_at),
    updatedAt: rowTimestampMs(row.updated_at),
  };
}

export async function getJobsForWebhookBot(botOwnerId?: string | null): Promise<Job[]> {
  const where = `WHERE owner_id IS NULL OR owner_id = ?${botOwnerId ? ' OR owner_id = ?' : ''}`;
  const args = botOwnerId ? [PRESET_LIBRARY_OWNER_ID, botOwnerId] : [PRESET_LIBRARY_OWNER_ID];
  const [rows, steps] = await Promise.all([
    db.query<any>(`SELECT * FROM jobs ${where} ORDER BY created_at DESC`, args),
    db.query<any>(`SELECT * FROM steps WHERE job_id IN (SELECT id FROM jobs ${where}) ORDER BY job_id, step_order`, args),
  ]);
  const stepsOf = groupRows(steps, 'job_id');
  return rows.map((row) => toJob(row, stepsOf(row.id)));
}

/** Webhook 一次并行加载 flows / jobs / triggers，减少往返 */
export async function getWebhookFlowRuntimeSnapshot(botOwnerId?: string | null): Promise<{
  flows: Flow[];
  jobs: Job[];
  triggers: Trigger[];
}> {
  const [flows, jobs, triggers] = await Promise.all([
    getFlowsForWebhookBot(botOwnerId),
    getJobsForWebhookBot(botOwnerId),
    getTriggersForWebhookBot(botOwnerId),
  ]);
  return { flows, jobs, triggers };
}

export async function listJobsForUser(userId: string): Promise<Job[]> {
  const rows = await db.query<any>(
    'SELECT * FROM jobs WHERE (owner_id IS NULL OR owner_id = ? OR owner_id = ?) ORDER BY created_at DESC',
    [userId, PRESET_LIBRARY_OWNER_ID]
  );
  const jobs: Job[] = [];
  for (const row of rows) {
    jobs.push(await assembleJob(row));
  }
  return jobs;
}

export async function getJobForUser(id: string, userId: string): Promise<Job | null> {
  const row = await db.queryOne<any>(
    'SELECT * FROM jobs WHERE id = ? AND (owner_id IS NULL OR owner_id = ? OR owner_id = ?)',
    [id, userId, PRESET_LIBRARY_OWNER_ID]
  );
  if (!row) return null;
  return assembleJob(row);
}

export async function saveJob(job: Job): Promise<void> {
  await assertSameOwner('jobs', job.id, job.ownerId);
  const now = new Date().toISOString();
  await db.execute(sqlUpsertJob(), [
    job.id,
    job.name,
    job.description,
    job.enabled ? 1 : 0,
    normalizeOwner(job.ownerId),
    now,
    now,
  ]);
  await replaceJobSteps(job);
}

export async function updateJob(job: Job): Promise<boolean> {
  const updated = await updateOwned('jobs', job.id, job.ownerId, {
    name: job.name,
    description: job.description,
    enabled: job.enabled ? 1 : 0,
  });
  if (updated) await replaceJobSteps(job);
  return updated;
}

async function replaceJobSteps(job: Job): Promise<void> {
  const now = new Date().toISOString();
  await db.execute('DELETE FROM steps WHERE job_id = ?', [job.id]);
  
  // 插入新 steps；编号由客户端给出，和其他作业重复时换一个
  for (const step of job.steps) {
    const taken = await db.queryOne<{ id: string }>('SELECT id FROM steps WHERE id = ?', [
      step.id ?? '',
    ]);
    const stepId = !step.id || taken ? generateId() : step.id;
    await db.execute(
      `INSERT INTO steps (id, job_id, type, name, description, config, step_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [stepId, job.id, step.type, step.name, step.description, JSON.stringify(step.config), step.order, now, now]
    );
  }
}

export async function deleteJob(id: string, ownerId: string | null | undefined): Promise<void> {
  await deleteOwned('jobs', id, ownerId);
}

// ==================== 定时任务（绑定 Job + Bot + Cron）====================
function rowToScheduledTask(row: Record<string, unknown>): ScheduledTask {
  return {
    id: String(row.id),
    name: row.name as string,
    description: (row.description as string) || undefined,
    enabled: row.enabled === 1,
    ownerId: String(row.owner_id),
    jobId: String(row.job_id),
    botId: String(row.bot_id),
    cronExpr: String(row.cron_expr),
    timezone: (row.timezone as string) || 'UTC',
    lastRunAt: row.last_run_at != null ? Number(row.last_run_at) : null,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export async function listScheduledTasksForUser(userId: string): Promise<ScheduledTask[]> {
  const rows = await db.query<any>(
    'SELECT * FROM scheduled_tasks WHERE owner_id = ? ORDER BY created_at DESC',
    [userId],
  );
  return rows.map(rowToScheduledTask);
}

export async function listEnabledScheduledTasks(): Promise<ScheduledTask[]> {
  const rows = await db.query<any>('SELECT * FROM scheduled_tasks WHERE enabled = 1', []);
  return rows.map(rowToScheduledTask);
}

export async function getScheduledTaskForUser(id: string, userId: string): Promise<ScheduledTask | null> {
  const row = await db.queryOne<any>(
    'SELECT * FROM scheduled_tasks WHERE id = ? AND owner_id = ?',
    [id, userId],
  );
  if (!row) return null;
  return rowToScheduledTask(row);
}

export async function insertScheduledTask(task: ScheduledTask): Promise<void> {
  if (getSqlDialect() === 'mysql') {
    await db.execute(
      `INSERT INTO scheduled_tasks (id, name, description, enabled, owner_id, job_id, bot_id, cron_expr, timezone, last_run_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        task.id,
        task.name,
        task.description ?? null,
        task.enabled ? 1 : 0,
        task.ownerId,
        task.jobId,
        task.botId,
        task.cronExpr,
        task.timezone,
        task.lastRunAt,
        task.createdAt,
        task.updatedAt,
      ],
    );
    return;
  }
  await db.execute(
    `INSERT INTO scheduled_tasks (id, name, description, enabled, owner_id, job_id, bot_id, cron_expr, timezone, last_run_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      task.id,
      task.name,
      task.description ?? null,
      task.enabled ? 1 : 0,
      task.ownerId,
      task.jobId,
      task.botId,
      task.cronExpr,
      task.timezone,
      task.lastRunAt,
      task.createdAt,
      task.updatedAt,
    ],
  );
}

/** restart：刚开启或改了时间时从现在算起，不补发已经过去的那次 */
export async function updateScheduledTaskForUser(task: ScheduledTask, userId: string, restart = false): Promise<boolean> {
  const now = Date.now();
  const r = await db.execute(
    `UPDATE scheduled_tasks SET name = ?, description = ?, enabled = ?, job_id = ?, bot_id = ?, cron_expr = ?, timezone = ?, updated_at = ?${restart ? ', last_run_at = ?' : ''}
     WHERE id = ? AND owner_id = ?`,
    [
      task.name,
      task.description ?? null,
      task.enabled ? 1 : 0,
      task.jobId,
      task.botId,
      task.cronExpr,
      task.timezone,
      now,
      ...(restart ? [now] : []),
      task.id,
      userId,
    ],
  );
  return (r.changes ?? 0) > 0;
}

export async function deleteScheduledTaskForUser(id: string, userId: string): Promise<void> {
  await db.execute('DELETE FROM scheduled_tasks WHERE id = ? AND owner_id = ?', [id, userId]);
}

/**
 * tick 执行前先占用本次触发：同一任务被两次 tick 同时读到时，只有一次能执行。
 * 不校验 owner（仅内部路由调用）。
 */
export async function claimScheduledTaskRun(
  id: string,
  previousRunAt: number | null,
  at: number,
): Promise<boolean> {
  const r = await db.execute(
    'UPDATE scheduled_tasks SET last_run_at = ? WHERE id = ? AND COALESCE(last_run_at, 0) = ?',
    [at, id, previousRunAt ?? 0],
  );
  return r.changes > 0;
}

const SCHED_TASK_RUN_ERR_MAX = 2000;

function rowToScheduledTaskRun(row: Record<string, unknown>): ScheduledTaskRun {
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    ownerId: String(row.owner_id),
    traceId: row.trace_id != null ? String(row.trace_id) : undefined,
    startedAt: Number(row.started_at),
    finishedAt: row.finished_at != null ? Number(row.finished_at) : null,
    outcome: row.outcome as ScheduledTaskRun['outcome'],
    errorMessage: row.error_message != null ? String(row.error_message) : undefined,
  };
}

/** Cron tick 开始时插入（outcome=running）；失败应记录日志且不影响执行主流程 */
export async function insertScheduledTaskRun(input: {
  id: string;
  taskId: string;
  ownerId: string;
  traceId: string;
  startedAt: number;
}): Promise<void> {
  await db.execute(
    `INSERT INTO scheduled_task_runs (id, task_id, owner_id, trace_id, started_at, finished_at, outcome, error_message)
     VALUES (?, ?, ?, ?, ?, NULL, 'running', NULL)`,
    [input.id, input.taskId, input.ownerId, input.traceId, input.startedAt],
  );
}

export async function finishScheduledTaskRun(
  id: string,
  end: { finishedAt: number; outcome: Exclude<ScheduledTaskRun['outcome'], 'running'>; errorMessage?: string },
): Promise<void> {
  const msg = end.outcome !== 'ok' && end.errorMessage ? end.errorMessage.slice(0, SCHED_TASK_RUN_ERR_MAX) : null;
  await db.execute(
    `UPDATE scheduled_task_runs SET finished_at = ?, outcome = ?, error_message = ? WHERE id = ?`,
    [end.finishedAt, end.outcome, msg, id],
  );
}

export async function listScheduledTaskRunsForTask(
  taskId: string,
  userId: string,
  limit: number,
): Promise<ScheduledTaskRun[]> {
  const lim = Math.min(Math.max(1, Math.trunc(limit) || 30), 100);
  const rows = await db.query<Record<string, unknown>>(
    `SELECT * FROM scheduled_task_runs WHERE task_id = ? AND owner_id = ? ORDER BY started_at DESC LIMIT ${lim}`,
    [taskId, userId],
  );
  return rows.map(rowToScheduledTaskRun);
}

/** 每条定时任务最近一次的结果，键是任务编号 */
export async function listLatestTaskRuns(userId: string): Promise<Map<string, ScheduledTaskRun>> {
  const rows = await db.query<Record<string, unknown>>(
    `SELECT r.* FROM scheduled_tasks t
     JOIN scheduled_task_runs r ON r.task_id = t.id AND r.started_at = (SELECT MAX(x.started_at) FROM scheduled_task_runs x WHERE x.task_id = t.id)
     WHERE t.owner_id = ?`,
    [userId],
  );
  return new Map(rows.map(rowToScheduledTaskRun).map((run) => [run.taskId, run]));
}

// ==================== User 操作 ====================

function mapUserRow(row: Record<string, unknown>, roleIds: string[]): User {
  return {
    id: String(row.id),
    username: row.username != null && String(row.username) !== '' ? String(row.username) : undefined,
    email: row.email != null && String(row.email) !== '' ? String(row.email) : undefined,
    name: String(row.name),
    image: row.image != null && String(row.image) !== '' ? String(row.image) : undefined,
    isActive: row.is_active === 1,
    emailVerified: row.email_verified != null ? String(row.email_verified) : undefined,
    roleIds,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    lastLoginAt: row.last_login_at != null ? String(row.last_login_at) : undefined,
    onboardingCompletedAt:
      row.onboarding_completed_at != null ? Number(row.onboarding_completed_at) : null,
  };
}

/** 有没有能用密码登录的管理员。没有时允许凭安装密钥创建一个（首次安装，或管理员账号丢失） */
export async function hasEmergencyAdmin(exceptUserId = ''): Promise<boolean> {
  const row = await db.queryOne(
    `SELECT 1 AS v FROM users u JOIN user_roles r ON r.user_id = u.id
     WHERE r.role_id = 'super_admin' AND u.is_active = 1 AND u.password_hash <> ''
       AND u.id <> ? AND u.id <> ? LIMIT 1`,
    [PRESET_LIBRARY_OWNER_ID, exceptUserId],
  );
  return row != null;
}

/** 不含「预设资源库」，它是占位账号 */
export async function getUsers(): Promise<User[]> {
  const rows = await db.query<any>("SELECT * FROM users WHERE id <> '__preset__' ORDER BY created_at DESC");
  const users: User[] = [];

  for (const row of rows) {
    const roles = await db.query<any>('SELECT role_id FROM user_roles WHERE user_id = ?', [row.id]);
    users.push(mapUserRow(row, roles.map((r: { role_id: string }) => r.role_id)));
  }

  return users;
}

export async function getUser(id: string): Promise<User | null> {
  const row = await db.queryOne<any>('SELECT * FROM users WHERE id = ?', [id]);
  if (!row) return null;

  const roles = await db.query<any>('SELECT role_id FROM user_roles WHERE user_id = ?', [id]);

  return mapUserRow(row, roles.map((r: { role_id: string }) => r.role_id));
}

export async function getUserByEmail(email: string): Promise<User | null> {
  const row = await db.queryOne<any>('SELECT * FROM users WHERE email = ?', [email]);
  if (!row) return null;

  const roles = await db.query<any>('SELECT role_id FROM user_roles WHERE user_id = ?', [row.id]);

  return mapUserRow(row, roles.map((r: { role_id: string }) => r.role_id));
}

export async function getUserByUsername(username: string): Promise<User | null> {
  const row = await db.queryOne<any>('SELECT * FROM users WHERE username = ?', [
    username.trim().toLowerCase(),
  ]);
  if (!row) return null;

  const roles = await db.query<any>('SELECT role_id FROM user_roles WHERE user_id = ?', [row.id]);

  return mapUserRow(row, roles.map((r: { role_id: string }) => r.role_id));
}

/** 邮箱或用户名（均按小写匹配） */
export async function getUserByIdentifier(identifier: string): Promise<User | null> {
  const norm = identifier.trim().toLowerCase();
  if (!norm) return null;
  const row = await db.queryOne<any>(
    `SELECT * FROM users WHERE (email IS NOT NULL AND lower(email) = ?) OR (username IS NOT NULL AND lower(username) = ?)`,
    [norm, norm],
  );
  if (!row) return null;

  const roles = await db.query<any>('SELECT role_id FROM user_roles WHERE user_id = ?', [row.id]);

  return mapUserRow(row, roles.map((r: { role_id: string }) => r.role_id));
}

export async function authenticateLocalCredentials(
  identifier: string,
  password: string,
): Promise<User | null> {
  const norm = identifier.trim().toLowerCase();
  if (!norm || !password) return null;
  const row = await db.queryOne<any>(
    `SELECT * FROM users WHERE (email IS NOT NULL AND lower(email) = ?) OR (username IS NOT NULL AND lower(username) = ?)`,
    [norm, norm],
  );
  if (!row || row.is_active !== 1) return null;
  const hash = row.password_hash as string | null | undefined;
  if (!hash) return null;
  const ok = await verifyPassword(password, hash);
  if (!ok) return null;

  const roles = await db.query<any>('SELECT role_id FROM user_roles WHERE user_id = ?', [row.id]);
  return mapUserRow(row, roles.map((r: { role_id: string }) => r.role_id));
}

/** 按 oauth_accounts 解析用户（唯一可信来源，便于扩展任意 OAuth provider） */
export async function getUserByOAuthProvider(
  provider: string,
  providerAccountId: string,
): Promise<User | null> {
  const row = await db.queryOne<any>(
    `SELECT u.* FROM users u
     INNER JOIN oauth_accounts o ON o.user_id = u.id
     WHERE o.provider = ? AND o.provider_account_id = ?`,
    [provider, providerAccountId],
  );
  if (!row) return null;

  const roles = await db.query<any>('SELECT role_id FROM user_roles WHERE user_id = ?', [row.id]);

  return mapUserRow(row, roles.map((r: { role_id: string }) => r.role_id));
}

export async function getUserByGithubId(githubId: string): Promise<User | null> {
  return getUserByOAuthProvider('github', githubId);
}

export async function getUserByGitlabId(gitlabId: string): Promise<User | null> {
  return getUserByOAuthProvider('gitlab', gitlabId);
}

/** 批量查询用户已绑定的 OAuth provider 名（如 github、gitlab） */
export async function listOAuthProvidersByUserIds(userIds: string[]): Promise<Map<string, Set<string>>> {
  const uniq = [...new Set(userIds.filter(Boolean))];
  const map = new Map<string, Set<string>>();
  for (const id of uniq) map.set(id, new Set());
  if (uniq.length === 0) return map;

  const placeholders = uniq.map(() => '?').join(',');
  const rows = await db.query<{ user_id: string; provider: string }>(
    `SELECT user_id, provider FROM oauth_accounts WHERE user_id IN (${placeholders})`,
    uniq,
  );
  for (const r of rows) {
    const s = map.get(r.user_id);
    if (s) s.add(r.provider);
  }
  return map;
}

export type OAuthAccountRow = {
  id: string;
  userId: string;
  provider: string;
  providerAccountId: string;
  email?: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
};

export async function getOAuthAccount(
  provider: string,
  providerAccountId: string,
): Promise<OAuthAccountRow | null> {
  const row = await db.queryOne<{
    id: string;
    user_id: string;
    provider: string;
    provider_account_id: string;
    email: string | null;
    metadata: string | null;
    created_at: string;
  }>(
    'SELECT * FROM oauth_accounts WHERE provider = ? AND provider_account_id = ?',
    [provider, providerAccountId],
  );
  if (!row) return null;
  let metadata: Record<string, unknown> | undefined;
  if (row.metadata) {
    try {
      metadata = JSON.parse(row.metadata) as Record<string, unknown>;
    } catch {
      metadata = undefined;
    }
  }
  return {
    id: row.id,
    userId: row.user_id,
    provider: row.provider,
    providerAccountId: row.provider_account_id,
    email: row.email ?? undefined,
    metadata,
    createdAt: row.created_at,
  };
}

export async function listOAuthAccountsForUser(userId: string): Promise<OAuthAccountRow[]> {
  const rows = await db.query<{
    id: string;
    user_id: string;
    provider: string;
    provider_account_id: string;
    email: string | null;
    metadata: string | null;
    created_at: string;
  }>('SELECT * FROM oauth_accounts WHERE user_id = ? ORDER BY created_at', [userId]);
  return rows.map((row) => {
    let metadata: Record<string, unknown> | undefined;
    if (row.metadata) {
      try {
        metadata = JSON.parse(row.metadata) as Record<string, unknown>;
      } catch {
        metadata = undefined;
      }
    }
    return {
      id: row.id,
      userId: row.user_id,
      provider: row.provider,
      providerAccountId: row.provider_account_id,
      email: row.email ?? undefined,
      metadata,
      createdAt: row.created_at,
    };
  });
}

export async function linkOAuthAccount(params: {
  userId: string;
  provider: string;
  providerAccountId: string;
  email?: string;
  metadata?: Record<string, unknown>;
}): Promise<OAuthAccountRow> {
  const id = generateId();
  const now = new Date().toISOString();
  const metaJson = params.metadata ? JSON.stringify(params.metadata) : null;
  await db.execute(
    `INSERT INTO oauth_accounts (id, user_id, provider, provider_account_id, email, metadata, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      params.userId,
      params.provider,
      params.providerAccountId,
      params.email ?? null,
      metaJson,
      now,
    ],
  );
  const acc = await getOAuthAccount(params.provider, params.providerAccountId);
  if (!acc) throw new Error('linkOAuthAccount: insert failed');
  return acc;
}

/** 记录第三方账号被停用的时间（Unix 秒）；没有绑定过这个账号时返回 false */
export async function revokeOAuthSessions(
  provider: string,
  providerAccountId: string,
  revokedAt: number
): Promise<boolean> {
  // 读出来到写回去之间内容可能变了，变了就重来，不能互相盖掉
  for (let i = 0; i < 5; i++) {
    const row = await db.queryOne<{ id: string; metadata: string | null }>(
      'SELECT id, metadata FROM oauth_accounts WHERE provider = ? AND provider_account_id = ?',
      [provider, providerAccountId],
    );
    if (!row) return false;
    const metadata = row.metadata ? JSON.parse(row.metadata) : {};
    // 通知可能重复或晚到，只保留最晚的时间
    if (revokedAt <= Number(metadata.sessionsRevokedAt ?? 0)) return true;
    const json = JSON.stringify({ ...metadata, sessionsRevokedAt: revokedAt });
    const { changes } =
      row.metadata === null
        ? await db.execute('UPDATE oauth_accounts SET metadata = ? WHERE id = ? AND metadata IS NULL', [json, row.id])
        : await db.execute('UPDATE oauth_accounts SET metadata = ? WHERE id = ? AND metadata = ?', [json, row.id, row.metadata]);
    if (changes > 0) return true;
  }
  // 报错后，对方会再通知一次
  throw new Error('记录停用时间失败');
}

const revokedKey = (userId: string) => `auth:sessions-revoked:${userId}`;
/** 与登录会话的最长有效期一致，之后旧会话自己会过期 */
const REVOKED_KEEP_SEC = 30 * 24 * 60 * 60;

/** 让这个人以前的登录都失效 */
export async function revokeSessions(userId: string): Promise<void> {
  // 留一秒，改完马上用新密码登录的不受影响
  await getKvRedis().set(revokedKey(userId), Math.floor(Date.now() / 1000) - 1, { ex: REVOKED_KEEP_SEC });
}

/** 该时间（Unix 秒）及之前登录的会话已失效；0 表示没有 */
export async function getSessionsRevokedAt(userId: string): Promise<number> {
  const accounts = await listOAuthAccountsForUser(userId);
  const kept = await getKvRedis()
    .get<number>(revokedKey(userId))
    .catch((e) => {
      console.warn('[auth] 读取已解绑账号的停用时间失败', e);
      return null;
    });
  return Math.max(0, Number(kept ?? 0), ...accounts.map((a) => Number(a.metadata?.sessionsRevokedAt ?? 0)));
}

/** 内置 AI 用量里的登录账号，只存摘要 */
export function profileHubSubject(providerAccountId: string): string {
  return `ph:${createHash('sha256').update(providerAccountId).digest('base64url')}`;
}

export async function unlinkOAuthAccount(accountId: string, userId: string): Promise<boolean> {
  const row = await db.queryOne<{ provider: string; provider_account_id: string }>(
    'SELECT provider, provider_account_id FROM oauth_accounts WHERE id = ? AND user_id = ?',
    [accountId, userId],
  );
  if (!row) return false;
  // 停用时间记在绑定记录上，删掉绑定后，已失效的会话仍然要保持失效
  const revokedAt = await getSessionsRevokedAt(userId);
  if (revokedAt > 0) await getKvRedis().set(revokedKey(userId), revokedAt, { ex: REVOKED_KEEP_SEC });
  if (row.provider === 'profilehub') {
    await db.execute(
      `INSERT ${getSqlDialect() === 'mysql' ? 'IGNORE' : 'OR IGNORE'} INTO ai_usage_unlinked (user_id, subject) VALUES (?, ?)`,
      [userId, profileHubSubject(row.provider_account_id)],
    );
  }
  await db.execute('DELETE FROM oauth_accounts WHERE id = ? AND user_id = ?', [accountId, userId]);
  return true;
}

export type CreateUserInput = Omit<User, 'id' | 'createdAt' | 'updatedAt'> & {
  /** 注册成功后写入 oauth_accounts（任意 provider 字符串，与 NextAuth provider id 一致即可） */
  oauthLinks?: { provider: string; providerAccountId: string; email?: string }[];
};

export async function createUser(userData: CreateUserInput): Promise<User> {
  const userId = generateId();
  const now = new Date().toISOString();

  await db.execute(
    `INSERT INTO users (id, email, name, image, username, password_hash, is_active, email_verified, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      userId,
      userData.email ?? null,
      userData.name,
      userData.image || null,
      userData.username ?? null,
      userData.passwordHash ?? null,
      userData.isActive ? 1 : 0,
      userData.emailVerified ?? null,
      now,
      now,
    ],
  );

  for (const roleId of userData.roleIds || []) {
    await db.execute('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)', [userId, roleId]);
  }

  for (const link of userData.oauthLinks ?? []) {
    const existing = await getOAuthAccount(link.provider, link.providerAccountId);
    if (!existing) {
      await linkOAuthAccount({
        userId,
        provider: link.provider,
        providerAccountId: link.providerAccountId,
        email: link.email ?? userData.email,
      });
    }
  }

  const created = await getUser(userId);
  if (!created) throw new Error('createUser: failed to read back');
  return created;
}

export async function updateUser(id: string, updates: Partial<User>): Promise<User | null> {
  const now = new Date().toISOString();
  const fields: string[] = [];
  const values: any[] = [];
  
  if ('name' in updates) { fields.push('name = ?'); values.push(updates.name); }
  if ('email' in updates) { fields.push('email = ?'); values.push(updates.email ?? null); }
  if ('username' in updates) { fields.push('username = ?'); values.push(updates.username ?? null); }
  if ('image' in updates) { fields.push('image = ?'); values.push(updates.image); }
  if ('passwordHash' in updates) {
    fields.push('password_hash = ?');
    values.push(updates.passwordHash ?? null);
  }
  if ('isActive' in updates) { fields.push('is_active = ?'); values.push(updates.isActive ? 1 : 0); }
  if ('lastLoginAt' in updates) { fields.push('last_login_at = ?'); values.push(updates.lastLoginAt ? new Date(updates.lastLoginAt).toISOString() : null); }
  if ('onboardingCompletedAt' in updates) {
    fields.push('onboarding_completed_at = ?');
    values.push(
      updates.onboardingCompletedAt != null ? Number(updates.onboardingCompletedAt) : null,
    );
  }
  if (fields.length > 0) {
    fields.push('updated_at = ?');
    values.push(now);
    values.push(id);
    
    await db.execute(`UPDATE users SET ${fields.join(', ')} WHERE id = ?`, values as any);
  }

  if (updates.roleIds) await setUserRoles(id, updates.roleIds);

  return getUser(id);
}

/** 先加后删：中途失败时最多多出角色，不会让用户失去所有权限 */
async function setUserRoles(userId: string, roleIds: string[]): Promise<void> {
  const rows = await db.query<{ role_id: string }>('SELECT role_id FROM user_roles WHERE user_id = ?', [userId]);
  const current = new Set(rows.map((r) => r.role_id));
  const next = new Set(roleIds);
  for (const roleId of next) {
    if (!current.has(roleId)) {
      await db.execute('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)', [userId, roleId]);
    }
  }
  for (const roleId of current) {
    if (!next.has(roleId)) {
      await db.execute('DELETE FROM user_roles WHERE user_id = ? AND role_id = ?', [userId, roleId]);
    }
  }
}

/** User 对象不带密码摘要，需要核对密码时单独读 */
export async function getPasswordHash(userId: string): Promise<string | null> {
  const row = await db.queryOne<{ password_hash: string | null }>('SELECT password_hash FROM users WHERE id = ?', [userId]);
  return row?.password_hash || null;
}

/** 交易记录要保留，删除账号时只去掉和账号的关联 */
export async function detachOrders(userId: string): Promise<void> {
  await db.execute('UPDATE billing_orders SET user_id = NULL WHERE user_id = ?', [userId]);
}

export async function deleteUser(id: string): Promise<boolean> {
  // 预设资源库是占位账号，删掉会连带删除所有人共用的预设
  if (id === PRESET_LIBRARY_OWNER_ID) return false;
  await detachOrders(id);
  // 推荐注册的上报记录和交易无关，一起删掉
  const signins = await db.query<{ provider_account_id: string }>("SELECT provider_account_id FROM oauth_accounts WHERE user_id = ? AND provider = 'profilehub'", [id]);
  for (const { provider_account_id } of signins) {
    await db.execute('DELETE FROM billing_deliveries WHERE id = ?', [`onead:signup:${provider_account_id}`]);
  }
  // 外键只会把归属清空，而没有归属等于全局可见，所以先删掉该用户的数据
  for (const table of [
    'flows',
    'triggers',
    'jobs',
    'bots',
    'llm_agents',
    'llm_vendor_profiles',
    'llm_skills',
    'llm_tools',
    'llm_mcp_servers',
  ]) {
    await db.execute(`DELETE FROM ${table} WHERE owner_id = ?`, [id]);
  }
  await db.execute('DELETE FROM llm_usage_ledger WHERE user_id = ?', [id]);
  await db.execute('DELETE FROM users WHERE id = ?', [id]);
  // 在用户之后删，正在运行的流程不会看到用户还在、解绑记录却没了
  await db.execute('DELETE FROM ai_usage_unlinked WHERE user_id = ?', [id]);
  return true;
}

// ==================== Role 操作 ====================
export async function getRoles(): Promise<Role[]> {
  const rows = await db.query<any>('SELECT * FROM roles ORDER BY created_at DESC');
  return rows.map(row => ({
    id: row.id,
    name: row.name,
    description: row.description,
    permissions: JSON.parse(row.permissions || '[]'),
    isSystem: row.is_system === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

export async function getRole(id: string): Promise<Role | null> {
  const row = await db.queryOne<any>('SELECT * FROM roles WHERE id = ?', [id]);
  if (!row) return null;
  
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    permissions: JSON.parse(row.permissions || '[]'),
    isSystem: row.is_system === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// ==================== 权限相关 ====================
export function hasPermission(userPermissions: string[], required: string | string[]): boolean {
  if (!userPermissions) return false;
  
  if (typeof required === 'string') {
    return userPermissions.includes(required);
  }
  
  return required.every(p => userPermissions.includes(p));
}

export function hasAnyPermission(userPermissions: string[], required: string[]): boolean {
  if (!userPermissions || !required) return false;
  return required.some(p => userPermissions.includes(p));
}

// ==================== LLM Agent ====================

export type SkillInjectMode = 'none' | 'summary' | 'full';

export interface LlmAgentRuntimeConfig {
  configuredModelId: string;
  isManaged: boolean;
  vendorKind: string;
  apiBaseUrl: string;
  apiKey: string;
  defaultModel: string;
  /** 来自厂商 Profile extra_json.http */
  vendorHttp?: LlmVendorHttpOptions;
  presetSystemPrompt?: string;
  skillsJson?: string | null;
  toolsJson?: string | null;
  /** OpenAI function.name → 实现该工具的 Job（步骤流水线）id */
  /** OpenAI function.name → 该工具自带的步骤（按 order 执行） */
  toolImplementationStepsByFunctionName?: Record<string, Step[]>;
  /** OpenAI function.name → MCP 服务与原始工具名 */
  mcpToolRouter?: Record<string, { serverId: string; toolName: string }>;
  extra: {
    temperature?: number;
    topP?: number;
    maxTokens?: number;
    stop?: string[];
    presencePenalty?: number;
    frequencyPenalty?: number;
    seed?: number;
    reasoningEffort?: 'low' | 'medium' | 'high';
    thinkingBudgetTokens?: number;
    promptCaching?: boolean;
    extraBody?: Record<string, unknown>;
    fallbackModelIds?: string[];
    retryCount?: number;
    jsonMode?: boolean;
    timeoutMs?: number;
    skillInject?: SkillInjectMode;
    /** Agent extra_json.maxToolRounds；工具调用轮次上限，与 LLM_AGENT_MAX_TOOL_ROUNDS 联用 */
    maxToolRounds?: number;
  };
  /** extra_json.memoryMode / memoryWindowTurns */
  memoryMode: 'none' | 'sliding_window';
  memoryWindowTurns: number;
}

function parseSkillInjectFromExtra(extra: Record<string, unknown>): SkillInjectMode {
  const v = extra.skillInject;
  if (v === 'none' || v === 'summary' || v === 'full') return v;
  return 'full';
}

function resolveSkillInjectMode(
  extra: Record<string, unknown>,
  override?: SkillInjectMode
): SkillInjectMode {
  return override ?? parseSkillInjectFromExtra(extra);
}

function mapLlmAgentRowPublic(row: Record<string, unknown>): LlmAgent {
  const enc = row.api_key_encrypted as string;
  const cfg = row.configured_model_id;
  const configuredModelId =
    cfg != null && String(cfg).trim() !== '' ? String(cfg) : null;
  return {
    id: row.id as string,
    ownerId: row.owner_id as string,
    vendorKind: row.vendor_kind as string,
    name: row.name as string,
    apiBaseUrl: row.api_base_url as string,
    defaultModel: row.default_model as string,
    configuredModelId,
    presetSystemPrompt: (row.preset_system_prompt as string) || undefined,
    extraJson: (row.extra_json as string) || null,
    skillIds: [],
    toolIds: [],
    mcpServerIds: [],
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
    hasApiKey: !!(enc && enc.length > 0) || !!configuredModelId,
  };
}

async function attachConfiguredModelSummaries(
  agents: LlmAgent[],
  ownerId: string
): Promise<LlmAgent[]> {
  const ids = agents
    .map((a) => a.configuredModelId)
    .filter((x): x is string => !!x);
  if (ids.length === 0) return agents;
  const managedIds = ids.filter((id) => isManagedModelRef(id));
  const byokIds = ids.filter((id) => !isManagedModelRef(id));

  const map = new Map<string, string>();

  if (managedIds.length > 0) {
    try {
      const managed = await getManagedLlmSettings();
      for (const ref of managedIds) {
        const mid = stripManagedModelPrefix(ref);
        const found = managed.models.find((m) => m.id === mid);
        if (found) {
          map.set(ref, found.displayName);
        }
      }
    } catch {
      /* ignore */
    }
  }

  if (byokIds.length > 0) {
    try {
      const ph = byokIds.map(() => '?').join(',');
      const rows = await db.query<{
        mid: string;
        model_id: string;
        display_name: string | null;
        profile_name: string;
      }>(
        `SELECT m.id AS mid, m.model_id, m.display_name, p.name AS profile_name
         FROM llm_vendor_models m
         JOIN llm_vendor_profiles p ON p.id = m.profile_id
         WHERE m.id IN (${ph}) AND m.owner_id = ?`,
        [...byokIds, ownerId]
      );
      for (const r of rows) {
        const label = r.display_name?.trim() || r.model_id;
        map.set(r.mid, `${r.profile_name} / ${label}`);
      }
    } catch {
      /* ignore */
    }
  }

  return agents.map((a) => {
    if (!a.configuredModelId) return a;
    const s = map.get(a.configuredModelId);
    return s
      ? { ...a, configuredModelSummary: s }
      : { ...a, configuredModelSummary: '(模型已删除)' };
  });
}

export interface ResolvedModelTarget {
  isManaged: boolean;
  /** 内置模型已停用或删除；运行时由 managedChat 说明原因，再换用备用模型 */
  unavailable?: boolean;
  vendorKind: string;
  apiBaseUrl: string;
  apiKeyEncrypted: string;
  modelId: string;
  modelExtra: Record<string, unknown>;
  profileExtraJson: string | null;
}

/** 解析 Agent 引用的「预置模型」或「平台内置模型（managed:<id>）」 */
export async function getConfiguredModelRuntimeSource(
  configuredModelId: string,
  ownerId: string
): Promise<ResolvedModelTarget | null> {
  if (isManagedModelRef(configuredModelId)) {
    const settings = await getManagedLlmSettings();
    const targetId = stripManagedModelPrefix(configuredModelId);
    const available = settings.models.some((m) => m.id === targetId && m.enabled);
    // 地址和密钥不放进来，由 managedChat 使用
    return {
      isManaged: true,
      vendorKind: 'managed',
      apiBaseUrl: '',
      apiKeyEncrypted: '',
      modelId: targetId,
      unavailable: !available,
      modelExtra: {},
      profileExtraJson: null,
    };
  }

  try {
    const row = await db.queryOne<Record<string, unknown>>(
      `SELECT m.model_id AS model_id, m.extra_json AS model_extra_json,
              p.vendor_kind, p.api_base_url, p.api_key_encrypted, p.extra_json AS profile_extra_json
       FROM llm_vendor_models m
       JOIN llm_vendor_profiles p ON p.id = m.profile_id
       WHERE m.id = ? AND m.owner_id = ? AND p.owner_id = ?`,
      [configuredModelId, ownerId, ownerId]
    );
    if (!row) return null;
    let modelExtra: Record<string, unknown> = {};
    if (row.model_extra_json) {
      try {
        modelExtra = JSON.parse(String(row.model_extra_json)) as Record<string, unknown>;
      } catch {
        modelExtra = {};
      }
    }
    const pex = row.profile_extra_json;
    return {
      isManaged: false,
      vendorKind: String(row.vendor_kind),
      apiBaseUrl: String(row.api_base_url),
      apiKeyEncrypted: String(row.api_key_encrypted),
      modelId: String(row.model_id),
      modelExtra,
      profileExtraJson: pex != null && String(pex).trim() !== '' ? String(pex) : null,
    };
  } catch {
    return null;
  }
}

async function attachAgentLinks(agents: LlmAgent[]): Promise<LlmAgent[]> {
  if (agents.length === 0) return agents;
  const ids = agents.map((a) => a.id);
  const ph = ids.map(() => '?').join(',');
  const sRows = await db.query<{ agent_id: string; skill_id: string }>(
    `SELECT agent_id, skill_id FROM llm_agent_skills WHERE agent_id IN (${ph})`,
    ids
  );
  const tRows = await db.query<{ agent_id: string; tool_id: string }>(
    `SELECT agent_id, tool_id FROM llm_agent_tools WHERE agent_id IN (${ph})`,
    ids
  );
  let mRows: { agent_id: string; mcp_server_id: string }[] = [];
  try {
    mRows = await db.query<{ agent_id: string; mcp_server_id: string }>(
      `SELECT agent_id, mcp_server_id FROM llm_agent_mcp WHERE agent_id IN (${ph})`,
      ids
    );
  } catch {
    mRows = [];
  }
  const sm = new Map<string, string[]>();
  const tm = new Map<string, string[]>();
  const mm = new Map<string, string[]>();
  for (const r of sRows) {
    if (!sm.has(r.agent_id)) sm.set(r.agent_id, []);
    sm.get(r.agent_id)!.push(r.skill_id);
  }
  for (const r of tRows) {
    if (!tm.has(r.agent_id)) tm.set(r.agent_id, []);
    tm.get(r.agent_id)!.push(r.tool_id);
  }
  for (const r of mRows) {
    if (!mm.has(r.agent_id)) mm.set(r.agent_id, []);
    mm.get(r.agent_id)!.push(r.mcp_server_id);
  }
  return agents.map((a) => ({
    ...a,
    skillIds: sm.get(a.id) || [],
    toolIds: tm.get(a.id) || [],
    mcpServerIds: mm.get(a.id) || [],
  }));
}

export async function getLlmAgentsByOwner(ownerId: string): Promise<LlmAgent[]> {
  const rows = await db.query<Record<string, unknown>>(
    'SELECT * FROM llm_agents WHERE owner_id = ? ORDER BY updated_at DESC',
    [ownerId]
  );
  const withLinks = await attachAgentLinks(rows.map(mapLlmAgentRowPublic));
  return attachConfiguredModelSummaries(withLinks, ownerId);
}

export async function getLlmAgentForOwner(id: string, ownerId: string): Promise<LlmAgent | null> {
  const row = await db.queryOne<Record<string, unknown>>(
    'SELECT * FROM llm_agents WHERE id = ? AND owner_id = ?',
    [id, ownerId]
  );
  if (!row) return null;
  const [withLinks] = await attachAgentLinks([mapLlmAgentRowPublic(row)]);
  const [withSummary] = await attachConfiguredModelSummaries([withLinks], ownerId);
  return withSummary;
}

export interface GetLlmAgentRuntimeOptions {
  /** 覆盖 Agent extra 中的 skillInject */
  skillInject?: SkillInjectMode;
  /** 本回合额外加载正文（须为该 Agent 已关联的技能 id）；与 skillInject 组合：none 时仅这些条会注入正文 */
  loadSkillIdsFull?: string[];
  /** 连接每个 MCP 服务前调用；抛错时不再连接，错误会传给调用方 */
  beforeMcpConnect?: () => Promise<void>;
  /** 不用保存好的 Agent，直接给出模型和提示词 */
  inline?: { modelId: string; systemPrompt: string };
}

const readAgentLinks = (agentId: string) =>
  Promise.all([
    db.query<{ skill_id: string }>('SELECT skill_id FROM llm_agent_skills WHERE agent_id = ?', [agentId]),
    db.query<{ tool_id: string }>('SELECT tool_id FROM llm_agent_tools WHERE agent_id = ?', [agentId]),
    db.query<{ mcp_server_id: string }>('SELECT mcp_server_id FROM llm_agent_mcp WHERE agent_id = ?', [agentId]).catch(() => []),
  ]);

/** 把回答时要读的 Agent 设置先读进内存；不连接它用到的 MCP 服务 */
export async function warmLlmAgent(id: string, ownerId: string): Promise<void> {
  const [agent] = await Promise.all([getLlmAgentForOwner(id, ownerId), readAgentLinks(id)]);
  if (agent?.configuredModelId) await getConfiguredModelRuntimeSource(agent.configuredModelId, ownerId);
}

export async function getLlmAgentRuntime(
  agentId: string,
  ownerId: string,
  options?: GetLlmAgentRuntimeOptions
): Promise<LlmAgentRuntimeConfig | null> {
  // 和 Agent 一起读，少等几个来回；直接给出模型的没有关联这些
  const links = options?.inline ? Promise.resolve([[], [], []] satisfies Awaited<ReturnType<typeof readAgentLinks>>) : readAgentLinks(agentId);
  // 没有这个 Agent 时用不到；用到时照常抛出
  links.catch(() => undefined);
  const row: Record<string, unknown> | null | undefined = options?.inline
    ? { configured_model_id: options.inline.modelId, preset_system_prompt: options.inline.systemPrompt }
    : await db.queryOne<Record<string, unknown>>(
        'SELECT * FROM llm_agents WHERE id = ? AND owner_id = ?',
        [agentId, ownerId]
      );
  if (!row) return null;

  const configuredRaw = row.configured_model_id;
  const configuredId =
    configuredRaw != null && String(configuredRaw).trim() !== ''
      ? String(configuredRaw)
      : null;

  let vendorKind: string;
  let apiBaseUrl: string;
  let apiKey: string;
  let defaultModel: string;
  let modelExtra: Record<string, unknown> = {};

  if (!configuredId) {
    return null;
  }
  const src = await getConfiguredModelRuntimeSource(configuredId, ownerId);
  if (!src) return null;
  vendorKind = src.vendorKind;
  apiBaseUrl = src.apiBaseUrl;
  apiKey = src.isManaged ? '' : decryptAgentApiKey(src.apiKeyEncrypted);
  defaultModel = src.modelId;
  modelExtra = src.modelExtra;
  const vendorHttp = parseVendorProfileExtraJson(src.profileExtraJson);

  let extra: Record<string, unknown> = { ...modelExtra };
  if (row.extra_json) {
    try {
      const agentExtra = JSON.parse(String(row.extra_json)) as Record<string, unknown>;
      extra = { ...extra, ...agentExtra };
    } catch {
      /* keep modelExtra only */
    }
  }

  const injectMode = resolveSkillInjectMode(extra, options?.skillInject);
  const loadFullSet = new Set((options?.loadSkillIdsFull || []).map(String));

  const [skillLinkRows, toolLinkRows, mcpLinkRows] = await links;
  const summaryParts: string[] = [];
  const fullParts: string[] = [];
  for (const { skill_id } of skillLinkRows) {
    const sk = await db.queryOne<Record<string, unknown>>(
      'SELECT name, content, description FROM llm_skills WHERE id = ? AND (owner_id = ? OR owner_id = ?)',
      [skill_id, ownerId, PRESET_LIBRARY_OWNER_ID]
    );
    if (!sk) continue;
    const name = String(sk.name);
    const content = String(sk.content ?? '');
    const desc = sk.description != null ? String(sk.description) : '';

    if (injectMode === 'full') {
      fullParts.push(`### ${name}\n${content}`);
    } else if (injectMode === 'summary') {
      summaryParts.push(
        `- **${name}**（id: \`${skill_id}\`）${desc ? `：${desc}` : ''}`
      );
      if (loadFullSet.has(skill_id)) {
        fullParts.push(`### ${name}（本回合全文）\n${content}`);
      }
    } else {
      if (loadFullSet.has(skill_id)) {
        fullParts.push(`### ${name}\n${content}`);
      }
    }
  }

  const linkedSections: string[] = [];
  if (summaryParts.length > 0) {
    linkedSections.push(
      `## 可用技能目录（正文默认不加载；可用流程步骤「本回合加载正文」指定 id）\n${summaryParts.join('\n')}`
    );
  }
  if (fullParts.length > 0) {
    linkedSections.push(`## 技能正文\n${fullParts.join('\n\n')}`);
  }
  const linkedSkillsBlock = linkedSections.length > 0 ? linkedSections.join('\n\n') : '';
  const combinedSkills = linkedSkillsBlock.trim() ? linkedSkillsBlock : null;

  const toolObjs: unknown[] = [];
  const toolImplementationStepsByFunctionName: Record<string, Step[]> = {};
  for (const { tool_id } of toolLinkRows) {
    const tk = await db.queryOne<Record<string, unknown>>(
      'SELECT definition_json FROM llm_tools WHERE id = ? AND (owner_id = ? OR owner_id = ?)',
      [tool_id, ownerId, PRESET_LIBRARY_OWNER_ID]
    );
    if (tk?.definition_json) {
      try {
        const def = JSON.parse(String(tk.definition_json)) as {
          type?: string;
          function?: { name?: string };
        };
        toolObjs.push(def);
        const fname = def?.function?.name;
        const steps = await loadLlmToolStepsForTool(tool_id);
        if (fname && steps.length > 0) {
          toolImplementationStepsByFunctionName[fname] = steps;
        }
      } catch {
        /* skip invalid */
      }
    }
  }

  const usedToolNames = new Set<string>();
  for (const o of toolObjs) {
    const fn = (o as { function?: { name?: string } })?.function?.name;
    if (fn) usedToolNames.add(fn);
  }

  let mcpToolRouter: Record<string, { serverId: string; toolName: string }> = {};
  for (let i = 0; i < mcpLinkRows.length; i++) await options?.beforeMcpConnect?.();
  if (mcpLinkRows.length > 0) {
    try {
      const { listMcpToolsOpenAiStyle } = await import('@/lib/mcp/client-runtime');
      for (const { mcp_server_id } of mcpLinkRows) {
        const srv = await db.queryOne<Record<string, unknown>>(
          'SELECT id, url, transport, headers_json FROM llm_mcp_servers WHERE id = ? AND owner_id = ?',
          [mcp_server_id, ownerId]
        );
        if (!srv) continue;
        try {
          const { tools, router } = await listMcpToolsOpenAiStyle({
            id: String(srv.id),
            url: String(srv.url),
            transport: String(srv.transport ?? 'streamable_http'),
            headersJson: openMcpHeaders(srv.headers_json, String(srv.id)),
          });
          for (const t of tools) {
            const fn = (t as { function?: { name?: string } })?.function?.name;
            if (fn && usedToolNames.has(fn)) {
              console.warn('[LLM Agent] Skip MCP tool, name collision with existing tool:', fn);
              delete router[fn];
              continue;
            }
            if (fn) usedToolNames.add(fn);
            toolObjs.push(t);
          }
          mcpToolRouter = { ...mcpToolRouter, ...router };
        } catch (e) {
          console.warn('[LLM Agent] MCP listTools failed for server', mcp_server_id, e);
        }
      }
    } catch (e) {
      console.warn('[LLM Agent] MCP client load failed', e);
    }
  }

  const toolsJsonOut = toolObjs.length > 0 ? JSON.stringify(toolObjs) : null;

  const { memoryMode, memoryWindowTurns } = parseAgentMemoryFromExtra(extra);

  return {
    configuredModelId: configuredId,
    isManaged: src.isManaged,
    vendorKind,
    apiBaseUrl,
    apiKey,
    defaultModel,
    vendorHttp,
    presetSystemPrompt: row.preset_system_prompt ? String(row.preset_system_prompt) : undefined,
    skillsJson: combinedSkills,
    toolsJson: toolsJsonOut,
    toolImplementationStepsByFunctionName:
      Object.keys(toolImplementationStepsByFunctionName).length > 0
        ? toolImplementationStepsByFunctionName
        : undefined,
    mcpToolRouter: Object.keys(mcpToolRouter).length > 0 ? mcpToolRouter : undefined,
    memoryMode,
    memoryWindowTurns,
    extra: {
      temperature: typeof extra.temperature === 'number' ? extra.temperature : undefined,
      topP: typeof extra.topP === 'number' ? extra.topP : undefined,
      maxTokens: typeof extra.maxTokens === 'number' ? extra.maxTokens : undefined,
      stop: Array.isArray(extra.stop) ? extra.stop.map(String).filter(Boolean) : undefined,
      presencePenalty: typeof extra.presencePenalty === 'number' ? extra.presencePenalty : undefined,
      frequencyPenalty: typeof extra.frequencyPenalty === 'number' ? extra.frequencyPenalty : undefined,
      seed: typeof extra.seed === 'number' ? Math.floor(extra.seed) : undefined,
      reasoningEffort:
        extra.reasoningEffort === 'low' || extra.reasoningEffort === 'medium' || extra.reasoningEffort === 'high'
          ? extra.reasoningEffort
          : undefined,
      thinkingBudgetTokens:
        typeof extra.thinkingBudgetTokens === 'number' && extra.thinkingBudgetTokens > 0
          ? Math.floor(extra.thinkingBudgetTokens)
          : undefined,
      promptCaching: extra.promptCaching === true,
      extraBody:
        extra.extraBody && typeof extra.extraBody === 'object' && !Array.isArray(extra.extraBody)
          ? (extra.extraBody as Record<string, unknown>)
          : undefined,
      fallbackModelIds: Array.isArray(extra.fallbackModelIds)
        ? extra.fallbackModelIds.map(String).filter(Boolean).slice(0, 3)
        : undefined,
      retryCount:
        typeof extra.retryCount === 'number' && extra.retryCount > 0
          ? Math.min(3, Math.floor(extra.retryCount))
          : undefined,
      jsonMode: Boolean(extra.jsonMode),
      timeoutMs: typeof extra.timeoutMs === 'number' ? extra.timeoutMs : undefined,
      skillInject: injectMode,
      maxToolRounds:
        typeof extra.maxToolRounds === 'number' && extra.maxToolRounds > 0
          ? Math.floor(extra.maxToolRounds)
          : undefined,
    },
  };
}

export interface SaveLlmAgentInput {
  id?: string;
  name: string;
  /** 必选：引用「模型连接」中的预置模型；运行时从 Profile 读密钥与 Base URL */
  configuredModelId?: string | null;
  presetSystemPrompt?: string;
  extraJson?: string | null;
  /** 传数组则替换关联；不传则保持原有关联 */
  skillIds?: string[];
  toolIds?: string[];
  mcpServerIds?: string[];
}

/** 账号注销后，其他设备上的登录还会有效几分钟；这些表没有外键，不能再存进无主的内容 */
async function requireOwner(ownerId: string): Promise<void> {
  if (!(await db.queryOne('SELECT id FROM users WHERE id = ?', [ownerId]))) throw new Error('Account not found');
}

export async function saveLlmAgent(ownerId: string, input: SaveLlmAgentInput): Promise<LlmAgent> {
  await requireOwner(ownerId);
  const id =
    input.id ||
    `llm_agent_${generateId()}`;
  const existing = await db.queryOne<{
    api_key_encrypted: string;
    configured_model_id: string | null;
  }>('SELECT api_key_encrypted, configured_model_id FROM llm_agents WHERE id = ? AND owner_id = ?', [
    id,
    ownerId,
  ]);
  if (input.id && !existing) {
    throw new Error('Agent not found or access denied');
  }

  let nextConfigured: string | null;
  if ('configuredModelId' in input) {
    const v = input.configuredModelId;
    nextConfigured = v == null || String(v).trim() === '' ? null : String(v).trim();
  } else {
    nextConfigured =
      existing?.configured_model_id != null && String(existing.configured_model_id).trim() !== ''
        ? String(existing.configured_model_id).trim()
        : null;
  }

  if (!nextConfigured) {
    throw new Error('须选择预置模型（在「模型连接」中添加厂商与模型）');
  }

  const src = await getConfiguredModelRuntimeSource(nextConfigured, ownerId);
  // 原来选的内置模型停用后，仍然可以改名称和提示词
  if (!src || (src.unavailable && nextConfigured !== existing?.configured_model_id)) {
    throw new Error('预置模型无效或无权访问');
  }
  const vendorKind = src.vendorKind;
  const apiBaseUrl = src.apiBaseUrl.replace(/\/+$/, '');
  const defaultModel = src.modelId;
  const enc = src.apiKeyEncrypted;

  const now = new Date().toISOString();
  await db.execute(sqlUpsertLlmAgent(), [
    id,
    ownerId,
    vendorKind,
    input.name,
    apiBaseUrl,
    enc,
    defaultModel,
    input.presetSystemPrompt ?? null,
    input.extraJson ?? null,
    nextConfigured,
    now,
    now,
  ]);

  if (input.skillIds !== undefined) {
    await db.execute('DELETE FROM llm_agent_skills WHERE agent_id = ?', [id]);
    for (const sid of input.skillIds) {
      const ok = await db.queryOne<{ id: string }>(
        'SELECT id FROM llm_skills WHERE id = ? AND (owner_id = ? OR owner_id = ?)',
        [sid, ownerId, PRESET_LIBRARY_OWNER_ID]
      );
      if (!ok) throw new Error(`Skill not found or access denied: ${sid}`);
      await db.execute('INSERT INTO llm_agent_skills (agent_id, skill_id) VALUES (?, ?)', [id, sid]);
    }
  }

  if (input.toolIds !== undefined) {
    await db.execute('DELETE FROM llm_agent_tools WHERE agent_id = ?', [id]);
    for (const tid of input.toolIds) {
      const ok = await db.queryOne<{ id: string }>(
        'SELECT id FROM llm_tools WHERE id = ? AND owner_id = ?',
        [tid, ownerId]
      );
      if (!ok) throw new Error(`Tool not found or access denied: ${tid}`);
      await db.execute('INSERT INTO llm_agent_tools (agent_id, tool_id) VALUES (?, ?)', [id, tid]);
    }
  }

  if (input.mcpServerIds !== undefined) {
    await db.execute('DELETE FROM llm_agent_mcp WHERE agent_id = ?', [id]);
    for (const mid of input.mcpServerIds) {
      const ok = await db.queryOne<{ id: string }>(
        'SELECT id FROM llm_mcp_servers WHERE id = ? AND owner_id = ?',
        [mid, ownerId]
      );
      if (!ok) throw new Error(`MCP server not found or access denied: ${mid}`);
      await db.execute(
        'INSERT INTO llm_agent_mcp (agent_id, mcp_server_id) VALUES (?, ?)',
        [id, mid]
      );
    }
  }

  const saved = await getLlmAgentForOwner(id, ownerId);
  if (!saved) throw new Error('Failed to persist LLM agent');
  return saved;
}

export async function deleteLlmAgent(id: string, ownerId: string): Promise<boolean> {
  if (!(await getLlmAgentForOwner(id, ownerId))) return false;
  await db.execute('DELETE FROM llm_agent_skills WHERE agent_id = ?', [id]);
  await db.execute('DELETE FROM llm_agent_tools WHERE agent_id = ?', [id]);
  try {
    await db.execute('DELETE FROM llm_agent_mcp WHERE agent_id = ?', [id]);
  } catch {
    /* 表未迁移 */
  }
  const r = await db.execute('DELETE FROM llm_agents WHERE id = ? AND owner_id = ?', [id, ownerId]);
  return (r.changes ?? 0) > 0;
}

// ==================== LLM MCP 服务 ====================

function openMcpHeaders(stored: unknown, id: string): string | null {
  return stored != null ? openString(String(stored), `llm_mcp_servers:${id}`) : null;
}

function mapMcpServerRow(row: Record<string, unknown>): LlmMcpServer {
  const hj = row.headers_json as string | null;
  return {
    id: row.id as string,
    ownerId: row.owner_id as string,
    name: row.name as string,
    url: row.url as string,
    transport: (row.transport as string) || 'streamable_http',
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
    hasHeaders: !!(hj && hj.trim().length > 0),
  };
}

export async function getLlmMcpServersByOwner(ownerId: string): Promise<LlmMcpServer[]> {
  try {
    const rows = await db.query<Record<string, unknown>>(
      'SELECT * FROM llm_mcp_servers WHERE owner_id = ? ORDER BY updated_at DESC',
      [ownerId]
    );
    return rows.map(mapMcpServerRow);
  } catch {
    return [];
  }
}

export async function getLlmMcpServerForOwner(
  id: string,
  ownerId: string
): Promise<LlmMcpServer | null> {
  try {
    const row = await db.queryOne<Record<string, unknown>>(
      'SELECT * FROM llm_mcp_servers WHERE id = ? AND owner_id = ?',
      [id, ownerId]
    );
    return row ? mapMcpServerRow(row) : null;
  } catch {
    return null;
  }
}

/** 详情/编辑用：含请求头 JSON（仅 owner 拉取） */
export async function getLlmMcpServerWithHeadersForOwner(
  id: string,
  ownerId: string
): Promise<(LlmMcpServer & { headersJson: string | null }) | null> {
  const base = await getLlmMcpServerForOwner(id, ownerId);
  if (!base) return null;
  try {
    const row = await db.queryOne<{ headers_json: string | null }>(
      'SELECT headers_json FROM llm_mcp_servers WHERE id = ? AND owner_id = ?',
      [id, ownerId]
    );
    return {
      ...base,
      headersJson: openMcpHeaders(row?.headers_json, id),
    };
  } catch {
    return { ...base, headersJson: null };
  }
}

/** 运行时调用 MCP（含 headers）；仅服务端使用 */
export async function getLlmMcpServerRuntimeForOwner(
  id: string,
  ownerId: string
): Promise<{
  id: string;
  url: string;
  transport: string;
  headersJson: string | null;
} | null> {
  try {
    const row = await db.queryOne<Record<string, unknown>>(
      'SELECT id, url, transport, headers_json FROM llm_mcp_servers WHERE id = ? AND owner_id = ?',
      [id, ownerId]
    );
    if (!row) return null;
    return {
      id: String(row.id),
      url: String(row.url),
      transport: String(row.transport ?? 'streamable_http'),
      headersJson: openMcpHeaders(row.headers_json, id),
    };
  } catch {
    return null;
  }
}

export interface SaveLlmMcpServerInput {
  id?: string;
  name: string;
  url: string;
  transport?: string;
  headersJson?: string | null;
}

export async function saveLlmMcpServer(ownerId: string, input: SaveLlmMcpServerInput): Promise<LlmMcpServer> {
  await requireOwner(ownerId);
  const id =
    input.id ||
    `llm_mcp_${generateId()}`;
  const existing = await db.queryOne<{ id: string }>(
    'SELECT id FROM llm_mcp_servers WHERE id = ? AND owner_id = ?',
    [id, ownerId]
  );
  if (input.id && !existing) {
    throw new Error('MCP server not found or access denied');
  }
  let headersOut: string | null;
  if (existing && input.headersJson === undefined) {
    const h = await db.queryOne<{ headers_json: string | null }>(
      'SELECT headers_json FROM llm_mcp_servers WHERE id = ? AND owner_id = ?',
      [id, ownerId]
    );
    headersOut = h?.headers_json ?? null;
  } else {
    headersOut = input.headersJson ? sealString(input.headersJson, `llm_mcp_servers:${id}`) : null;
  }
  const now = new Date().toISOString();
  const transport = input.transport?.trim() || 'streamable_http';
  if (getSqlDialect() === 'mysql') {
    await db.execute(
      `INSERT INTO llm_mcp_servers (id, owner_id, name, url, transport, headers_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE name=VALUES(name), url=VALUES(url), transport=VALUES(transport), headers_json=VALUES(headers_json), updated_at=VALUES(updated_at)`,
      [
        id,
        ownerId,
        input.name,
        input.url.replace(/\/+$/, ''),
        transport,
        headersOut,
        now,
        now,
      ]
    );
  } else {
    await db.execute(
      `INSERT INTO llm_mcp_servers (id, owner_id, name, url, transport, headers_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name=excluded.name, url=excluded.url, transport=excluded.transport, headers_json=excluded.headers_json, updated_at=excluded.updated_at`,
      [
        id,
        ownerId,
        input.name,
        input.url.replace(/\/+$/, ''),
        transport,
        headersOut,
        now,
        now,
      ]
    );
  }
  const saved = await getLlmMcpServerForOwner(id, ownerId);
  if (!saved) throw new Error('Failed to persist MCP server');
  return saved;
}

export async function deleteLlmMcpServer(id: string, ownerId: string): Promise<boolean> {
  const r = await db.execute('DELETE FROM llm_mcp_servers WHERE id = ? AND owner_id = ?', [id, ownerId]);
  return (r.changes ?? 0) > 0;
}

// ==================== LLM 厂商连接 / 预置模型 ====================

function mapVendorProfileRowPublic(row: Record<string, unknown>): LlmVendorProfile {
  const enc = row.api_key_encrypted as string;
  const ex = row.extra_json;
  return {
    id: row.id as string,
    ownerId: row.owner_id as string,
    vendorKind: row.vendor_kind as string,
    name: row.name as string,
    apiBaseUrl: row.api_base_url as string,
    extraJson: ex != null && String(ex).trim() !== '' ? String(ex) : null,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
    hasApiKey: !!(enc && enc.length > 0),
  };
}

function mapVendorModelRow(row: Record<string, unknown>): LlmVendorModel {
  return {
    id: row.id as string,
    ownerId: row.owner_id as string,
    profileId: row.profile_id as string,
    modelId: row.model_id as string,
    displayName: row.display_name != null ? String(row.display_name) : undefined,
    extraJson: row.extra_json != null ? String(row.extra_json) : null,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
    profileName: row.profile_name != null ? String(row.profile_name) : undefined,
    vendorKind: row.vendor_kind != null ? String(row.vendor_kind) : undefined,
  };
}

export async function getLlmVendorProfilesByOwner(ownerId: string): Promise<LlmVendorProfile[]> {
  const rows = await db.query<Record<string, unknown>>(
    'SELECT * FROM llm_vendor_profiles WHERE owner_id = ? ORDER BY updated_at DESC',
    [ownerId]
  );
  return rows.map(mapVendorProfileRowPublic);
}

export async function getLlmVendorProfileForOwner(
  id: string,
  ownerId: string
): Promise<LlmVendorProfile | null> {
  const row = await db.queryOne<Record<string, unknown>>(
    'SELECT * FROM llm_vendor_profiles WHERE id = ? AND owner_id = ?',
    [id, ownerId]
  );
  return row ? mapVendorProfileRowPublic(row) : null;
}

/** 只在服务器上用来试连接，不能返回给页面 */
export async function savedVendorKey(id: string, ownerId: string): Promise<string> {
  const row = await db.queryOne<{ api_key_encrypted: string }>('SELECT api_key_encrypted FROM llm_vendor_profiles WHERE id = ? AND owner_id = ?', [id, ownerId]);
  if (!row) throw new Error('Profile not found or access denied');
  return decryptAgentApiKey(row.api_key_encrypted);
}

export interface SaveLlmVendorProfileInput {
  id?: string;
  vendorKind: string;
  name: string;
  apiBaseUrl: string;
  apiKey?: string;
  /** JSON 字符串；含 http 块时可定制请求 */
  extraJson?: string | null;
}

export async function saveLlmVendorProfile(
  ownerId: string,
  input: SaveLlmVendorProfileInput
): Promise<LlmVendorProfile> {
  await requireOwner(ownerId);
  const id =
    input.id ||
    `llm_vprof_${generateId()}`;
  const existing = await db.queryOne<{ api_key_encrypted: string; extra_json: string | null }>(
    'SELECT api_key_encrypted, extra_json FROM llm_vendor_profiles WHERE id = ? AND owner_id = ?',
    [id, ownerId]
  );
  if (input.id && !existing) {
    throw new Error('Profile not found or access denied');
  }
  let enc: string;
  if (input.apiKey !== undefined && input.apiKey.length > 0) {
    enc = encryptAgentApiKey(input.apiKey);
  } else if (existing) {
    enc = existing.api_key_encrypted;
  } else {
    throw new Error('新建厂商连接须填写 API Key');
  }
  let nextExtraJson: string | null;
  if (input.extraJson !== undefined) {
    const s = input.extraJson === null ? '' : String(input.extraJson).trim();
    if (s) {
      try {
        JSON.parse(s);
      } catch {
        throw new Error('厂商 extra_json 须为合法 JSON');
      }
      nextExtraJson = s;
    } else {
      nextExtraJson = null;
    }
  } else if (existing?.extra_json != null && String(existing.extra_json).trim() !== '') {
    nextExtraJson = String(existing.extra_json);
  } else {
    nextExtraJson = null;
  }
  const baseUrl = input.apiBaseUrl.replace(/\/+$/, '');
  const now = new Date().toISOString();
  if (getSqlDialect() === 'mysql') {
    await db.execute(
      `INSERT INTO llm_vendor_profiles (id, owner_id, vendor_kind, name, api_base_url, api_key_encrypted, extra_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE vendor_kind=VALUES(vendor_kind), name=VALUES(name), api_base_url=VALUES(api_base_url), api_key_encrypted=VALUES(api_key_encrypted), extra_json=VALUES(extra_json), updated_at=VALUES(updated_at)`,
      [id, ownerId, input.vendorKind, input.name, baseUrl, enc, nextExtraJson, now, now]
    );
  } else {
    await db.execute(
      `INSERT INTO llm_vendor_profiles (id, owner_id, vendor_kind, name, api_base_url, api_key_encrypted, extra_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET vendor_kind=excluded.vendor_kind, name=excluded.name, api_base_url=excluded.api_base_url, api_key_encrypted=excluded.api_key_encrypted, extra_json=excluded.extra_json, updated_at=excluded.updated_at`,
      [id, ownerId, input.vendorKind, input.name, baseUrl, enc, nextExtraJson, now, now]
    );
  }
  const saved = await getLlmVendorProfileForOwner(id, ownerId);
  if (!saved) throw new Error('Failed to persist vendor profile');
  return saved;
}

export async function deleteLlmVendorProfile(id: string, ownerId: string): Promise<boolean> {
  const ok = await db.queryOne<{ id: string }>(
    'SELECT id FROM llm_vendor_profiles WHERE id = ? AND owner_id = ?',
    [id, ownerId]
  );
  if (!ok) return false;
  const mids = await db.query<{ id: string }>(
    'SELECT id FROM llm_vendor_models WHERE profile_id = ?',
    [id]
  );
  const idList = mids.map((m) => m.id);
  if (idList.length > 0) {
    const ph = idList.map(() => '?').join(',');
    await db.execute(
      `UPDATE llm_agents SET configured_model_id = NULL WHERE configured_model_id IN (${ph})`,
      idList
    );
  }
  await db.execute('DELETE FROM llm_vendor_models WHERE profile_id = ?', [id]);
  const r = await db.execute('DELETE FROM llm_vendor_profiles WHERE id = ? AND owner_id = ?', [
    id,
    ownerId,
  ]);
  return (r.changes ?? 0) > 0;
}

export async function getLlmVendorModelsByOwner(ownerId: string): Promise<LlmVendorModel[]> {
  const rows = await db.query<Record<string, unknown>>(
    `SELECT m.*, p.name AS profile_name, p.vendor_kind
     FROM llm_vendor_models m
     JOIN llm_vendor_profiles p ON p.id = m.profile_id
     WHERE m.owner_id = ?
     ORDER BY p.name ASC, m.model_id ASC`,
    [ownerId]
  );
  return rows.map(mapVendorModelRow);
}

export async function getLlmVendorModelsByProfile(
  profileId: string,
  ownerId: string
): Promise<LlmVendorModel[]> {
  const rows = await db.query<Record<string, unknown>>(
    `SELECT m.*, p.name AS profile_name, p.vendor_kind
     FROM llm_vendor_models m
     JOIN llm_vendor_profiles p ON p.id = m.profile_id
     WHERE m.profile_id = ? AND m.owner_id = ?`,
    [profileId, ownerId]
  );
  return rows.map(mapVendorModelRow);
}

export async function getLlmVendorModelForOwner(
  id: string,
  ownerId: string
): Promise<LlmVendorModel | null> {
  const row = await db.queryOne<Record<string, unknown>>(
    `SELECT m.*, p.name AS profile_name, p.vendor_kind
     FROM llm_vendor_models m
     JOIN llm_vendor_profiles p ON p.id = m.profile_id
     WHERE m.id = ? AND m.owner_id = ?`,
    [id, ownerId]
  );
  return row ? mapVendorModelRow(row) : null;
}

export interface SaveLlmVendorModelInput {
  id?: string;
  profileId: string;
  modelId: string;
  displayName?: string;
  extraJson?: string | null;
}

export async function saveLlmVendorModel(
  ownerId: string,
  input: SaveLlmVendorModelInput
): Promise<LlmVendorModel> {
  const prof = await db.queryOne<{ id: string }>(
    'SELECT id FROM llm_vendor_profiles WHERE id = ? AND owner_id = ?',
    [input.profileId, ownerId]
  );
  if (!prof) throw new Error('Vendor profile not found or access denied');
  const id =
    input.id ||
    `llm_vmodel_${generateId()}`;
  const existing = await db.queryOne<{ id: string }>(
    'SELECT id FROM llm_vendor_models WHERE id = ? AND owner_id = ?',
    [id, ownerId]
  );
  if (input.id && !existing) {
    throw new Error('Model not found or access denied');
  }
  const now = new Date().toISOString();
  if (getSqlDialect() === 'mysql') {
    await db.execute(
      `INSERT INTO llm_vendor_models (id, owner_id, profile_id, model_id, display_name, extra_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE profile_id=VALUES(profile_id), model_id=VALUES(model_id), display_name=VALUES(display_name), extra_json=VALUES(extra_json), updated_at=VALUES(updated_at)`,
      [
        id,
        ownerId,
        input.profileId,
        input.modelId,
        input.displayName ?? null,
        input.extraJson ?? null,
        now,
        now,
      ]
    );
  } else {
    await db.execute(
      `INSERT INTO llm_vendor_models (id, owner_id, profile_id, model_id, display_name, extra_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET profile_id=excluded.profile_id, model_id=excluded.model_id, display_name=excluded.display_name, extra_json=excluded.extra_json, updated_at=excluded.updated_at`,
      [
        id,
        ownerId,
        input.profileId,
        input.modelId,
        input.displayName ?? null,
        input.extraJson ?? null,
        now,
        now,
      ]
    );
  }
  const saved = await getLlmVendorModelForOwner(id, ownerId);
  if (!saved) throw new Error('Failed to persist vendor model');
  return saved;
}

export async function deleteLlmVendorModel(id: string, ownerId: string): Promise<boolean> {
  if (!(await getLlmVendorModelForOwner(id, ownerId))) return false;
  await db.execute(
    'UPDATE llm_agents SET configured_model_id = NULL WHERE configured_model_id = ? AND owner_id = ?',
    [id, ownerId]
  );
  const r = await db.execute(
    'DELETE FROM llm_vendor_models WHERE id = ? AND owner_id = ?',
    [id, ownerId]
  );
  return (r.changes ?? 0) > 0;
}

// ==================== LLM Skills / Tools ====================

async function loadLlmToolStepsForTool(toolId: string): Promise<Step[]> {
  const rows = await db.query<Record<string, unknown>>(
    'SELECT * FROM llm_tool_steps WHERE tool_id = ? ORDER BY step_order',
    [toolId]
  );
  return rows.map((s) => ({
    id: String(s.id),
    type: String(s.type) as StepType,
    name: String(s.name),
    description: s.description != null ? String(s.description) : undefined,
    config: (() => {
      try {
        return JSON.parse(String(s.config || '{}')) as Record<string, unknown>;
      } catch {
        return {};
      }
    })(),
    order: Number(s.step_order),
  }));
}

function mapSkillRow(row: Record<string, unknown>): LlmSkill {
  return {
    id: row.id as string,
    ownerId: row.owner_id as string,
    name: row.name as string,
    description: (row.description as string) || undefined,
    content: String(row.content),
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

function mapToolRow(row: Record<string, unknown>): LlmTool {
  const sc = row._step_count;
  return {
    id: row.id as string,
    ownerId: row.owner_id as string,
    name: row.name as string,
    description: (row.description as string) || undefined,
    definitionJson: String(row.definition_json),
    stepCount: sc != null && !Number.isNaN(Number(sc)) ? Number(sc) : undefined,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

export async function getLlmSkillsByOwner(ownerId: string): Promise<LlmSkill[]> {
  const rows = await db.query<Record<string, unknown>>(
    `SELECT * FROM llm_skills WHERE owner_id = ? OR owner_id = ?
     ORDER BY CASE WHEN owner_id = ? THEN 0 ELSE 1 END, updated_at DESC`,
    [ownerId, PRESET_LIBRARY_OWNER_ID, ownerId]
  );
  return rows.map(mapSkillRow);
}

export async function getLlmSkillForOwner(id: string, ownerId: string): Promise<LlmSkill | null> {
  const row = await db.queryOne<Record<string, unknown>>(
    'SELECT * FROM llm_skills WHERE id = ? AND (owner_id = ? OR owner_id = ?)',
    [id, ownerId, PRESET_LIBRARY_OWNER_ID]
  );
  return row ? mapSkillRow(row) : null;
}

export interface SaveLlmSkillInput {
  id?: string;
  name: string;
  description?: string;
  content: string;
}

export async function saveLlmSkill(ownerId: string, input: SaveLlmSkillInput): Promise<LlmSkill> {
  await requireOwner(ownerId);
  const id =
    input.id ||
    `llm_skill_${generateId()}`;
  const existing = await db.queryOne<{ id: string }>(
    'SELECT id FROM llm_skills WHERE id = ? AND owner_id = ?',
    [id, ownerId]
  );
  if (input.id && !existing) {
    throw new Error('Skill not found or access denied');
  }
  const now = new Date().toISOString();
  await db.execute(sqlUpsertLlmSkill(), [
      id,
      ownerId,
      input.name,
      input.description ?? null,
      input.content,
      now,
      now,
    ]
  );
  const s = await getLlmSkillForOwner(id, ownerId);
  if (!s) throw new Error('Failed to save skill');
  return s;
}

export async function deleteLlmSkill(id: string, ownerId: string): Promise<boolean> {
  const r = await db.execute(
    'DELETE FROM llm_skills WHERE id = ? AND owner_id = ?',
    [id, ownerId]
  );
  return (r.changes ?? 0) > 0;
}

export async function getLlmToolsByOwner(ownerId: string): Promise<LlmTool[]> {
  const rows = await db.query<Record<string, unknown>>(
    `SELECT t.*, (SELECT COUNT(*) FROM llm_tool_steps s WHERE s.tool_id = t.id) AS _step_count
     FROM llm_tools t WHERE t.owner_id = ? OR t.owner_id = ?
     ORDER BY CASE WHEN t.owner_id = ? THEN 0 ELSE 1 END, t.updated_at DESC`,
    [ownerId, PRESET_LIBRARY_OWNER_ID, ownerId]
  );
  return rows.map(mapToolRow);
}

/** 被工具的步骤用到的 Agent */
export async function getAgentIdsUsedByTools(ownerId: string): Promise<string[]> {
  const rows = await db.query<{ config: string }>(
    `SELECT s.config FROM llm_tool_steps s JOIN llm_tools t ON t.id = s.tool_id
     WHERE s.type = 'llm_agent' AND t.owner_id = ?`,
    [ownerId]
  );
  return rows.flatMap((r) => {
    try {
      const id = (JSON.parse(String(r.config || '{}')) as { agentId?: unknown }).agentId;
      return typeof id === 'string' ? [id] : [];
    } catch {
      return [];
    }
  });
}

export async function getLlmToolForOwner(id: string, ownerId: string): Promise<LlmTool | null> {
  const row = await db.queryOne<Record<string, unknown>>(
    'SELECT * FROM llm_tools WHERE id = ? AND (owner_id = ? OR owner_id = ?)',
    [id, ownerId, PRESET_LIBRARY_OWNER_ID]
  );
  if (!row) return null;
  const base = mapToolRow(row);
  const steps = await loadLlmToolStepsForTool(id);
  const { stepCount: _omit, ...rest } = base;
  return { ...rest, steps };
}

export interface SaveLlmToolInput {
  id?: string;
  name: string;
  description?: string;
  definitionJson: string;
  /** 传入则整表替换该工具的步骤；不传则更新时保留原步骤 */
  steps?: Step[];
}

export async function saveLlmTool(ownerId: string, input: SaveLlmToolInput): Promise<LlmTool> {
  await requireOwner(ownerId);
  JSON.parse(input.definitionJson);
  const isNew = !input.id;
  const id =
    input.id ||
    `llm_tool_${generateId()}`;
  const existing = await db.queryOne<{ id: string }>(
    'SELECT id FROM llm_tools WHERE id = ? AND owner_id = ?',
    [id, ownerId]
  );
  if (!isNew && !existing) {
    throw new Error('Tool not found or access denied');
  }
  const now = new Date().toISOString();
  await db.execute(sqlUpsertLlmTool(), [
      id,
      ownerId,
      input.name,
      input.description ?? null,
      input.definitionJson,
      now,
      now,
    ]
  );

  if (input.steps !== undefined) {
    await db.execute('DELETE FROM llm_tool_steps WHERE tool_id = ?', [id]);
    for (const step of input.steps) {
      await db.execute(
        `INSERT INTO llm_tool_steps (id, tool_id, type, name, description, config, step_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          step.id,
          id,
          step.type,
          step.name,
          step.description ?? null,
          JSON.stringify(step.config ?? {}),
          step.order,
          now,
          now,
        ]
      );
    }
  }

  const t = await getLlmToolForOwner(id, ownerId);
  if (!t) throw new Error('Failed to save tool');
  return t;
}

export async function deleteLlmTool(id: string, ownerId: string): Promise<boolean> {
  const r = await db.execute(
    'DELETE FROM llm_tools WHERE id = ? AND owner_id = ?',
    [id, ownerId]
  );
  return (r.changes ?? 0) > 0;
}

// ==================== 初始化 RBAC ====================
/**
 * 以前注册的用户都是查看者（或没有角色），但能管理自己的机器人。第一次加入 member 角色时补给他们，之后不再改动。
 * 先建一个没有权限的角色，补完再由 initializeRBAC 写入权限；中途失败时下次会重做。
 */
async function addMemberRole(): Promise<void> {
  const { id, name, description } = SYSTEM_ROLES.MEMBER;
  await db.execute(sqlUpsertSystemRole(), [id, name, description ?? null, '[]', 1]);
  await db.execute(
    `INSERT INTO user_roles (user_id, role_id)
     SELECT u.id, 'member' FROM users u
     WHERE u.id <> ?
       AND NOT EXISTS (SELECT 1 FROM user_roles o WHERE o.user_id = u.id AND o.role_id <> 'viewer')`,
    [PRESET_LIBRARY_OWNER_ID],
  );
}

export async function initializeRBAC(): Promise<void> {
  if (!(await getRole(SYSTEM_ROLES.MEMBER.id))?.permissions.length) await addMemberRole();
  for (const role of Object.values(SYSTEM_ROLES)) {
    await db.execute(sqlUpsertSystemRole(), [
      role.id,
      role.name,
      role.description ?? null,
      JSON.stringify(role.permissions),
      role.isSystem ? 1 : 0,
    ]);
  }
}
