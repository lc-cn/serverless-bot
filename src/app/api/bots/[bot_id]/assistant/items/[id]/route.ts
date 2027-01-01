import { NextRequest } from 'next/server';
import { asOwner } from '@/lib/assistant/owner';
import { deleteItem } from '@/lib/assistant/items';
import { personOfOwner } from '@/lib/assistant/people';

export const DELETE = (_request: NextRequest, { params }: { params: Promise<{ bot_id: string; id: string }> }) =>
  asOwner(params, 'write', async ({ bot, userId }) => {
    const person = await personOfOwner(bot.id, userId);
    // 已经没有了也算删好了
    if (person) await deleteItem(person.id, (await params).id);
    return { ok: true };
  });
