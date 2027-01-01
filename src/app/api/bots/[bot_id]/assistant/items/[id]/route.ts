import { NextRequest } from 'next/server';
import { z } from 'zod';
import { changeItem, deleteItem, getItem, type Change } from '@/lib/assistant/items';
import { asOwner } from '@/lib/assistant/owner';
import { personOfOwner } from '@/lib/assistant/people';
import { findSecret } from '@/lib/assistant/secrets';
import { doneChange, nagChange, schedule } from '@/lib/assistant/todo/timing';
import { refuse } from '@/lib/notices/input';
import { generateId } from '@/lib/shared/utils';

type Route = { params: Promise<{ bot_id: string; id: string }> };

const day = z.string().max(10);
const Edit = z.object({
  /** 页面上看到的是哪一版 */
  seq: z.number().int(),
  done: z.literal(true).optional(),
  text: z.string().trim().min(1).max(200).optional(),
  nag: z.enum(['once', 'off', 'on']).optional(),
  /** 整个换掉。没写 repeat 就是只叫一次 */
  when: z
    .object({
      date: day.optional(),
      time: z.string().max(5),
      repeat: z.object({ unit: z.enum(['day', 'week', 'month', 'year']), every: z.number().int().optional(), weekdays: z.array(z.number().int()).max(7).optional(), monthDay: z.number().int().optional(), until: day.optional() }).optional(),
    })
    .optional(),
});

/** 改一条要做的，或者做完 */
export const PATCH = (request: NextRequest, { params }: Route) =>
  asOwner(params, 'write', async ({ bot, userId }) => {
    const parsed = Edit.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return refuse('assistant.incomplete', 400);
    const person = await personOfOwner(bot.id, userId);
    const item = person && (await getItem(person.id, (await params).id));
    if (!person || !item || item.kind !== 'todo') return refuse('assistant.itemGone', 404);
    const { seq, done, text, nag, when } = parsed.data;
    if (seq !== item.seq || item.state === 'done') return refuse('assistant.itemChanged', 409);
    if (text && findSecret(text)) return refuse('assistant.secret', 400);
    const now = Date.now();
    const made = when && schedule(when, person.timezone, now);
    if (typeof made === 'string') return refuse(made === 'past' || made === 'ended' ? 'assistant.past' : 'assistant.incomplete', 400);
    const change: Change = done ? doneChange(item, person.timezone, now) : { ...(nag ? nagChange(item, nag, person.timezone, now) : {}), ...(made ? { keep: undefined, ...made.timing } : {}), ...(text ? { text } : {}) };
    if (!Object.keys(change).length) return refuse('assistant.incomplete', 400);
    const { result } = await changeItem(person.id, item.id, { seq, op: `web:${generateId()}` }, change);
    return result === 'ok' ? { ok: true } : refuse(result === 'gone' ? 'assistant.itemGone' : 'assistant.itemChanged', result === 'gone' ? 404 : 409);
  });

export const DELETE = (_request: NextRequest, { params }: Route) =>
  asOwner(params, 'write', async ({ bot, userId }) => {
    const person = await personOfOwner(bot.id, userId);
    // 已经没有了也算删好了
    if (person) await deleteItem(person.id, (await params).id);
    return { ok: true };
  });
