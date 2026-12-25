import type { MenuItem, MenuLeaf } from '@/lib/bots/chat-menu';

/** 菜单里“说一句话”的 EventKey 以它开头，收到时当成对方发来的消息 */
const SAY = 'say:';

type Button = {
  type?: string;
  name?: string;
  key?: string;
  url?: string;
  value?: string;
  appid?: string;
  pagepath?: string;
  sub_button?: Button[] | { list?: Button[] };
};

/** 点了我们发布的“说一句话”时，返回那句话 */
export const saidByMenu = (eventKey: string | undefined): string | null => (eventKey?.startsWith(SAY) ? eventKey.slice(SAY.length) : null);

const childrenOf = ({ sub_button: sub }: Button): Button[] => (Array.isArray(sub) ? sub : sub?.list) ?? [];

/** 在公众平台里设置的内容，接口发布不了，要重新填 */
const WEBSITE_ONLY = ['text', 'img', 'photo', 'voice', 'video', 'news'];

function leafOf(button: Button): MenuLeaf {
  const name = button.name ?? '';
  const said = saidByMenu(button.key);
  if (button.type === 'click' && said !== null) return { name, do: 'say', text: said };
  if (button.type === 'view') return { name, do: 'open', url: button.url ?? '' };
  if (button.type === 'miniprogram') return { name, do: 'mini', appId: button.appid ?? '', path: button.pagepath ?? '', url: button.url ?? '' };
  if (!button.type || WEBSITE_ONLY.includes(button.type)) return { name, do: 'say', text: '' };
  const { sub_button: _, ...raw } = button;
  return { name, do: 'keep', raw };
}

export const menuFromWechat = (buttons: Button[]): MenuItem[] =>
  buttons.map((button) => {
    const items = childrenOf(button);
    return items.length ? { name: button.name ?? '', do: 'group', items: items.map(leafOf) } : leafOf(button);
  });

function buttonOf(item: MenuItem): Button {
  const name = item.name.trim();
  switch (item.do) {
    case 'group':
      return { name, sub_button: item.items.map(buttonOf) };
    case 'say':
      return { type: 'click', name, key: SAY + item.text.trim() };
    case 'open':
      return { type: 'view', name, url: item.url.trim() };
    case 'mini':
      return { type: 'miniprogram', name, appid: item.appId.trim(), pagepath: item.path.trim(), url: item.url.trim() };
    case 'keep':
      return { ...item.raw, name };
  }
}

export const menuToWechat = (items: MenuItem[]): { button: Button[] } => ({ button: items.map(buttonOf) });
