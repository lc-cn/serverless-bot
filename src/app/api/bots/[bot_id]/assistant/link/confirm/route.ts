import { after, NextRequest } from 'next/server';
import { z } from 'zod';
import { langOf, savedLang, saveLang } from '@/lib/assistant/lang';
import { asOwner, sayHello, tellMoved } from '@/lib/assistant/owner';
import { confirmLink, dropLink } from '@/lib/assistant/links';
import { connectPerson, isTimeZone } from '@/lib/assistant/people';
import { writeAuditLog } from '@/lib/audit';
import { getServerApiLocale } from '@/lib/i18n/server-locale';
import { refuse } from '@/lib/notices/input';
import { errorForLog } from '@/lib/shared/log-privacy';

const Body = z.object({ /** 页面上显示的那个人 */ peerId: z.string().min(1).max(200), timezone: z.string().max(64).refine(isTimeZone).catch('Asia/Shanghai') });

/** 主人点了“是我” */
export const POST = (request: NextRequest, { params }: { params: Promise<{ bot_id: string }> }) =>
  asOwner(params, 'write', async ({ bot, userId }) => {
    const parsed = Body.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return refuse('botSettingsInvalid', 400);
    const { peerId, timezone } = parsed.data;
    const link = await confirmLink(bot.id, userId, peerId);
    if (!link?.peer) return refuse('assistant.linkGone', 409);
    const { person, moved } = await connectPerson(bot, userId, { peerId, name: link.peer.name, timezone });
    const lang = langOf(await getServerApiLocale());
    if (!savedLang(person)) await saveLang(person.id, lang);
    await dropLink(bot.id);
    await writeAuditLog({ actorUserId: userId, action: 'bot.update', entityType: 'bot', entityId: bot.id, payload: { source: 'assistant', linked: true, moved: moved !== null }, request });
    if (moved) await tellMoved(bot, moved).catch((e) => console.warn('[assistant] could not tell the old account', errorForLog(e)));
    // 还没同意的，同意以后再说
    if (person.agreedAt !== null) after(() => sayHello(bot, { ...person, prefs: { lang, ...person.prefs } }));
    return { ok: true };
  });
