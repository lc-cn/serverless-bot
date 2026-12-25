import { NextRequest, NextResponse } from 'next/server';
import { apiRequirePermission } from '@/lib/auth/permissions';
import { createModel, ModelConnectionSchema, tryModel } from '@/lib/bots/auto-reply';
import { fail, requireCanvasBot } from '@/lib/canvas/access';
import { allowAiRequest } from '@/lib/security/rate-limit';

export const maxDuration = 60;

/** 用自己的密钥添加一个模型，先试一下能不能用 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) {
  const { error, user } = await requireCanvasBot((await params).bot_id, 'update');
  if (error) return error;
  const gate = await apiRequirePermission('agents:manage');
  if (gate.error) return gate.error;
  const parsed = ModelConnectionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(400, 'quickStart.invalid');
  if (!(await allowAiRequest(user.id))) return fail(429, 'tooManyRequests');
  try {
    await tryModel(parsed.data);
  } catch (e) {
    return fail(400, 'quickStart.modelFailed', { reason: e instanceof Error ? e.message : String(e) });
  }
  const undo: (() => Promise<unknown>)[] = [];
  try {
    return NextResponse.json({ model: { id: await createModel(user.id, parsed.data, undo), name: parsed.data.model } });
  } catch (e) {
    console.error('[canvas] model not saved', e);
    for (const step of undo.reverse()) await step().catch((err) => console.error('[canvas] rollback failed', err));
    return fail(500, 'quickStart.failed');
  }
}
