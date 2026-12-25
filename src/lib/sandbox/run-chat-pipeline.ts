import { randomUUID } from 'node:crypto';
import { SandboxBot } from '@/lib/sandbox/sandbox-bot';
import { buildSandboxChatMessageEvent } from '@/lib/sandbox/build-message-event';
import {
  cacheWebhookChatDirectory,
  runWebhookFlowPipeline,
} from '@/lib/webhook/process-webhook-flows';
import type { BotConfig, MessageEvent } from '@/types';
import type { FlowExecutionResult } from '@/core/flow';
import type { SandboxOutboundCapture } from '@/lib/sandbox/sandbox-bot';

/** 虚拟 Bot ID，不落库；以当前登录用户为 owner 加载 Flow 快照 */
export const SANDBOX_CHAT_BOT_ID = 'sandbox_chat';

function now(): number {
  return Date.now();
}

export async function runSandboxChatPipeline(opts: {
  userId: string;
  text: string;
  /** 以这个机器人的身份运行，限定了机器人的触发器才会匹配；调用方须先核对归属 */
  botId?: string;
  /** 当成在群里说的 */
  inGroup?: boolean;
  /** 若省略则内部生成，便于路由提前下发 start 事件 */
  traceId?: string;
}): Promise<{
  traceId: string;
  event: MessageEvent;
  flowResults: FlowExecutionResult[];
  outbound: SandboxOutboundCapture[];
}> {
  const traceId = opts.traceId ?? randomUUID();
  const botId = opts.botId ?? SANDBOX_CHAT_BOT_ID;
  const cfg: BotConfig = {
    id: botId,
    platform: 'sandbox',
    name: 'Chat',
    enabled: true,
    config: { captureOutbound: true },
    ownerId: opts.userId,
    createdAt: now(),
    updatedAt: now(),
  };
  const bot = new SandboxBot(cfg);
  const groupId = `try-${opts.userId}`;
  const event = buildSandboxChatMessageEvent(botId, {
    text: opts.text,
    subType: opts.inGroup ? 'group' : 'private',
    groupId: opts.inGroup ? groupId : undefined,
    // 每个用户各用一份聊天记录
    senderUserId: opts.userId,
    senderNickname: '我',
  });

  try {
    await cacheWebhookChatDirectory({ platform: 'sandbox', botId, event });
  } catch (e) {
    console.warn('[sandbox chat] cacheWebhookChatDirectory', e);
  }

  const flowResults = await runWebhookFlowPipeline({
    platform: 'sandbox',
    botId,
    event,
    bot,
    traceId,
  });

  return { traceId, event, flowResults, outbound: bot.outboundCaptures.map((o) => ((o.target.type === 'group' ? o.target.groupId !== groupId : o.target.userId !== opts.userId) ? { ...o, notice: true } : o)) };
}

export function serializeFlowResultsForWire(flowResults: FlowExecutionResult[]) {
  return flowResults.map((r) => ({
    flowId: r.flowId,
    matched: r.matched,
    executed: r.executed,
    duration: r.duration,
    error: r.error,
    jobs: r.jobs.map((j) => ({
      jobId: j.jobId,
      executed: j.executed,
      duration: j.duration,
      error: j.error,
      steps: j.steps.map((s) => ({
        stepId: s.stepId,
        success: s.success,
        duration: s.duration,
        error: s.error,
        data: s.data,
      })),
    })),
  }));
}
