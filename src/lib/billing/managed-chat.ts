import { FlowRateError } from '@/core/flow/flow-rate';
import { getLlmAdapterByProtocol } from '@/llm/registry';
import { LlmHttpError, type LlmChatRequest, type LlmChatResult } from '@/llm/types';
import { parseVendorProfileExtraJson, type LlmVendorHttpOptions } from '@/llm/vendor-http-options';
import { calculateUsageCostMicros, countTokens, recordLlmUsage } from './credits';
import {
  getManagedLlmSettings,
  stripManagedModelPrefix,
  toManagedModelRef,
  type ManagedLlmModel,
  type ManagedLlmSettings,
} from './managed-llm-settings';
import { getUserActivePlan, type UserActivePlan } from './plan';
import { reserveUsage, settleUsage, type UsageReservation } from './usage-totals';

/**
 * 一次请求最多发送的字节数。一个 token 至少对应一个字节，
 * 所以输入不会超过 10 万 token，也不会进入部分厂商按长输入加价的区间。
 */
const MAX_INPUT_BYTES = 98_000;
/** 模型服务自己加的格式和工具说明，按宽松的数量计 */
const INPUT_OVERHEAD = 1000;
/** 一张图片最多按这么多占用；Claude 高分辨率的上限是 4,784，回答后按实际用量改正 */
const IMAGE_TOKENS = 6000;

export type ManagedChatRequest = Omit<LlmChatRequest, 'apiKey' | 'baseUrl' | 'model' | 'vendorHttp' | 'extraBody'>;

/** 不重试，只告诉机器人的主人 */
export class ManagedLlmQuotaError extends FlowRateError {
  constructor(
    readonly code:
      | 'MANAGED_DISABLED'
      | 'MODEL_NOT_FOUND'
      | 'PLAN_REQUIRED'
      | 'INPUT_TOO_LONG'
      | 'USER_QUOTA_EXHAUSTED'
      | 'SITE_BUDGET_EXHAUSTED',
    message: string,
  ) {
    super(message);
    this.name = 'ManagedLlmQuotaError';
  }
}

const isReady = (settings: ManagedLlmSettings) => settings.enabled && Boolean(settings.apiKey.trim());

export function canUseManagedModel(plan: UserActivePlan, model: ManagedLlmModel): boolean {
  return plan.allowManagedModels && plan.monthlyTokens > 0 && (plan.paid || !model.requiresPaidPlan);
}

/** 平台启用的内置模型，以及这个用户能不能用 */
export async function listManagedModels(userId: string) {
  const [settings, plan] = await Promise.all([getManagedLlmSettings(), getUserActivePlan(userId)]);
  if (!isReady(settings)) return [];
  return settings.models
    .filter((m) => m.enabled)
    .map((m) => ({
      ref: toManagedModelRef(m.id),
      id: m.id,
      displayName: m.displayName,
      description: m.description,
      requiresPaidPlan: m.requiresPaidPlan,
      isDefault: m.isDefault,
      accessible: canUseManagedModel(plan, m),
    }));
}

/** 管理员的高级设置不能改掉模型和回答长度，否则占用的数量会偏少 */
function safeHttpOptions(settings: ManagedLlmSettings): LlmVendorHttpOptions | undefined {
  const http = parseVendorProfileExtraJson(settings.extraJson);
  const locked = ['model', 'max_tokens', 'max_completion_tokens', 'generationConfig', 'n', 'tools'];
  const openai = /^https:\/\/api\.openai\.com(\/|$)/i.test(settings.apiBaseUrl);
  return {
    // OpenAI 的新模型只认这个字段
    ...(openai ? { maxTokensField: 'max_completion_tokens' as const } : {}),
    ...http,
    body: http?.body && Object.fromEntries(Object.entries(http.body).filter(([key]) => !locked.includes(key))),
    omitBodyKeys: http?.omitBodyKeys?.filter((key) => !locked.includes(key)),
  };
}

/** 用平台的密钥请求模型，不检查也不记录额度 */
export function callManagedModel(
  settings: ManagedLlmSettings,
  model: ManagedLlmModel,
  request: ManagedChatRequest,
): Promise<LlmChatResult> {
  return getLlmAdapterByProtocol(settings.protocol).chat({
    ...request,
    apiKey: settings.apiKey,
    baseUrl: settings.apiBaseUrl,
    model: model.upstreamModel,
    vendorHttp: safeHttpOptions(settings),
  });
}

/** 模型服务没有收到请求，或明确拒绝了请求，不会产生费用。网关超时不算，模型可能已经生成完 */
function notBilled(error: unknown): boolean {
  if (error instanceof LlmHttpError) return error.status === 529 || (error.status !== 408 && error.status < 504);
  const { code, cause } = error as { code?: unknown; cause?: { code?: unknown } };
  return ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'].includes(String(cause?.code ?? code));
}

/** 给用户看的错误不带模型服务的原文，里面可能有平台账号的信息 */
function publicError(cause: unknown): Error {
  return new Error(
    cause instanceof LlmHttpError && cause.status === 400
      ? '内置 AI 拒绝了这次请求，请检查提示词和工具设置'
      : '内置 AI 暂时不可用，请稍后再试',
    { cause },
  );
}

/** managedChat 抛出的错误是否没有占用额度，可以放心再试 */
export function isManagedCallNotBilled(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause != null && notBilled(cause);
}

/** 读不到额度时不发请求 */
function unavailable(error: unknown): never {
  console.error('[managed-llm] 读取额度失败', error);
  throw publicError(error);
}

/**
 * 使用平台内置模型。先按最多可能用到的数量占用额度，回答后按实际用量改正；
 * 不够就不发请求，所以并发、长回答和多轮工具调用都不会超过上限。
 */
