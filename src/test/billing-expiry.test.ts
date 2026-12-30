import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'serverless-bot-expiry-'));
const state = vi.hoisted(() => ({ admin: false, told: [] as { bot: string; text: string }[], reachable: true }));
vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => ({ user: { id: 'alice', permissions: [] } }) }));
vi.mock('@/lib/i18n/server-locale', () => ({ getServerApiLocale: async () => 'zh-CN' }));
vi.mock('@/i18n/server-redirect', () => ({ localizedRedirect: async () => undefined }));
vi.mock('@/lib/auth/admin', async (load) => ({
  ...(await load<object>()),
  getUserPermissions: async () => (state.admin ? ['system:platform_settings'] : []),
}));
vi.mock('@/lib/bots/owner-notice', async (load) => ({
  ...(await load<object>()),
  tellOwner: async (bot: { id: string }, _: unknown, text: string) => (state.told.push({ bot: bot.id, text }), state.reachable),
}));

const DAY = 86_400_000;
let db: typeof import('@/lib/data-layer').db;
let plan: typeof import('@/lib/billing/plan');
let pauses: typeof import('@/lib/billing/bot-pauses');
let run: typeof import('@/lib/billing/run');
let grants: typeof import('@/lib/billing/orders/entitle');
let settings: typeof import('@/lib/billing/billing-settings');
let storage: typeof import('@/lib/persistence').storage;
let isBotOn: typeof import('@/lib/bots/is-bot-on').isBotOn;

