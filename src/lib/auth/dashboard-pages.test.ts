import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ session: null as unknown }));
const SECRET = 'TOKEN_VALUE';
const bot = (id: string, ownerId?: string) => ({
  id, platform: 'telegram', name: `bot-${id}`, enabled: true, config: { accessToken: SECRET }, ownerId, createdAt: 0, updatedAt: 0,
});
const BOTS = [bot('own', 'viewer'), bot('other', 'alice'), bot('legacy')];

vi.mock('@/lib/auth/next-auth', () => ({ auth: async () => h.session }));
vi.mock('@/i18n/server-redirect', () => ({
  localizedRedirect: async (href: string) => {
    throw new Error(`REDIRECT ${href}`);
  },
}));
vi.mock('next-intl/server', () => ({ getFormatter: async () => ({ number: String }), getTranslations: async () => (key: string) => key, getLocale: async () => 'zh-CN' }));
vi.mock('@/lib/persistence', () => {
  const api = {
    getBot: async (id: string) => BOTS.find((b) => b.id === id) ?? null,
    listBotsForConsole: async (owner: string) => BOTS.filter((b) => b.ownerId === owner),
    listFlowsForUser: async () => [],
    listTriggersForUser: async () => [],
    listJobsForUser: async () => [],
    getLlmAgentsByOwner: async () => [],
    listScheduledTasksForUser: async () => [],
    getAgentIdsUsedByTools: async () => [],
    getBots: async () => [],
    hasPermission: (have: string[], need: string[]) => need.every((p) => have.includes(p)),
    hasAnyPermission: (have: string[], need: string[]) => need.some((p) => have.includes(p)),
  };
  // 未登录时不允许查询任何数据
  const storage = new Proxy(api, {
    get: (t, k) => {
      if (!h.session) throw new Error(`未登录就查询了 ${String(k)}`);
      return t[k as keyof typeof api];
    },
  });
  return { ...api, storage };
});
// 只测试页面本身，不加载浏览器组件
vi.mock('@/i18n/navigation', () => ({ Link: 'a', useRouter: () => ({}) }));

const ROOT = join(process.cwd(), 'src/app/[locale]');
const pages = (readdirSync(ROOT, { recursive: true }) as string[])
  .filter((f) => /^\((dashboard|canvas)\)/.test(f) && f.endsWith('page.tsx'))
  .filter((f) => !readFileSync(join(ROOT, f), 'utf8').startsWith("'use client'"));

const render = async (file: string, params: Record<string, string> = {}) => {
  const page = (await import(/* @vite-ignore */ join(ROOT, file))).default;
  return JSON.stringify(await page({ params: Promise.resolve(params), searchParams: Promise.resolve({}) }));
};
const params = (bot_id: string) => ({ platform: 'telegram', bot_id });
const BOT = '(dashboard)/adapter/[platform]/[bot_id]/page.tsx';
const FLOW = '(canvas)/adapter/[platform]/[bot_id]/flow/[id]/page.tsx';

beforeEach(() => {
  h.session = { user: { id: 'viewer', permissions: ['bots:read', 'adapters:read'], roleIds: ['viewer'] } };
});

describe('控制台页面权限', () => {
  it('没有把页面漏掉', () => expect(pages.length).toBeGreaterThan(15));

  // layout 的跳转拦不住页面本身渲染，所以每个页面都要自己检查
  it.each(pages)('未登录：%s', async (file) => {
    h.session = null;
    await expect(render(file, params('own'))).rejects.toThrow(/REDIRECT \/sign-in/);
  });

  it('列表只含自己的机器人，不含凭据', async () => {
    const html = await render('(dashboard)/dashboard/page.tsx');
    expect(html).toContain('bot-own');
    expect(html).not.toMatch(/bot-other|bot-legacy|TOKEN_VALUE/);
    expect(await render('(dashboard)/qq/settings/page.tsx')).not.toContain(SECRET);
  });

  it('不能打开别人的或无主的机器人', async () => {
    for (const id of ['other', 'legacy']) {
      expect(await render(BOT, params(id))).not.toMatch(/bot-other|bot-legacy|TOKEN_VALUE/);
    }
  });

  it('画布只给机器人的主人打开，并且要有流程权限', async () => {
    const open = (bot_id: string) => render(FLOW, { ...params(bot_id), id: 'new' });
    expect(await open('own')).not.toContain('"options"');
    h.session = { user: { id: 'viewer', permissions: ['bots:update', 'flows:update'], roleIds: ['viewer'] } };
    expect(await open('own')).toContain('"options"');
    expect(await open('own')).not.toContain(SECRET);
    for (const id of ['other', 'legacy']) expect(await open(id)).not.toContain('"options"');
  });

  it('旧的编辑地址转到机器人的设置页', async () => {
    await expect(render('(dashboard)/adapter/[platform]/[bot_id]/edit/page.tsx', params('own'))).rejects.toThrow(
      'REDIRECT /adapter/telegram/own?tab=settings',
    );
  });
});
