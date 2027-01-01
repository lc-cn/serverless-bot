import { z } from 'zod';

/** 每一项都不写默认值，原因见 cleanup-settings.ts */
export const WelcomeFields = z.object({
  enabled: z.boolean(),
  /** 有人进群时发欢迎语 */
  greet: z.boolean(),
  /** 欢迎语和群规。第一次打开卡片时由页面按语言填上一句 */
  text: z.string().trim().max(1000),
  /** 有人申请进群时核对答案 */
  review: z.boolean(),
  /** Telegram 上由机器人私聊问；QQ 上和群主在群里设的问题一样，答错时告诉他 */
  question: z.string().trim().max(100),
  /** 说到其中一个就算对 */
  answers: z.array(z.string().trim().min(1).max(50)).max(20),
});
export type WelcomeSettings = z.infer<typeof WelcomeFields>;
export const WELCOME_DEFAULTS: WelcomeSettings = { enabled: false, greet: true, text: '', review: false, question: '', answers: [] };

/** Discord 没有入群申请 */
export const canReview = (platform: string) => platform === 'qq' || platform === 'telegram';
/** 打开了审批，但还缺问题或答案，这时不处理申请 */
export const reviewLacks = (platform: string, { question, answers }: Pick<WelcomeSettings, 'question' | 'answers'>): 'question' | 'answers' | null =>
  platform === 'telegram' && !question ? 'question' : answers.length ? null : 'answers';

/** 内容写好以前不在页面上显示，也不能打开 */
export const WELCOME_READY: boolean = true;
