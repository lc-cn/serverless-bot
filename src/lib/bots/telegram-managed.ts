import { randomBytes, randomInt } from 'node:crypto';
import { pickMessage } from '@/lib/i18n/catalog';
import { getKvRedis } from '@/lib/kv/kv-runtime';
import { getPublicAppUrl } from '@/lib/runtime/public-url';
import { allowManagerReply } from '@/lib/security/rate-limit';
import { qrImage } from '@/lib/shared/qr-image';
import { secretEquals } from '@/lib/webhook/verify-secret';
import { callTelegram, type TelegramManager } from './telegram-manager';

/**
 * 一键创建 Telegram 机器人：网页给一个带随机码的链接，用户在 Telegram 里点开始、建好机器人，
 * 再把收到的 6 位确认码填回网页，才去取 Token 并接入。
 *
 * 最要防的是一个人领走另一个人的机器人（拿到 Token 就能冒充它、读它的消息）：
 * - 谁建的，只认 Telegram 在私聊里发来的 managed_bot_created。managed_bot 事件在改 Token、换主人时也会来，
 *   里面的人是谁说得不清楚，所以不用它。
 * - 确认码只发给建机器人的那个人。有人把自己的链接骗别人点，别人建好了他也不知道确认码，领不走。
 * - 机器人和确认码总是在一起写入，确认码对上的一定是同一个机器人。
 * - 网页只看得到自己这一次的进度，靠登录的账号认，不靠网址里的编号。
 *
 * 全部存在带过期的 KV 里，不含 Token。
 */

const LIFE_SEC = 30 * 60;
/** 剩下的时间不够做完时，重新给一个链接 */
const MIN_LEFT_MS = 10 * 60_000;
/** 没接上的机器人只剩这点时间时，不再拿来接 */
const MIN_SPARE_MS = 3 * 60_000;
/** 刚接好就刷新了页面的，告诉他已经好了 */
const JUST_DONE_MS = 2 * 60_000;
const MAX_TRIES = 5;

/** endsAt 从建好那时算起，换链接也不延长：拖得久了，机器人可能已经转给了别人 */
type MadeBot = { id: number; username: string; endsAt: number };
type Attempt = {
  code: string;
  locale: string;
  endsAt: number;
  /** 点了开始的 Telegram 账号，一个链接只认第一个 */
  telegramId?: number;
  made?: { bot: MadeBot; pin: string };
  /** 接好以后在本站的编号 */
  botId?: string;
  doneAt?: number;
};

const attemptKey = (userId: string) => `tg-managed:user:${userId}`;
const codeKey = (code: string) => `tg-managed:code:${code}`;
/** 这个 Telegram 账号最近一次点的是谁的链接 */
const personKey = (telegramId: number) => `tg-managed:person:${telegramId}`;
/** 建好了还没接上的，换一个链接还能接着用，不用再建一个 */
const spareKey = (telegramId: number) => `tg-managed:spare:${telegramId}`;
const triesKey = (code: string, pin: string) => `tg-managed:tries:${code}:${pin}`;
const lockKey = (userId: string) => `tg-managed:lock:${userId}`;

async function readAttempt(userId: string): Promise<Attempt | null> {
  const attempt = await getKvRedis().get<Attempt>(attemptKey(userId));
  return attempt && attempt.endsAt > Date.now() ? attempt : null;
}

const saveAttempt = (userId: string, attempt: Attempt) =>
  getKvRedis().set(attemptKey(userId), attempt, { ex: Math.max(1, Math.ceil((attempt.endsAt - Date.now()) / 1000)) });

// ==================== 网页这边 ====================

/** 刚接好就刷新了页面时，是哪个机器人 */
export async function justDone(userId: string): Promise<string | null> {
  const attempt = await readAttempt(userId);
  return attempt?.botId && Date.now() - (attempt.doneAt ?? 0) < JUST_DONE_MS ? attempt.botId : null;
}

/** 给网页的链接和二维码。刷新页面时还是原来那个，不让已经点开的链接和收到的确认码作废；fresh 是用户要换一个 */
export async function startCreating(
  userId: string,
  locale: string,
  managerUsername: string,
  fresh = false,
): Promise<{ url: string; app: string; image: string }> {
  let attempt = await readAttempt(userId);
  if (fresh || !attempt || attempt.botId || (!attempt.made && attempt.endsAt - Date.now() < MIN_LEFT_MS)) {
    if (attempt) await getKvRedis().del(codeKey(attempt.code));
    attempt = { code: randomBytes(16).toString('base64url'), locale, endsAt: Date.now() + LIFE_SEC * 1000 };
    await saveAttempt(userId, attempt);
    await getKvRedis().set(codeKey(attempt.code), { userId }, { ex: LIFE_SEC });
  }
  const url = `https://t.me/${managerUsername}?start=${attempt.code}`;
  // 有的网络打不开 t.me，装了 Telegram 的可以直接唤起
  return { url, app: `tg://resolve?domain=${managerUsername}&start=${attempt.code}`, image: qrImage(url) };
}

