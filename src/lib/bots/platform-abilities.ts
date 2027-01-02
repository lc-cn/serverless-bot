import type { Happening } from '@/types';

/** 各平台能做到的事不一样，做不到的不在页面上出现，接口也不接受 */

/** 除了消息，平台还会告诉机器人哪些事。适配器要给事件填上 happening。Discord 的 follow 是把机器人装进自己的账号；别人进出服务器要主人打开“听频道里的消息”才收得到 */
const HAPPENINGS: Record<Happening | 'request', string[]> = {
  follow: ['telegram', 'wechat_mp', 'qq', 'line', 'discord'],
  unfollow: ['telegram', 'wechat_mp', 'qq', 'line', 'discord'],
  join: ['telegram', 'qq', 'line', 'discord'],
  leave: ['telegram', 'qq', 'line', 'discord'],
  request: ['telegram', 'qq'],
  added: ['telegram', 'qq', 'line', 'discord'],
  menu: ['wechat_mp'],
};
/** 能随时主动发消息；QQ 每个人、每个群一天最多 1000 条，公众号只能发给 48 小时内联系过的人；LINE 每月有免费条数 */
export const PUSH = ['telegram', 'discord', 'qq', 'line'];
/** 能群发给私聊过的人；Discord 的规则不许机器人主动私信没同意的人，只能发到频道 */
const BROADCAST_PEOPLE = ['telegram', 'qq', 'line'];
/** 能群发；公众号只能回复，发不了 */
const BROADCAST = [...BROADCAST_PEOPLE, 'discord'];
/** 能把收到的消息原样转走，图片、语音、文件都带上 */
const FORWARD = ['telegram', 'qq'];
/** 是管理员时能删掉群里别人发的消息。Discord 的命令没有消息可删，普通消息和右键选中的才能 */
const RECALL = ['telegram', 'qq', 'discord'];
/** 消息里可能有图片、语音这些 */
const MEDIA = ['telegram', 'qq', 'wechat_mp', 'line', 'discord', 'wechat_claw'];
/** 收得到群里没有 @ 机器人的消息，要由主人决定插不插话。QQ 要群主允许、Discord 要主人打开后才有 */
const HEARS_GROUP = ['telegram', 'qq', 'line', 'discord'];
/** 是管理员时能禁言、移出群里的人 */
const MODERATE = ['qq', 'telegram', 'discord'];
/** 分得出群主和管理员 */
const ROLES = ['telegram', 'qq', 'discord'];
/** 拒绝进群申请时能写理由 */
const REFUSE_REASON = ['qq'];
/** 没有群聊 */
const PRIVATE_ONLY = ['wechat_mp', 'web', 'wechat_claw'];

/** 回复里能带图片和按钮。公众号的按钮写成能点的文字 */
const EXTRAS = ['telegram', 'discord', 'qq', 'wechat_mp', 'line', 'web'];

export const canSendExtras = (platform: string) => EXTRAS.includes(platform);
export const tells = (platform: string, what: Happening | 'request') => HAPPENINGS[what].includes(platform);
/** 第一次打开聊天时，对方其实是发来了一条消息（Telegram 的 /start） */
export const followsByMessage = (platform: string) => platform === 'telegram';
export const canForward = (platform: string) => FORWARD.includes(platform);
export const canRecall = (platform: string) => RECALL.includes(platform);
export const canModerate = (platform: string) => MODERATE.includes(platform);
export const knowsRoles = (platform: string) => ROLES.includes(platform);
export const sendsMedia = (platform: string) => MEDIA.includes(platform);
export const canGiveReason = (platform: string) => REFUSE_REASON.includes(platform);
export const canPush = (platform: string) => PUSH.includes(platform);
/** 能当主人自己的助手，到点叫他。个人微信里的只能和主人说话，隔久了还发不出去，所以不算能随时主动发消息 */
export const canAssist = (platform: string) => canPush(platform) || platform === 'wechat_claw';
export const canBroadcast = (platform: string) => BROADCAST.includes(platform);
export const canBroadcastToPeople = (platform: string) => BROADCAST_PEOPLE.includes(platform);
export const hearsWholeGroup = (bot: { platform: string; live?: boolean }) => HEARS_GROUP.includes(bot.platform) && (bot.platform !== 'discord' || Boolean(bot.live));
export const canGreet = (platform: string) => tells(platform, 'follow');
export const hasGroups = (platform: string) => !PRIVATE_ONLY.includes(platform);
