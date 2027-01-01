import { NextRequest, NextResponse } from 'next/server';
import { apiRequireWrite } from '@/lib/auth/permissions';
import { createBot } from '@/lib/bots/create-bot';
import { isBotOn } from '@/lib/bots/is-bot-on';
import { connectTelegram } from '@/lib/bots/telegram-connect';
import { checkCreating, finishCreating, justDone, startCreating } from '@/lib/bots/telegram-managed';
import { getTelegramManager } from '@/lib/bots/telegram-manager';
import { apiMessage } from '@/lib/i18n/api-message';
import { getServerApiLocale } from '@/lib/i18n/server-locale';
import { getBotsByPlatform, storage } from '@/lib/persistence';
import { allowBotAction } from '@/lib/security/rate-limit';
import { rejectAtLimit } from '@/lib/security/resource-limits';

const fail = async (key: string, status: number) => NextResponse.json({ error: await apiMessage(key) }, { status });
const noStore = { headers: { 'Cache-Control': 'no-store' } };

/** 拿到去 Telegram 创建机器人的链接 */
export async function POST(request: NextRequest) {
  const { error, session } = await apiRequireWrite('bots', 'create');
  if (error) return error;
  const user = session!.user;
  const manager = await getTelegramManager();
  if (!manager) return NextResponse.json({ error: 'Not available' }, { status: 404 });
  if (!(await allowBotAction(user.id))) return fail('tooManyRequests', 429);
  const fresh = request.nextUrl.searchParams.get('fresh') === '1';
  // 要在数量检查前面：刚接好的那个可能正好占满了
  const done = fresh ? null : await justDone(user.id);
  if (done) return NextResponse.json({ doneBotId: done }, noStore);
  // 先看还能不能再加，免得建好了才说满了
  const limited = await rejectAtLimit({ user, resource: 'bots' });
  if (limited) return limited;
  return NextResponse.json(await startCreating(user.id, await getServerApiLocale(), manager.username, fresh), noStore);
}

/** 做到哪一步了 */
export async function GET() {
  const { error, session } = await apiRequireWrite('bots', 'create');
  if (error) return error;
  return NextResponse.json(await checkCreating(session!.user.id), noStore);
}

/** 这个机器人已经用 Token 接过时，接着用原来那个：接两次的话，先接的会收不到消息 */
async function useExisting(userId: string, accessToken: string): Promise<string | null> {
  const prefix = accessToken.slice(0, accessToken.indexOf(':') + 1);
  const bot = (await getBotsByPlatform('telegram', userId)).find((b) => b.ownerId === userId && String(b.config.accessToken ?? '').startsWith(prefix));
  if (!bot) return null;
  if (bot.config.accessToken !== accessToken) {
    bot.config = { ...bot.config, accessToken };
    await storage.updateBot({ ...bot, updatedAt: Date.now() });
  }
  // Token 没变也连一次：上次可能存好了还没来得及接通
  if (isBotOn(bot)) await connectTelegram(bot);
  return bot.id;
}

/** 填了确认码，取 Token 并接入。Token 不返回给浏览器 */
export async function PUT(request: NextRequest) {
  const { error, session } = await apiRequireWrite('bots', 'create');
  if (error) return error;
  const user = session!.user;
  const body = (await request.json().catch(() => null)) as { pin?: unknown } | null;
  const pin = String(body?.pin ?? '').replace(/\s/g, '');
  const manager = await getTelegramManager();
  if (!manager) return NextResponse.json({ error: 'Not available' }, { status: 404 });
  const result = await finishCreating<NextResponse>(user.id, pin, manager, async (accessToken) => {
    const same = await useExisting(user.id, accessToken);
    if (same) return { botId: same };
    const created = await createBot(user, { platform: 'telegram', config: { accessToken } });
    return created instanceof NextResponse ? { refused: created } : { botId: created.bot.id };
  });
  if (result.ok) return NextResponse.json({ state: 'done', botId: result.botId });
  if (result.why === 'refused') return result.refused;
  return fail(`telegramManaged.${result.why}`, result.why === 'busy' ? 409 : 400);
}
