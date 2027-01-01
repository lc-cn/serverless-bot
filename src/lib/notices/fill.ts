import { db } from '@/lib/data-layer';
import type { Message } from '@/types';
import { composeNotice, readsChinese } from './compose';
import { cancelOne, dropOutgoing, fillTargets, getOutgoing, setBody, type Body, type Outgoing } from './outbox';
import type { NoticeItem } from './settings';
import { eventsOf, getNotice } from './store';

const text = (said: string): Message => [{ type: 'text', data: { text: said } }];

/** 写成要发的样子。群里遮住手机号这些，发给个人的写完整 */
export function bodyOf(name: string, items: readonly NoticeItem[], more = 0): Pick<Body, 'message' | 'full' | 'note'> {
  const message = composeNotice(name, items, { more, mask: true });
  const full = composeNotice(name, items, { more, mask: false });
  return {
    message: text(message),
    ...(full === message ? {} : { full: text(full) }),
    // 聊天记录里不留原文
    note: readsChinese(name) ? `发了一条自动消息：${name}` : `Sent an automatic message: ${name}`,
  };
}

/** 一条自动消息不再收新内容以后，写出正文和收件人。中途断了再来一遍，结果一样 */
export async function fillNotice(row: Outgoing): Promise<void> {
  if (row.status !== 'filling') return;
  if (!row.body) {
    const [notice, events] = await Promise.all([getNotice(row.source.id), eventsOf(row.id)]);
    // 没连上数据库时读到的也是空的，不能当成删了
    if (db.connected?.() === false) throw new Error('database is not connected');
    if (!notice) return cancelOne(row.id, 'notice', 'gone');
    if (!events.length) return dropOutgoing(row.id);
    const more = events.reduce((n, e) => n + (e.more ?? 0), 0);
    await setBody(row.id, { ...bodyOf(notice.name, events.flatMap((e) => e.items), more), targets: notice.targets });
  }
  const ready = await getOutgoing(row.id);
  if (ready) await fillTargets(ready);
}
