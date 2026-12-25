import { errorText } from '@/lib/http/api-wire-error';

/** 浏览器里读取数据；失败时抛出可以直接显示的原因 */
export async function getJson<T>(url: string, fallback: string): Promise<T> {
  const res = await fetch(url, { cache: 'no-store' });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(errorText(data, fallback));
  return data as T;
}

export const reason = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);
