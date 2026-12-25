import { readVisitorImage } from '@/lib/webchat/images';

type Route = { params: Promise<{ bot_id: string; id: string }> };

export async function GET(_request: Request, { params }: Route) {
  const { bot_id: botId, id } = await params;
  const data = await readVisitorImage(botId, id).catch(() => null);
  if (!data) return new Response('Not found', { status: 404 });
  return new Response(new Uint8Array(data), {
    headers: {
      'Content-Type': 'image/jpeg',
      'Cache-Control': 'private, max-age=86400, immutable',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex',
    },
  });
}
