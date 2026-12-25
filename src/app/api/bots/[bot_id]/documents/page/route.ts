import { NextRequest, NextResponse } from 'next/server';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { readPage } from '@/lib/bots/read-page';
import { apiMessage } from '@/lib/i18n/api-message';
import { allowPageImport } from '@/lib/security/rate-limit';

/** 读取一个公开网页的 HTML，由浏览器提取文字，确认后再保存 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) {
  const { error, session } = await apiRequireBotAccess((await params).bot_id, 'write');
  if (error) return error;
  const body = await request.json().catch(() => null);
  const url = typeof body?.url === 'string' ? body.url.trim() : '';
  if (!/^https?:\/\/\S+$/i.test(url) || !URL.canParse(url)) {
    return NextResponse.json({ error: await apiMessage('knowledge.pageUrl') }, { status: 400 });
  }
  if (!(await allowPageImport(session!.user.id))) {
    return NextResponse.json({ error: await apiMessage('knowledge.pageBusy') }, { status: 429 });
  }
  const page = await readPage(url).catch((e) => {
    console.warn('[knowledge] 读取网页失败', e instanceof Error ? e.message : e);
    return null;
  });
  if (!page) return NextResponse.json({ error: await apiMessage('knowledge.pageFailed') }, { status: 422 });
  return NextResponse.json(page);
}
