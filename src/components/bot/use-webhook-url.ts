'use client';

import { useSyncExternalStore } from 'react';

const subscribe = () => () => {};

/** 机器人的接收地址。服务端不知道浏览器用的域名，先只给路径，避免两边渲染结果不一致 */
export function useWebhookUrl(platform: string, botId: string): string {
  const origin = useSyncExternalStore(subscribe, () => window.location.origin, () => '');
  return `${origin}/api/webhook/${platform}/${botId}`;
}
