import { ImageIdSchema } from '@/lib/bots/reply-extras';
import { readReplyImage } from '@/lib/bots/reply-images';

type Route = { params: Promise<{ id: string }> };

/** 聊天平台来取图片，不用登录；编号是随机的，内容不会变 */
export async function GET(_request: Request, { params }: Route) {
  const id = ImageIdSchema.safeParse((await params).id);
  const data = id.success ? await readReplyImage(id.data).catch(() => null) : null;
  if (!data) return new Response('Not found', { status: 404 });
  return new Response(new Uint8Array(data), {
    headers: {
      'Content-Type': 'image/jpeg',
      'Content-Length': String(data.length),
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex',
    },
  });
}
