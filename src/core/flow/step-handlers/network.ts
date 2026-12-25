import type { FlowAction } from '@/types';
import type { JobContext } from '../types';
import { safeFetch } from '@/lib/net/safe-fetch';
import { interpolate } from '../step-template';

/** call_bot 可调用的方法；其余内部方法和属性不对流程开放 */
const CALLABLE_BOT_METHODS = new Set([
  'sendMessage',
  'sendPrivateMessage',
  'sendGroupMessage',
  'sendText',
  'getUserList',
  'getUserDetail',
  'getGroupList',
  'getGroupDetail',
  'handleFriendRequest',
  'handleGroupRequest',
  'recallMessage',
  'muteMember',
  'removeMember',
  'getLoginInfo',
  'reply',
  'replyText',
  // 只有部分平台有
  'setMemberRole',
  'startThread',
  'addReaction',
  'deleteMessage',
]);

/** 参数里可以用 ${变量} */
function fillArgs(value: unknown, context: JobContext): unknown {
  if (typeof value === 'string') return interpolate(value, context);
  if (Array.isArray(value)) return value.map((x) => fillArgs(x, context));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillArgs(v, context)]));
  return value;
}

function resolveCallApiTimeoutMs(context: JobContext, configMs?: number): number {
  const defaultMs = context.platform?.callApiDefaultTimeoutMs ?? 60_000;
  let ms =
    configMs != null && Number.isFinite(Number(configMs)) && Number(configMs) > 0
      ? Number(configMs)
      : Number.isFinite(defaultMs) && defaultMs > 0
        ? defaultMs
        : 60_000;
  if (ms < 1) ms = 1;
  const cap = context.platform?.callApiMaxTimeoutMs;
  if (cap != null && Number.isFinite(cap) && cap > 0) {
    ms = Math.min(ms, cap);
  }
  if (context.flowDeadlineAt != null) {
    const remain = context.flowDeadlineAt - Date.now();
    if (remain <= 0) {
      throw new Error('call_api: flow execution budget exceeded before request');
    }
    ms = Math.min(ms, remain);
  }
  return ms;
}

const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

/** 请求可能已经被对方收下了，重试会再做一遍 */
export class MaybeSentError extends Error {}

async function readBodyText(response: Response, maxBytes = MAX_RESPONSE_BYTES): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (response.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new Error(`call_api: 响应超过 ${maxBytes >= 1024 * 1024 ? `${maxBytes / 1024 / 1024} MB` : `${maxBytes / 1024} KB`}`);
    chunks.push(chunk);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export async function executeCallApi(action: FlowAction, context: JobContext): Promise<unknown> {
  const { optional, saveAs, once } = action.config as { optional?: boolean; saveAs?: string; /** 出错了也不重发 */ once?: boolean };
  if (!optional) {
    if (!once) return callApi(action, context);
    return callApi(action, context).catch((e: unknown) => {
      throw new MaybeSentError(e instanceof Error ? e.message : String(e));
    });
  }
  try {
    return await callApi(action, context);
  } catch (e) {
    // 失败了当作没有结果，由后面的步骤决定怎么办
    if (saveAs) context.variables[saveAs] = '';
    return { ok: false, type: 'call_api', error: e instanceof Error ? e.message : String(e) };
  }
}

async function callApi(action: FlowAction, context: JobContext): Promise<unknown> {
  const config = action.config as {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    body?: unknown;
    saveAs?: string;
    responseKind?: 'json' | 'text' | 'auto';
    /** 单请求超时（毫秒），默认 CALL_API_DEFAULT_TIMEOUT_MS，且不超过流程预算与 CALL_API_MAX_TIMEOUT_MS */
    timeoutMs?: number;
    maxBytes?: number;
  };

  const url = interpolate(config.url, context);
  const method = (config.method || 'GET').toUpperCase();
  const headerRecord: Record<string, string> = {};
  for (const [k, v] of Object.entries(config.headers || {})) {
    // 请求头里不能有换行，中文这些要转义
    const value = interpolate(v, context).replace(/[\r\n]+/g, ' ');
    headerRecord[k] = /[^\t\x20-\x7e\x80-\xff]/.test(value) ? encodeURI(value) : value;
  }

  let body: string | undefined;
  if (config.body !== undefined && method !== 'GET' && method !== 'HEAD') {
    const raw = interpolate(
      typeof config.body === 'string' ? config.body : JSON.stringify(config.body),
      context
    );
    try {
      JSON.parse(raw);
      body = raw;
      if (!headerRecord['Content-Type'] && !headerRecord['content-type']) {
        headerRecord['Content-Type'] = 'application/json';
      }
    } catch {
      body = raw;
      if (!headerRecord['Content-Type'] && !headerRecord['content-type']) {
        headerRecord['Content-Type'] = 'text/plain; charset=utf-8';
      }
    }
  }

  const timeoutMs = resolveCallApiTimeoutMs(context, config.timeoutMs);
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);

  let response: Response;
  let text: string;
  try {
    response = await safeFetch(url, {
      method,
      headers: headerRecord,
      body,
      signal: abort.signal,
    });
    text = await readBodyText(response, config.maxBytes);
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') {
      throw new Error(`call_api: timeout after ${timeoutMs}ms`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }

  const kind = config.responseKind || 'auto';
  let data: unknown = text;
  if (kind === 'json') {
    data = JSON.parse(text);
  } else if (kind === 'auto') {
    try {
      data = JSON.parse(text) as unknown;
    } catch {
      /* 不是 JSON，按文本处理 */
    }
  }

  if (!response.ok) {
    const snippet = typeof data === 'string' ? data : JSON.stringify(data);
    throw new Error(`HTTP ${response.status}: ${snippet.slice(0, 500)}`);
  }

  if (config.saveAs) {
    context.variables[config.saveAs] = data;
  }

  return { type: 'call_api', ok: response.ok, status: response.status, data };
}

export async function executeCallBot(
  action: FlowAction,
  context: JobContext
): Promise<unknown> {
  const config = action.config as {
    method: string;
    args?: unknown[];
    saveAs?: string;
  };

  const bot = context.bot as unknown as Record<string, unknown>;
  const methodFn = CALLABLE_BOT_METHODS.has(config.method) ? bot[config.method] : undefined;

  if (typeof methodFn !== 'function') {
    throw new Error(`Bot method '${config.method}' not found`);
  }

  const args = (config.args || []).map((x) => fillArgs(x, context));
  const result = await methodFn.apply(context.bot, args);

  if (config.saveAs) {
    context.variables[config.saveAs] = result;
  }

  return result;
}
