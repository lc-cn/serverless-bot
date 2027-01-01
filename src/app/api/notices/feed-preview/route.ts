import { NextRequest, NextResponse } from 'next/server';
import { apiRequireWrite } from '@/lib/auth/permissions';
import { apiMessage } from '@/lib/i18n/api-message';
import type { FeedPreview } from '@/lib/notices/feed/config';
import { lookAt, LookError } from '@/lib/notices/feed/look';
import { minutesFor } from '@/lib/notices/feed/poll';
import { ReadError } from '@/lib/notices/feed/read';
import { allowFeedLook } from '@/lib/security/rate-limit';

/** 正在看的用户。每人一次一个，总数也有限 */
const looking = new Set<string>();
const MAX_LOOKING = 6;

const say = async (key: string, status: number, more: object = {}) => NextResponse.json({ error: await apiMessage(`feedNotice.${key}`), ...more }, { status });

/** 看一个网址里有什么，给主人确认 */
export async function POST(req: NextRequest) {
  const { error, session } = await apiRequireWrite('flows', 'create');
  if (error) return error;
  const body = await req.json().catch(() => null);
  const url = typeof body?.url === 'string' ? body.url.trim() : '';
  if (!url || url.length > 500) return say('bad', 400);
  const userId = session!.user.id;
  if (looking.size >= MAX_LOOKING) return say('crowded', 429);
  if (looking.has(userId) || !(await allowFeedLook(userId)) || looking.has(userId)) return say('often', 429);
  looking.add(userId);
  try {
    const [found, everyMinutes] = await Promise.all([lookAt(url, userId), minutesFor(userId)]);
    return NextResponse.json({ ...found, everyMinutes } satisfies FeedPreview);
  } catch (e) {
    if (e instanceof ReadError) return say(e.problem, 422);
    if (e instanceof LookError) return say(e.problem, 422, { suggest: e.suggest });
    console.error('[notices] feed preview failed', String(e).slice(0, 300));
    return say('odd', 500);
  } finally {
    looking.delete(userId);
  }
}
