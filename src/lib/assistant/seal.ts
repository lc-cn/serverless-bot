import { createHash } from 'node:crypto';
import { openString, sealString } from '@/lib/crypto/secret-box';

/** 助手存的内容都加密，绑在那一行上，挪到别处读不出来 */

export const seal = (text: string, where: string): string => sealString(text, `assistant:${where}`);

/** 换了密钥读不出来的返回 null，一行坏了不影响别的 */
export function open(sealed: unknown, where: string): string | null {
  if (sealed == null) return null;
  try {
    return openString(String(sealed), `assistant:${where}`);
  } catch {
    console.error('[assistant] cannot read a saved row');
    return null;
  }
}

export function openJson<T>(sealed: unknown, where: string): T | null {
  const text = open(sealed, where);
  try {
    return text === null ? null : (JSON.parse(text) as T);
  } catch {
    return null;
  }
}

/** 同样的东西得到同样的编号：重来时认得出已经做过。平台的编号里可能有账号，也不原样存 */
export const digest = (...parts: (string | number)[]): string => createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 24);
