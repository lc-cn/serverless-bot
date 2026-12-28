import { db } from '@/lib/data-layer';
import { openString, sealString } from '@/lib/crypto/secret-box';
import { storage } from '@/lib/persistence';
import { generateId } from '@/lib/shared/utils';
import { SYSTEM_ROLES, type User } from '@/types/auth';
import { getAuthSettings, profilehubReady } from './auth-settings';

/**
 * 谁是平台管理员：由 ProfileHub 里的角色决定，其余人都是普通用户。
 * 本站只留安装时创建的、用密码登录的应急管理员，ProfileHub 出问题时还能进后台。
 * 还没填「管理员角色」时沿用本站原来的超级管理员。
 */

/** ProfileHub 收回角色后，最多这么久失效 */
const RECHECK_MS = 60_000;
/** 连不上 ProfileHub 时，已确认过的管理员最多还能用这么久 */
const TRUSTED_MS = 60 * 60_000;
/** 查询占用的时间，失败后也等这么久再试 */
const BUSY_MS = 15_000;
const READ_TIMEOUT_MS = 3000;
/** 刷新令牌只能用一次，没收到回复也可能已经用掉，多等一会儿 */
const RENEW_TIMEOUT_MS = 6000;

type Tokens = { access: string; refresh?: string; expiresAt: number };
/** 存在 oauth_accounts.metadata.admin 里，只有管理员才有 */
type AdminGrant = { role: string; checkedAt: number; busyUntil: number; claim: string; tokens: string };
type Metadata = { admin?: AdminGrant } & Record<string, unknown>;

const sealFor = (accountId: string) => `oauth_accounts:${accountId}`;

async function readMetadata(accountId: string): Promise<{ raw: string | null; metadata: Metadata } | null> {
  const row = await db.queryOne<{ metadata: string | null }>('SELECT metadata FROM oauth_accounts WHERE id = ?', [accountId]);
  if (!row) return null;
  return { raw: row.metadata, metadata: row.metadata ? (JSON.parse(row.metadata) as Metadata) : {} };
}

/** 读出来到写回去之间可能收到停用通知，内容变过就重来，不能盖掉停用时间。change 返回 null 表示不改 */
async function updateGrant(accountId: string, change: (grant: AdminGrant | undefined) => AdminGrant | undefined | null): Promise<boolean> {
  for (let i = 0; i < 5; i++) {
    const current = await readMetadata(accountId);
    if (!current) return false;
    const { admin, ...rest } = current.metadata;
    const next = change(admin);
    if (next === null) return false;
    const json = JSON.stringify(next ? { ...rest, admin: next } : rest);
    if (json === current.raw) return true;
    const { changes } =
      current.raw === null
        ? await db.execute('UPDATE oauth_accounts SET metadata = ? WHERE id = ? AND metadata IS NULL', [json, accountId])
        : await db.execute('UPDATE oauth_accounts SET metadata = ? WHERE id = ? AND metadata = ?', [json, accountId, current.raw]);
    if (changes > 0) return true;
  }
  return false;
}

/** 角色编码；令牌已经不能用时返回 null，连不上时抛错 */
async function readRoleCodes(baseUrl: string, access: string, sub: string): Promise<string[] | null> {
  const res = await fetch(`${baseUrl}/oauth/userinfo`, {
    headers: { authorization: `Bearer ${access}` },
    redirect: 'manual',
    signal: AbortSignal.timeout(READ_TIMEOUT_MS),
  });
  if (res.status >= 400 && res.status < 500 && ![408, 429].includes(res.status)) return null;
  if (!res.ok) throw new Error(`UserInfo 返回 ${res.status}`);
  const claims = (await res.json()) as { sub?: unknown; role_codes?: unknown };
  if (claims.sub !== sub) return null;
  return Array.isArray(claims.role_codes) ? claims.role_codes.map(String) : [];
}

async function renewTokens(baseUrl: string, clientId: string, clientSecret: string, refresh: string): Promise<Tokens | null> {
  const res = await fetch(`${baseUrl}/oauth/token`, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh, client_id: clientId, client_secret: clientSecret }),
    redirect: 'manual',
    signal: AbortSignal.timeout(RENEW_TIMEOUT_MS),
  });
  const body = (await res.json().catch(() => null)) as { error?: string; access_token?: string; refresh_token?: string; expires_in?: number } | null;
  if (res.status === 400 && ['invalid_grant', 'invalid_scope'].includes(body?.error ?? '')) return null;
  if (!res.ok || !body?.access_token) throw new Error(`刷新令牌返回 ${res.status}`);
  return { access: body.access_token, refresh: body.refresh_token ?? refresh, expiresAt: Date.now() + (body.expires_in ?? 300) * 1000 };
}

