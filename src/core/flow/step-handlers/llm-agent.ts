import type { BotEvent, FlowAction, MessageEvent, Step } from '@/types';
import { buildLlmAgentPromptSysVars } from '@/lib/llm/agent-prompt-sys';
import { chatStoreRowsToSlidingLlmHistory } from '@/lib/chat/sliding-llm-history';
import { allowChatterAi, refundChatterAi } from '@/lib/bots/chatter-limit';
import { getBotSettings } from '@/lib/bots/bot-settings';
import { knowledgePrompt, readDocuments } from '@/lib/bots/knowledge';
import { loadImages, rememberImages } from '@/lib/chat/images';
import { isAnsweredWithLater } from '@/lib/chat/quick-messages';
import { markWaiting, type WaitingReason } from '@/lib/chat/waiting';
import { takeMark, UPSET_PROMPT } from '@/lib/bots/reply-marks';
import { saveMood } from '@/lib/customers/profile';
import { inBackground } from '@/lib/shared/in-background';
import { withoutMarks } from '@/lib/shared/plain-marks';
import { recordUnanswered, takeUnansweredMark, UNANSWERED_PROMPT, unsureReply, withoutInstructions } from '@/lib/bots/unanswered';
import { wechatMpPassiveReplyStorage } from '@/lib/runtime/wechat-mp-passive-context';
import { messageTextFromMessageEvent, resolveChatMemoryPeer } from '@/lib/chat/chat-memory-peer';
import { getChatStore, storage } from '@/lib/persistence';
import { getConfiguredModelRuntimeSource } from '@/lib/persistence/data';
import { storedMessageId } from '@/lib/persistence/chat-store';
import { decryptAgentApiKey } from '@/lib/crypto/agent-key-crypto';
import { parseVendorProfileExtraJson } from '@/llm/vendor-http-options';
import { chatWithImages } from '@/llm/images';
import { getLlmAdapter } from '@/llm/registry';
import { executeLlmWithFallback, type LlmExecutionTarget } from '@/llm/executor';
import type { ChatMessage, LlmChatRequest, LlmChatResult, LlmToolCall } from '@/llm/types';
import { recordLlmUsage } from '@/lib/billing/credits';
import { isManagedCallNotBilled, managedChat } from '@/lib/billing/managed-chat';
import { isManagedModelRef } from '@/lib/billing/managed-llm-settings';
import type { JobContext } from '../types';
import { FlowRateError, takeFlowRequest } from '../flow-rate';
import { interpolate } from '../step-template';

type SharedParams = Omit<LlmChatRequest, 'apiKey' | 'baseUrl' | 'model' | 'vendorHttp'>;

/** 换说法只是为了查得更准，等太久就按原话查 */
const SEARCH_TERMS_TIMEOUT_MS = 5_000;
/** 太慢或给不出说法的模型，过一段时间再试，免得每条消息都白等 */
const SEARCH_TERMS_RETRY_MS = 10 * 60_000;
const searchTermsPaused = new Map<string, number>();

function pauseSearchTerms(agentId: string): void {
  if (searchTermsPaused.size >= 1_000) searchTermsPaused.clear();
  searchTermsPaused.set(agentId, Date.now() + SEARCH_TERMS_RETRY_MS);
}

const UNSEEN_MEDIA_PROMPT =
  '对方发来了图片、语音、视频或文件，你看不到里面的内容。不要猜，也不要假装看过：告诉对方你暂时看不了，请对方用文字说明。文字里能回答的部分照常回答。';
const UNSEEN_QUOTE_PROMPT = '对方引用了前面的一张图片，你看不到。问的是图片里的内容时，不要猜，请对方用文字说明；和图片无关的照常回答。';
const SOME_IMAGES_PROMPT = '对方发来的图片没有全部打开，你只看得到附上的这几张。';
const EARLIER_IMAGES_PROMPT = '附上的图片是对方刚才发来的，和现在的问题无关时不用提。';
const OTHER_PLACEHOLDER = /\[(?:语音|音频|视频|视频消息|附件|文件|(?:文件|附件):[^\]]*)\]/;
const MEDIA_PLACEHOLDER = /\[(?:图片|语音|音频|视频|视频消息|附件|文件|(?:文件|附件):[^\]]*)\]/;

