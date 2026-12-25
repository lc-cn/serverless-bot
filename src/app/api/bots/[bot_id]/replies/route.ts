import { NextRequest, NextResponse } from 'next/server';
import { listReplyModels } from '@/lib/bots/reply-options';
import { apiRequireBotAccess, apiRequirePermission, apiRequireWrite } from '@/lib/auth/permissions';
import { writeAuditLog } from '@/lib/audit';
import { DEFAULT_BOT_SETTINGS, getBotSettings, hasBotSettings, saveBotSettings, updateBotSettings } from '@/lib/bots/bot-settings';
import { apiMessage } from '@/lib/i18n/api-message';
import {
  autoReplyName,
  buildRecords,
  createAgent,
  deleteAutoReply,
  findAutoReply,
  findCatchAllFlows,
  listAutoReplies,
  pickPriority,
  AutoReplySchema,
  tryModel,
} from '@/lib/bots/auto-reply';
import { hasPermission, storage } from '@/lib/persistence';
import { allowAiRequest } from '@/lib/security/rate-limit';
import { createWithinLimit } from '@/lib/security/resource-limits';

export const maxDuration = 60;

async function fail(status: number, key: string, values?: Record<string, string>) {
  return NextResponse.json({ error: await apiMessage(key, values) }, { status });
}

type Route = { params: Promise<{ bot_id: string }> };

export async function GET(_request: NextRequest, { params }: Route) {
  const { error, bot } = await apiRequireBotAccess((await params).bot_id, 'read');
  if (error) return error;
  const [replies, { replyOrder }] = await Promise.all([bot!.ownerId ? listAutoReplies(bot!) : [], getBotSettings(bot!.id).catch(() => DEFAULT_BOT_SETTINGS)]);
  return NextResponse.json({ replies, order: replyOrder });
}

/** 一次建好一条自动回复。中途失败时撤销已建的部分 */
export async function POST(request: NextRequest, { params }: Route) {
  const { error, session } = await apiRequireWrite('flows', 'create');
  if (error) return error;

  const parsed = AutoReplySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(400, 'quickStart.invalid');
  const { words, where, replaces, reply } = parsed.data;

  const access = await apiRequireBotAccess((await params).bot_id, 'write');
  if (access.error) return access.error;
  const bot = access.bot!;
  const user = session!.user;
  // 流程按机器人归属的用户加载，替别人建的流程不会运行
  if (bot.ownerId !== user.id) return fail(400, 'quickStart.notOwner');

  const old = replaces ? await findAutoReply(bot, replaces) : null;
  if (replaces) {
    const gate = await apiRequireWrite('flows', 'delete');
    if (gate.error) return gate.error;
    if (!old?.parts) return fail(404, 'autoReply.missing');
  }
  const enabled = old?.flow.enabled ?? true;

  const flows = (await storage.listFlowsForUser(user.id, 'message')).filter((f) => f.id !== replaces);
  const catchAll = await findCatchAllFlows(bot, flows);
  const same = words.length === 0 && enabled ? catchAll.find((c) => c.where === where) : undefined;
  if (same) return fail(409, 'quickStart.catchAllExists', { name: same.flow.name });

  if (reply.kind === 'ai') {
    const gate = await apiRequirePermission('agents:manage');
    if (gate.error) return gate.error;
    if (reply.modelId) {
      const models = await listReplyModels(user.id);
      if (!models.some((m) => m.id === reply.modelId)) return fail(400, 'quickStart.modelMissing');
    } else if (reply.connection) {
      if (!(await allowAiRequest(user.id))) return fail(429, 'tooManyRequests');
      try {
        await tryModel(reply.connection);
      } catch (e) {
        return fail(400, 'quickStart.modelFailed', { reason: e instanceof Error ? e.message : String(e) });
      }
    } else {
      return fail(400, 'quickStart.invalid');
    }
  }

  const undo: (() => Promise<unknown>)[] = [];
  const rollback = async () => {
    for (const step of undo.reverse()) {
      await step().catch((e) => console.error('[quick-start] rollback failed', e));
    }
  };

  try {
    const name = await autoReplyName(bot, words);
    const agentId = reply.kind === 'ai' ? await createAgent(user.id, reply, name, undo) : null;
    const { trigger, job, flow } = buildRecords({
      bot,
      userId: user.id,
      name,
      words,
      where,
      texts: reply.kind === 'text' ? reply.texts : null,
      extras: reply.kind === 'text' ? reply.extras : undefined,
      agentId,
      priority: pickPriority({ words, where }, flows, catchAll),
      enabled,
    });

    const steps = [
      {
        resource: 'triggers' as const,
        save: () => storage.saveTrigger(trigger),
        undo: () => storage.deleteTrigger(trigger.id, user.id),
      },
      ...(job
        ? [
            {
              resource: 'jobs' as const,
              save: () => storage.saveJob(job),
              undo: () => storage.deleteJob(job.id, user.id),
            },
          ]
        : []),
      {
        resource: 'flows' as const,
        save: () => storage.saveFlow(flow),
        undo: () => storage.deleteFlow(flow.id, user.id),
      },
    ];
    for (const step of steps) {
      const limited = await createWithinLimit({ user, ...step });
      if (limited) {
        await rollback();
        return limited;
      }
      undo.push(step.undo);
    }
    if (old?.parts) {
      // 新的接着排在原来的位置
      await updateBotSettings(bot.id, (now) =>
        now.replyOrder.includes(old.flow.id) ? { ...now, replyOrder: now.replyOrder.map((id) => (id === old.flow.id ? flow.id : id)) } : null,
      ).catch((e) => console.warn('[quick-start] place in order not kept', e));
      await storage.deleteFlow(old.flow.id, user.id);
      // 换好了；背后没人用的部分删不掉也不影响回复，不撤销
      const keepAgent = old.shared || !hasPermission(user.permissions || [], ['agents:manage']);
      await deleteAutoReply(old.parts, keepAgent).catch((e) => console.warn('[quick-start] old reply not cleaned up', e));
    }

    // AI 可能因为密钥、额度或网络出错，第一次设置时先填好出错时的回复，之后可在机器人设置里改
    if (reply.kind === 'ai') {
      try {
        if (!(await hasBotSettings(bot.id))) {
          await saveBotSettings(bot.id, {
            ...DEFAULT_BOT_SETTINGS,
            failureReply: await apiMessage('autoReply.defaultFailure'),
          });
        }
      } catch (e) {
        // 自动回复已经建好，不因为这一项没存上而撤销
        console.warn('[quick-start] default failure reply not saved', e);
      }
    }

    await writeAuditLog({
      actorUserId: user.id,
      action: 'flow.create',
      entityType: 'flow',
      entityId: flow.id,
      payload: { name: flow.name, eventType: flow.eventType, enabled, source: 'quick-start', ...(replaces ? { replaces } : {}) },
      request,
    });
    return NextResponse.json({ success: true, flow });
  } catch (e) {
    console.error('[quick-start] failed', e);
    await rollback();
    return fail(500, 'quickStart.failed');
  }
}
