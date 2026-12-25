import { getBotSettings } from '@/lib/bots/bot-settings';
import { isJpeg } from '@/lib/bots/reply-images';
import { allowWebImage } from '@/lib/security/rate-limit';
import { saveVisitorImage, visitorImagePath } from '@/lib/webchat/images';
import { MAX_VISITOR_IMAGE_BYTES } from '@/lib/webchat/look';
import { openWebBot } from '@/lib/webchat/open-bot';
import { visitorOf } from '@/lib/webchat/visitor';
import { bearerToken } from '@/lib/webhook/verify-secret';

type Route = { params: Promise<{ bot_id: string }> };
const refuse = (error: string, status: number) => Response.json({ error }, { status });

/** 访客发图片：先传上来拿到编号，再随消息带上。浏览器已经缩小并转成 JPEG */
export async function POST(request: Request, { params }: Route) {
  const { bot_id: botId } = await params;
  const visitorId = visitorOf(botId, bearerToken(request.headers.get('authorization')));
  if (!visitorId) return refuse('visitor', 401);
  if (!(await allowWebImage(request.headers, botId, visitorId))) return refuse('busy', 429);
  if (!(await openWebBot(botId))) return refuse('closed', 404);
  if (!(await getBotSettings(botId)).webChat.allowImages) return refuse('invalid', 400);
  // 没有长度就不读，免得边传边占内存
  const length = Number(request.headers.get('content-length'));
  if (!length || length > MAX_VISITOR_IMAGE_BYTES) return refuse('invalid', 413);
  const data = new Uint8Array(await request.arrayBuffer());
  if (data.length > MAX_VISITOR_IMAGE_BYTES || !isJpeg(data)) return refuse('invalid', 400);
  const id = await saveVisitorImage(botId, data);
  return id ? Response.json({ id, url: visitorImagePath(botId, id) }) : refuse('busy', 429);
}