beforeAll(async () => {
  vi.stubEnv('DATABASE_ENGINE', 'nodejs-sqlite');
  vi.stubEnv('SQLITE_PATH', join(dir, 'test.db'));
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret');
  vi.stubEnv('NEXTAUTH_URL', 'https://bot.test');
  vi.stubEnv('KV_BACKEND', 'memory');
  ({ db } = await import('@/lib/data-layer'));
  const { runSqliteMigrations } = await import('@/lib/database/sql-migrate');
  expect((await runSqliteMigrations(db)).errors).toEqual([]);
  plan = await import('@/lib/billing/plan');
  pauses = await import('@/lib/billing/bot-pauses');
  run = await import('@/lib/billing/run');
  grants = await import('@/lib/billing/orders/entitle');
  settings = await import('@/lib/billing/billing-settings');
  ({ storage } = await import('@/lib/persistence'));
  ({ isBotOn } = await import('@/lib/bots/is-bot-on'));
  const { linkOAuthAccount } = await import('@/lib/persistence/data');
  for (const id of ['alice', 'bob']) {
    await db.execute("INSERT INTO users (id, email, name, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, '', '')", [id, `${id}@test.local`, id]);
    await linkOAuthAccount({ userId: id, provider: 'profilehub', providerAccountId: `sub-${id}` });
  }
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const IDS = [1, 2, 3, 4, 5, 6, 7];
beforeEach(async () => {
  state.admin = false;
  state.told = [];
  state.reachable = true;
  for (const table of ['billing_orders', 'billing_events', 'accesshub_purchases', 'bots', 'bot_settings']) await db.execute(`DELETE FROM ${table}`);
  await settings.saveBillingSettings({ ...structuredClone(settings.DEFAULT_BILLING_SETTINGS), enabled: true });
  // 免费版最多 5 个
  for (const owner of ['alice', 'bob']) {
    for (const n of IDS) {
      await db.execute('INSERT INTO bots (id, platform, name, enabled, config, owner_id, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?, ?)', [
        `${owner[0]}${n}`, 'web', `机器人${n}`, '{}', owner, `2026-01-0${n}`, '',
      ]);
    }
  }
  plan.clearPlanCache();
});

/** 一个月的权益，在 days 天后到期（负数为已经过去） */
async function bought(days: number, id = 'g1', subject = 'sub-alice') {
  const at = new Date(Date.now() + days * DAY);
  at.setUTCMonth(at.getUTCMonth() - 1);
  // 月末少一两天不影响下面的判断
  const grant = { grantId: id, subject, product: 'pro', months: 1, completedAt: at.getTime() };
  await grants.completeGrant('o1', grant);
  return grant;
}
const running = async (owner = 'alice') => (await storage.getBots(owner)).filter(isBotOn).map((b) => b.id).sort();
const all = (owner: string) => IDS.map((n) => `${owner[0]}${n}`);

describe('宽限期', () => {
  it('期间数量上限按付费版，内置 AI 按免费版；过后回到免费版', async () => {
    const form = structuredClone(settings.DEFAULT_BILLING_SETTINGS);
    form.tiers[0].monthlyTokens = 1000;
    await settings.saveBillingSettings({ ...form, enabled: true });
    await bought(-3);
    expect(await plan.getUserActivePlan('alice')).toMatchObject({ stage: 'grace', paid: false, monthlyTokens: 0, allowManagedModels: false, limits: { maxBotsPerUser: 20 } });
    expect((await plan.getPaidLimits('alice'))?.maxBotsPerUser).toBe(20);
    await run.checkPlans();
    expect(await running()).toEqual(all('alice'));

    await settings.saveBillingSettings({ ...form, enabled: true, graceDays: 1 });
    expect(await plan.getUserActivePlan('alice')).toMatchObject({ stage: 'expired', limits: { maxBotsPerUser: 5 } });
    expect(await plan.getPaidLimits('alice')).toBeNull();
  });

  it('全额退款后上限马上收回，机器人过了宽限期再暂停', async () => {
    const grant = await bought(20);
    await grants.revokeGrant('o1', grant, Date.now());
    expect(await plan.getUserActivePlan('alice')).toMatchObject({ stage: 'grace', limits: { maxBotsPerUser: 5 } });
    expect(await running()).toEqual(all('alice'));
    expect(plan.reminderStage(await plan.getUserActivePlan('alice'))).toBe('ended');
    await db.execute('UPDATE accesshub_purchases SET revoked_at = ?', [Date.now() - 8 * DAY]);
    plan.clearPlanCache();
    await run.checkPlans();
    expect(await running()).toHaveLength(5);
  });
});

describe('暂停和恢复机器人', () => {
  it('到期以后才退款，不重新给宽限期', async () => {
    const grant = await bought(-10);
    await run.checkPlans();
    await grants.revokeGrant('o1', grant, Date.now());
    expect((await plan.getUserActivePlan('alice')).stage).toBe('expired');
    expect(await running()).toHaveLength(5);
  });

  it('主人自己停用了的先让出位置', async () => {
    await db.execute("UPDATE bots SET enabled = 0 WHERE id IN ('a1', 'a2')");
    await bought(-10);
    await run.checkPlans();
    expect(await running()).toEqual(['a3', 'a4', 'a5', 'a6', 'a7']);
  });

  it('过了宽限期保留先建的，重复执行结果一样，续费后马上恢复', async () => {
    await bought(-10);
    await run.checkPlans();
    await run.checkPlans();
    expect(await running()).toEqual(['a1', 'a2', 'a3', 'a4', 'a5']);
    // 主人自己的开关不变
    expect((await storage.getBots('alice')).every((b) => b.enabled)).toBe(true);
    await grants.completeGrant('o2', { grantId: 'g2', subject: 'sub-alice', product: 'pro', months: 1, completedAt: Date.now() });
    expect(await running()).toEqual(all('alice'));
  });

  it('从没买过的、管理员的都不暂停；关掉付费版后恢复', async () => {
    await run.checkPlans();
    expect(await running('bob')).toEqual(all('bob'));
    state.admin = true;
    await bought(-10);
    await run.checkPlans();
    expect(await running()).toEqual(all('alice'));
    state.admin = false;
    await run.checkPlans();
    expect(await running()).toHaveLength(5);
    await settings.saveBillingSettings({ ...settings.DEFAULT_BILLING_SETTINGS, enabled: false });
    await run.checkPlans();
    expect(await running()).toEqual(all('alice'));
  });

  it('主人能换成保留哪几个，之后不会被改回去；不能超过上限，也不能选别人的', async () => {
    const { PUT } = await import('@/app/api/billing/active-bots/route');
    const put = async (ids: string[]) => (await PUT(new NextRequest('http://x/', { method: 'PUT', body: JSON.stringify({ ids }) }))).status;
    expect(await put(['a7'])).toBe(400);
    await bought(-10);
    await run.checkPlans();
    const wanted = ['a2', 'a3', 'a5', 'a6', 'a7'];
    expect(await put(wanted)).toBe(200);
    await run.checkPlans();
    expect(await running()).toEqual(wanted);
    expect(await put(all('alice'))).toBe(400);
    expect(await put(['a1', 'b1'])).toBe(400);
    expect(await put([])).toBe(400);
    expect(await running()).toEqual(wanted);
    expect(await running('bob')).toEqual(all('bob'));
  });

  it('删掉一个运行中的，恢复一个暂停的', async () => {
    await bought(-10);
    await run.checkPlans();
    const { removeBot } = await import('@/lib/bots/remove-bot');
    await removeBot((await storage.getBot('a1'))!);
    expect(await running()).toEqual(['a2', 'a3', 'a4', 'a5', 'a6']);
  });

  it('暂停的网页聊天打不开，修改机器人不会解除暂停', async () => {
    const { openWebBot } = await import('@/lib/webchat/open-bot');
    await bought(-10);
    await run.checkPlans();
    expect(await openWebBot('a1')).not.toBeNull();
    expect(await openWebBot('a7')).toBeNull();
    const bot = (await storage.getBot('a7'))!;
    await storage.updateBot({ ...bot, name: '新名字', enabled: true, planPausedAt: undefined });
    await storage.saveBot({ ...bot, planPausedAt: undefined });
    expect(isBotOn(await storage.getBot('a7'))).toBe(false);
  });
});

describe('到期提醒', () => {
  const notify = async (id: string) => {
    const { DEFAULT_BOT_SETTINGS, saveBotSettings } = await import('@/lib/bots/bot-settings');
    await saveBotSettings(id, { ...DEFAULT_BOT_SETTINGS, notifyUrl: 'https://oapi.dingtalk.com/robot/send?access_token=x' });
  };

  it('每个阶段只发一次，几个机器人都设置了也只发一条', async () => {
    await notify('a2');
    await notify('a3');
    const { reminderStage } = plan;
    const at = (days: number, stage: 'active' | 'grace' | 'expired') => reminderStage({ stage, expiresAt: Date.now() + days * DAY });
    expect([at(8, 'active'), at(6, 'active'), at(0.5, 'active'), at(-1, 'grace'), at(-9, 'expired')]).toEqual([null, '7d', '1d', 'ended', null]);

    await bought(4);
    await run.checkPlans();
    await run.checkPlans();
    expect(state.told).toHaveLength(1);
    expect(state.told[0].text).toContain('机器人');
    expect(state.told[0].text).toContain('https://bot.test/billing');
    await db.execute('UPDATE accesshub_purchases SET completed_at = completed_at - ?', [6 * DAY]);
    plan.clearPlanCache();
    await run.checkPlans();
    await run.checkPlans();
    expect(state.told).toHaveLength(2);
    expect(state.told[1].text).toContain('结束');
  });

  it('没发成的下次再试，最多三次', async () => {
    await notify('a1');
    state.reachable = false;
    await bought(3);
    for (let i = 0; i < 5; i++) await run.checkPlans();
    expect(state.told).toHaveLength(3);
  });

  it('没有设置过提醒的不发，设置以后再发', async () => {
    await bought(4);
    await run.checkPlans();
    expect(state.told).toHaveLength(0);
    await notify('a1');
    await run.checkPlans();
    expect(state.told).toHaveLength(1);
  });
});
