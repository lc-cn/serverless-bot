import type { LlmVendorAdapter } from './types';
import { AnthropicAdapter } from './adapters/anthropic';
import { GeminiAdapter } from './adapters/gemini';
import { OpenAiCompatibleAdapter } from './adapters/openai-compatible';
import { LLM_VENDOR_OPTIONS } from './vendor-catalog';

const adapters: LlmVendorAdapter[] = LLM_VENDOR_OPTIONS.map((v) => {
  if (v.protocol === 'anthropic') return new AnthropicAdapter(v.id);
  if (v.protocol === 'gemini') return new GeminiAdapter(v.id);
  return new OpenAiCompatibleAdapter(v.id);
});

const byKind = new Map<string, LlmVendorAdapter>(adapters.map((a) => [a.vendorKind, a]));

export function getLlmAdapter(vendorKind: string): LlmVendorAdapter {
  const a = byKind.get(vendorKind);
  if (!a) {
    throw new Error(`Unknown LLM vendor kind: ${vendorKind}`);
  }
  return a;
}

export function getLlmAdapterByProtocol(
  protocol: 'anthropic' | 'openai_compatible' | 'gemini',
): LlmVendorAdapter {
  if (protocol === 'anthropic') return getLlmAdapter('anthropic');
  if (protocol === 'gemini') return getLlmAdapter('google_gemini');
  return getLlmAdapter('openai_compatible');
}

export function listLlmVendorKinds(): { id: string; label: string; hint?: string }[] {
  return LLM_VENDOR_OPTIONS.map(({ id, label, hint }) => ({ id, label, hint }));
}
