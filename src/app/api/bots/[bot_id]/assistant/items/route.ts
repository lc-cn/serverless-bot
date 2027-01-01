import { NextRequest } from 'next/server';
import { putOffTo } from '@/lib/assistant/todo/timing';
import { asOwner } from '@/lib/assistant/owner';
import { listItems } from '@/lib/assistant/items';
import { filterNotes } from '@/lib/assistant/notes/keep';
import { personOfOwner } from '@/lib/assistant/people';

const MAX_SHOWN = 200;

/** ?kind=todo 还没做完的，?kind=note 记下的，再加 q= 只要里面有这些字的 */
export const GET = (request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) =>
  asOwner(params, 'read', async ({ bot, userId }) => {
    const person = await personOfOwner(bot.id, userId);
    const query = request.nextUrl.searchParams;
    const kind = query.get('kind') === 'note' ? 'note' : 'todo';
    const all = person ? await listItems(person.id, kind) : [];
    const items = kind === 'note' ? filterNotes(all, query.get('q') ?? '') : all;
    return {
      total: items.length,
      items: items.slice(0, MAX_SHOWN).map(({ id, text, source, repeat, anchorDay, occurrenceAt, remindAt, nextAt, nag, nagCount, seq, createdAt }) => ({ id, text, source, repeat, anchorDay, occurrenceAt, at: remindAt ?? nextAt, nextAt, again: putOffTo({ occurrenceAt, remindAt, nextAt, nagCount }, Date.now()), nag, seq, createdAt })),
    };
  });
