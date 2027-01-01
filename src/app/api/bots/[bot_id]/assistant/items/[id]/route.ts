import { NextRequest } from 'next/server';
import { z } from 'zod';
import { asOwner } from '@/lib/assistant/owner';
import { changeItem, deleteItem, getItem } from '@/lib/assistant/items';
import { MAX_NOTE } from '@/lib/assistant/notes/keep';
import { personOfOwner } from '@/lib/assistant/people';
import { findSecret } from '@/lib/assistant/secrets';
import { refuse } from '@/lib/notices/input';
import { generateId } from '@/lib/shared/utils';

export const DELETE = (_request: NextRequest, { params }: { params: Promise<{ bot_id: string; id: string }> }) =>
  asOwner(params, 'write', async ({ bot, userId }) => {
    const person = await personOfOwner(bot.id, userId);
    // 已经没有了也算删好了
    if (person) await deleteItem(person.id, (await params).id);
    return { ok: true };
  });

const Edit = z.object({ text: z.string().trim().min(1).max(MAX_NOTE), seq: z.number().int() });

/** 改记下的文字。seq 是页面上看到的那一版，中间在聊天里改过就不改 */
export const PATCH = (request: NextRequest, { params }: { params: Promise<{ bot_id: string; id: string }> }) =>
  asOwner(params, 'write', async ({ bot, userId }) => {
    const parsed = Edit.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return refuse('botSettingsInvalid', 400);
    const person = await personOfOwner(bot.id, userId);
    const item = person && (await getItem(person.id, (await params).id));
    if (!item || item.kind !== 'note') return refuse('assistant.noteGone', 404);
    if (findSecret(parsed.data.text)) return refuse('assistant.noteSecret', 400);
    const { result } = await changeItem(person.id, item.id, { seq: parsed.data.seq, op: `web:${generateId()}` }, { text: parsed.data.text });
    return result === 'ok' ? { ok: true } : refuse('assistant.noteChanged', 409);
  });
