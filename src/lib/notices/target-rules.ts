/** 收件人的规则，页面和服务器都用 */

/** 一条最多发给几个群或人；要发给很多人是群发的事 */
export const MAX_TARGETS = 10;

/** 页面上的收件人。hook 是飞书、企业微信、钉钉的群，id 只用来认出是哪一个 */
export type PublicTarget = { type: 'private' | 'group' | 'hook'; id: string; name: string };

export const keyOfTarget = ({ type, id }: { type: string; id: string }) => `${type}:${id}`;
