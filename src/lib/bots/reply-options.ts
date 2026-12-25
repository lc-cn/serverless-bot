import { hasPermission, storage } from '@/lib/persistence';
import { canStoreImages } from './reply-images';
import { listManagedModels } from '@/lib/billing/managed-chat';
import { LLM_VENDOR_OPTIONS } from '@/llm/vendor-catalog';

/** 自动回复可以用的模型：平台内置的排在前面，后面是自己添加的 */
export async function listReplyModels(userId: string): Promise<{ id: string; name: string }[]> {
  const [managed, own] = await Promise.all([
    listManagedModels(userId),
    storage.getLlmVendorModelsByOwner(userId),
  ]);
  return [
    ...managed
      .filter((m) => m.accessible)
      .sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
      .map(({ ref, displayName }) => ({ id: ref, name: displayName })),
    ...own.map(({ id, modelId, displayName }) => ({ id, name: displayName || modelId })),
  ];
}

/** 常用的厂商排在前面，其余按清单里的顺序 */
const POPULAR = ['deepseek', 'dashscope', 'zhipu', 'moonshot', 'siliconflow', 'openai', 'anthropic', 'google_gemini'];
const rank = (id: string) => (POPULAR.includes(id) ? POPULAR.indexOf(id) : POPULAR.length);

/** 添加自动回复的表单里可选的模型和厂商 */
export async function getReplyOptions(user: { id: string; permissions?: string[] }) {
  const canUseAi = hasPermission(user.permissions || [], ['agents:manage']);
  return {
    canUseAi,
    canUseImages: await canStoreImages(),
    models: canUseAi ? await listReplyModels(user.id) : [],
    vendors: [...LLM_VENDOR_OPTIONS].sort((a, b) => rank(a.id) - rank(b.id)).map(({ id, label, hint, keyUrl }) => ({
      id,
      label,
      keyUrl,
      // 有固定地址的厂商直接填好
      baseUrl: hint && /^https:\/\/[\x21-\x7e]+$/.test(hint) ? hint : '',
    })),
  };
}
