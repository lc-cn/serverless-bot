import { NextRequest, NextResponse } from 'next/server';
import { apiRequireBotAccess, apiRequirePermission, apiRequireWrite } from '@/lib/auth/permissions';
import { writeAuditLog } from '@/lib/audit';
import { apiMessage } from '@/lib/i18n/api-message';
import {
  buildRecords,
  createAgent,
  findCatchAllFlows,
  pickPriority,
  QuickStartSchema,
  tryModel,
} from '@/lib/onboarding/quick-start';
import { storage } from '@/lib/persistence';
import { allowAiRequest } from '@/lib/security/rate-limit';
import { createWithinLimit } from '@/lib/security/resource-limits';

export const maxDuration = 60;

async function fail(status: number, key: string, values?: Record<string, string>) {
  return NextResponse.json({ error: await apiMessage(key, values) }, { status });
}

/** 新手引导第二步：一次建好机器人的自动回复。中途失败时撤销已建的部分 */
export async function POST(request: NextRequest) {
  const { error, session } = await apiRequireWrite('flows', 'create');
  if (error) return error;

  const parsed = QuickStartSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(400, 'quickStart.invalid');
  const { botId, keyword, reply } = parsed.data;

  const access = await apiRequireBotAccess(botId, 'write');
  if (access.error) return access.error;
  const bot = access.bot!;
  const user = session!.user;
  // 流程按机器人归属的用户加载，替别人建的流程不会运行
  if (bot.ownerId !== user.id) return fail(400, 'quickStart.notOwner');

  const flows = await storage.listFlowsForUser(user.id, 'message');
  const catchAll = await findCatchAllFlows(bot, flows);
  if (!keyword && catchAll.length > 0) {
    return fail(409, 'quickStart.catchAllExists', { name: catchAll[0].name });
  }

  if (reply.kind === 'ai') {
    const gate = await apiRequirePermission('agents:manage');
    if (gate.error) return gate.error;
    if (reply.modelId) {
      const models = await storage.getLlmVendorModelsByOwner(user.id);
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
    const fullName = await apiMessage(keyword ? 'quickStart.keywordName' : 'quickStart.allName', {
      bot: bot.name,
      keyword,
    });
    // 数据库里名称最长 255 个字符
    const name = Array.from(fullName).slice(0, 200).join('');
    const agentId = reply.kind === 'ai' ? await createAgent(user.id, reply, name, undo) : null;
    const { trigger, job, flow } = buildRecords({
      bot,
      userId: user.id,
      name,
      keyword,
      text: reply.kind === 'text' ? reply.text : null,
      agentId,
      priority: pickPriority(keyword, flows, catchAll),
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

    await writeAuditLog({
      actorUserId: user.id,
      action: 'flow.create',
      entityType: 'flow',
      entityId: flow.id,
      payload: { name: flow.name, eventType: flow.eventType, enabled: true, source: 'quick-start' },
      request,
    });
    return NextResponse.json({ success: true, flow });
  } catch (e) {
    console.error('[quick-start] failed', e);
    await rollback();
    return fail(500, 'quickStart.failed');
  }
}
