import type { BotConfig } from '@/types';

/** 机器人现在能不能工作：主人没有停用，也没有因为付费版到期被暂停。收发消息前都用它判断，不要只看 enabled */
export const isBotOn = (bot: BotConfig | null | undefined): bot is BotConfig & { enabled: true } => Boolean(bot?.enabled && !bot.planPausedAt);

/** 停着时不能发消息，告诉主人原因。值是翻译里 Api 下的名字 */
export const whyOff = (bot: BotConfig | null | undefined) => (bot?.planPausedAt ? 'botPlanPaused' : 'botDisabled');
