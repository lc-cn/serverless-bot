import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequireBotAccess, apiRequireWrite } from '@/lib/auth/permissions';
import { writeAuditLog } from '@/lib/audit';
import { COPY_PARTS, copySetup, previewCopy } from '@/lib/bots/copy-setup';
import { apiMessage } from '@/lib/i18n/api-message';

type Route = { params: Promise<{ bot_id: string }> };

const Body = z.object({ from: z.string().min(1).max(100), parts: z.array(z.enum(COPY_PARTS)).min(1).max(COPY_PARTS.length) });

export const maxDuration = 60;

/** 两个机器人都要是自己的 */
async function load({ params }: Route, from: string | null) {
  const gate = await apiRequireWrite('flows', 'create');
  if (gate.error) return { error: gate.error };
  const [to, source] = await Promise.all([apiRequireBotAccess((await params).bot_id, 'write'), apiRequireBotAccess(from ?? '', 'read')]);
  if (to.error) return { error: to.error };
  const user = gate.session!.user;
  if (source.error || source.bot!.ownerId !== user.id || to.bot!.ownerId !== user.id || source.bot!.id === to.bot!.id) {
    return { error: NextResponse.json({ error: await apiMessage('copySetup.missing') }, { status: 404 }) };
  }
  return { user, to: to.bot!, from: source.bot! };
}

/** 有哪些可以带过来 */
export async function GET(request: NextRequest, route: Route) {
  const ctx = await load(route, request.nextUrl.searchParams.get('from'));
  if (ctx.error) return ctx.error;
  return NextResponse.json(await previewCopy(ctx.from, ctx.to));
}

export async function POST(request: NextRequest, route: Route) {
  const parsed = Body.safeParse(await request.json().catch(() => null));
  const ctx = await load(route, parsed.success ? parsed.data.from : null);
  if (ctx.error) return ctx.error;
  if (!parsed.success) return NextResponse.json({ error: await apiMessage('copySetup.missing') }, { status: 400 });
  // 会换掉原来的回答，和手动换一样要能删流程
  if (parsed.data.parts.includes('usual')) {
    const gate = await apiRequireWrite('flows', 'delete');
    if (gate.error) return gate.error;
  }
  const result = await copySetup(ctx.user, ctx.from, ctx.to, parsed.data.parts);
  await writeAuditLog({
    actorUserId: ctx.user.id,
    action: 'bot.update',
    entityType: 'bot',
    entityId: ctx.to.id,
    payload: { source: 'copy-setup', from: ctx.from.id, copied: result.copied },
    request,
  });
  return NextResponse.json(result);
}
