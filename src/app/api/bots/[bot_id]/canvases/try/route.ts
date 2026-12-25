import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { checkGraph, fail, requireCanvasBot } from '@/lib/canvas/access';
import { GraphSchema } from '@/lib/canvas/graph';
import { tryCanvas, TryWaitingSchema } from '@/lib/canvas/run';

export const maxDuration = 120;

const TrySchema = z.object({
  graph: GraphSchema,
  text: z.string().trim().max(2000).default(''),
  /** 假装是谁在说话 */
  name: z.string().trim().max(50).default(''),
  group: z.string().trim().max(50).default(''),
  waiting: TryWaitingSchema.optional(),
  pretend: z.record(z.string(), z.boolean()).optional(),
});

/** 不用先保存，直接看这张图会怎么走。不会发到聊天平台，但会真的调用 AI 和填写的网址 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) {
  const { error, user, bot } = await requireCanvasBot((await params).bot_id, 'update');
  if (error) return error;
  const parsed = TrySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(400, 'canvas.invalid');
  const { graph, text, name, group, waiting, pretend } = parsed.data;
  const refused = await checkGraph(graph, bot.platform, user.id, true);
  if (refused) return refused;
  return NextResponse.json(await tryCanvas({ graph, bot: { id: bot.id, name: bot.name, platform: bot.platform, ownerId: user.id }, text, name, group, waiting, pretend }));
}
