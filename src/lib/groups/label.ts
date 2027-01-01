import { tailOf } from '@/lib/chat/peer-tail';
import { findLinks, findWord } from './text';

/** 名字是别人起的，写进通知前去掉换行、@、排版符号，网址也点不开 */
export const plainLabel = (name: string) => Array.from(name.replace(/[\n\r@＠<>[\]()*_~`|]/g, ' ').replace(/\./g, '·')).slice(0, 40).join('').trim();

const PLATFORMS: Record<string, string> = { qq: 'QQ', telegram: 'Telegram', discord: 'Discord' };
/** 平台没给群名时怎么叫，和会话页一样：“QQ 群 · UP2A” */
export function unnamedGroup(platform: string, id: string, zh: boolean, what: 'community' | 'channel' = 'community'): string {
  const kind = platform !== 'discord' ? (zh ? '群' : 'group') : what === 'channel' ? (zh ? '频道' : 'channel') : zh ? '服务器' : 'server';
  return `${PLATFORMS[platform] ?? platform} ${kind} · ${tailOf(id)}`;
}
/** 通知里怎么叫一个群，Discord 是服务器或频道。不出现整串编号 */
export const groupLabel = (platform: string, { id, name }: { id: string; name?: string | null }, zh: boolean, what?: 'community' | 'channel') =>
  (name && name !== id && plainLabel(name)) || unnamedGroup(platform, id, zh, what);
/** 通知里怎么叫一个人 */
export const memberLabel = (platform: string, { id, name }: { id: string; name?: string | null }, zh: boolean) =>
  (name && name !== id && plainLabel(name)) || `${PLATFORMS[platform] ?? platform} ${zh ? '用户' : 'user'} · ${tailOf(id)}`;

/** 名字像广告：带网址、违禁词、一长串号码，或者特别长。这样的不在群里念 */
export const isAdName = (name: string, words: readonly string[]) => !name.trim() || Array.from(name).length > 20 || findLinks(name).length > 0 || Boolean(findWord(name, words)) || /[@＠]|\d(?:\D?\d){5,}/.test(name.normalize('NFKC')) || /(?:微信|薇信|vx|v信|qq|加群|t\.me)/i.test(name.normalize('NFKC'));
