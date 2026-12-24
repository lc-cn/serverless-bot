import { NextResponse } from 'next/server';

/** 全站 API 错误 JSON（含沙盒、鉴权等）统一形态 */
export const API_WIRE_VERSION = 1 as const;

export type ApiWireErrorBody = {
  v: typeof API_WIRE_VERSION;
  error: { code: string; message: string };
};

export function jsonApiError(status: number, code: string, message: string): NextResponse {
  const body: ApiWireErrorBody = {
    v: API_WIRE_VERSION,
    error: { code, message },
  };
  return NextResponse.json(body, {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

/** 客户端解析标准错误体 */
export function readApiErrorMessage(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const o = data as Record<string, unknown>;
  if (o.v !== API_WIRE_VERSION || !o.error || typeof o.error !== 'object') return null;
  const e = o.error as Record<string, unknown>;
  const msg = typeof e.message === 'string' ? e.message : '';
  const code = typeof e.code === 'string' ? e.code : '';
  if (!msg) return null;
  return code ? `[${code}] ${msg}` : msg;
}

/** 取接口返回的错误说明，兼容 `{ error: '…' }` 和标准错误体；都没有时用 fallback */
export function errorText(data: unknown, fallback: string): string {
  const { error, details } = (data ?? {}) as { error?: unknown; details?: { message?: unknown }[] };
  if (typeof error === 'string' && error) {
    // 表单校验失败时，details 里才有具体原因
    const reason = Array.isArray(details) ? details[0]?.message : null;
    return typeof reason === 'string' ? `${error}: ${reason}` : error;
  }
  const message = (error as { message?: unknown } | null | undefined)?.message;
  return typeof message === 'string' && message ? message : fallback;
}
