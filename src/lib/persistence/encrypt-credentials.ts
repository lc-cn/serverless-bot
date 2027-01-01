import { db } from '@/lib/data-layer';
import { mapSecrets, parseAuthSettings } from '@/lib/auth/auth-settings';
import { BILLING_SETTINGS_ID, billingSettingsSchema, mapBillingSecrets } from '@/lib/billing/billing-settings';
import {
  MANAGED_LLM_SETTINGS_ID,
  managedLlmSettingsSchema,
  mapManagedLlmSecrets,
} from '@/lib/billing/managed-llm-settings';
import { TELEGRAM_MANAGER_ID, mapManagerSecrets, telegramManagerSchema } from '@/lib/bots/telegram-manager';
import { decryptAgentApiKey, encryptAgentApiKey } from '@/lib/crypto/agent-key-crypto';
import { openJson, openString, sealJson, sealString } from '@/lib/crypto/secret-box';

interface Column {
  table: string;
  key: string;
  column: string;
  reseal: (stored: string, id: string) => string;
}

const json = (prefix: string) => (stored: string, id: string) =>
  sealJson(openJson(stored, `${prefix}:${id}`), `${prefix}:${id}`);
const apiKey = (stored: string) => encryptAgentApiKey(decryptAgentApiKey(stored));

const COLUMNS: Column[] = [
  { table: 'bots', key: 'id', column: 'config', reseal: json('bots') },
  { table: 'adapters', key: 'platform', column: 'config', reseal: json('adapters') },
  {
    table: 'llm_mcp_servers',
    key: 'id',
    column: 'headers_json',
    reseal: (stored, id) =>
      sealString(openString(stored, `llm_mcp_servers:${id}`), `llm_mcp_servers:${id}`),
  },
  { table: 'llm_vendor_profiles', key: 'id', column: 'api_key_encrypted', reseal: apiKey },
  { table: 'llm_agents', key: 'id', column: 'api_key_encrypted', reseal: apiKey },
  {
    table: 'auth_settings',
    key: 'id',
    column: 'settings_json',
    reseal: (stored) => {
      const settings = JSON.parse(stored) as Record<string, unknown>;
      // 初始行没有密钥，保持原样（见 getAuthSettings）
      if ('loginTokenEnabled' in settings) return stored;
      return JSON.stringify(mapSecrets(mapSecrets(parseAuthSettings(settings), openString), sealString));
    },
  },
  {
    table: 'platform_settings',
    key: 'id',
    column: 'settings_json',
    reseal: (stored, id) => {
      if (id === BILLING_SETTINGS_ID) {
        const settings = billingSettingsSchema.parse(JSON.parse(stored));
        return JSON.stringify(mapBillingSecrets(mapBillingSecrets(settings, openString), sealString));
      }
      if (id === TELEGRAM_MANAGER_ID) {
        const manager = telegramManagerSchema.parse(JSON.parse(stored));
        return JSON.stringify(mapManagerSecrets(mapManagerSecrets(manager, openString), sealString));
      }
      if (id !== MANAGED_LLM_SETTINGS_ID) return stored;
      const settings = managedLlmSettingsSchema.parse(JSON.parse(stored));
      return JSON.stringify(mapManagedLlmSecrets(mapManagedLlmSecrets(settings, openString), sealString));
    },
  },
];

export interface EncryptReport {
  updated: Record<string, number>;
  /** 处理期间被别人修改而跳过的行，再执行一次即可 */
  skipped: number;
  /** 解不开的行原样保留，只报告位置 */
  failed: string[];
}

/**
 * 用当前密钥重新加密所有已保存的凭据：旧的明文会变成密文，更换密钥后旧密文会换成新密钥。
 * 可以重复执行。只在读到的内容没被改动时才写回。
 */
export async function encryptStoredCredentials(): Promise<EncryptReport> {
  const report: EncryptReport = { updated: {}, skipped: 0, failed: [] };
  for (const { table, key, column, reseal } of COLUMNS) {
    report.updated[table] = 0;
    const rows = await db.query<{ k: string; v: string | null }>(
      `SELECT ${key} AS k, ${column} AS v FROM ${table}`,
    );
    for (const { k, v } of rows) {
      if (!v) continue;
      let next: string;
      try {
        next = reseal(v, k);
      } catch {
        report.failed.push(`${table}/${k}`);
        continue;
      }
      const r = await db.execute(
        `UPDATE ${table} SET ${column} = ? WHERE ${key} = ? AND ${column} = ?`,
        [next, k, v],
      );
      if (r.changes > 0) report.updated[table] += 1;
      else report.skipped += 1;
    }
  }
  return report;
}
