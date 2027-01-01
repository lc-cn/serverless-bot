import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { previewRecent } from '@/lib/groups/cleanup-log';
import { contentHit } from '@/lib/groups/rules';
import { getGroupSettings } from '@/lib/groups/settings';
import { apiMessage } from '@/lib/i18n/api-message';
import { allowBotAction } from '@/lib/security/rate-limit';

const Body = z.object({ communityId: z.string().max(128).default(''), /** 贴来试的一条；不写时看群里最近的 */ text: z.string().max(4000).optional() });

/** 按现在的设置，哪些会被处理 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) {
  const { error, bot } = await apiRequireBotAccess((await params).bot_id, 'read');
  if (error) return error;
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: await apiMessage('groups.invalid') }, { status: 400 });
  if (!(await allowBotAction(bot!.ownerId || 'global'))) return NextResponse.json({ error: await apiMessage('tooManyRequests') }, { status: 429 });
  const { communityId, text } = body.data;
  if (text === undefined) return NextResponse.json(await previewRecent(bot!, communityId || undefined));
  return NextResponse.json({ hit: contentHit({ text }, (await getGroupSettings(bot!.id, communityId)).cleanup) });
}
