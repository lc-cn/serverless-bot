import { z } from 'zod';
import { db } from '@/lib/data-layer';
import { openString, sealString } from '@/lib/crypto/secret-box';
import { getSqlDialect } from '@/lib/database/sql-dialect';

const providerProfilehubSchema = z.object({
  enabled: z.boolean(),
  clientId: z.string().optional(),
  clientSecret: z.string().optional(),
  /** ProfileHub 的根地址，须与它的 issuer 完全一致（勿尾斜杠） */
  baseUrl: z.string().optional(),
  /** OneID 用户事件通知的签名密钥，与它那边填的 Webhook Secret 相同 */
  webhookSecret: z.string().optional(),
  /** ProfileHub 里哪个角色编码是平台管理员；没填时由本站原来的超级管理员管理 */
  adminRole: z.string().optional(),
});

/** 邮件模板：占位符如 {{code}}、{{link}}、{{name}} 可在业务发送时替换 */
const emailTemplateSchema = z.object({
  subject: z.string(),
  html: z.string(),
  text: z.string(),
});

const emailSmtpSchema = z.object({
  host: z.string(),
  port: z.number().int().min(1).max(65535),
  secure: z.boolean(),
  user: z.string(),
  password: z.string().optional(),
  fromEmail: z.string(),
  fromName: z.string(),
});

const emailSettingsSchema = z.object({
  enabled: z.boolean(),
  smtp: emailSmtpSchema,
  templates: z.object({
    generic: emailTemplateSchema,
  }),
});

export const authSettingsSchema = z.object({
  version: z.number(),
  registrationEnabled: z.boolean(),
  providers: z.object({
    profilehub: providerProfilehubSchema,
  }),
  email: emailSettingsSchema,
});

export type AuthSettings = z.infer<typeof authSettingsSchema>;

type ProfilehubSettings = AuthSettings['providers']['profilehub'];

/** 已启用并填好，可以用来登录 */
export function profilehubReady(
  ph: ProfilehubSettings,
): ph is ProfilehubSettings & { clientId: string; clientSecret: string; baseUrl: string } {
  return ph.enabled && Boolean(ph.clientId?.trim() && ph.clientSecret?.trim() && ph.baseUrl?.trim());
}

const emptyTemplate = (): z.infer<typeof emailTemplateSchema> => ({
  subject: '',
  html: '',
  text: '',
});

export const DEFAULT_AUTH_SETTINGS: AuthSettings = {
  version: 2,
  registrationEnabled: false,
  providers: {
    profilehub: {
      enabled: false,
    },
  },
  email: {
    enabled: false,
    smtp: {
      host: '',
      port: 587,
      secure: false,
      user: '',
      fromEmail: '',
      fromName: '',
    },
    templates: {
      generic: emptyTemplate(),
    },
  },
};

/** 旧数据里的 null 表示没填 */
function dropNulls(value: unknown): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value ?? {};
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== null)
      .map(([k, v]) => [k, dropNulls(v)]),
  );
}

function deepMerge<T extends Record<string, unknown>>(base: T, patch: Partial<T>): T {
  const out = { ...base } as Record<string, unknown>;
  for (const k of Object.keys(patch)) {
    const pv = patch[k as keyof T];
    if (pv === undefined) continue;
    const bv = base[k as keyof T];
    if (
      pv &&
      typeof pv === 'object' &&
      !Array.isArray(pv) &&
      bv &&
      typeof bv === 'object' &&
      !Array.isArray(bv)
    ) {
      out[k] = deepMerge(bv as Record<string, unknown>, pv as Record<string, unknown>);
    } else {
      out[k] = pv as unknown;
    }
  }
  return out as T;
}

/** 补上缺少的字段并校验；不合格时抛错 */
export function parseAuthSettings(raw: unknown): AuthSettings {
  const merged = deepMerge(
    DEFAULT_AUTH_SETTINGS as unknown as Record<string, unknown>,
    dropNulls(raw) as Record<string, unknown>,
  );
  return authSettingsSchema.parse(merged);
}

export async function getAuthSettingsRow(): Promise<{ settingsJson: string; updatedAt: string } | null> {
  const row = await db.queryOne<{ settings_json: string; updated_at: string }>(
    'SELECT settings_json, updated_at FROM auth_settings WHERE id = ?',
    ['default'],
  );
  if (!row) return null;
  return { settingsJson: row.settings_json, updatedAt: row.updated_at };
}

/**
 * 读出已保存的设置。内容不合格或解不开时抛错，不能退回默认值：
 * 否则下一次保存或加密会用默认值覆盖掉原来的配置。
 */
export async function getAuthSettings(): Promise<AuthSettings> {
  const row = await getAuthSettingsRow();
  if (!row) return DEFAULT_AUTH_SETTINGS;
  const stored = JSON.parse(row.settingsJson) as Record<string, unknown>;
  // 只有建表时写入的初始行带这个字段，说明管理员还没保存过设置，按当前默认值处理（注册关闭）
  if ('loginTokenEnabled' in stored) return DEFAULT_AUTH_SETTINGS;
  const settings = mapSecrets(parseAuthSettings(stored), openString);
  // 旧版另有「允许 ProfileHub 自助注册」开关，关着的升级后不能变成打开；重新保存后就没有这个字段了
  const { profilehub } = (stored.providers ?? {}) as { profilehub?: { allowSignup?: boolean } };
  return profilehub?.allowSignup === false ? { ...settings, registrationEnabled: false } : settings;
}

/** 只加密密钥字段，其余配置保持可读 */
export function mapSecrets(
  settings: AuthSettings,
  fn: (value: string, context: string) => string,
): AuthSettings {
  const out = structuredClone(settings);
  const ph = out.providers.profilehub;
  if (ph.clientSecret) ph.clientSecret = fn(ph.clientSecret, 'auth_settings:profilehub');
  if (ph.webhookSecret) ph.webhookSecret = fn(ph.webhookSecret, 'auth_settings:profilehub_webhook');
  if (out.email.smtp.password) {
    out.email.smtp.password = fn(out.email.smtp.password, 'auth_settings:smtp');
  }
  return out;
}

export async function saveAuthSettings(settings: AuthSettings): Promise<void> {
  const now = new Date().toISOString();
  const json = JSON.stringify(mapSecrets(settings, sealString));
  if (getSqlDialect() === 'mysql') {
    await db.execute(
      `INSERT INTO auth_settings (id, settings_json, updated_at) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE settings_json = VALUES(settings_json), updated_at = VALUES(updated_at)`,
      ['default', json, now],
    );
    return;
  }
  await db.execute(
    `INSERT INTO auth_settings (id, settings_json, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = excluded.updated_at`,
    ['default', json, now],
  );
}
