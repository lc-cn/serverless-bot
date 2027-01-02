import { db } from '@/lib/data-layer';
import type { SourceDef } from '@/lib/notices/sources';
import { storage } from '@/lib/persistence';
import { canPush } from '@/lib/bots/platform-abilities';
import { tellReminder } from './elsewhere';
import { toMessage } from './message';
import { toItem, type Item } from './items';
import { getPerson, isOn, stillTheirs } from './people';
import { reminding } from './registry';

/**
 * 到点叫他的那条消息。source_id 是人，key 是这一批的编号，要叫哪几件看 assistant_items.batch：
 * 改了、做完了、删了的那件已经不在这一批里，排着的消息里也就没有它了。内容到发的时候才写，不存进排队的表。
 */

export async function itemsOfBatch(personId: string, batch: string): Promise<Item[]> {
  return (await db.query<Record<string, unknown>>("SELECT * FROM assistant_items WHERE batch = ? AND person_id = ? AND state <> 'done' ORDER BY due_at, created_at", [batch, personId])).map(toItem);
}

export const assistant: SourceDef = {
  async load(id) {
    const person = await getPerson(id);
    // 名字会写进给主人的提醒里，不带内容
    return person && { ownerId: person.ownerId, botId: person.botId, enabled: person.state === 'active' && person.agreedAt !== null, name: '个人助手 / Assistant' };
  },
  async check({ source, botId, key }, target) {
    const [person, bot] = await Promise.all([getPerson(source.id), storage.getBot(botId)]);
    if (!person || !bot) throw new Error('assistant person was not read');
    if (!stillTheirs(person, bot) || person.peerId !== target.id) return 'changed';
    // 不给自己用了：和机器人停着一样，再打开时补上
    if (!(await isOn(botId))) return 'botOff';
    return (await itemsOfBatch(person.id, key)).length ? null : 'edited';
  },
  async compose({ source, key }) {
    const person = await getPerson(source.id);
    const items = person ? await itemsOfBatch(person.id, key) : [];
    if (!person || !items.length) throw new Error('assistant items were not read');
    return { message: toMessage(reminding.compose(items, person, Date.now())) };
  },
  /** 只有个人微信会隔一阵就发不出去；别的平台没发成多半是他自己拉黑的 */
  async otherwise({ source, botId, key }) {
    const [person, bot] = await Promise.all([getPerson(source.id), storage.getBot(botId)]);
    if (!person || !bot || canPush(bot.platform)) return false;
    const items = await itemsOfBatch(person.id, key);
    return !items.length || tellReminder(person, bot, reminding.compose(items, person, Date.now()).text);
  },
  ownBot: true,
  keepsLate: true,
  repeatsUnsure: true,
  tell: { what: { zh: '提醒', en: 'Reminder' }, subject: 'Serverless Bot：有提醒没能发出 / A reminder was not sent', path: '/dashboard', by: 'email' },
};
