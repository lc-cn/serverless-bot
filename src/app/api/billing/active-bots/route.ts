import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequireAuth } from '@/lib/auth/permissions';
import { keepBots } from '@/lib/billing/bot-pauses';
import { apiMessage } from '@/lib/i18n/api-message';

const bodySchema = z.object({ ids: z.array(z.string().min(1).max(191)).min(1).max(1000) });

/** 付费版到期后，换成保留这几个机器人，其余的暂停 */
export async function PUT(req: NextRequest) {
  const { error, session } = await apiRequireAuth();
  if (error) return error;
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success || !(await keepBots(session!.user.id, parsed.data.ids))) {
    return NextResponse.json({ error: await apiMessage('billing.keepBots') }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}
