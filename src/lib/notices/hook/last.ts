import type { NoticeItem } from '../settings';
import type { NoticeEvent } from '../store';
import { isRepo, type HookConfig } from './config';
import { pickItems, readRaw } from './fields';

/** 试发用最近收到的真内容，照现在选的写出来。没有合适的返回 null，用例子 */
export function lastItems(config: HookConfig, events: readonly NoticeEvent[], zh: boolean): { items: NoticeItem[]; more?: number } | null {
  for (const { raw, items, more, outgoingId } of events) {
    const saved = readRaw(raw);
    if (isRepo(config.app) ? saved : !saved) continue;
    if (saved && config.fields.length) {
      const picked = pickItems(saved.fields, config.fields, zh);
      if (picked) return { items: picked };
    } else if (outgoingId && outgoingId !== '-' && items.length) return { items, more };
  }
  return null;
}
