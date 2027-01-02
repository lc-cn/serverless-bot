import { adapterRegistry } from '@/core';
import { TelegramAdapter } from './telegram';
import { DiscordAdapter } from './discord';
import { QQAdapter } from './qq';
import { OneBot11Adapter } from './onebot11';
import { SatoriAdapter } from './satori';
import { MilkyAdapter } from './milky';
import { WechatMpAdapter } from './wechat-mp';
import { LineAdapter } from './line';
import { WebAdapter } from './web';
import { WechatClawAdapter } from './wechat-claw';

/**
 * 默认只注册走平台官方接口的适配器。
 * 桥接协议（OneBot 11、Satori、Milky）需要自行部署时设置 ENABLE_BRIDGE_ADAPTERS=true。
 */
export function registerAdapters(): void {
  adapterRegistry.register(new TelegramAdapter());
  adapterRegistry.register(new DiscordAdapter());
  adapterRegistry.register(new QQAdapter());
  adapterRegistry.register(new WechatMpAdapter());
  adapterRegistry.register(new LineAdapter());
  adapterRegistry.register(new WebAdapter());
  // 只有管理员能添加，见 create-bot.ts
  adapterRegistry.register(new WechatClawAdapter());

  if (process.env.ENABLE_BRIDGE_ADAPTERS === 'true') {
    adapterRegistry.register(new OneBot11Adapter());
    adapterRegistry.register(new SatoriAdapter());
    adapterRegistry.register(new MilkyAdapter());
  }
}

// 自动注册
registerAdapters();

// 导出适配器
export { TelegramAdapter } from './telegram';
export { DiscordAdapter } from './discord';
export { QQAdapter } from './qq';
export { OneBot11Adapter } from './onebot11';
export { SatoriAdapter } from './satori';
export { MilkyAdapter } from './milky';
export { WechatMpAdapter } from './wechat-mp';
export { LineAdapter } from './line';
export { WebAdapter } from './web';
export { WechatClawAdapter } from './wechat-claw';
