import { decryptBytes, encryptBytes } from './secret-box';

const PREFIX = 'agk1:';
/** 旧版本在没有密钥的开发环境写入的明文 */
const LEGACY_PLAIN = 'plain1:';

export function encryptAgentApiKey(plain: string): string {
  return PREFIX + encryptBytes(plain, '');
}

export function decryptAgentApiKey(stored: string): string {
  if (stored.startsWith(LEGACY_PLAIN)) {
    return Buffer.from(stored.slice(LEGACY_PLAIN.length), 'base64url').toString('utf8');
  }
  if (!stored.startsWith(PREFIX)) {
    throw new Error('Unrecognized agent key format');
  }
  return decryptBytes(stored.slice(PREFIX.length), '');
}
