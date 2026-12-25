import { NextRequest, NextResponse } from 'next/server';
import { adapterRegistry } from '@/core';
import { writeAuditLog } from '@/lib/audit';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { isMenuReady, menuRulesFor, MenuSchema } from '@/lib/bots/chat-menu';
import { apiMessage } from '@/lib/i18n/api-message';
import { allowBotAction } from '@/lib/security/rate-limit';
import '@/adapters';

type Route = { params: Promise<{ bot_id: string }> };

const refuse = async (key: string, status: number) => NextResponse.json({ error: await apiMessage(key) }, { status });

async function gate({ params }: Route) {
  const { error, session, bot: config } = await apiRequireBotAccess((await params).bot_id, 'write');
  if (error) return { error };
  const rules = menuRulesFor(config!.platform);
  const bot = adapterRegistry.get(config!.platform)?.getOrCreateBot(config!);
  if (!rules || !bot?.readMenu || !bot.saveMenu) return { error: await refuse('menu.unsupported', 404) };
  if (!(await allowBotAction(config!.ownerId || 'global'))) return { error: await refuse('tooManyRequests', 429) };
  return { session, rules, bot };
}

export async function GET(_request: NextRequest, route: Route) {
  const { error, bot } = await gate(route);
  if (error) return error;
  return NextResponse.json({ menu: await bot.readMenu!() });
}

export async function PUT(request: NextRequest, route: Route) {
  const { error, session, rules, bot } = await gate(route);
  if (error) return error;
  const parsed = MenuSchema.safeParse((await request.json().catch(() => null))?.items);
  if (!parsed.success || !isMenuReady(parsed.data, rules)) return refuse('menu.invalid', 400);
  try {
    await bot.saveMenu!(parsed.data);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    return NextResponse.json({ error: await apiMessage('menu.refused', { reason }) }, { status: 502 });
  }
  await writeAuditLog({
    actorUserId: session!.user.id,
    action: 'bot.update',
    entityType: 'bot',
    entityId: bot.id,
    payload: { source: 'chat-menu' },
    request,
  });
  return NextResponse.json({ items: parsed.data });
}