export type CreatingState = { state: 'waiting' | 'opened' | 'made' | 'over' } | { state: 'done'; botId: string };

/** 不说机器人叫什么：点了别人链接的人，不该让那个人看到 */
export async function checkCreating(userId: string): Promise<CreatingState> {
  const attempt = await readAttempt(userId);
  if (!attempt) return { state: 'over' };
  if (attempt.botId) return { state: 'done', botId: attempt.botId };
  if (attempt.made) return { state: attempt.made.bot.endsAt > Date.now() ? 'made' : 'over' };
  return { state: attempt.telegramId ? 'opened' : 'waiting' };
}

export type FinishResult<T> =
  | { ok: true; botId: string }
  | { ok: false; why: 'busy' | 'over' | 'wrongPin' | 'tokenFailed' }
  /** create 没有建成，把它给的原因交回去 */
  | { ok: false; why: 'refused'; refused: T };

/** 核对确认码，取到 Token 交给 create。Token 不进日志，也不返回 */
export async function finishCreating<T>(
  userId: string,
  pin: string,
  manager: TelegramManager,
  create: (token: string) => Promise<{ botId: string } | { refused: T }>,
): Promise<FinishResult<T>> {
  const kv = getKvRedis();
  // 连点两次只接一个
  const mine = randomBytes(8).toString('hex');
  if (!(await kv.set(lockKey(userId), { mine }, { ex: 180, nx: true }))) return { ok: false, why: 'busy' };
  try {
    const attempt = await readAttempt(userId);
    if (attempt?.botId) return { ok: true, botId: attempt.botId };
    if (!attempt?.made || !attempt.telegramId) return { ok: false, why: 'over' };
    const { bot, pin: expected } = attempt.made;
    if (bot.endsAt <= Date.now()) return { ok: false, why: 'over' };
    const tries = triesKey(attempt.code, expected);
    // 先计数再核对
    if ((await kv.incr(tries, LIFE_SEC)) > MAX_TRIES) {
      await kv.del(attemptKey(userId), codeKey(attempt.code));
      return { ok: false, why: 'over' };
    }
    if (!secretEquals(pin, expected)) return { ok: false, why: 'wrongPin' };
    await kv.del(tries);

    const token = await callTelegram<string>(manager.token, 'getManagedBotToken', { user_id: bot.id }).catch((e) => {
      console.error('[telegram-managed] 没有取到 Token', { bot: bot.id, error: e instanceof Error ? e.message : String(e) });
      return '';
    });
    // Token 以机器人的编号开头
    if (!token.startsWith(`${bot.id}:`)) return { ok: false, why: 'tokenFailed' };
    const created = await create(token);
    if ('refused' in created) return { ok: false, why: 'refused', refused: created.refused };

    // 机器人已经接好，下面的没做成也不算失败
    await Promise.all([
      saveAttempt(userId, { ...attempt, botId: created.botId, doneAt: Date.now() }),
      kv.del(spareKey(attempt.telegramId), codeKey(attempt.code)),
      say(manager, attempt.telegramId, attempt.locale, 'connected', { bot: bot.username }),
    ]).catch((e) => console.warn('[telegram-managed] 收尾没有做完', e instanceof Error ? e.message : String(e)));
    return { ok: true, botId: created.botId };
  } finally {
    // 太慢时锁已经过期，可能是别的请求的了
    const lock = await kv.get<{ mine: string }>(lockKey(userId)).catch(() => null);
    if (lock?.mine === mine) await kv.del(lockKey(userId)).catch(() => undefined);
  }
}

// ==================== Telegram 这边 ====================

type TelegramUser = { id: number; is_bot?: boolean; username?: string; language_code?: string };
export type ManagerUpdate = {
  message?: {
    /** 秒 */
    date?: number;
    from?: TelegramUser;
    chat?: { id: number; type: string };
    text?: string;
    /** 用户刚建好一个由我们管理的机器人。服务消息，别人伪造不了，也不能转发 */
    managed_bot_created?: { bot?: TelegramUser };
  };
};

const text = (locale: string, key: string, values: Record<string, string> = {}) =>
  Object.entries(values).reduce((s, [name, value]) => s.replaceAll(`{${name}}`, () => value), pickMessage(locale, `TelegramManager.${key}`));

const siteHost = () => new URL(getPublicAppUrl()).host;

const say = (manager: TelegramManager, chatId: number, locale: string, key: string, values?: Record<string, string>, markup?: object) =>
  callTelegram(manager.token, 'sendMessage', { chat_id: chatId, text: text(locale, key, { site: siteHost(), ...values }), reply_markup: markup });

