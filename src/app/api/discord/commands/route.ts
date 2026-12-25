import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { DiscordBot, type DiscordCommand } from '@/adapters/discord/bot';
import { apiRequireBotAccess, type BotAccessLevel } from '@/lib/auth/permissions';
import { askOptions, SERVER_AND_DM } from '@/lib/bots/discord-connect';
import { getServerApiLocale } from '@/lib/i18n/server-locale';
import { apiMessage } from '@/lib/i18n/api-message';
import { allowBotAction } from '@/lib/security/rate-limit';

/** 命令从哪里用：输入斜杠、右键一个人、右键一条消息 */
const KINDS = { slash: 1, user: 2, message: 3 } as const;

const CreateSchema = z.object({
  botId: z.string().min(1),
  /** 留空则所有服务器都能用 */
  guildId: z.string().trim().regex(/^\d*$/).default(''),
  kind: z.enum(['slash', 'user', 'message']).default('slash'),
  name: z.string().trim().min(1).max(32),
  description: z.string().trim().max(100).default(''),
  /** 斜杠命令后面能不能写内容；填的是那一项的说明 */
  textLabel: z.string().trim().max(100).optional(),
});

async function open(botId: string | null, level: BotAccessLevel) {
  const fail = async (key: 'botNotFound' | 'tooManyRequests', status: number) => ({ error: NextResponse.json({ error: await apiMessage(key) }, { status }) });
  if (!botId) return fail('botNotFound', 404);
  const { error, bot } = await apiRequireBotAccess(botId, level);
  if (error) return { error };
  if (bot!.platform !== 'discord' || !bot!.config.token) return fail('botNotFound', 404);
  if (!(await allowBotAction(bot!.ownerId || 'global'))) return fail('tooManyRequests', 429);
  return { client: new DiscordBot(bot!) };
}

/** Discord 返回的 {"message":"…","errors":{…}} 里能看懂的那句 */
function reason(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  try {
    const body = JSON.parse(text.slice(text.indexOf('{'))) as { message?: string; errors?: unknown };
    const first = JSON.stringify(body.errors ?? {}).match(/"message":"((?:[^"\\]|\\.)*)"/)?.[1];
    return [body.message, first].filter(Boolean).join('：');
  } catch {
    return '';
  }
}
const failed = (e: unknown) => {
  console.error('[Discord] commands failed', e instanceof Error ? e.message : e);
  return NextResponse.json({ error: reason(e) }, { status: 502 });
};
/** 按界面语言显示，和对方在 Discord 里看到的一样 */
const toPublic = (locale: string) => (c: DiscordCommand) => ({
  id: c.id,
  type: c.type ?? 1,
  name: c.name_localizations?.[locale] ?? c.name,
  description: c.description_localizations?.[locale] ?? c.description ?? '',
  guildId: c.guild_id ?? '',
});

/** 到处都能用的命令；写明服务器时，加上只在那里用的 */
export async function GET(req: NextRequest) {
  const { searchParams } = req.nextUrl;
  const { error, client } = await open(searchParams.get('botId'), 'read');
  if (error) return error;
  try {
    const app = await client.getApp();
    const guildId = searchParams.get('guildId');
    const lists = await Promise.all([client.listCommands(app.id), guildId ? client.listCommands(app.id, guildId) : []]);
    return NextResponse.json({ commands: lists.flat().map(toPublic(await getServerApiLocale())) });
  } catch (e) {
    return failed(e);
  }
}

export async function POST(req: NextRequest) {
  const parsed = CreateSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: '' }, { status: 400 });
  const { botId, guildId, kind, name, description, textLabel } = parsed.data;
  const { error, client } = await open(botId, 'write');
  if (error) return error;
  const command = {
    type: KINDS[kind],
    name,
    ...(guildId ? {} : { contexts: SERVER_AND_DM }),
    ...(kind === 'slash' ? { description: description || name, options: textLabel ? askOptions(textLabel) : [] } : {}),
  };
  try {
    const app = await client.getApp();
    return NextResponse.json({ command: toPublic(await getServerApiLocale())(await client.saveCommand(app.id, command, guildId || undefined)) });
  } catch (e) {
    return failed(e);
  }
}

export async function DELETE(req: NextRequest) {
  const { searchParams } = req.nextUrl;
  const { error, client } = await open(searchParams.get('botId'), 'write');
  if (error) return error;
  try {
    const app = await client.getApp();
    await client.deleteCommand(app.id, searchParams.get('id') ?? '', searchParams.get('guildId') || undefined);
    return NextResponse.json({ success: true });
  } catch (e) {
    return failed(e);
  }
}
