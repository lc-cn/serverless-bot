import type { LlmVendorHttpOptions } from './vendor-http-options';

export interface LlmImage {
  mediaType: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
  /** base64 */
  data: string;
}

export type ChatMessage =
  | { role: 'system' | 'assistant'; content: string }
  | { role: 'user'; content: string; images?: LlmImage[] }
  | { role: 'assistant'; content: string | null; tool_calls?: unknown }
  | { role: 'tool'; tool_call_id: string; content: string; name?: string };

/** 模型服务返回了错误状态，这次请求没有生成内容 */
export class LlmHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(`LLM HTTP ${status}: ${message}`);
  }
}

export interface LlmTokenUsage {
  /** 不含从缓存读取和写入缓存的部分 */
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export interface LlmToolCall {
  id: string;
  name: string;
  /** JSON 序列化后的参数字符串 */
  arguments: string;
  /** 下一轮要原样带回的内容，如 Gemini 的思考签名；字段名与 OpenAI 兼容接口相同 */
  extra_content?: unknown;
}

export interface LlmChatRequest {
  apiKey: string;
  baseUrl: string;
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  stop?: string[];
  presencePenalty?: number;
  frequencyPenalty?: number;
  seed?: number;
  /** OpenAI / 兼容推理模型强度：low | medium | high */
  reasoningEffort?: 'low' | 'medium' | 'high';
  /** Anthropic Extended Thinking 预算 Token 数（> 0 时启用） */
  thinkingBudgetTokens?: number;
  /** Anthropic Prompt Caching 开关 */
  promptCaching?: boolean;
  /** 合并到请求体顶层的自定义字段（高自定义场景） */
  extraBody?: Record<string, unknown>;
  jsonMode?: boolean;
  tools?: unknown[];
  timeoutMs: number;
  /** 厂商 Profile `extra_json.http`；鉴权、路径、头、body 合并与字段裁剪 */
  vendorHttp?: LlmVendorHttpOptions;
}

export interface LlmChatResult {
  /** 助手文本；若仅有 toolCalls 可能为空字符串 */
  content: string;
  raw: unknown;
  /** 跨协议标准化后的 Token 用量 */
  usage?: LlmTokenUsage;
  /** 跨协议标准化后的工具调用列表 */
  toolCalls?: LlmToolCall[];
  stopReason?: string;
}

export interface LlmVendorAdapter {
  readonly vendorKind: string;
  chat(req: LlmChatRequest): Promise<LlmChatResult>;
}
