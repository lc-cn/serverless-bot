import type { NoticeItem } from '../settings';
import type { ChosenField } from './config';

/** 表单和不认得的软件：把收到的内容摊成一项一项，让主人勾选要发哪些。页面和服务器都用 */

export type Field = { key: string; value: string };
/** 存下来给主人看的。known：认得出是什么，不选也能发 */
export type HookRaw = { known: boolean; fields: Field[] };

const MAX_FIELDS = 80;
const MAX_VALUE = 500;
const MAX_KEY = 200;
const MAX_DEPTH = 5;
/** 一组里最多看这么多个 */
const MAX_LIST = 30;
/** 存下来的总大小，超过 16 KB 会被截断，就读不出来了 */
const MAX_RAW = 15 * 1024;
/** 对方放在内容里的钥匙，不存也不给选 */
const SECRET = /(?:password|passwd|pwd|secret|token|signature|api[_-]?key|(?:^|[._-])sign)$/i;

type Json = Record<string, unknown>;
export const isObject = (x: unknown): x is Json => typeof x === 'object' && x !== null && !Array.isArray(x);

/** 一项里有几层的，连成一行字。例如地址的省、市、街道 */
function textOf(value: unknown, depth = 0): string {
  if (value === null || value === undefined || depth > MAX_DEPTH) return '';
  if (Array.isArray(value)) return value.slice(0, MAX_LIST).map((x) => textOf(x, depth + 1)).filter(Boolean).join(value.some(isObject) ? '；' : '、');
  if (isObject(value)) return Object.entries(value).filter(([k]) => !SECRET.test(k)).slice(0, MAX_LIST).map(([, x]) => textOf(x, depth + 1)).filter(Boolean).join(' ');
  return String(value).slice(0, MAX_VALUE).trim();
}

/** 金数据把填的内容都放在 entry 里，一个键就是一道题 */
export const isJinshuju = (body: unknown): body is { entry: Json } => isObject(body) && isObject(body.entry) && typeof body.form === 'string';

export function readFields(body: unknown): Field[] {
  const fields: Field[] = [];
  const add = (key: string, value: unknown) => {
    const text = textOf(value).slice(0, MAX_VALUE);
    if (fields.length < MAX_FIELDS && key && key.length <= MAX_KEY && !SECRET.test(key)) fields.push({ key, value: text });
  };
  if (isJinshuju(body)) {
    for (const [key, value] of Object.entries(body.entry)) add(key, value);
    return fields;
  }
  const walk = (value: unknown, key: string, depth: number) => {
    if (fields.length >= MAX_FIELDS) return;
    if (isObject(value) && depth < MAX_DEPTH) for (const [k, v] of Object.entries(value)) walk(v, key ? `${key}.${k}` : k, depth + 1);
    else add(key || 'text', value);
  };
  walk(body, '', 0);
  return fields;
}

/** 收到的内容要存多少。放不下的项不要，不能截成读不出来的 */
export function rawOf(known: boolean, fields: readonly Field[]): string {
  const kept: Field[] = [];
  let size = 40;
  for (const field of fields) {
    const next = { ...field, value: field.value.slice(0, 200) };
    size += new TextEncoder().encode(JSON.stringify(next)).length + 1;
    if (size > MAX_RAW) break;
    kept.push(next);
  }
  return JSON.stringify({ known, fields: kept } satisfies HookRaw);
}

export function readRaw(raw: string | undefined): HookRaw | null {
  try {
    const saved = JSON.parse(raw ?? '') as HookRaw;
    return Array.isArray(saved?.fields) ? saved : null;
  } catch {
    return null;
  }
}

/** 表单自带的编号、时间、网络地址这些，多半不用发 */
export const isExtra = (key: string): boolean => /^(?:id|form|form_name|serial_number|total_price|gen_code|creator_name|created_at|updated_at|info_\w+|x_field_\w+)$/i.test(key);

/** 整项都是网址，例如上传的文件。网址发的时候会去掉，要说明去哪看 */
const onlyLinks = (value: string): boolean => value.split(/[\s、；]+/).filter(Boolean).every((x) => /^https?:\/\//i.test(x));

/**
 * 照主人选好的写出来。选的一项都不在里面时返回 null，多半是表单改过了。
 * 第一项当标题，几份放在一起时才分得清
 */
export function pickItems(fields: readonly Field[], chosen: readonly ChosenField[], zh: boolean): NoticeItem[] | null {
  const values = new Map(fields.map(({ key, value }) => [key, value]));
  const found = chosen.filter(({ key }) => values.has(key));
  if (!found.length) return null;
  if (found.every(({ key }) => !values.get(key))) return [{ title: zh ? '选好的几项都没有填' : 'The chosen fields are all empty' }];
  const rows = chosen.flatMap(({ key, label, personal }): NonNullable<NoticeItem['lines']> => {
    const value = values.get(key);
    // 空着的也写出来，不然分不清是谁的、少了哪一项。没起名字的写了也看不懂
    if (!value) return label ? [{ label, value: value === undefined ? (zh ? '没收到这一项' : 'not received') : zh ? '没填' : 'left blank', blank: true }] : [];
    // 换上的这句不是填的内容，不用遮
    if (onlyLinks(value)) return [{ ...(label ? { label } : {}), value: zh ? '（文件或网址，到原来的地方看）' : '(a file or link, see the original)' }];
    return [{ ...(label ? { label } : {}), value, ...(personal ? { personal: true } : {}) }];
  });
  const [first, ...rest] = rows;
  if (first.personal || first.blank) return [{ title: zh ? '新的一份' : 'New entry', lines: rows }];
  return [{ title: first.label ? `${first.label}：${first.value}` : first.value, ...(rest.length ? { lines: rest } : {}) }];
}
