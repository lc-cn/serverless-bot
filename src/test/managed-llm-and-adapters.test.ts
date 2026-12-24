import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnthropicAdapter } from '@/llm/adapters/anthropic';
import { GeminiAdapter } from '@/llm/adapters/gemini';
import { executeLlmWithFallback } from '@/llm/executor';
import { getLlmAdapter } from '@/llm/registry';
import {
  calculateUsageCostMicros,
  formatUsdMicros,
  ManagedLlmQuotaError,
  resolveAndCheckManagedLlm,
} from '@/lib/billing/credits';
import {
  DEFAULT_MANAGED_LLM_SETTINGS,
  DEFAULT_ULTRA_MONTHLY_BUDGET_MICROS,
  type ManagedLlmSettings,
} from '@/lib/billing/managed-llm-settings';

const mocks = vi.hoisted(() => ({
  safeFetch: vi.fn(),
  managedSettings: null as unknown as ManagedLlmSettings,
  userPlan: {
    paid: true,
    tierCode: 'pro',
    tierName: 'Pro',
    product: 'pro-monthly',
    expiresAt: Date.now() + 86_400_000,
    limits: {
      maxBotsPerUser: 20,
      maxFlowsPerUser: 200,
      maxTriggersPerUser: 200,
      maxJobsPerUser: 200,
      maxScheduledTasksPerUser: 50,
      callApiPerMinutePerUser: 300,
      aiRequestsPerMinutePerUser: 300,
      botActionsPerMinutePerUser: 600,
    },
    monthlyCreditUsdMicros: 10_000_000,
    allowManagedModels: true,
  },
  queryOne: vi.fn(),
}));

vi.mock('@/lib/net/safe-fetch', () => ({
  safeFetch: mocks.safeFetch,
}));

vi.mock('@/lib/data-layer', () => ({
  db: {
    queryOne: mocks.queryOne,
    query: vi.fn().mockResolvedValue([]),
    execute: vi.fn().mockResolvedValue({ rowsAffected: 1 }),
  },
}));

vi.mock('@/lib/billing/managed-llm-settings', async (orig) => {
  const actual = await orig<typeof import('@/lib/billing/managed-llm-settings')>();
  return {
    ...actual,
    getManagedLlmSettings: async () => mocks.managedSettings,
  };
});

vi.mock('@/lib/billing/plan', async (orig) => {
  const actual = await orig<typeof import('@/lib/billing/plan')>();
  return {
    ...actual,
    getUserActivePlan: async () => mocks.userPlan,
  };
});

beforeEach(() => {
  mocks.safeFetch.mockReset();
  mocks.queryOne.mockReset();
  mocks.managedSettings = {
    ...DEFAULT_MANAGED_LLM_SETTINGS,
    enabled: true,
    apiKey: 'sk-ant-test-key',
    monthlyBudgetUsdMicros: DEFAULT_ULTRA_MONTHLY_BUDGET_MICROS,
    exhaustedAction: 'block',
  };
  mocks.userPlan = {
    ...mocks.userPlan,
    paid: true,
    allowManagedModels: true,
    monthlyCreditUsdMicros: 10_000_000,
  };
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('多协议 LLM 适配器', () => {
  it('registry 注册了原生 anthropic 与 google_gemini 适配器', () => {
    expect(getLlmAdapter('anthropic')).toBeInstanceOf(AnthropicAdapter);
    expect(getLlmAdapter('google_gemini')).toBeInstanceOf(GeminiAdapter);
  });

  it('AnthropicAdapter 正确构造 /v1/messages、Extended Thinking、Prompt Caching 并解析 tool_use 与 usage', async () => {
    mocks.safeFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          content: [
            { type: 'thinking', thinking: 'let me check...' },
            { type: 'text', text: '正在查询天气' },
            { type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: { city: 'Shanghai' } },
          ],
          stop_reason: 'tool_use',
          usage: {
            input_tokens: 1200,
            output_tokens: 300,
            cache_read_input_tokens: 500,
            cache_creation_input_tokens: 200,
          },
        }),
        { status: 200 },
      ),
    );

    const adapter = new AnthropicAdapter();
    const res = await adapter.chat({
      apiKey: 'sk-ant-123',
      baseUrl: 'https://api.anthropic.com/v1',
      model: 'claude-sonnet-4-6',
      messages: [
        { role: 'system', content: 'You are helpful.' },
        { role: 'user', content: '上海天气如何？' },
      ],
      temperature: 0.7,
      maxTokens: 1024,
      thinkingBudgetTokens: 2048,
      promptCaching: true,
      tools: [
        {
          type: 'function',
          function: {
            name: 'get_weather',
            description: 'Get weather',
            parameters: { type: 'object', properties: { city: { type: 'string' } } },
          },
        },
      ],
      timeoutMs: 10_000,
    });

    expect(mocks.safeFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mocks.safeFetch.mock.calls[0];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(init.headers['x-api-key']).toBe('sk-ant-123');
    expect(init.headers['anthropic-version']).toBe('2023-06-01');

    const sentBody = JSON.parse(init.body);
    // 启用 thinking 时不传 temperature，且 max_tokens 自动大于 thinkingBudgetTokens
    expect(sentBody.temperature).toBeUndefined();
    expect(sentBody.thinking).toEqual({ type: 'enabled', budget_tokens: 2048 });
    expect(sentBody.max_tokens).toBeGreaterThan(2048);
    expect(sentBody.system).toEqual([
      { type: 'text', text: 'You are helpful.', cache_control: { type: 'ephemeral' } },
    ]);
    expect(sentBody.tools[0].name).toBe('get_weather');

    expect(res.content).toBe('正在查询天气');
    expect(res.toolCalls).toEqual([
      { id: 'toolu_1', name: 'get_weather', arguments: '{"city":"Shanghai"}' },
    ]);
    expect(res.usage).toEqual({
      inputTokens: 1200,
      outputTokens: 300,
      cacheReadTokens: 500,
      cacheWriteTokens: 200,
    });
  });

  it('GeminiAdapter 正确构造 generateContent 并解析 functionCall 与 usageMetadata', async () => {
    mocks.safeFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  { text: 'OK' },
                  { functionCall: { name: 'ping', args: { host: '1.1.1.1' } } },
                ],
              },
              finishReason: 'STOP',
            },
          ],
          usageMetadata: {
            promptTokenCount: 100,
            candidatesTokenCount: 50,
            cachedContentTokenCount: 10,
          },
        }),
        { status: 200 },
      ),
    );

    const adapter = new GeminiAdapter();
    const res = await adapter.chat({
      apiKey: 'AIza-test',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      model: 'gemini-2.5-flash',
      messages: [
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: 'Hi' },
      ],
      timeoutMs: 10_000,
    });

    const [url, init] = mocks.safeFetch.mock.calls[0];
    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
    );
    expect(init.headers['x-goog-api-key']).toBe('AIza-test');
    expect(res.content).toBe('OK');
    expect(res.toolCalls?.[0].name).toBe('ping');
    expect(res.usage).toEqual({
      inputTokens: 100,
      outputTokens: 50,
      cacheReadTokens: 10,
    });
  });
});