/** 这条消息，或前面还没回答的消息里，有模型看不到的内容。平台已经把语音转成文字的不算 */
export function hasUnseenMedia(event: MessageEvent, history: ChatMessage[], seesImages = false): boolean {
  if (event.content.some((seg) => !seg.data.quoted && ['video', 'file', ...(seesImages ? [] : ['image'])].includes(seg.type))) return true;
  const placeholder = seesImages ? OTHER_PLACEHOLDER : MEDIA_PLACEHOLDER;
  // 群里前面的消息多半是别人发的
  if (event.subType === 'group') return placeholder.test(messageTextFromMessageEvent(event));
  const answered = history.findLastIndex((m) => m.role === 'assistant');
  const waiting = history.slice(answered + 1).filter((m) => m.role === 'user').map((m) => m.content);
  return [messageTextFromMessageEvent(event), ...waiting].some((text) => typeof text === 'string' && placeholder.test(text));
}

/** 对方引用的那条消息说了什么，“这个多少钱”才知道问的是哪个 */
function quotedText(event: MessageEvent): string {
  const text = event.content.find((seg) => seg.type === 'reply')?.data.text;
  return typeof text === 'string' ? text.trim().slice(0, 1000) : '';
}

export type LlmToolRunner = (
  steps: Step[],
  parentContext: JobContext,
  toolArgs: Record<string, unknown>
) => Promise<{ ok: boolean; payload: string }>;

function parseOpenAiToolCalls(raw: unknown): Array<{
  id: string;
  function: { name: string; arguments: string };
}> {
  const choices = (raw as { choices?: Array<{ message?: { tool_calls?: unknown } }> })?.choices;
  const msg = choices?.[0]?.message;
  const tc = msg?.tool_calls;
  if (!Array.isArray(tc) || tc.length === 0) return [];
  const out: Array<{ id: string; function: { name: string; arguments: string } }> = [];
  for (const x of tc) {
    if (!x || typeof x !== 'object') continue;
    const o = x as { id?: string; function?: { name?: string; arguments?: string } };
    const id = o.id != null ? String(o.id) : '';
    const name = o.function?.name != null ? String(o.function.name) : '';
    const args = o.function?.arguments != null ? String(o.function.arguments) : '{}';
    if (id && name) out.push({ id, function: { name, arguments: args } });
  }
  return out;
}

function extractToolCalls(result: { toolCalls?: LlmToolCall[]; raw: unknown }): LlmToolCall[] {
  if (result.toolCalls && result.toolCalls.length > 0) return result.toolCalls;
  const legacy = parseOpenAiToolCalls(result.raw);
  return legacy.map((tc) => ({
    id: tc.id,
    name: tc.function.name,
    arguments: tc.function.arguments,
  }));
}

function contextWithAgentPromptSys(context: JobContext): JobContext {
  const base = buildLlmAgentPromptSysVars();
  const raw = context.variables.sys;
  const mergedSys: Record<string, unknown> =
    raw !== null && typeof raw === 'object' && !Array.isArray(raw)
      ? { ...base, ...(raw as Record<string, unknown>) }
      : { ...base };
  return {
    ...context,
    variables: {
      ...context.variables,
      sys: mergedSys,
    },
  };
}

export async function executeLlmAgent(
  action: FlowAction,
  context: JobContext,
  runToolSteps: LlmToolRunner
): Promise<unknown> {
  const cleanups: (() => void)[] = [];
  try {
    return await runLlmAgent(action, context, runToolSteps, (cleanup) => cleanups.push(cleanup));
  } catch (e) {
    await refundChatterAi(context.bot.id, context.event);
    throw e;
  } finally {
    for (const cleanup of cleanups) cleanup();
  }
}

