import { NextRequest } from 'next/server';
import { asOwner } from '@/lib/assistant/owner';
import { listItems } from '@/lib/assistant/items';
import { personOfOwner } from '@/lib/assistant/people';

const MAX_SHOWN = 200;

/** ?kind=todo 还没做完的，?kind=note 记下的 */
export const GET = (request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) =>
  asOwner(params, 'read', async ({ bot, userId }) => {
    const person = await personOfOwner(bot.id, userId);
    const items = person ? await listItems(person.id, request.nextUrl.searchParams.get('kind') === 'note' ? 'note' : 'todo') : [];
    return {
      total: items.length,
      items: items.slice(0, MAX_SHOWN).map(({ id, text, source, repeat, anchorDay, occurrenceAt, remindAt, nextAt, nag, seq, createdAt }) => ({ id, text, source, repeat, anchorDay, occurrenceAt, at: remindAt ?? nextAt, nag, seq, createdAt })),
    };
  });
