import { NextRequest, NextResponse } from 'next/server';
import { apiRequireWrite } from '@/lib/auth/permissions';
import { createBot } from '@/lib/bots/create-bot';
import { checkCreating, finishCreating, startCreating } from '@/lib/bots/telegram-managed';
import { getTelegramManager } from '@/lib/bots/telegram-manager';
import { apiMessage } from '@/lib/i18n/api-message';
import { getServerApiLocale } from '@/lib/i18n/server-locale';
import { allowBotAction } from '@/lib/security/rate-limit';
import { rejectAtLimit } from '@/lib/security/resource-limits';

const fail = async (key: string, status: number) => NextResponse.json({ error: await apiMessage(key) }, { status });
const noStore = { headers: { 'Cache-Control': 'no-store' } };

/** 拿到去 Telegram 创建机器人的链接 */
export async function POST() {
  const { error, session } = await apiRequireWrite('bots', 'create');
  if (error) return error;
  const user = session!.user;
  const manager = await getTelegramManager();
  if (!manager) return NextResponse.json({ error: 'Not available' }, { status: 404 });
  if (!(await allowBotAction(user.id))) return fail('tooManyRequests', 429);
  // 先看还能不能再加，免得建好了才说满了
  const limited = await rejectAtLimit({ user, resource: 'bots' });
  if (limited) return limited;
  return NextResponse.json(await startCreating(user.id, await getServerApiLocale(), manager.username), noStore);
}

/** 做到哪一步了 */
export async function GET() {
  const { error, session } = await apiRequireWrite('bots', 'create');
  if (error) return error;
  return NextResponse.json(await checkCreating(session!.user.id), noStore);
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
    const created = await createBot(user, { platform: 'telegram', config: { accessToken } });
    return created instanceof NextResponse ? { refused: created } : { botId: created.bot.id };
  });
  if (result.ok) return NextResponse.json({ state: 'done', botId: result.botId });
  if (result.why === 'refused') return result.refused;
  return fail(`telegramManaged.${result.why}`, result.why === 'busy' ? 409 : 400);
}