export async function managedChat(
  userId: string,
  modelRef: string,
  request: ManagedChatRequest,
  source: { agentId?: string; botId?: string } = {},
): Promise<LlmChatResult> {
  const settings = await getManagedLlmSettings();
  if (!isReady(settings)) {
    throw new ManagedLlmQuotaError('MANAGED_DISABLED', '平台没有启用内置 AI，请换成自己的模型');
  }
  const wanted = settings.models.find((m) => m.id === stripManagedModelPrefix(modelRef) && m.enabled);
  if (!wanted) throw new ManagedLlmQuotaError('MODEL_NOT_FOUND', '这个内置模型已停用，请换一个模型');
  const plan = await getUserActivePlan(userId).catch(unavailable);
  if (!canUseManagedModel(plan, wanted)) {
    throw new ManagedLlmQuotaError('PLAN_REQUIRED', `当前套餐不包含内置模型“${wanted.displayName}”，请换成自己的模型`);
  }

  const maxTokens = Math.max(1, Math.min(Math.floor(request.maxTokens || Infinity), settings.maxOutputTokens));
  // 只接受自己实现的工具；模型服务自带的联网搜索等会另外收费
  const tools = request.tools?.filter((t) => (t as { type?: unknown } | null)?.type === 'function');
  const thinking = request.thinkingBudgetTokens;
  const safeRequest: ManagedChatRequest = {
    ...request,
    maxTokens,
    tools: tools?.length ? tools : undefined,
    thinkingBudgetTokens: thinking && thinking < maxTokens ? thinking : undefined,
    // 思考也算输出，默认少想一些，把长度留给回答
    reasoningEffort: request.reasoningEffort ?? (settings.protocol === 'anthropic' ? 'low' : undefined),
  };
  // 图片按张算，不按 base64 的长度算
  let images = 0;
  const text = request.messages.map((m) => {
    if (m.role !== 'user' || !m.images) return m;
    images += m.images.length;
    return { role: m.role, content: m.content };
  });
  const inputBytes = Buffer.byteLength(JSON.stringify([text, tools ?? []]));
  if (inputBytes > MAX_INPUT_BYTES) {
    throw new ManagedLlmQuotaError('INPUT_TOO_LONG', '发给内置 AI 的内容太长，请减少提示词、记忆轮数或工具返回的内容');
  }

  const inputTokens = inputBytes + INPUT_OVERHEAD + images * IMAGE_TOKENS;
  const fallback =
    settings.exhaustedAction === 'fallback'
      ? settings.models.find((m) => m.id === settings.fallbackModelId && m.enabled && m.id !== wanted.id)
      : undefined;
  let model = wanted;
  let reserved: UsageReservation | 'user' | 'site' = 'site';
  // 全站预算不够用原来的模型时，换成较便宜的备用模型再试；预算本身不会超过
  for (const candidate of fallback ? [wanted, fallback] : [wanted]) {
    model = candidate;
    const inputPrice = Math.max(model.inputPricePerMtokMicros, model.cacheWritePricePerMtokMicros);
    reserved = await reserveUsage(
      userId,
      {
        tokens: inputTokens + maxTokens,
        costUsdMicros: Math.ceil((inputTokens * inputPrice + maxTokens * model.outputPricePerMtokMicros) / 1_000_000),
      },
      {
        user: { tokens: plan.monthlyTokens, costUsdMicros: plan.monthlyCreditUsdMicros },
        siteCostUsdMicros: settings.monthlyBudgetUsdMicros,
      },
    ).catch(unavailable);
    if (reserved !== 'site') break;
  }
  if (reserved === 'user') {
    throw new ManagedLlmQuotaError('USER_QUOTA_EXHAUSTED', '本月剩余的内置 AI 额度不够这次回答，下月 1 日恢复。现在可以换成自己的模型');
  }
  if (reserved === 'site') {
    console.error('[managed-llm] 平台本月的 API 预算已用完');
    throw new ManagedLlmQuotaError('SITE_BUDGET_EXHAUSTED', '内置 AI 本月的总额度用完了，请先换成自己的模型');
  }

  const reservation = reserved;
  const started = Date.now();
  const record = (status: 'ok' | 'error', costUsdMicros: number, result?: LlmChatResult) =>
    recordLlmUsage({
      userId,
      ...source,
      source: 'managed',
      providerId: settings.providerId,
      modelId: model.id,
      protocol: settings.protocol,
      usage: result?.usage,
      costUsdMicros,
      latencyMs: Date.now() - started,
      status,
      billingMonth: reservation.month,
    });

  let result: LlmChatResult;
  try {
    result = await callManagedModel(settings, model, safeRequest);
  } catch (error) {
    console.error('[managed-llm] 请求失败', error);
    // 超时或中途断开时可能已经计费，占用的额度不退
    const refund = notBilled(error);
    if (refund) {
      await settleUsage(reservation, { tokens: 0, costUsdMicros: 0 }).catch((e) =>
        console.error('[managed-llm] 退回额度失败', e),
      );
    }
    await record('error', refund ? 0 : reservation.costUsdMicros);
    throw publicError(error);
  }
  // 没有返回用量时按占用的数量计
  const tokens = countTokens(result.usage);
  const cost = tokens > 0 ? calculateUsageCostMicros(result.usage, model) : reservation.costUsdMicros;
  if (tokens > 0) {
    await settleUsage(reservation, { tokens, costUsdMicros: cost }).catch((e) =>
      console.error('[managed-llm] 记录用量失败，按占用的数量计', e),
    );
  }
  await record('ok', cost, result);
  return result;
}
