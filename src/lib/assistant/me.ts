import { createAsk } from './asks';
import { wipePerson } from './people';
import type { Feature } from './registry';

const WIPE = /^(?:请|帮我)?(?:把)?(?:我的)?(?:全部|所有)?(?:东西|内容|记录|数据)?(?:都|全部|全都|统统)?(?:删掉|删除|清空|删了|清掉)(?:全部|所有|一切)?(?:的)?(?:东西|内容|记录|数据)?[。！!]?$/;
const WIPE_EN = /^(?:please )?(?:delete|erase|remove) (?:all|everything|all (?:of )?my data)[.!]?$/i;
const isWipe = (text: string) => WIPE_EN.test(text) || (WIPE.test(text) && /全|所有|一切|都|统统|清空/.test(text));

/** 他自己的全部内容 */
export const me: Feature = {
  key: 'me',
  async read({ text }) {
    return isWipe(text.trim()) ? { actions: [{ do: 'me.askWipe' }] } : null;
  },
  async execute({ person, op, zh }, action) {
    if (action.do === 'me.askWipe') {
      const buttons = await createAsk(person.id, op, [{ text: zh ? '全部删掉' : 'Delete all', actions: [{ do: 'me.wipe' }] }, { text: zh ? '不删' : 'Keep', actions: [{ do: 'me.keep' }] }], { lifeMs: 10 * 60_000 });
      return { text: zh ? '要做的、记下的和我们的对话都会马上删掉，不能恢复。确定吗？' : 'Your reminders, notes and our chat will be deleted right away. This cannot be undone. Are you sure?', buttons };
    }
    if (action.do === 'me.keep') return { text: zh ? '好，都还在。' : 'OK, everything is still here.' };
    await wipePerson(person.id, op.split(':')[0]);
    return { text: zh ? '都删掉了。聊天软件里和 AI 厂商那边的副本不归我们管。' : 'All deleted. Copies in this chat app and at the AI provider are not ours to delete.' };
  },
};