describe('Fallback 故障转移与重试执行器', () => {
  it('主模型 503 失败后自动切换到 Fallback 模型并成功返回', async () => {
    mocks.safeFetch
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'overloaded' } }), { status: 503 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: 'fallback ok' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          }),
          { status: 200 },
        ),
      );

    const { result, usedTarget, attempts } = await executeLlmWithFallback(
      [
        {
          label: 'managed:claude-sonnet-4-6',
          vendorKind: 'anthropic',
          request: {
            apiKey: 'k1',
            baseUrl: 'https://api.anthropic.com/v1',
            model: 'claude-sonnet-4-6',
            messages: [{ role: 'user', content: 'hi' }],
            timeoutMs: 5000,
          },
        },
        {
          label: 'byok-openai',
          vendorKind: 'openai',
          request: {
            apiKey: 'k2',
            baseUrl: 'https://api.openai.com/v1',
            model: 'gpt-4o-mini',
            messages: [{ role: 'user', content: 'hi' }],
            timeoutMs: 5000,
          },
        },
      ],
      { retries: 0 },
    );

    expect(attempts).toBe(2);
    expect(usedTarget.label).toBe('byok-openai');
    expect(result.content).toBe('fallback ok');
    expect(result.usage).toEqual({ inputTokens: 10, outputTokens: 5, cacheReadTokens: 0 });
  });
});

describe('Ultra $200/月预算池与用户额度计费', () => {
  it('按每百万 Token 精确计算 micro-USD 成本', () => {
    const cost = calculateUsageCostMicros(
      { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 500_000, cacheWriteTokens: 0 },
      {
        inputPricePerMtokMicros: 3_000_000,
        outputPricePerMtokMicros: 15_000_000,
        cacheReadPricePerMtokMicros: 300_000,
        cacheWritePricePerMtokMicros: 3_750_000,
      },
    );
    expect(cost).toBe(18_150_000); // $18.15
    expect(formatUsdMicros(cost)).toBe('$18.15');
  });

  it('当平台 Ultra $200 月度池耗尽且策略为 block 时触发熔断', async () => {
    // 第一次查询为用户本月花费 ($2)，第二次为平台总池花费 ($200)
    mocks.queryOne
      .mockResolvedValueOnce({ total: 2_000_000 })
      .mockResolvedValueOnce({ total: 200_000_000 });

    await expect(resolveAndCheckManagedLlm('u1', 'managed:claude-sonnet-4-6')).rejects.toMatchObject({
      name: 'ManagedLlmQuotaError',
      code: 'ULTRA_POOL_EXHAUSTED',
    } satisfies Partial<ManagedLlmQuotaError>);
  });

  it('当平台 Ultra $200 池耗尽且策略为 fallback 时自动降级到备用模型', async () => {
    mocks.managedSettings.exhaustedAction = 'fallback';
    mocks.managedSettings.fallbackModelId = 'claude-haiku-4-5';
    mocks.queryOne
      .mockResolvedValueOnce({ total: 1_000_000 })
      .mockResolvedValueOnce({ total: 205_000_000 });

    const resolved = await resolveAndCheckManagedLlm('u1', 'managed:claude-sonnet-4-6');
    expect(resolved.model.id).toBe('claude-haiku-4-5');
    expect(resolved.downgradedFrom).toBe('claude-sonnet-4-6');
  });

  it('当用户个人月度额度用尽时拒绝调用内置模型', async () => {
    mocks.queryOne.mockResolvedValueOnce({ total: 10_000_000 });
    await expect(resolveAndCheckManagedLlm('u1', 'managed:claude-sonnet-4-6')).rejects.toMatchObject({
      code: 'USER_CREDIT_EXHAUSTED',
    });
  });

  it('免费用户无法调用仅付费可用的 Claude Sonnet 模型', async () => {
    mocks.userPlan.paid = false;
    mocks.userPlan.allowManagedModels = true;
    await expect(resolveAndCheckManagedLlm('u1', 'managed:claude-sonnet-4-6')).rejects.toMatchObject({
      code: 'PLAN_REQUIRED',
    });
  });
});
