/** 各平台能做到的事不一样，做不到的不在页面上出现，接口也不接受 */

/** 会告诉机器人有新人进群；QQ 和 Discord 目前的接入方式收不到 */
const JOIN = ['telegram', 'line'];
/** 能随时主动发消息；QQ 主动消息次数很少，公众号只能发给 48 小时内联系过的人；LINE 每月有免费条数 */
const PUSH = ['telegram', 'discord', 'line'];
/** 能群发给私聊过的人；Discord 的规则不许机器人主动私信没同意的人，只能发到频道 */
const BROADCAST_PEOPLE = ['telegram', 'qq', 'line'];
/** 能群发；公众号只能回复，发不了 */
const BROADCAST = [...BROADCAST_PEOPLE, 'discord'];
/** 对方第一次打开聊天或关注时会发来通知 */
const GREET = ['telegram', 'wechat_mp', 'line'];
/** 没有群聊 */
const PRIVATE_ONLY = ['wechat_mp'];

/** 回复里能带图片和按钮。QQ 的按钮要单独申请，写成文字；公众号的写成能点的文字 */
const EXTRAS = ['telegram', 'discord', 'qq', 'wechat_mp', 'line'];
/** 群里没有 @ 机器人的消息也会发过来 */
const HEARS_GROUP = ['telegram', 'line'];

export const canSendExtras = (platform: string) => EXTRAS.includes(platform);
/** QQ 会拒绝带有没登记过的网址的消息 */
export const canLinkButtons = (platform: string) => platform !== 'qq';
export const canWelcomeMembers = (platform: string) => JOIN.includes(platform);
export const canPush = (platform: string) => PUSH.includes(platform);
export const canBroadcast = (platform: string) => BROADCAST.includes(platform);
export const canBroadcastToPeople = (platform: string) => BROADCAST_PEOPLE.includes(platform);
export const hearsWholeGroup = (platform: string) => HEARS_GROUP.includes(platform);
export const canGreet = (platform: string) => GREET.includes(platform);
export const hasGroups = (platform: string) => !PRIVATE_ONLY.includes(platform);
