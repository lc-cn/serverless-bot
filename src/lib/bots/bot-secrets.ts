import { adapterRegistry } from '@/core';
import type { BotConfig } from '@/types';
import '@/adapters';

export type PublicBot = BotConfig & {
  /** 已保存的凭据字段名；内容不返回给浏览器 */
  configuredSecrets: string[];
  /** Discord 打开了长连接，收得到频道里的普通消息 */
  live?: boolean;
  /** 由我们去连，不用把地址填到平台 */
  noAddress?: boolean;
};

function configFields(platform: string) {
  return adapterRegistry.get(platform)?.getBotConfigUISchema().fields ?? [];
}

/** 返回给浏览器的机器人：只含表单里的非凭据字段 */
export function toPublicBot(bot: BotConfig): PublicBot {
  const config: Record<string, unknown> = {};
  const configuredSecrets: string[] = [];
  for (const { name, type } of configFields(bot.platform)) {
    const value = bot.config[name];
    if (type !== 'password') {
      if (value !== undefined) config[name] = value;
    } else if (value) {
      configuredSecrets.push(name);
    }
  }
  return { ...bot, config, configuredSecrets, ...((bot.platform === 'qq' && bot.config.receive === 'socket') || bot.platform === 'wechat_claw' ? { noAddress: true } : {}), ...(bot.platform === 'discord' ? { live: bot.config.receive === 'socket' } : {}) };
}

/** 合并表单提交的配置：凭据留空表示不修改，传 null 表示清除 */
export function mergeBotConfig(
  platform: string,
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  // 都是扫码得来的，不能改
  if (platform === 'wechat_claw') return { ...existing };
  const secrets = new Set(
    configFields(platform).filter((f) => f.type === 'password').map((f) => f.name),
  );
  const out = { ...existing };
  for (const [key, value] of Object.entries(incoming)) {
    // 怎么接收由我们决定，不从表单里改
    if (key === 'receive') continue;
    if (value === null) delete out[key];
    else if (value === undefined || (secrets.has(key) && value === '')) continue;
    else out[key] = value;
  }
  return out;
}

/** 还没填的必填项，返回表单里的名称 */
export function missingBotFields(bot: BotConfig): string[] {
  return configFields(bot.platform)
    .filter((f) => f.required && !String(bot.config[f.name] ?? '').trim())
    .map((f) => f.label);
}
