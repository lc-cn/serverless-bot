import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { SYSTEM_ROLES } from '@/types/auth';

const h = vi.hoisted(() => ({ session: null as unknown }));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => h.session }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'en' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: vi.fn() }));

const dir = mkdtempSync(join(tmpdir(), 'sb-test-'));
process.env.DATABASE_ENGINE = 'nodejs-sqlite';
process.env.SQLITE_PATH = join(dir, 't.db');
process.env.KV_BACKEND = 'memory';
process.env.NEXTAUTH_SECRET = 'test-auth-secret';
process.env.INSTALL_SECRET = 'install-secret';

const { db } = await import('@/lib/data-layer');
const { storage } = await import('@/lib/persistence');
const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
const { encryptStoredCredentials } = await import('@/lib/persistence/encrypt-credentials');
const { getAuthSettings, saveAuthSettings } = await import('@/lib/auth/auth-settings');
const { signProfilehubLink, verifyProfilehubLink } = await import('@/lib/auth/oauth-link-cookie');
const { adapterRegistry } = await import('@/core');
await import('@/adapters');
const register = (await import('@/app/api/auth/register/route')).POST;
const botsPost = (await import('@/app/api/adapters/[platform]/bots/route')).POST;
const botRoute = await import('@/app/api/adapters/[platform]/bots/[bot_id]/route');
const adaptersRoute = await import('@/app/api/adapters/route');
const adapterRoute = await import('@/app/api/adapters/[platform]/route');
const userRoute = await import('@/app/api/users/[id]/route');
const flowsPost = (await import('@/app/api/flows/route')).POST;

