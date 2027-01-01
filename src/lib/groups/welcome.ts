import type { Bot } from '@/core/bot';
import type { MessageEvent, NoticeEvent, RequestEvent } from '@/types';
import type { GroupContext } from './context';

/** 迎接新人。接入点已经接好，内容还没写。下面几个只在打开了这张卡片时调用，返回 true 是处理了，不再运行流程 */

/** 有人进群。主人关了自动回复、或有自己搭的欢迎流程时不会调用 */
export async function greetNewcomer(_ctx: GroupContext<NoticeEvent>): Promise<boolean> {
  return false;
}

/** 有人申请进群。关了自动回复也会调用；有自己搭的审批流程时不会 */
export async function handleJoinRequest(_ctx: GroupContext<RequestEvent>): Promise<boolean> {
  return false;
}

/** 私聊里的话，可能是申请进群的人在回答问题。不是时返回 false，照常回答 */
export async function hearAnswer(_bot: Bot, _event: MessageEvent): Promise<boolean> {
  return false;
}
