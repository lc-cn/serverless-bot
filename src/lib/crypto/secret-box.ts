import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';

/**
 * 入库凭据的加密（AES-256-GCM）。
 *
 * 加密用第一把可用的密钥，解密依次尝试所有密钥，所以增加或更换密钥后旧数据仍能读出：
 * 1. CREDENTIALS_ENCRYPTION_KEY（推荐，32 字节的 hex 或 base64）
 * 2. CREDENTIALS_ENCRYPTION_KEY_PREVIOUS（更换密钥期间保留旧值）
 * 3. AGENTS_ENCRYPTION_KEY、NEXTAUTH_SECRET 派生的密钥（此前 LLM API Key 使用的方式）
 * 4. NEXTAUTH_SECRET_PREVIOUS（更换 NEXTAUTH_SECRET 时保留旧值，只用来读旧数据）
 */

const PREFIX = 'sb1:';

function parseRawKey(raw: string): Buffer | null {
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, 'hex');
  const decoded = Buffer.from(raw, 'base64');
  return decoded.length === 32 ? decoded : null;
}

/** scrypt 很慢，同一口令只派生一次 */
const derived = new Map<string, Buffer>();
function deriveKey(passphrase: string, salt: string): Buffer {
  const id = `${salt}\0${passphrase}`;
  let key = derived.get(id);
  if (!key) {
    key = scryptSync(passphrase, salt, 32);
    derived.set(id, key);
  }
  return key;
}

const KEY_SOURCES: [env: string, salt: string, allowRaw: boolean][] = [
  ['CREDENTIALS_ENCRYPTION_KEY', 'credentials-salt', true],
  ['CREDENTIALS_ENCRYPTION_KEY_PREVIOUS', 'credentials-salt', true],
  ['AGENTS_ENCRYPTION_KEY', 'llm-agents-salt', true],
  ['NEXTAUTH_SECRET', 'llm-agents-fallback', false],
  ['NEXTAUTH_SECRET_PREVIOUS', 'llm-agents-fallback', false],
];

/** 逐个产出，避免用不到的密钥也去跑 scrypt */
function* candidateKeys(): Generator<Buffer> {
  for (const [env, salt, allowRaw] of KEY_SOURCES) {
    const raw = process.env[env]?.trim();
    if (raw) yield (allowRaw && parseRawKey(raw)) || deriveKey(raw, salt);
  }
}

export function encryptBytes(plain: string, context: string): string {
  const key = candidateKeys().next().value;
  if (!key) {
    throw new Error('缺少加密密钥：请设置 CREDENTIALS_ENCRYPTION_KEY 或 NEXTAUTH_SECRET 后再保存凭据');
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  if (context) cipher.setAAD(Buffer.from(context, 'utf8'));
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url');
}

export function decryptBytes(payload: string, context: string): string {
  const raw = Buffer.from(payload, 'base64url');
  for (const key of candidateKeys()) {
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12), { authTagLength: 16 });
      if (context) decipher.setAAD(Buffer.from(context, 'utf8'));
      decipher.setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
    } catch {
      // 不是这把密钥，试下一把
    }
  }
  throw new Error('凭据解密失败：当前环境的加密密钥与保存时不同');
}

/** @param context 绑定到所在位置（如 `bots:<id>`），密文被挪到别处时无法解密 */
export function sealString(plain: string, context: string): string {
  return PREFIX + encryptBytes(plain, context);
}

export function isSealedString(value: string): boolean {
  return value.startsWith(PREFIX);
}

/** 没有加密前缀的是旧数据，原样返回 */
export function openString(stored: string, context: string): string {
  return isSealedString(stored) ? decryptBytes(stored.slice(PREFIX.length), context) : stored;
}

/** 配置对象 → 数据库里的 JSON 列。外层仍是合法 JSON */
export function sealJson(value: unknown, context: string): string {
  return JSON.stringify({ $sealed: sealString(JSON.stringify(value ?? {}), context) });
}

export function openJson(stored: string | null | undefined, context: string): Record<string, unknown> {
  const parsed = JSON.parse(stored || '{}') as Record<string, unknown>;
  return typeof parsed.$sealed === 'string'
    ? (JSON.parse(openString(parsed.$sealed, context)) as Record<string, unknown>)
    : parsed;
}
