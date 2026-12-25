import { inkOn } from '@/lib/webchat/look';
import { loadWebChat } from '@/lib/webchat/open-bot';

type Route = { params: Promise<{ bot_id: string }> };

/** 客户网站上的按钮长什么样。只有外观，任何网站都能读 */
export async function GET(_request: Request, { params }: Route) {
  const look = await loadWebChat((await params).bot_id);
  const headers = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=60' };
  if (!look) return Response.json({ error: 'not found' }, { status: 404, headers });
  const { color, corners, size, position, offsetX, offsetY, icon, launcherText, teaser, title } = look;
  return Response.json({ color, ink: inkOn(color), corners, size, position, offsetX, offsetY, icon, launcherText, teaser, title }, { headers });
}
