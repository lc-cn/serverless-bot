import type { GroupAbility } from '@/types';
import { CLEANUP_DEFAULTS, CLEANUP_READY, CleanupFields, type CleanupSettings } from './cleanup-settings';
import { SUMMARY_DEFAULTS, SUMMARY_READY, SummaryFields, type SummarySettings } from './summary-settings';
import { canReview, WELCOME_DEFAULTS, WELCOME_READY, WelcomeFields, type WelcomeSettings } from './welcome-settings';

/** 群管理的三张卡片。页面和服务器都用，不能引用数据库 */
export const CARDS = ['cleanup', 'welcome', 'summary'] as const;
export type Card = (typeof CARDS)[number];
export type GroupSettings = { cleanup: CleanupSettings; welcome: WelcomeSettings; summary: SummarySettings };

export const CARD_FIELDS = { cleanup: CleanupFields, welcome: WelcomeFields, summary: SummaryFields } as const;
export const CARD_DEFAULTS: GroupSettings = { cleanup: CLEANUP_DEFAULTS, welcome: WELCOME_DEFAULTS, summary: SUMMARY_DEFAULTS };

const READY: Record<Card, boolean> = { cleanup: CLEANUP_READY, welcome: WELCOME_READY, summary: SUMMARY_READY };
/** 这个平台上有没有这张卡片。QQ 群的总结第一版不开放 */
export const hasCard = (platform: string, card: Card) => READY[card] && ['qq', 'telegram', 'discord'].includes(platform) && !(platform === 'qq' && card === 'summary');
/** 有没有“群管理”可以用 */
export const canManageGroups = (platform: string) => CARDS.some((card) => hasCard(platform, card));
/** 画布里的现成用法，在管理群的机器人上直接打开对应的卡片 */
export const cardOfTemplate = (platform: string, template: string): Card | undefined => {
  const card = ({ welcome: 'welcome', request: 'welcome', clean: 'cleanup' } as Record<string, Card>)[template];
  return card && hasCard(platform, card) ? card : undefined;
};

/** 少了 must 里的就做不了；少了 nice 里的只是少做一点 */
export type Needs = { must: GroupAbility[]; nice: GroupAbility[] };

/** 欢迎语要发在群里；审批在申请里或私聊里做，不用在群里发言。没打开的那一半不要求 */
const welcomeNeeds = (platform: string, { greet, review }: WelcomeSettings): Needs => {
  const approve: GroupAbility[] = review && canReview(platform) ? ['approve'] : [];
  // 进群通知只有 Discord 要另外开
  return greet ? { must: platform === 'discord' ? ['join', 'speak'] : ['speak'], nice: approve } : { must: approve, nice: [] };
};

/** 一张卡片照现在的设置，要机器人有哪些权限 */
export const needsOf = (platform: string, card: Card, settings: GroupSettings): Needs =>
  card === 'welcome' ? welcomeNeeds(platform, settings.welcome) : card === 'cleanup' ? { must: ['hear', 'delete'], nice: ['mute', 'speak', 'remove'] } : { must: ['hear'], nice: [] };
