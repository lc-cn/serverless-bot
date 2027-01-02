import { after, NextRequest } from 'next/server';
import { z } from 'zod';
import { backupsOf } from '@/lib/assistant/elsewhere';
import { countItems } from '@/lib/assistant/items';
import { asOwner, lastTrouble, sayHello, whichAi } from '@/lib/assistant/owner';
import { getLink } from '@/lib/assistant/links';
import { NOTICE_READY } from '@/lib/assistant/notes/config';
import { agree, deletePerson, isTimeZone, personOfOwner, stillTheirs, wipePerson } from '@/lib/assistant/people';
import { todo } from '@/lib/assistant/todo';
import { moveZone } from '@/lib/assistant/todo/actions';
import { getBotSettings } from '@/lib/bots/bot-settings';
import { isBotOn } from '@/lib/bots/is-bot-on';
import { canAssist } from '@/lib/bots/platform-abilities';
import { refuse } from '@/lib/notices/input';
import { generateId } from '@/lib/shared/utils';

type Route = { params: Promise<{ bot_id: string }> };

/** 微信里送不到时从哪里告诉他 */
async function shownBackup(botId: string, userId: string) {
  const [first] = await backupsOf(botId, userId);
  return !first ? null : first.kind === 'chat' ? { kind: first.kind, platform: first.bot.platform, name: first.bot.name } : { kind: first.kind };
}

/** 连没连上、会发给哪个 AI、有没有没发出去的 */
export const GET = (_request: NextRequest, { params }: Route) =>
  asOwner(params, 'read', async ({ bot, userId }) => {
    const [settings, person, link, ai] = await Promise.all([getBotSettings(bot.id), personOfOwner(bot.id, userId), getLink(bot.id), whichAi(bot)]);
    const on = settings.uses.includes('self') && canAssist(bot.platform);
    return {
      on,
      /** 关掉以后还留着几条 */
      kept: person && !on ? await countItems(person.id) : null,
      paused: settings.paused || !isBotOn(bot),
      person: person && { name: person.name, timezone: person.timezone, agreed: person.agreedAt !== null, /** 机器人换成了别的账号，要重新连 */ stale: !stillTheirs(person, bot) },
      link: link?.ownerId === userId && link.confirmedAt === null ? { expiresAt: link.expiresAt, peer: link.peer } : null,
      ai,
      /** 没做好的不叫人去试 */
      ready: { todo: Boolean(todo.read), note: NOTICE_READY },
      trouble: person && (await lastTrouble(person)),
      ...(bot.platform === 'wechat_claw' ? { backup: await shownBackup(bot.id, userId) } : {}),
    };
  });

const Change = z.object({ agree: z.literal(true).optional(), timezone: z.string().max(64).refine(isTimeZone).optional() });

/** 同意，或者改时区 */
export const PATCH = (request: NextRequest, { params }: Route) =>
  asOwner(params, 'write', async ({ bot, userId }) => {
    const parsed = Change.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return refuse('botSettingsInvalid', 400);
    const person = await personOfOwner(bot.id, userId);
    if (!person) return refuse('assistant.notConnected', 409);
    if (parsed.data.agree) await agree(person.id);
    if (parsed.data.agree && person.agreedAt === null) after(() => sayHello(bot, person));
    if (parsed.data.timezone) await moveZone(person, parsed.data.timezone, `web:${generateId()}`);
    return { ok: true };
  });

/** 全部删掉；?unlink=1 连账号也断开 */
export const DELETE = (request: NextRequest, { params }: Route) =>
  asOwner(params, 'write', async ({ bot, userId }) => {
    const person = await personOfOwner(bot.id, userId);
    if (person) await (request.nextUrl.searchParams.get('unlink') === '1' ? deletePerson : wipePerson)(person.id);
    return { ok: true };
  });
