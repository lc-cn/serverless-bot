import { nameLength, type MenuItem, type MenuLeaf } from '@/lib/bots/chat-menu';

/**
 * 单聊底部的菜单和群里的指令面板。两处用同一份内容，主人只设置一次。
 * https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_menu.put.html
 * https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_panels.post.html
 */

export type QQMenuItem = { name?: string; type?: string; send_message?: string; link?: string; sub_menu_items?: QQMenuItem[] } & Record<string, unknown>;
export type QQPanel = { items: { type: 'command' | 'link'; name: string; desc?: string; link?: string }[]; remark: string };

/** 凭备注认出由我们发布的指令面板，不动主人在别处建的 */
export const PANEL_REMARK = 'chat-menu';
const PANEL_ITEMS = 20;
const PANEL_NAME = 14;
const PANEL_DESC = 30;

function leafOf(item: QQMenuItem): MenuLeaf {
  const name = item.name ?? '';
  if (item.type === 'send_message') return { name, do: 'say', text: item.send_message ?? '' };
  if (item.type === 'link') return { name, do: 'open', url: item.link ?? '' };
  return { name, do: 'keep', raw: item };
}

export const menuFromQQ = (items: QQMenuItem[]): MenuItem[] =>
  items.map((item) => (item.type === 'menu' ? { name: item.name ?? '', do: 'group', items: (item.sub_menu_items ?? []).map(leafOf) } : leafOf(item)));

export const menuToQQ = (items: MenuItem[]): QQMenuItem[] =>
  items.flatMap((item): QQMenuItem[] => {
    const name = item.name.trim();
    if (item.do === 'group') return [{ name, type: 'menu', sub_menu_items: menuToQQ(item.items) }];
    if (item.do === 'say') return [{ name, type: 'send_message', send_message: item.text.trim() }];
    if (item.do === 'open') return [{ name, type: 'link', link: item.url.trim() }];
    return item.do === 'keep' ? [{ ...item.raw, name }] : [];
  });

/** 截到平台允许的长度，一个汉字算 2 */
function cut(text: string, max: number): string {
  let out = '';
  for (const char of text) {
    if (nameLength(out + char) > max) break;
    out += char;
  }
  return out.trimEnd();
}

/** 群里没有子菜单，全部摊开。点指令会把它的名字填进输入框，所以话够短时用话本身，否则用菜单上的名字 */
export function panelOf(items: MenuItem[]): QQPanel {
  const seen = new Set<string>();
  const list: QQPanel['items'] = [];
  for (const item of items.flatMap((x) => (x.do === 'group' ? x.items : [x]))) {
    const title = item.name.trim();
    if (item.do === 'open') list.push({ type: 'link', name: cut(title, PANEL_NAME), link: item.url.trim() });
    if (item.do !== 'say') continue;
    const said = item.text.trim();
    const short = nameLength(said) <= PANEL_NAME;
    const name = short ? said : cut(title, PANEL_NAME);
    if (seen.has(name)) continue;
    seen.add(name);
    const desc = cut(short ? title : said, PANEL_DESC);
    list.push({ type: 'command', name, ...(desc && desc !== name ? { desc } : {}) });
  }
  return { items: list.slice(0, PANEL_ITEMS), remark: PANEL_REMARK };
}
