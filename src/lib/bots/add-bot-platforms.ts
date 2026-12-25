import { adapterRegistry } from '@/core';
import '@/adapters';

/** 系统会自动生成或查到的字段，接入时不问；以后可以在机器人的设置里改 */
const GENERATED: Record<string, string[]> = { telegram: ['secret'], wechat_mp: ['token'], discord: ['publicKey'] };
/** 常用的排在前面，其余按注册顺序 */
const ORDER = ['telegram', 'wechat_mp', 'web', 'qq', 'line', 'discord'];

/** 添加机器人页面上可选的平台和要填的内容 */
export function listAddBotPlatforms() {
  const rank = (platform: string) => (ORDER.includes(platform) ? ORDER.indexOf(platform) : ORDER.length);
  return adapterRegistry
    .getAll()
    .map((adapter) => {
      const { platform, name } = adapter.getInfo();
      return {
        platform,
        name,
        fields: adapter.getBotConfigUISchema().fields.filter((f) => !GENERATED[platform]?.includes(f.name)),
        guide: adapter.getSetupGuide(),
      };
    })
    .sort((a, b) => rank(a.platform) - rank(b.platform));
}
