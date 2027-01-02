import { adapterRegistry } from '@/core';
import '@/adapters';
import { canScanClaw } from './claw-scan';
import { canScanQQ } from './qq-scan';
import { getTelegramManager } from './telegram-manager';

/** 系统会自动生成或查到的字段，接入时不问；以后可以在机器人的设置里改 */
const GENERATED: Record<string, string[]> = { telegram: ['secret'], wechat_mp: ['token'], discord: ['publicKey'] };
/** 常用的排在前面，其余按注册顺序 */
const ORDER = ['telegram', 'wechat_mp', 'web', 'qq', 'line', 'discord', 'wechat_claw'];

/** 添加机器人页面上可选的平台和要填的内容 */
export async function listAddBotPlatforms(user: { permissions?: string[] }) {
  const canCreateTelegram = Boolean(await getTelegramManager());
  const rank = (platform: string) => (ORDER.includes(platform) ? ORDER.indexOf(platform) : ORDER.length);
  return adapterRegistry
    .getAll()
    .filter((x) => x.platform !== 'wechat_claw' || canScanClaw(user))
    .map((adapter) => {
      const { platform, name } = adapter.getInfo();
      const scan = platform === 'wechat_claw' || (platform === 'qq' && canScanQQ());
      return {
        platform,
        name,
        fields: adapter.getBotConfigUISchema().fields.filter((f) => !GENERATED[platform]?.includes(f.name)),
        scan,
        create: platform === 'telegram' && canCreateTelegram,
        // 能扫码的服务器会自己去连 QQ，步骤里填地址、勾事件那些都不用做
        guide: scan ? null : adapter.getSetupGuide(),
      };
    })
    .sort((a, b) => rank(a.platform) - rank(b.platform));
}