/** 前面聊过的，不含这一条。读不到时当作没有 */
async function loadHistory(event: BotEvent, turns: number): Promise<ChatMessage[]> {
  const peer = resolveChatMemoryPeer(event);
  if (!peer) return [];
  const maxUi = Math.max(2, turns * 2);
  try {
    const raw = await getChatStore().listMessages({
      platform: peer.platform,
      botId: peer.botId,
      peerType: peer.peerType,
      peerId: peer.peerId,
      limit: maxUi + 16,
      offset: 0,
    });
    const excludeMessageIds = new Set<string>();
    if (event.type === 'message') {
      const me = event as MessageEvent;
      for (const id of [me.messageId, me.id]) {
        if (id) excludeMessageIds.add(id).add(storedMessageId(id));
      }
    }
    return chatStoreRowsToSlidingLlmHistory(raw, { maxUiMessages: maxUi, excludeMessageIds });
  } catch (e) {
    console.warn('[llm_agent] load chat history failed', e);
    return [];
  }
}

async function runLlmAgent(
  action: FlowAction,
  context: JobContext,
  runToolSteps: LlmToolRunner,
  onFinish: (cleanup: () => void) => void,
): Promise<unknown> {
  const config = action.config as {
    agentId?: string;
    /** 不指定 agentId 时，直接用这个模型和提示词 */
    modelId?: string;
    systemPrompt?: string;
    userPrompt?: string;
    /** 回答会直接发给对方：答不上来或对方要找真人时，交给主人 */
    askOwner?: boolean;
    /** 对方接连发来几条时，合成一次回答 */
    mergeQuick?: boolean;
    saveAs?: string;
    saveRawAs?: string;
    temperature?: number;
    maxTokens?: number;
    timeout?: number;
    skillInject?: 'inherit' | 'none' | 'summary' | 'full';
    loadSkillIds?: string;
  };

  const ownerId = context.bot.ownerId;
  if (!ownerId) {
    throw new Error('Bot has no ownerId; cannot resolve LLM Agent');
  }

  const inline = !config.agentId && config.modelId ? { modelId: config.modelId, systemPrompt: config.systemPrompt ?? '' } : undefined;
  const agentId = inline ? `model:${inline.modelId}` : interpolate(String(config.agentId || ''), context).trim();
  if (!agentId) {
    throw new Error('llm_agent: agentId is required');
  }

  let loadSkillIdsFull: string[] | undefined;
  if (config.loadSkillIds != null && String(config.loadSkillIds).trim()) {
    const raw = interpolate(String(config.loadSkillIds), context).trim();
    try {
      const p = JSON.parse(raw);
      if (Array.isArray(p)) loadSkillIdsFull = p.map(String);
    } catch {
      loadSkillIdsFull = raw
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }

  const injectOpt =
    config.skillInject === 'none' ||
    config.skillInject === 'summary' ||
    config.skillInject === 'full'
      ? config.skillInject
      : undefined;

  // 数据库在别处，每次读都要等一个来回：用得上的先一起读，要用时再取结果
  const settings = getBotSettings(context.bot.id);
  const documents = context.event.type === 'message' ? readDocuments(context.bot.id) : Promise.resolve([]);
  // 中途不用回答了就用不到；用到时照常抛出
  settings.catch(() => undefined);
  documents.catch(() => undefined);

  const runtime = await storage.getLlmAgentRuntime(agentId, ownerId, {
    skillInject: injectOpt,
    loadSkillIdsFull,
    inline,
    beforeMcpConnect: () => takeFlowRequest('ai', context),
  });
  if (!runtime) {
    throw new Error(`LLM Agent not found or access denied: ${agentId}`);
  }

  const varName = (config.saveAs && String(config.saveAs).trim()) || 'llmReply';
  // 后一条要靠聊天记录才知道前面说了什么，没有记忆或记得太少时不合并
  const remembers = runtime.memoryMode === 'sliding_window' && runtime.memoryWindowTurns >= 3;
  if (remembers) await rememberImages(context.event);
  if (config.mergeQuick && remembers && (await isAnsweredWithLater(context.event, agentId))) {
    context.variables[varName] = '';
    return { type: 'llm_agent', saveAs: varName, contentLength: 0, hasRaw: false, merged: true };
  }

  // 要在上面等完以后再读：等的时候机器人可能刚答完前一句
  const loadingHistory = runtime.memoryMode === 'sliding_window' ? loadHistory(context.event, runtime.memoryWindowTurns) : Promise.resolve([]);
  if (!(await allowChatterAi(context.bot.id, context.event, settings))) {
    throw new FlowRateError('这个人今天的 AI 提问次数已用完', 'chatter');
  }

  onFinish(context.bot.startTyping(context.event));
  const px = contextWithAgentPromptSys(context);

  let systemContent = runtime.presetSystemPrompt ? interpolate(runtime.presetSystemPrompt, px) : '';
  if (runtime.skillsJson) {
    const skills = interpolate(runtime.skillsJson, px);
    systemContent = systemContent ? `${systemContent}\n\n${skills}` : skills;
  }

  const userContent = config.userPrompt ? interpolate(config.userPrompt, px) : '';

  const messages: ChatMessage[] = [];
  if (systemContent.trim()) {
    messages.push({ role: 'system', content: systemContent });
  }

  messages.push(...(await loadingHistory));

  const history = messages.slice();
  const quoted = context.event.type === 'message' ? quotedText(context.event as MessageEvent) : '';
  const question: ChatMessage & { role: 'user' } = {
    role: 'user',
    content: (quoted && `（对方引用了这条消息：「${quoted}」）\n`) + (userContent || '(empty user prompt)'),
  };
  messages.push(question);
  /** 带着图片，和模型看不了图片时，分别要对它说的话 */
  const imageNotes = { seen: '', unseen: '' };

  let tools: unknown[] | undefined;
  if (runtime.toolsJson) {
    try {
      const parsed = JSON.parse(runtime.toolsJson) as unknown;
      tools = Array.isArray(parsed) ? parsed : undefined;
    } catch {
      tools = undefined;
    }
  }

  const timeoutMs = config.timeout ?? runtime.extra.timeoutMs ?? 60000;
  const temperature = config.temperature ?? runtime.extra.temperature;
  const maxTokens = config.maxTokens ?? runtime.extra.maxTokens;
  const hasTools = Boolean(tools && tools.length > 0);
  const jsonMode = hasTools ? false : runtime.extra.jsonMode === true;

  const toolStepsMap = runtime.toolImplementationStepsByFunctionName ?? {};
  const mcpToolRouter = runtime.mcpToolRouter ?? {};
  const fromExtra = runtime.extra.maxToolRounds;
  const fromPlatform = context.platform?.llmAgentMaxToolRounds;
  let maxToolRounds = 8;
  if (fromExtra != null && Number.isFinite(fromExtra) && fromExtra > 0) {
    maxToolRounds = Math.min(64, Math.floor(fromExtra));
  } else if (fromPlatform != null && Number.isFinite(fromPlatform) && fromPlatform > 0) {
    maxToolRounds = Math.min(64, Math.floor(fromPlatform));
  }
  let lastRaw: unknown = null;
  let lastContent = '';
  let usedTools = false;

  const buildExecutionTargets = async (overrides: Partial<SharedParams> = {}): Promise<LlmExecutionTarget[]> => {
    const modelRefs = [
      runtime.configuredModelId,
      ...(runtime.extra.fallbackModelIds ?? []).filter((id) => id && id !== runtime.configuredModelId),
    ];

    const sharedParams: SharedParams = {
      messages,
      temperature,
      topP: runtime.extra.topP,
      maxTokens,
      stop: runtime.extra.stop,
      presencePenalty: runtime.extra.presencePenalty,
      frequencyPenalty: runtime.extra.frequencyPenalty,
      seed: runtime.extra.seed,
      reasoningEffort: runtime.extra.reasoningEffort,
      thinkingBudgetTokens: runtime.extra.thinkingBudgetTokens,
      promptCaching: runtime.extra.promptCaching,
      extraBody: runtime.extra.extraBody,
      jsonMode,
      tools: hasTools ? tools : undefined,
      timeoutMs,
      ...overrides,
    };

    const targets: LlmExecutionTarget[] = [];
    const chat = (send: (messages: ChatMessage[]) => Promise<LlmChatResult>) =>
      sharedParams.messages.some((m) => m.role === 'user' && m.images)
        ? chatWithImages(sharedParams.messages, imageNotes, send)
        : send(sharedParams.messages);

    for (let i = 0; i < modelRefs.length; i++) {
      const ref = modelRefs[i];
      if (isManagedModelRef(ref)) {
        // 内置模型不使用 extraBody，否则可以换掉模型或回答长度
        const { extraBody: _, ...request } = sharedParams;
        targets.push({
          label: ref,
          vendorKind: 'managed',
          request: { ...request, apiKey: '', baseUrl: '', model: ref },
          notBilled: isManagedCallNotBilled,
          chat: () => chat((messages) => managedChat(ownerId, ref, { ...request, messages }, { agentId, botId: context.bot.id })),
        });
      } else {
        const src =
          i === 0
            ? {
                vendorKind: runtime.vendorKind,
                apiBaseUrl: runtime.apiBaseUrl,
                apiKey: runtime.apiKey,
                modelId: runtime.defaultModel,
                vendorHttp: runtime.vendorHttp,
              }
            : await getConfiguredModelRuntimeSource(ref, ownerId).then((s) =>
                s
                  ? {
                      vendorKind: s.vendorKind,
                      apiBaseUrl: s.apiBaseUrl,
                      apiKey: decryptAgentApiKey(s.apiKeyEncrypted),
                      modelId: s.modelId,
                      vendorHttp: parseVendorProfileExtraJson(s.profileExtraJson),
                    }
                  : null
              );
        if (!src) continue;

        const request: LlmChatRequest = {
          ...sharedParams,
          apiKey: src.apiKey,
          baseUrl: src.apiBaseUrl,
          model: src.modelId,
          vendorHttp: src.vendorHttp,
        };
        targets.push({
          label: ref,
          vendorKind: src.vendorKind,
          request,
          chat: () => chat((messages) => getLlmAdapter(src.vendorKind).chat({ ...request, messages })),
          afterCall: async ({ ok, result, error, latencyMs }) => {
            recordLlmUsage({
              userId: ownerId,
              agentId,
              botId: context.bot.id,
              source: 'byok',
              providerId: src.vendorKind,
              modelId: src.modelId,
              protocol: src.vendorKind,
              usage: result?.usage,
              costUsdMicros: 0,
              latencyMs,
              status: ok ? 'ok' : 'error',
              errorMessage: error ? (error instanceof Error ? error.message : String(error)) : null,
            });
          },
        });
      }
    }

    return targets;
  };

  // 先占用这次回答的次数，用完时不再为它查资料
  await takeFlowRequest('ai', context);

  let askedText = '';
  /** 要求模型在答不上来时写标记；输出 JSON 时不要求 */
  let marked = false;
  /** 私聊里还要求看出对方是不是着急了 */
  let watchesMood = false;
  if (context.event.type === 'message') {
    askedText = messageTextFromMessageEvent(context.event as MessageEvent);
    // “那多少钱？”这样的追问要带上前一句才找得到资料
    const previous = history.findLast((m) => m.role === 'user')?.content ?? '';
    const findTerms = async (request: ChatMessage[]) => {
      await takeFlowRequest('ai', context);
      const [target] = await buildExecutionTargets({
        messages: request,
        maxTokens: 300,
        stop: undefined,
        reasoningEffort: undefined,
        thinkingBudgetTokens: undefined,
        jsonMode: false,
        tools: undefined,
        timeoutMs: SEARCH_TERMS_TIMEOUT_MS,
      });
      if (!target) return '';
      try {
        const { content } = (await executeLlmWithFallback([target])).result;
        if (!content.trim()) pauseSearchTerms(agentId);
        return content;
      } catch (e) {
        pauseSearchTerms(agentId);
        throw e;
      }
    };
    // 微信只等 5 秒，不多花一次请求的时间
    const skipTerms =
      wechatMpPassiveReplyStorage.getStore()?.open || (searchTermsPaused.get(agentId) ?? 0) > Date.now();
    const event = context.event as MessageEvent;
    const loadingImages = loadImages(context.bot, event);
    // 后面出错时也要让出内存
    onFinish(() => void loadingImages.then(({ release }) => release(), () => undefined));
    const knowledge = await knowledgePrompt(
      documents,
      `${previous}\n${askedText}`,
      skipTerms ? undefined : findTerms,
    ).catch((e) => {
      console.warn('[llm_agent] load knowledge failed', e);
      return '';
    });
    marked = !jsonMode && Boolean(knowledge || (config.askOwner && systemContent.trim()));
    watchesMood = marked && Boolean(config.askOwner) && event.subType === 'private';
    const { images, earlier, missed } = await loadingImages;
    if (images.length > 0) question.images = images;
    const unseen = hasUnseenMedia(event, history, images.length > 0);
    const quotesImage = event.content.some((seg) => seg.type === 'image' && seg.data.quoted);
    if (images.length > 0 && !unseen) imageNotes.unseen = hasUnseenMedia(event, history) ? UNSEEN_MEDIA_PROMPT : quotesImage ? UNSEEN_QUOTE_PROMPT : '';
    const quoteLost = quotesImage && images.length === 0 && !unseen;
    if (missed) imageNotes.seen = SOME_IMAGES_PROMPT;
    else if (earlier === images.length) imageNotes.seen = EARLIER_IMAGES_PROMPT;
    else if (earlier > 0) imageNotes.seen = `前 ${earlier} 张图片是对方刚才发来的，后面的才是这次发来的。`;
    if (knowledge || marked || unseen || quoteLost) {
      const content = [systemContent.trim() && systemContent, knowledge, unseen && UNSEEN_MEDIA_PROMPT, quoteLost && UNSEEN_QUOTE_PROMPT, marked && UNANSWERED_PROMPT, watchesMood && UPSET_PROMPT]
        .filter(Boolean)
        .join('\n\n');
      if (messages[0]?.role === 'system') messages[0] = { role: 'system', content };
      else messages.unshift({ role: 'system', content });
    }
  }

  for (let round = 0; round < maxToolRounds; round++) {
    if (round > 0) await takeFlowRequest('ai', context);
    const targets = await buildExecutionTargets();
    const { result } = await executeLlmWithFallback(targets, {
      // 没有设置重试次数时，模型临时出错也再试一次；公众号随响应回复只有 5 秒，来不及再试
      ...(runtime.extra.retryCount
        ? { retries: runtime.extra.retryCount }
        : { retries: wechatMpPassiveReplyStorage.getStore()?.open ? 0 : 1, retryDelayMs: 1000, onlyRefused: true }),
    });
    lastRaw = result.raw;
    lastContent = result.content;
    const tcalls = hasTools ? extractToolCalls(result) : [];
    if (tcalls.length === 0) {
      break;
    }
    usedTools = true;
    const openAiMessage = (
      result.raw as { choices?: { message?: { content?: string | null; tool_calls?: unknown } }[] } | null
    )?.choices?.[0]?.message;

    messages.push({
      role: 'assistant',
      ...(Array.isArray(openAiMessage?.tool_calls)
        ? // OpenAI 兼容接口原样带回，厂商可能加了自己的字段
          { content: openAiMessage.content ?? null, tool_calls: openAiMessage.tool_calls }
        : {
            content: result.content || null,
            tool_calls: tcalls.map((tc) => ({
              id: tc.id,
              type: 'function',
              function: { name: tc.name, arguments: tc.arguments },
              ...(tc.extra_content ? { extra_content: tc.extra_content } : {}),
            })),
          }),
    });

    for (const tc of tcalls) {
      const implSteps = toolStepsMap[tc.name];
      const mcpRoute = mcpToolRouter[tc.name];
      let args: Record<string, unknown> = {};
      try {
        args = tc.arguments ? JSON.parse(tc.arguments) : {};
        if (args === null || typeof args !== 'object' || Array.isArray(args)) {
          args = {};
        }
      } catch {
        args = {};
      }

      let payload: string;
      if (mcpRoute) {
        const cfg = await storage.getLlmMcpServerRuntimeForOwner(mcpRoute.serverId, ownerId);
        if (!cfg) {
          payload = JSON.stringify({
            error: `MCP 服务不存在或无权访问: ${mcpRoute.serverId}`,
          });
        } else {
          await takeFlowRequest('ai', context);
          try {
            const { invokeMcpTool } = await import('@/lib/mcp/client-runtime');
            payload = await invokeMcpTool(cfg, mcpRoute.toolName, args);
          } catch (e) {
            payload = JSON.stringify({
              error: e instanceof Error ? e.message : String(e),
            });
          }
        }
      } else if (implSteps?.length) {
        const run = await runToolSteps(implSteps, context, args);
        payload = run.payload;
      } else {
        payload = JSON.stringify({
          error: `工具「${tc.name}」未配置实现步骤，且非 MCP 工具，请在「工具管理」或「MCP 服务」中配置`,
        });
      }
      messages.push({ role: 'tool', tool_call_id: tc.id, content: payload });
    }
  }

  // 没要求写时模型也可能照着前面的例子写，都要去掉
  let needs: WaitingReason | undefined;
  /** 给主人看的记录，按先后写，不让对方等。都自己处理错误 */
  let noting: Promise<unknown> = Promise.resolve();
  const note = (write: () => Promise<unknown>) => (noting = noting.then(write).catch((e) => console.warn('[llm_agent] note failed', e)));
  const upset = takeMark(lastContent, 'UPSET');
  if (upset.text !== null) {
    lastContent = upset.content || unsureReply(askedText);
    const peer = watchesMood && context.event.platform !== 'sandbox' ? resolveChatMemoryPeer(context.event) : null;
    if (peer?.peerType === 'contact') {
      needs = 'upset';
      const why = upset.text;
      note(() => markWaiting(peer.botId, peer, 'upset'));
      note(() => saveMood(peer.botId, peer.peerId, why, Date.now()));
    }
  }

  if (marked) {
    const taken = takeUnansweredMark(lastContent);
    lastContent = taken.content;
    const wantsPerson = taken.question === 'HUMAN';
    if (taken.question !== null && !lastContent) lastContent = unsureReply(wantsPerson ? askedText : taken.question || askedText);
    // “试一试”里的提问不记
    if (taken.question !== null && context.event.platform !== 'sandbox') {
      if (!wantsPerson) {
        const question = taken.question;
        note(() => recordUnanswered(context.bot.id, question || askedText));
      }
      const peer = resolveChatMemoryPeer(context.event);
      // 在群里 @ 它问的也一样：话已经说出去了，主人要知道。没 @ 它的闲聊不算
      if (peer && (peer.peerType === 'contact' || (await context.bot.isAddressed(context.event as MessageEvent)))) {
        needs ??= wantsPerson ? 'human' : 'unsure';
        note(() => markWaiting(peer.botId, peer, wantsPerson ? 'human' : 'unsure'));
      }
    }
  }

  inBackground(noting);

  if (lastContent.trim()) lastContent = withoutInstructions(lastContent) || unsureReply(askedText);

  if (!lastContent.trim() && !usedTools) {
    throw new Error('大模型没有返回任何内容，请检查模型名称和接口设置');
  }

  // 这些平台不认识 Markdown，标题和加粗的符号会原样显示出来
  if (['qq', 'wechat_mp', 'line', 'web', 'wechat_claw', 'sandbox'].includes(context.event.platform)) lastContent = withoutMarks(lastContent);

  context.variables[varName] = lastContent;
  if (lastContent.trim()) context.aiAnswers?.add(lastContent.trim());

  if (config.saveRawAs && String(config.saveRawAs).trim()) {
    context.variables[String(config.saveRawAs).trim()] = lastRaw;
  }

  return {
    type: 'llm_agent',
    saveAs: varName,
    contentLength: lastContent.length,
    needs,
    hasRaw: Boolean(config.saveRawAs?.trim()),
  };
}
