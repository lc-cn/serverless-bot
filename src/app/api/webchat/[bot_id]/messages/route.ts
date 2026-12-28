import { keepDbConnected } from '@/lib/database/keep-connected';
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { WEB_SIGNATURE, type WebInbound } from '@/adapters/web/adapter';
import { POST as receive } from '@/app/api/webhook/[platform]/[bot_id]/route';
import { getBotSettings } from '@/lib/bots/bot-settings';
import { ImageIdSchema } from '@/lib/bots/reply-extras';
import { allowWebMessage } from '@/lib/security/rate-limit';
import { listWebMessages, saveVisitorMessage } from '@/lib/webchat/messages';
import { openWebBot } from '@/lib/webchat/open-bot';
import { isTyping } from '@/lib/webchat/typing';
import { signBody, visitorOf } from '@/lib/webchat/visitor';
import { bearerToken } from '@/lib/webhook/verify-secret';

export const runtime = 'nodejs';
export const maxDuration = 300;

type Route = { params: Promise<{ bot_id: string }> };
const MAX_BODY = 16 * 1024;
const SaidSchema = z.object({ id: z.uuid(), text: z.string().trim().max(2000).default(''), image: ImageIdSchema.optional() }).refine((x) => x.text || x.image);

const refuse = (error: string, status: number) => Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });

/** 取自己这个会话里的消息。窗口开着时隔几秒来一次 */
export async function GET(request: NextRequest, { params }: Route) {
  const { bot_id: botId } = await params;
  const visitorId = visitorOf(botId, bearerToken(request.headers.get('authorization')));
  if (!visitorId) return refuse('visitor', 401);
  const since = Number(request.nextUrl.searchParams.get('since')) || 0;
  if (since < 0 || since > 8.64e15) return refuse('invalid', 400);
  const messages = await listWebMessages(botId, visitorId, since);
  return Response.json({ messages, typing: isTyping(botId, visitorId) }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: NextRequest, { params }: Route) {
  const { bot_id: botId } = await params;
  const visitorId = visitorOf(botId, bearerToken(request.headers.get('authorization')));
  if (!visitorId) return refuse('visitor', 401);
  // 没写长度的不读，免得边传边占内存
  const length = Number(request.headers.get('content-length'));
  if (!length || length > MAX_BODY) return refuse('invalid', 413);
  const said = SaidSchema.safeParse(await request.json().catch(() => null));
  if (!said.success) return refuse('invalid', 400);
  keepDbConnected();
  const [allowed, bot] = await Promise.all([allowWebMessage(request.headers, botId, visitorId), openWebBot(botId)]);
  if (!allowed) return refuse('busy', 429);
  if (!bot) return refuse('closed', 404);
  const { id, text, image } = said.data;
  if (image && !(await getBotSettings(botId)).webChat.allowImages) return refuse('invalid', 400);

  try {
    await saveVisitorMessage(botId, visitorId, id, { text, image });
  } catch (e) {
    console.error('[webchat] save message failed', e);
    return refuse('failed', 500);
  }
  // 后面和其他平台走同一条路：去重、记录、运行流程
  const body = JSON.stringify({ botId, id, visitorId, text, image, at: Date.now() } satisfies WebInbound);
  const response = await receive(
    new NextRequest(new URL(`/api/webhook/web/${encodeURIComponent(botId)}`, request.url), { method: 'POST', headers: { 'Content-Type': 'application/json', [WEB_SIGNATURE]: signBody(botId, body) }, body }),
    { params: Promise.resolve({ platform: 'web', bot_id: botId }) },
  );
  return response.ok ? Response.json({ ok: true }) : refuse('failed', 502);
}
