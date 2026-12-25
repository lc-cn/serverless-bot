import { toast } from 'sonner';
import { errorText } from '@/lib/http/api-wire-error';

/** 浏览器里提交修改：成功返回响应内容，失败时弹出原因并返回 null */
export async function sendJson<T = Record<string, unknown>>(
  url: string,
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  body: unknown,
  fallback: string,
  /** keepalive：关掉页面也发完 */
  options: { keepalive?: boolean } = {},
): Promise<T | null> {
  try {
    const res = await fetch(url, {
      ...options,
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => null);
    if (res.ok) return (data ?? {}) as T;
    toast.error(errorText(data, fallback));
  } catch {
    toast.error(fallback);
  }
  return null;
}
