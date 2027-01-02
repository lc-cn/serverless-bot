import { emailOwner, emailReaches } from '@/lib/bots/failure-alert';
import { getBotSettings } from '@/lib/bots/bot-settings';
import { hookKind } from '@/lib/bots/hook-notice';
import { isBotOn } from '@/lib/bots/is-bot-on';
import { botOf } from '@/lib/bots/owner-place';
import { canPush } from '@/lib/bots/platform-abilities';
import { sendWechat } from '@/lib/bots/wechat-notice';
import { getKvRedis } from '@/lib/data-layer';
import { storage } from '@/lib/persistence';
import { getPublicAppUrl } from '@/lib/runtime/public-url';
import { errorForLog } from '@/lib/shared/log-privacy';
import type { BotConfig } from '@/types';
import { savedLang, usesChinese } from './lang';
import { toMessage } from './message';
import { orMissing, personOfOwner, stillTheirs, type Person } from './people';

/**
 * 个人微信里的助手可能发不出去：他 24 小时没说话，条数用完，或者登录失效。这时换个地方告诉他：
 * 他连过助手的另一个聊天软件；没有的话，用他填过的 Server酱；再没有，发邮件。
 * 后两种经过别人的服务，只说有提醒，不写内容。
 */

const HOOK_EVERY_SEC = 60 * 60;
const LOST_EVERY_SEC = 24 * 60 * 60;

export type Backup = { kind: 'chat'; bot: BotConfig; person: Person } | { kind: 'hook'; address: string } | { kind: 'email' };

/** 能用的都列出来，先用前面的 */
export async function backupsOf(botId: string, ownerId: string): Promise<Backup[]> {
  const bots = (await storage.getBots(ownerId)).filter((b) => b.ownerId === ownerId);
  const found = await Promise.all(
    bots.map(async (bot): Promise<{ chat?: Backup; hook?: Backup }> => {
      const settings = await getBotSettings(bot.id);
      const hook: Backup | undefined = hookKind(settings.notifyUrl) === 'wechat' ? { kind: 'hook', address: settings.notifyUrl } : undefined;
      if (bot.id === botId || !canPush(bot.platform) || !isBotOn(bot) || settings.paused || !settings.uses.includes('self')) return { hook };
      const person = await orMissing(personOfOwner(bot.id, ownerId), null);
      return { hook, chat: person?.agreedAt && stillTheirs(person, bot) ? { kind: 'chat', bot, person } : undefined };
    }),
  );
  const email = (await getBotSettings(botId)).alertEmail && (await emailReaches(ownerId));
  return [...found.flatMap((x) => x.chat ?? []), ...found.flatMap((x) => x.hook ?? []).slice(0, 1), ...(email ? [{ kind: 'email' as const }] : [])];
}

/** full 写内容，hint 不写。邮件由调用的地方另外发。没有一处收到时返回 false */
async function tell(backups: Backup[], ownerId: string, full: string, hint: string): Promise<boolean> {
  for (const x of backups) {
    try {
      if (x.kind === 'chat') {
        const sent = await botOf(x.bot).sendMessage({ type: 'private', userId: x.person.peerId }, toMessage({ text: full }));
        if (sent.success) return true;
        throw new Error(sent.error);
      }
      if (x.kind === 'hook' && (await getKvRedis().set(`assistant:hinted:${ownerId}`, 1, { nx: true, ex: HOOK_EVERY_SEC })) != null) {
        await sendWechat(x.address, hint);
        return true;
      }
    } catch (e) {
      console.warn('[assistant] backup failed', { kind: x.kind }, errorForLog(e));
    }
  }
  return false;
}

/** 一条提醒在微信里没送到 */
export async function tellReminder(person: Person, bot: BotConfig, reminder: string): Promise<boolean> {
  const zh = usesChinese(savedLang(person), bot.name);
  const full = zh
    ? `${reminder}\n\n（微信里没送到，改在这里告诉你。到微信里随便回它一句，后面的就能送到；要改、要标做完也请在那边说。）`
    : `${reminder}\n\n(This could not be delivered in WeChat. Send your WeChat assistant any message to get the next ones there, and make changes there too.)`;
  const hint = zh ? '⏰ 有提醒到点了，微信助手没送到\n打开微信里的助手，发一句“我还有什么事”就能看到，后面的提醒也能继续送到。' : '⏰ A reminder is due but was not delivered\nOpen your assistant in WeChat and ask “what do I have to do”. The next ones will arrive again.';
  return tell(await backupsOf(bot.id, person.ownerId), person.ownerId, full, hint);
}

const lostKey = (botId: string) => `assistant:logged-out:${botId}`;
const LOST_EMAIL = 'claw-lost-email';
/** 重新扫过了，下次再掉线还要说 */
export const forgetLoggedOut = async (botId: string, ownerId?: string): Promise<void> => void (await getKvRedis().del(lostKey(botId), `bots:${LOST_EMAIL}:${ownerId}`).catch((e) => console.warn('[assistant] logged out not forgotten', { botId }, errorForLog(e))));

/** 微信那边登录失效了，收不到也发不出。一天最多说一次，这里出错不影响别的 */
export async function tellLoggedOut(botId: string): Promise<void> {
  try {
    const bot = await storage.getBot(botId);
    if (!bot?.ownerId) return;
    if ((await getKvRedis().set(lostKey(botId), 1, { nx: true, ex: LOST_EVERY_SEC })) == null) return;
    const url = `${getPublicAppUrl()}/adapter/${bot.platform}/${bot.id}`;
    const text = `⚠️ 微信里的助手掉线了\n它收不到你的话，到点也叫不了你。请打开网页重新扫码：${url}\nYour WeChat assistant was signed out. Open the page above and scan again.`;
    const backups = await backupsOf(botId, bot.ownerId);
    if (await tell(backups, bot.ownerId, text, text)) return;
    // 一处都没说到：下次再试
    if (!backups.some((x) => x.kind === 'email')) return void (await getKvRedis().del(lostKey(botId)));
    await emailOwner(bot.ownerId, { key: LOST_EMAIL, everySec: LOST_EVERY_SEC }, 'Serverless Bot：微信助手掉线了 / Your WeChat assistant was signed out', [
      '微信里的助手收不到你的话，到点也叫不了你。请打开这个页面重新扫码：',
      'Your WeChat assistant can no longer hear you or remind you. Open this page and scan again:',
      url,
    ]);
  } catch (e) {
    console.warn('[assistant] logged out not told', { botId }, errorForLog(e));
  }
}
