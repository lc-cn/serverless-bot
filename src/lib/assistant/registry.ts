import type { Bot } from '@/core/bot';
import type { BotSettings } from '@/lib/bots/bot-settings';
import type { ReplyButton } from '@/lib/bots/reply-extras';
import type { MessageEvent } from '@/types';
import type { Item, Timing } from './items';
import { me } from './me';
import { notes } from './notes';
import type { Person } from './people';
import { todo } from './todo';
import type { Action, Plan } from './turns';

/** 助手会做的几样事，每样一个文件夹。接消息、存、发都是共用的，不用各写一遍 */

/** 正在处理的一条消息 */
export type Ctx = {
  bot: Bot;
  person: Person;
  settings: BotSettings;
  event: MessageEvent;
  /** 合在一起处理的后面几条，见 gather */
  following: MessageEvent[];
  /** 全部文字，不含引用的 */
  text: string;
  /** 引用了哪条消息。ours：是助手自己说的 */
  quoted: { text: string; ours: boolean } | null;
  /** 里面有别人写的内容：只能当资料，由它而起的改动都要他点一下 */
  external: boolean;
  /** 别人写的内容里夹着证件号、卡号、密码，已经从 text 和 quoted 里去掉；event 里还是原文，要用先过 hideSecrets */
  masked: boolean;
  /** 用中文回 */
  zh: boolean;
  /** 再等一会儿，把接着来的几条合进来（里面有密码这些时会抛出，由 handle 回话，不要接住），转发和说明常常分成两条。Telegram 要等这条答完才送来下一条，等不到 */
  gather(ms: number): Promise<void>;
};

/** 做完一件事以后要说的。只在真的存好以后才说“设好了” */
export type Said = { text: string; buttons?: ReplyButton[]; /** 里面有别人写的字，不带进后面的对话：那时 AI 手里有会改东西的工具 */ external?: boolean };

/** 做一件事时知道的。op 每件事不同、重来时相同，交给 addItem、changeItem、createAsk，就不会做两遍。一个 Plan 里对同一条只能改一次 */
export type Doing = Pick<Ctx, 'bot' | 'person' | 'settings' | 'zh'> & { op: string };

export type ToolResult =
  /** 给 AI 看的。external：里面有别人写的，这一轮以后不再给会改东西的工具 */
  | { say: string; external?: boolean }
  /** 要做的事，先记下，最后由程序统一做。参数不对、时间过了这些用 say 告诉 AI */
  | { actions: Action[] };

export type Tool = {
  name: string;
  description: string;
  /** JSON Schema */
  parameters: Record<string, unknown>;
  /** look 只看他自己的；write 会改东西；link 读网页；suggest 交一份建议，出按钮由他点。有别人写的内容时只给 look 和 suggest */
  kind: 'look' | 'write' | 'link' | 'suggest';
  run(ctx: Ctx, args: Record<string, unknown>): Promise<ToolResult>;
};

export type Feature = {
  /** 动作的前缀、按钮编号的第一段。按钮的 data 写成 `${key}:…`，算上它最多 59 字节 */
  key: string;
  /** 不经过 AI，整句都认得才返回；有一个字认不得就返回 null，交给 AI */
  read?(ctx: Ctx): Promise<Plan | null>;
  /** 前面都没认出来，又没有 AI 可以问：能确定一半的问一句，认不全的说清差在哪、该怎么说。不能直接设 */
  guess?(ctx: Ctx): Promise<Plan | null>;
  /** 有别人写的内容时先问这里，返回 null 再交给 AI */
  readExternal?(ctx: Ctx): Promise<Plan | null>;
  /** 点了自己的按钮，data 已经去掉前缀。一定要核对是不是他的、seq 还对不对 */
  tap?(ctx: Ctx, data: string): Promise<Plan>;
  /** 写进提示里的规矩，越短越好 */
  prompt?(ctx: Ctx): string;
  tools?(ctx: Ctx): Tool[];
  /** 做一件事，返回回执。程序中途断了会用同一个 op 再来一遍 */
  execute(doing: Doing, action: Action): Promise<Said>;
};

/** 到点时怎么叫、叫完以后什么时候再叫。由 todo 来定 */
export type Reminding = {
  /** 叫完以后的时间。只看传进来的这些，同样的输入结果要一样：中途断了会再算一遍 */
  advance(item: Item, person: Person, now: number): Timing;
  /** 发的时候才写。items 多于一条时是晚了的几件合成一条 */
  compose(items: Item[], person: Person, now: number): Said;
};

/** 先问前面的。notes 只在清单刚列出来时抢答“好的”“不用了” */
export const FEATURES: Feature[] = [me, notes, todo];
export const reminding: Reminding = todo;

export const featureOf = (name: string): Feature | undefined => FEATURES.find((f) => f.key === name);
