import { adapterRegistry } from '@/core';
import '@/adapters';

/** 在机器人页面自动生成、接入时不必填写的字段 */
const GENERATED: Record<string, string[]> = { wechat_mp: ['token'] };
/** 常用的排在前面，其余按注册顺序 */
const ORDER = ['telegram', 'wechat_mp', 'qq', 'discord'];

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
        fields: adapter
          .getBotConfigUISchema()
          .fields.map((f) => (GENERATED[platform]?.includes(f.name) ? { ...f, required: false } : f)),
        guide: adapter.getSetupGuide(),
      };
    })
    .sort((a, b) => rank(a.platform) - rank(b.platform));
}
