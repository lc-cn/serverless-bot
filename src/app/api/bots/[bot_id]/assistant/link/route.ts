import { NextRequest } from 'next/server';
import { asOwner } from '@/lib/assistant/owner';
import { dropLink, newLink } from '@/lib/assistant/links';
import { getBotSettings } from '@/lib/bots/bot-settings';
import { canPush } from '@/lib/bots/platform-abilities';
import { refuse } from '@/lib/notices/input';

type Route = { params: Promise<{ bot_id: string }> };

/** 要一个新的码。只在这一次给出，库里只有摘要 */
export const POST = (_request: NextRequest, { params }: Route) =>
  asOwner(params, 'write', async ({ bot, userId }) => {
    if (!canPush(bot.platform)) return refuse('assistant.unsupported', 400);
    if (!(await getBotSettings(bot.id)).uses.includes('self')) return refuse('assistant.off', 409);
    return newLink(bot.id, userId, bot.platform);
  });

/** 不是我，或者不连了 */
export const DELETE = (_request: NextRequest, { params }: Route) =>
  asOwner(params, 'write', async ({ bot }) => {
    await dropLink(bot.id);
    return { ok: true };
  });