/** 按一下就弹出 Telegram 自己的创建窗口，名字和用户名都能改 */
const askToCreate = (manager: TelegramManager, chatId: number, locale: string, key: 'create' | 'createAnother' = 'create') =>
  say(manager, chatId, locale, key, {}, {
    keyboard: [
      [
        {
          text: text(locale, 'createButton'),
          request_managed_bot: { request_id: 1, suggested_name: text(locale, 'suggestedName'), suggested_username: `my_${randomBytes(4).toString('hex')}_bot` },
        },
      ],
    ],
    resize_keyboard: true,
    one_time_keyboard: true,
  });

const sendPin = (manager: TelegramManager, chatId: number, locale: string, { bot, pin }: NonNullable<Attempt['made']>) =>
  say(manager, chatId, locale, 'pin', { bot: bot.username, pin }, { inline_keyboard: [[{ text: text(locale, 'copyPin'), copy_text: { text: pin } }]] });

const newPin = () => String(randomInt(1_000_000)).padStart(6, '0');

const localeOf = (user: TelegramUser) => (!user.language_code || user.language_code.startsWith('zh') ? 'zh-CN' : 'en');

/** 管理机器人收到的消息。KV 出错时抛出，让 Telegram 过一会儿再发一次；重复收到也没关系 */
export async function handleManagerUpdate(manager: TelegramManager, update: ManagerUpdate): Promise<void> {
  const { from, chat, date, text: said, managed_bot_created: created } = update.message ?? {};
  // 只在私聊里用，私聊的编号就是对方的编号
  if (!from || from.is_bot || chat?.type !== 'private' || chat.id !== from.id) return;
  if (created) {
    // 送到得晚或又送来一次，都从真正建好的时候算
    const endsAt = (date ? date * 1000 : Date.now()) + LIFE_SEC * 1000;
    if (created.bot?.id && created.bot.username && endsAt > Date.now()) await onCreated(manager, from, { id: created.bot.id, username: created.bot.username, endsAt });
    return;
  }
  const code = /^\/start ([\w-]{22})$/.exec(said?.trim() ?? '')?.[1];
  if (!(await allowManagerReply(from.id, code ? 'start' : 'other'))) return;
  if (code) await onStart(manager, from, code);
  else await quietly(say(manager, from.id, localeOf(from), 'fromWeb'));
}

/** 发不出去时（比如对方停用了机器人）重发这次事件也没有用 */
const quietly = (work: Promise<unknown>) =>
  work.catch((e) => console.warn('[telegram-managed] 没有发出去', e instanceof Error ? e.message : String(e)));

async function onStart(manager: TelegramManager, from: TelegramUser, code: string): Promise<void> {
  const kv = getKvRedis();
  const owner = await kv.get<{ userId: string }>(codeKey(code));
  const attempt = owner && (await readAttempt(owner.userId));
  if (!attempt || attempt.code !== code || attempt.botId) return void (await quietly(say(manager, from.id, localeOf(from), 'expired')));
  const { locale } = attempt;
  if (attempt.telegramId && attempt.telegramId !== from.id) return void (await quietly(say(manager, from.id, locale, 'taken')));

  await kv.set(personKey(from.id), owner, { ex: LIFE_SEC });
  const spare = attempt.made ? null : await kv.get<MadeBot>(spareKey(from.id));
  const made = attempt.made ?? (spare && spare.endsAt - Date.now() > MIN_SPARE_MS ? { bot: spare, pin: newPin() } : undefined);
  await saveAttempt(owner.userId, { ...attempt, telegramId: from.id, made });
  if (made) {
    await quietly(sendPin(manager, from.id, locale, made));
    // 可能不想用上次建的那个
    if (!attempt.made) await quietly(askToCreate(manager, from.id, locale, 'createAnother'));
  } else {
    await askToCreate(manager, from.id, locale).catch(async (e) => {
      console.error('[telegram-managed] 创建按钮没有发出去，可能没有打开 Bot Management Mode', e instanceof Error ? e.message : String(e));
      await quietly(say(manager, from.id, locale, 'unavailable'));
    });
  }
}

async function onCreated(manager: TelegramManager, from: TelegramUser, bot: MadeBot): Promise<void> {
  const kv = getKvRedis();
  await kv.set(spareKey(from.id), bot, { ex: Math.ceil((bot.endsAt - Date.now()) / 1000) });
  const owner = await kv.get<{ userId: string }>(personKey(from.id));
  const attempt = owner && (await readAttempt(owner.userId));
  if (!attempt || attempt.telegramId !== from.id || attempt.botId) return void (await quietly(say(manager, from.id, localeOf(from), 'madeLate', { bot: bot.username })));
  // 同一个事件又来一次时，确认码不变
  const made = attempt.made?.bot.id === bot.id ? attempt.made : { bot, pin: newPin() };
  await saveAttempt(owner.userId, { ...attempt, made });
  await quietly(sendPin(manager, from.id, attempt.locale, made));
}
