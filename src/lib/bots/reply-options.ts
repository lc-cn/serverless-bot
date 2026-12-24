import { hasPermission, storage } from '@/lib/persistence';
import { LLM_VENDOR_OPTIONS } from '@/llm/vendor-catalog';

/** 添加自动回复的表单里可选的模型和厂商 */
export async function getReplyOptions(user: { id: string; permissions?: string[] }) {
  const canUseAi = hasPermission(user.permissions || [], ['agents:manage']);
  const models = canUseAi ? await storage.getLlmVendorModelsByOwner(user.id) : [];
  return {
    canUseAi,
    models: models.map(({ id, modelId, displayName }) => ({ id, name: displayName || modelId })),
    vendors: LLM_VENDOR_OPTIONS.map(({ id, label, hint }) => ({
      id,
      label,
      // 有固定地址的厂商直接填好
      baseUrl: hint && /^https:\/\/[\x21-\x7e]+$/.test(hint) ? hint : '',
    })),
  };
}
