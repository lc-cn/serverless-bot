import { findLinks, findWord } from './text';

/** 名字是别人起的，写进通知前去掉换行、@、排版符号，网址也点不开 */
export const plainLabel = (name: string) => Array.from(name.replace(/[\n\r@＠<>[\]()*_~`|]/g, ' ').replace(/\./g, '·')).slice(0, 40).join('').trim();

/** 名字像广告：带网址、违禁词、一长串号码，或者特别长。这样的不在群里念 */
export const isAdName = (name: string, words: readonly string[]) => !name.trim() || Array.from(name).length > 20 || findLinks(name).length > 0 || Boolean(findWord(name, words)) || /[@＠]|\d(?:\D?\d){5,}/.test(name.normalize('NFKC')) || /(?:微信|薇信|vx|v信|qq|加群|t\.me)/i.test(name.normalize('NFKC'));