const req = (body?: unknown, headers: Record<string, string> = {}) =>
  new NextRequest('http://x/api', {
    method: 'POST',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const as = (id: string, permissions: string[] = []) => {
  h.session = { user: { id, permissions, roleIds: [] } };
};
const account = (username: string) => ({ username, email: `${username}@example.com`, password: 'password123' });
const raw = async (sql: string) => (await db.queryOne<{ v: string }>(sql))!.v;
const botParams = (bot_id: string) => ({ params: Promise.resolve({ platform: 'telegram', bot_id }) });
const now = Date.now();
const bot = (id: string, ownerId?: string) => ({
  id, platform: 'telegram', name: id, enabled: true, config: { accessToken: 'TOKEN_VALUE' }, ownerId, createdAt: now, updatedAt: now,
});

beforeAll(async () => {
  vi.spyOn(console, 'info').mockImplementation(() => {});
  await runSqliteMigrations(db);
  await db.execute(
    "INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES ('mallory', 'm@example.com', 'm', 1, '', '')",
  );
});
beforeEach(() => as('nobody'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('注册', () => {
  it('第一个管理员需要安装密钥，之后默认关闭注册', async () => {
    expect((await register(req(account('first')))).status).toBe(403);
    expect((await register(req(account('first'), { 'x-install-secret': 'nope' }))).status).toBe(403);
    const ok = await register(req(account('first'), { 'x-install-secret': 'install-secret' }));
    expect((await ok.json()).user.roleIds).toEqual(['super_admin']);

    const second = await register(req(account('second'), { 'x-install-secret': 'install-secret' }));
    expect(second.status).toBe(403);
    expect(await second.json()).toEqual({ error: 'registration_disabled' });
  });

  it('只剩没有密码的管理员时，可以凭安装密钥再建一个', async () => {
    const boss = (await storage.getUsers()).find((u) => u.roleIds.includes('super_admin'))!;
    const hash = await storage.getPasswordHash(boss.id);
    await db.execute('UPDATE users SET password_hash = NULL WHERE id = ?', [boss.id]);
    expect((await register(req(account('rescue')))).status).toBe(403);
    expect((await register(req(account('rescue'), { 'x-install-secret': 'install-secret' }))).status).toBe(200);
    await storage.deleteUser((await storage.getUserByUsername('rescue'))!.id);
    await db.execute('UPDATE users SET password_hash = ? WHERE id = ?', [hash, boss.id]);
  });

  it('旧版关着 ProfileHub 自助注册的，升级后仍然关着，重新保存后以新开关为准', async () => {
    const before = await getAuthSettings();
    const open = { ...before, registrationEnabled: true };
    await db.execute("UPDATE auth_settings SET settings_json = ? WHERE id = 'default'", [
      JSON.stringify({ ...open, providers: { github: { enabled: true, allowSignup: true }, profilehub: { enabled: true, allowBind: true, allowSignup: false } } }),
    ]);
    expect((await getAuthSettings()).registrationEnabled).toBe(false);
    await saveAuthSettings({ ...(await getAuthSettings()), registrationEnabled: true });
    expect((await getAuthSettings()).registrationEnabled).toBe(true);
    await saveAuthSettings(before);
  });

  it('已有管理员后，打开注册也不能在本站注册', async () => {
    await saveAuthSettings({ ...(await getAuthSettings()), registrationEnabled: true });
    expect((await register(req(account('third'), { 'x-install-secret': 'install-secret' }))).status).toBe(403);
    expect(await storage.getUsers()).toHaveLength(2);
  });
});

describe('凭据入库', () => {
  it('机器人、适配器、MCP 请求头和认证设置都加密保存', async () => {
    const [{ id: uid }] = await storage.getUsers();
    await storage.saveBot(bot('enc', uid));
    await storage.saveAdapter({ platform: 'telegram', name: 't', enabled: true, config: { k: 'TOKEN_VALUE' }, createdAt: now, updatedAt: now });
    const mcp = await storage.saveLlmMcpServer(uid, { name: 'm', url: 'https://m.example', headersJson: '{"a":"TOKEN_VALUE"}' });
    // 只改名字时保留原请求头
    await storage.saveLlmMcpServer(uid, { id: mcp.id, name: 'm2', url: 'https://m.example' });
    const s = await getAuthSettings();
    s.providers.profilehub.clientSecret = 'TOKEN_VALUE';
    s.providers.profilehub.webhookSecret = 'TOKEN_VALUE';
    s.email.smtp.password = 'TOKEN_VALUE';
    await saveAuthSettings(s);

    for (const sql of [
      "SELECT config AS v FROM bots WHERE id = 'enc'",
      "SELECT config AS v FROM adapters WHERE platform = 'telegram'",
      'SELECT headers_json AS v FROM llm_mcp_servers',
      'SELECT settings_json AS v FROM auth_settings',
    ]) {
      expect(await raw(sql)).not.toContain('TOKEN_VALUE');
    }
    expect((await storage.getBot('enc'))?.config).toEqual({ accessToken: 'TOKEN_VALUE' });
    expect((await storage.getAdapter('telegram'))?.config).toEqual({ k: 'TOKEN_VALUE' });
    expect((await storage.getLlmMcpServerRuntimeForOwner(mcp.id, uid))?.headersJson).toBe('{"a":"TOKEN_VALUE"}');
    const back = await getAuthSettings();
    expect(back.providers.profilehub.clientSecret).toBe('TOKEN_VALUE');
    expect(back.providers.profilehub.webhookSecret).toBe('TOKEN_VALUE');
    expect(back.email.smtp.password).toBe('TOKEN_VALUE');
  });

  it('旧的明文可读，执行加密后仍可读，且可重复执行', async () => {
    await db.execute(
      "INSERT INTO bots (id, platform, name, enabled, config, created_at, updated_at) VALUES ('old','telegram','o',1,?,'','')",
      ['{"accessToken":"TOKEN_VALUE"}'],
    );
    expect((await storage.getBot('old'))?.config).toEqual({ accessToken: 'TOKEN_VALUE' });
    for (let i = 0; i < 2; i++) {
      const report = await encryptStoredCredentials();
      expect(report).toMatchObject({ skipped: 0, failed: [] });
      expect(report.updated.bots).toBe(2);
    }
    expect(await raw("SELECT config AS v FROM bots WHERE id = 'old'")).not.toContain('TOKEN_VALUE');
    expect((await storage.getBot('old'))?.config).toEqual({ accessToken: 'TOKEN_VALUE' });
    expect((await getAuthSettings()).providers.profilehub.clientSecret).toBe('TOKEN_VALUE');
  });

  it('密钥不对时报告位置，不改动数据', async () => {
    const before = await raw("SELECT config AS v FROM bots WHERE id = 'enc'");
    vi.stubEnv('NEXTAUTH_SECRET', 'another-secret');
    const report = await encryptStoredCredentials();
    await expect(getAuthSettings()).rejects.toThrow('解密失败');
    vi.unstubAllEnvs();
    expect(report.failed).toContain('bots/enc');
    expect(await raw("SELECT config AS v FROM bots WHERE id = 'enc'")).toBe(before);
  });
});

describe('归属与权限', () => {
  it('不能用已有的 ID 覆盖别人的机器人或流程', async () => {
    as('mallory', SYSTEM_ROLES.MEMBER.permissions);
    const r = await botsPost(req({ id: 'enc', name: 'x' }), { params: Promise.resolve({ platform: 'telegram' }) });
    expect((await r.json()).bot?.id).not.toBe('enc');
    expect((await storage.getBot('enc'))?.name).toBe('enc');
    const f = await flowsPost(req({ id: 'taken', name: 'f' }));
    expect((await f.json()).flow?.id).not.toBe('taken');
  });

  it('流程不能引用别人的触发器', async () => {
    const owner = (await storage.getUsers())[0].id;
    await db.execute(
      `INSERT INTO triggers (id, name, enabled, event_type, match_type, match_pattern, permission_allow_roles, permission_allow_environments, owner_id, created_at, updated_at)
       VALUES ('tr', 't', 1, 'message', 'always', '', '[]', '[]', ?, '', '')`,
      [owner],
    );
    as('mallory', ['flows:create']);
    expect((await flowsPost(req({ name: 'f', triggerIds: ['tr'] }))).status).toBe(400);
  });

  it('只读角色不能创建、修改或删除', async () => {
    as('mallory', SYSTEM_ROLES.VIEWER.permissions);
    expect((await flowsPost(req({ name: 'f' }))).status).toBe(403);
    expect((await botsPost(req({ name: 'b' }), botParams(''))).status).toBe(403);
    expect((await botRoute.PUT(req({ name: 'b' }), botParams('enc'))).status).toBe(403);
    expect((await botRoute.DELETE(req(), botParams('enc'))).status).toBe(403);
  });

  it('别人的机器人和无主的旧机器人都不能读', async () => {
    as('mallory');
    expect((await botRoute.GET(req(), botParams('enc'))).status).toBe(403);
    expect((await botRoute.GET(req(), botParams('old'))).status).toBe(403);
    as('admin', ['bots:manage']);
    expect((await botRoute.GET(req(), botParams('old'))).status).toBe(200);
  });

  it('普通用户不能改动或读取适配器配置', async () => {
    as('mallory', ['adapters:read']);
    expect((await adaptersRoute.POST(req({ platform: 'telegram' }))).status).toBe(403);
    const params = { params: Promise.resolve({ platform: 'telegram' }) };
    expect((await adapterRoute.DELETE(req(), params)).status).toBe(403);
    expect(await (await adaptersRoute.GET()).text()).not.toContain('TOKEN_VALUE');
    expect(await (await adapterRoute.GET(req(), params)).text()).not.toContain('TOKEN_VALUE');
  });
});

it('绑定 ProfileHub 的凭证不能伪造或过期使用', () => {
  const v = signProfilehubLink('u1', 1000);
  expect(verifyProfilehubLink(v, 1000)).toBe('u1');
  expect(verifyProfilehubLink(v.replace(/u1$/, 'u2'), 1000)).toBeNull();
  expect(verifyProfilehubLink(v, 1000 + 601_000)).toBeNull();
  expect(verifyProfilehubLink('u1')).toBeNull();
});

it('默认只有走官方接口的平台', () => {
  expect(adapterRegistry.getAll().map((a) => a.platform).sort()).toEqual(['discord', 'line', 'qq', 'telegram', 'web', 'wechat_claw', 'wechat_mp']);
});

it('定时任务同一次触发只能被占用一次', async () => {
  const [{ id: uid }] = await storage.getUsers();
  await db.execute("INSERT INTO jobs (id, name, enabled, created_at, updated_at) VALUES ('j','j',1,'','')");
  await storage.insertScheduledTask({
    id: 'task', name: 't', enabled: true, ownerId: uid, jobId: 'j', botId: 'enc',
    cronExpr: '* * * * *', timezone: 'UTC', lastRunAt: null, createdAt: now, updatedAt: now,
  });
  expect(await storage.claimScheduledTaskRun('task', null, 100)).toBe(true);
  expect(await storage.claimScheduledTaskRun('task', null, 101)).toBe(false);
  expect(await storage.claimScheduledTaskRun('task', 100, 200)).toBe(true);
});

it('保存过的认证设置不合格时报错并保留原样，不会被默认值覆盖', async () => {
  const read = () => raw("SELECT settings_json AS v FROM auth_settings WHERE id = 'default'");
  const good = await read();
  const bad = JSON.stringify({ ...JSON.parse(good), registrationEnabled: 'yes' });
  const write = (v: string) => db.execute("UPDATE auth_settings SET settings_json = ? WHERE id = 'default'", [v]);
  await write(bad);
  await expect(getAuthSettings()).rejects.toThrow();
  expect((await encryptStoredCredentials()).failed).toContain('auth_settings/default');
  expect(await read()).toBe(bad);
  // null 表示没填，照常读取
  await write(JSON.stringify({ providers: { profilehub: { clientId: null }, github: { enabled: true } } }));
  expect((await getAuthSettings()).registrationEnabled).toBe(false);
  await write(good);
});

describe('用户管理', () => {
  const params = (id: string) => ({ params: Promise.resolve({ id }) });
  const put = async (id: string, body: object) => (await userRoute.PUT(req(body), params(id))).status;
  let boss: string;
  let user: string;

  beforeAll(async () => {
    boss = (await storage.getUsers()).find((u) => u.roleIds.includes('super_admin'))!.id;
    user = (await storage.createUser({ name: 'u', roleIds: ['viewer'], isActive: true })).id;
  });

  it('升级时给旧的查看者补上普通用户角色，只补一次', async () => {
    const roles = async (id: string) => (await storage.getUser(id))!.roleIds.sort();
    await db.execute("DELETE FROM user_roles WHERE role_id = 'member'");
    await db.execute("DELETE FROM roles WHERE id = 'member'");
    await storage.initializeRBAC();
    expect(await roles(user)).toEqual(['member', 'viewer']);
    expect(await roles(boss)).toEqual(['super_admin']);
  });

  it('只能启用或停用，不能在本站改角色', async () => {
    as(boss, SYSTEM_ROLES.SUPER_ADMIN.permissions);
    expect(await put(user, { roleIds: ['super_admin'] })).toBe(400);
    expect(await put(user, { isActive: false, roleIds: ['super_admin'], email: 'x@example.com' })).toBe(200);
    expect(await storage.getUser(user)).toMatchObject({ isActive: false, email: undefined });
    expect((await storage.getUser(user))!.roleIds).not.toContain('super_admin');
    as('mallory', SYSTEM_ROLES.MEMBER.permissions);
    expect(await put(user, { isActive: true })).toBe(403);
  });

  it('不能停用或删除自己，也不能弄没最后一个应急管理员', async () => {
    as(boss, SYSTEM_ROLES.SUPER_ADMIN.permissions);
    expect(await put(boss, { isActive: false })).toBe(403);
    as('other', SYSTEM_ROLES.SUPER_ADMIN.permissions);
    expect(await put(boss, { isActive: false })).toBe(403);
    expect((await userRoute.DELETE(req(), params(boss))).status).toBe(403);
    await storage.createUser({ name: 'b2', roleIds: ['super_admin'], passwordHash: 'h', isActive: true });
    expect(await put(boss, { isActive: false })).toBe(200);
  });
});