/** 登录后记下令牌并马上问一次。连不上时不影响登录，之后会再问 */
export async function rememberAdminTokens(
  accountId: string,
  tokens: { access_token?: string; refresh_token?: string; expires_at?: number },
): Promise<void> {
  const { providers } = await getAuthSettings();
  if (!providers.profilehub.adminRole || !tokens.access_token) return;
  const sealed = sealString(
    JSON.stringify({
      access: tokens.access_token,
      refresh: tokens.refresh_token,
      expiresAt: tokens.expires_at ? tokens.expires_at * 1000 : Date.now() + 300_000,
    } satisfies Tokens),
    sealFor(accountId),
  );
  await updateGrant(accountId, () => ({ role: providers.profilehub.adminRole!, checkedAt: 0, busyUntil: 0, claim: '', tokens: sealed }));
  await isProfilehubAdmin(accountId);
}

/** 这个 ProfileHub 账号现在是不是管理员，上次的结果太旧时重新问 */
async function isProfilehubAdmin(accountId: string): Promise<boolean> {
  const ph = (await getAuthSettings()).providers.profilehub;
  const role = ph.adminRole;
  if (!role || !profilehubReady(ph)) return false;
  const stored = (await readMetadata(accountId))?.metadata.admin;
  if (!stored) return false;
  // 设置里换了角色编码后，之前的结果不算数
  const checkedWithin = (grant: AdminGrant, ms: number) => grant.role === role && Date.now() - grant.checkedAt < ms;
  const trusted = (grant: AdminGrant) => checkedWithin(grant, TRUSTED_MS);
  if (checkedWithin(stored, RECHECK_MS)) return true;

  // 同时只让一个请求去问：刷新令牌用两次会让它们全部作废
  const claim = generateId();
  let grant = stored;
  const claimed = await updateGrant(accountId, (current) => {
    if (!current) return null;
    grant = current;
    return current.busyUntil > Date.now() ? null : { ...current, busyUntil: Date.now() + BUSY_MS, claim };
  });
  if (!claimed) return trusted(grant);
  /** 期间又登录过一次时，以新登录的为准 */
  const save = (next: (current: AdminGrant) => AdminGrant | undefined) =>
    updateGrant(accountId, (current) => (current?.claim === claim ? next(current) : null));

  let renewed: Tokens | null = null;
  try {
    const sub = (await db.queryOne<{ v: string }>('SELECT provider_account_id AS v FROM oauth_accounts WHERE id = ?', [accountId]))?.v ?? '';
    const tokens = JSON.parse(openString(grant.tokens, sealFor(accountId))) as Tokens;
    let codes = tokens.expiresAt > Date.now() + 10_000 ? await readRoleCodes(ph.baseUrl, tokens.access, sub) : null;
    if (!codes && tokens.refresh) {
      renewed = await renewTokens(ph.baseUrl, ph.clientId, ph.clientSecret, tokens.refresh);
      if (renewed) {
        const sealed = sealString(JSON.stringify(renewed), sealFor(accountId));
        await save((current) => ({ ...current, tokens: sealed }));
        codes = await readRoleCodes(ph.baseUrl, renewed.access, sub);
      }
    }
    const admin = Boolean(codes?.includes(role));
    await save((current) => (admin ? { ...current, role, checkedAt: Date.now(), busyUntil: 0 } : undefined));
    return admin;
  } catch (e) {
    // 不是对方给出的结论，先按上次的算
    console.error('[profilehub] 读取管理员角色失败', e instanceof Error ? e.message : e);
    return trusted(grant);
  }
}

/** 用密码登录的本站管理员 */
export async function isEmergencyAdmin(userId: string): Promise<boolean> {
  const user = await storage.getUser(userId);
  return Boolean(user?.isActive && user.roleIds.includes('super_admin') && (await storage.getPasswordHash(userId)));
}

export async function isAdmin(userId: string): Promise<boolean> {
  // 先看应急管理员：认证设置读不出来时，也要能进来修
  if (await isEmergencyAdmin(userId)) return true;
  let adminRole: string | undefined;
  try {
    ({ adminRole } = (await getAuthSettings()).providers.profilehub);
  } catch (e) {
    console.error('[auth] 读取认证设置失败，只认应急管理员', e instanceof Error ? e.message : e);
    return false;
  }
  if (!adminRole) return Boolean((await storage.getUser(userId))?.roleIds.includes('super_admin'));
  const linked = (await storage.listOAuthAccountsForUser(userId)).filter((a) => a.provider === 'profilehub');
  for (const { id } of linked) if (await isProfilehubAdmin(id)) return true;
  return false;
}

/** 用户当前的权限：管理员有全部，其他人只管自己的机器人 */
export async function getUserPermissions(userId: string): Promise<string[]> {
  if (!(await storage.getUser(userId))) return [];
  return [...((await isAdmin(userId)) ? SYSTEM_ROLES.SUPER_ADMIN : SYSTEM_ROLES.MEMBER).permissions];
}

/** 用户列表里显示的身份：按最近一次的结果，不去问 ProfileHub */
export async function shownIdentity(user: User, metadata: (Metadata | undefined)[]): Promise<'emergency' | 'admin' | null> {
  if (await isEmergencyAdmin(user.id)) return 'emergency';
  const { adminRole } = (await getAuthSettings()).providers.profilehub;
  const admin = adminRole ? metadata.some((m) => m?.admin?.role === adminRole && m.admin.checkedAt) : user.roleIds.includes('super_admin');
  return admin ? 'admin' : null;
}
