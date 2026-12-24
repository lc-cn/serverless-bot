import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnthropicAdapter } from '@/llm/adapters/anthropic';
import { GeminiAdapter } from '@/llm/adapters/gemini';
import { executeLlmWithFallback } from '@/llm/executor';
import { getLlmAdapter } from '@/llm/registry';
import type { ChatMessage, LlmChatRequest } from '@/llm/types';
import { calculateUsageCostMicros } from '@/lib/billing/credits';
import { formatUsd } from '@/lib/billing/format-usd';

const mocks = vi.hoisted(() => ({ safeFetch: vi.fn() }));

vi.mock('@/lib/net/safe-fetch', () => ({
  safeFetch: mocks.safeFetch,
}));

beforeEach(() => {
  mocks.safeFetch.mockReset();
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
            thoughtsTokenCount: 20,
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
      inputTokens: 90,
      outputTokens: 70,
      cacheReadTokens: 10,
    });
  });
});

describe('各厂商的差别', () => {
  const chat = (over: Partial<LlmChatRequest>): LlmChatRequest => ({
    apiKey: 'k',
    baseUrl: 'https://llm.test/v1',
    model: 'm',
    messages: [{ role: 'user', content: 'hi' }],
    timeoutMs: 1000,
    ...over,
  });
  const sent = (call = 0) => JSON.parse(mocks.safeFetch.mock.calls[call][1].body);
  const toolRound: ChatMessage[] = [
    { role: 'user', content: 'hi' },
    {
      role: 'assistant',
      content: null,
      tool_calls: ['a', 'b'].map((id) => ({
        id,
        type: 'function',
        function: { name: id, arguments: '{}' },
        extra_content: { google: { thought_signature: `sig-${id}` } },
      })),
    },
    { role: 'tool', tool_call_id: 'a', content: '1' },
    { role: 'tool', tool_call_id: 'b', content: '2' },
  ];

  it('新的 Claude 模型不发送 temperature 和固定的思考预算，旧模型在工具调用中途不再思考', async () => {
    mocks.safeFetch.mockImplementation(async () => Response.json({ content: [{ type: 'text', text: 'ok' }] }));
    const params = { temperature: 0.5, topP: 0.9, thinkingBudgetTokens: 1024, maxTokens: 4000, reasoningEffort: 'low' as const };
    for (const model of ['claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-opus-4-8']) {
      mocks.safeFetch.mockClear();
      await new AnthropicAdapter().chat(chat({ ...params, model }));
      expect(sent()).toMatchObject({ thinking: { type: 'adaptive' }, output_config: { effort: 'low' } });
      expect(sent()).not.toHaveProperty('temperature');
      expect(sent()).not.toHaveProperty('top_p');
    }
    mocks.safeFetch.mockClear();
    await new AnthropicAdapter().chat(chat({ ...params, model: 'claude-sonnet-4-6', messages: toolRound }));
    expect(sent()).toMatchObject({ temperature: 0.5 });
    expect(sent()).not.toHaveProperty('thinking');
    expect(sent()).not.toHaveProperty('output_config');
  });

  it('Gemini 带回思考签名，同一轮的工具结果放在一条消息里', async () => {
    mocks.safeFetch.mockImplementation(async () =>
      Response.json({
        candidates: [{ content: { parts: [{ functionCall: { name: 'a', args: {} }, thoughtSignature: 'next' }] } }],
      }),
    );
    const res = await new GeminiAdapter().chat(chat({ messages: toolRound }));
    expect(res.toolCalls?.[0].extra_content).toEqual({ google: { thought_signature: 'next' } });
    const { contents } = sent();
    expect(contents[1].parts.map((p: { thoughtSignature: string }) => p.thoughtSignature)).toEqual(['sig-a', 'sig-b']);
    expect(contents[2].parts).toHaveLength(2);
    expect(contents).toHaveLength(3);
  });

  it('OpenAI 兼容接口的缓存输入不重复计算', async () => {
    mocks.safeFetch.mockResolvedValueOnce(
      Response.json({
        choices: [{ message: { content: 'ok' } }],
        usage: { prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 80 } },
      }),
    );
    const res = await getLlmAdapter('deepseek').chat(chat({}));
    expect(res.usage).toEqual({ inputTokens: 20, outputTokens: 5, cacheReadTokens: 80 });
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

describe('费用计算', () => {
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
    expect(cost).toBe(18_150_000);
    expect(formatUsd(cost)).toBe('$18.15');
  });
});
