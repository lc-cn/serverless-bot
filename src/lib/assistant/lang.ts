import { getKvRedis } from '@/lib/kv/kv-runtime';
import { db } from '@/lib/data-layer';
import { getPerson, type Person } from './people';

/** 用什么话回他。先看这一句；按钮、数字、命令和网址看不出来，就用他上一句的，刚连上的用网页的 */

export type Lang = 'zh' | 'en';
export const langOf = (locale: string): Lang => (locale.startsWith('zh') ? 'zh' : 'en');

/** 这一句是什么话，看不出来是 null */
export function readLang(text: string): Lang | null {
  const words = text.replace(/\/start\s+\S+|\/\w+|https?:\S+/g, '');
  return /\p{L}/u.test(words) ? (/\p{Script=Han}/u.test(words) ? 'zh' : 'en') : null;
}

export const savedLang = (person: Person): Lang | null => (person.prefs.lang === 'zh' || person.prefs.lang === 'en' ? person.prefs.lang : null);

/** 最后看机器人的名字 */
export const usesChinese = (lang: Lang | null, name: string): boolean => (lang ? lang === 'zh' : /\p{Script=Han}/u.test(name));

/** 中文里夹几个英文词，还是中文；反过来也一样 */
const mostlyOf = (text: string): Lang => ((text.match(/\p{Script=Han}/gu)?.length ?? 0) >= (text.match(/[a-z]+/gi)?.length ?? 0) ? 'zh' : 'en');

/** 说中文的人也会发一句 ok、5pm，只有一个词的不记 */
const isSure = (text: string, lang: Lang) => lang === 'zh' || (text.match(/\p{L}+/gu)?.length ?? 0) > 1;

/** 这些词说中文的人也常说，看不出他说什么话 */
const ANY_TONGUE = /^(?:ok(?:ay)?|stop|done|yes|yep|no|nope|hi|hello|thanks|bye|later|cancel)[\s.!~。！～]*$/i;

/** 他自己说的这一句，加上以前记下的。“5pm”和按钮上的英文名字照英文认，不然听不懂 */
export const speaks = (text: string, saved: Lang | null): Lang | null => (saved && ANY_TONGUE.test(text.trim()) ? saved : (readLang(text) ?? saved));

/** 记下他说什么话。没记成不耽误回他 */
export async function keepLang(person: Person, text: string): Promise<void> {
  const seen = readLang(text);
  if (!seen || !isSure(text, seen)) return;
  const lang = seen === 'zh' ? mostlyOf(text) : seen;
  if (lang === savedLang(person)) return;
  await saveLang(person.id, lang).catch((e) => console.warn('[assistant] language not saved', (e as Error).name));
}

export async function saveLang(personId: string, lang: Lang): Promise<void> {
  const fresh = await getPerson(personId);
  if (fresh) await db.execute('UPDATE assistant_people SET prefs_json = ? WHERE id = ?', [JSON.stringify({ ...fresh.prefs, lang }), personId]);
}

/** 连账号时还不认得他，用要码的那个网页的语言。记在 KV 里，丢了就看机器人的名字 */
const linkKey = (botId: string) => `assistant:link-lang:${botId}`;
export const keepLinkLang = async (botId: string, lang: Lang): Promise<void> => {
  try {
    await getKvRedis().set(linkKey(botId), lang, { ex: 24 * 3600 });
  } catch {
    // 见上
  }
};
export async function linkLang(botId: string): Promise<Lang | null> {
  try {
    const lang = await getKvRedis().get(linkKey(botId));
    return lang === 'zh' || lang === 'en' ? lang : null;
  } catch {
    return null;
  }
}
