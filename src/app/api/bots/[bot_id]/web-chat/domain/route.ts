import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { writeAuditLog } from '@/lib/audit';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { apiMessage } from '@/lib/i18n/api-message';
import { allowWebDomain } from '@/lib/security/rate-limit';
import { canUseDomains, checkDomain, cleanDomain, cnameTarget, getDomain, setDomain, type WebChatDomain } from '@/lib/webchat/domain';

type Route = { params: Promise<{ bot_id: string }> };
/** target 是解析要指向的地方；没有开这个功能时是 null */
export type WebChatDomainState = { target: string | null; saved: WebChatDomain | null };
const BodySchema = z.object({ domain: z.string().max(300) });
const state = (botId: string, saved: WebChatDomain | null) => NextResponse.json({ target: cnameTarget(botId), saved } satisfies WebChatDomainState);
const notHere = async () => NextResponse.json({ error: await apiMessage('webChatDomainOff') }, { status: 404 });

export async function GET(_request: NextRequest, { params }: Route) {
  const { error, bot } = await apiRequireBotAccess((await params).bot_id, 'read');
  if (error) return error;
  if (bot!.platform !== 'web' || !(await canUseDomains())) return NextResponse.json({ target: null, saved: null } satisfies WebChatDomainState);
  return state(bot!.id, await getDomain(bot!.id));
}

/** 填域名；空着就是不用了 */
export async function PUT(request: NextRequest, { params }: Route) {
  const { error, session, bot } = await apiRequireBotAccess((await params).bot_id, 'write');
  if (error) return error;
  if (bot!.platform !== 'web' || !(await canUseDomains())) return notHere();
  const parsed = BodySchema.safeParse(await request.json().catch(() => null));
  const text = parsed.data?.domain.trim();
  const domain = text ? cleanDomain(text) : null;
  if (text === undefined || (text && !domain)) return NextResponse.json({ error: await apiMessage('webChatDomainInvalid') }, { status: 400 });
  if (domain && domain === (await getDomain(bot!.id))?.domain) return state(bot!.id, await checkDomain(bot!.id));
  // 每个域名都要办一张证书，全站共用签发机构给的名额
  if (domain && !(await allowWebDomain(session!.user.id))) return NextResponse.json({ error: await apiMessage('webChatDomainBusy') }, { status: 429 });
  await setDomain(bot!.id, domain);
  await writeAuditLog({ actorUserId: session!.user.id, action: 'bot.update', entityType: 'bot', entityId: bot!.id, payload: { source: 'web-chat-domain', domain }, request });
  // 记录多半还没加，等点了检查再查
  return state(bot!.id, await getDomain(bot!.id));
}

/** 再看一次解析 */
export async function POST(_request: NextRequest, { params }: Route) {
  const { error, bot } = await apiRequireBotAccess((await params).bot_id, 'write');
  if (error) return error;
  if (bot!.platform !== 'web' || !(await canUseDomains())) return notHere();
  return state(bot!.id, await checkDomain(bot!.id));
}
