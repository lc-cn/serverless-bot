import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequireChatAccess } from '@/lib/auth/permissions';
import { findBrain, summarizeChat } from '@/lib/customers/assistant';
import { getProfile, saveSummary } from '@/lib/customers/profile';
import { apiMessage } from '@/lib/i18n/api-message';
import { allowAiRequest } from '@/lib/security/rate-limit';

export const maxDuration = 60;

const Body = z.object({ bot_id: z.string().min(1), peer_id: z.string().min(1).max(128) });

/** 让 AI 把聊天整理成两三句，存进资料里 */
export async function POST(request: NextRequest) {
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'bot_id and peer_id required' }, { status: 400 });
  const { error, bot } = await apiRequireChatAccess(parsed.data.bot_id, 'write');
  if (error) return error;
  const brain = await findBrain(bot!);
  if (!brain) return NextResponse.json({ error: await apiMessage('customer.noAi') }, { status: 400 });
  if (!(await allowAiRequest(bot!.ownerId!))) return NextResponse.json({ error: await apiMessage('tooManyRequests') }, { status: 429 });
  const peerId = parsed.data.peer_id;
  try {
    const summary = await summarizeChat(bot!, brain, { peerType: 'contact', peerId });
    if (!summary) return NextResponse.json({ error: await apiMessage('customer.nothingYet') }, { status: 400 });
    await saveSummary(bot!.id, peerId, summary);
  } catch (e) {
    console.warn('[Chat] summarize failed', e);
    return NextResponse.json({ error: await apiMessage('customer.aiFailed', { reason: e instanceof Error ? e.message.slice(0, 200) : '' }) }, { status: 502 });
  }
  return NextResponse.json({ profile: await getProfile(bot!.id, peerId) });
}
