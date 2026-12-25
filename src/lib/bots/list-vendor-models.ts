import { LLM_VENDOR_OPTIONS } from '@/llm/vendor-catalog';
import { safeFetch } from '@/lib/net/safe-fetch';

/** 名称里带这些词的不是对话模型 */
const NOT_CHAT = /embed|whisper|tts|speech|audio|realtime|transcri|moderation|rerank|image|dall-e|sora|video/i;
const MAX_MODELS = 300;

type Entry = { id?: unknown; name?: unknown; supportedGenerationMethods?: unknown };

/** 用密钥向厂商查询可用的对话模型。地址或密钥不对时抛出原因 */
export async function listVendorModels(input: { vendorKind: string; apiBaseUrl: string; apiKey: string }): Promise<string[]> {
  const protocol = LLM_VENDOR_OPTIONS.find((v) => v.id === input.vendorKind)?.protocol ?? 'openai_compatible';
  const headers: Record<string, string> =
    protocol === 'anthropic'
      ? { 'x-api-key': input.apiKey, 'anthropic-version': '2023-06-01' }
      : protocol === 'gemini'
        ? { 'x-goog-api-key': input.apiKey }
        : { Authorization: `Bearer ${input.apiKey}` };
  const query = protocol === 'anthropic' ? '?limit=100' : protocol === 'gemini' ? '?pageSize=200' : '';
  const res = await safeFetch(`${input.apiBaseUrl.replace(/\/+$/, '')}/models${query}`, {
    headers,
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = (await res.json()) as { data?: Entry[]; models?: Entry[] };
  const entries = (protocol === 'gemini' ? body.models : body.data) ?? [];
  const ids = entries
    .filter((m) => !Array.isArray(m.supportedGenerationMethods) || m.supportedGenerationMethods.includes('generateContent'))
    .map((m) => String((protocol === 'gemini' ? m.name : m.id) ?? '').replace(/^models\//, ''))
    .filter((id) => id && !NOT_CHAT.test(id));
  return [...new Set(ids)].slice(0, MAX_MODELS);
}
