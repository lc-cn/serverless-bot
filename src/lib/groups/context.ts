import type { Bot } from '@/core/bot';
import type { BotSettings } from '@/lib/bots/bot-settings';
import type { BotEvent } from '@/types';
import type { GroupSettings } from './cards';

/** 流水线交给三张卡片的东西。settings 是这个群实际用的，已经盖上了它单独改过的 */
export type GroupContext<E extends BotEvent = BotEvent> = {
  bot: Bot;
  event: E;
  communityId: string;
  settings: GroupSettings;
  botSettings: BotSettings;
};
