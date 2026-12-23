import { decryptAgentApiKey, encryptAgentApiKey, isEncryptedValue } from './agent-key-crypto';

/** 加密后存库；与模型 Key 使用同一把密钥 */
export function sealSecret(plain: string): string {
  return encryptAgentApiKey(plain);
}

/** 读取存库内容；加密功能上线前写入的明文原样返回，下次保存时加密 */
export function openSecret(stored: string): string {
  return isEncryptedValue(stored) ? decryptAgentApiKey(stored) : stored;
}
