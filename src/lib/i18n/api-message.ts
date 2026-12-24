import { pickMessage } from '@/lib/i18n/catalog';
import { getServerApiLocale } from '@/lib/i18n/server-locale';

/** 按当前语言取 `Api.*` 里的提示 */
export async function apiMessage(key: string, values: Record<string, string | number> = {}): Promise<string> {
  let text = pickMessage(await getServerApiLocale(), `Api.${key}`);
  for (const [name, value] of Object.entries(values)) text = text.replace(`{${name}}`, () => String(value));
  return text;
}
