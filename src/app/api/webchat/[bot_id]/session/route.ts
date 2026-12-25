import { allowWebVisitor } from '@/lib/security/rate-limit';
import { openWebBot } from '@/lib/webchat/open-bot';
import { newVisitor } from '@/lib/webchat/visitor';

type Route = { params: Promise<{ bot_id: string }> };

/** 第一次说话时领一张凭证 */
export async function POST(request: Request, { params }: Route) {
  const bot = await openWebBot((await params).bot_id);
  if (!bot) return Response.json({ error: 'closed' }, { status: 404 });
  if (!(await allowWebVisitor(request.headers, bot.id))) return Response.json({ error: 'busy' }, { status: 429 });
  return Response.json({ token: newVisitor(bot.id) }, { headers: { 'Cache-Control': 'no-store' } });
}
