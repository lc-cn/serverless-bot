import { NextRequest, NextResponse } from 'next/server';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { MAX_IMAGE_BYTES } from '@/lib/bots/reply-extras';
import { isJpeg, saveReplyImage } from '@/lib/bots/reply-images';
import { apiMessage } from '@/lib/i18n/api-message';
import { allowImageUpload } from '@/lib/security/rate-limit';

type Route = { params: Promise<{ bot_id: string }> };

/** 内容就是图片本身，浏览器已经缩小并转成 JPEG */
export async function POST(request: NextRequest, { params }: Route) {
  const { error, session, bot } = await apiRequireBotAccess((await params).bot_id, 'write');
  if (error) return error;
  const refuse = async (key: string, status: number) => NextResponse.json({ error: await apiMessage(key) }, { status });
  if (!(await allowImageUpload(session!.user.id))) return refuse('tooManyRequests', 429);
  if (Number(request.headers.get('content-length')) > MAX_IMAGE_BYTES) return refuse('replyImage.invalid', 413);
  const data = new Uint8Array(await request.arrayBuffer());
  if (data.length > MAX_IMAGE_BYTES || !isJpeg(data)) return refuse('replyImage.invalid', 400);
  const id = await saveReplyImage(bot!, data);
  return id === 'full' ? refuse('replyImage.full', 409) : NextResponse.json({ id });
}
