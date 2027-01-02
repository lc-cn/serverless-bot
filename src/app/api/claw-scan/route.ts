import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { langOf, savedLang, saveLang } from '@/lib/assistant/lang';
import { connectPerson, isTimeZone } from '@/lib/assistant/people';
import { writeAuditLog } from '@/lib/audit';
import { apiRequireWrite } from '@/lib/auth/permissions';
import { updateBotSettings } from '@/lib/bots/bot-settings';
import { canScanClaw, checkClawScan, finishClawScan, startClawScan } from '@/lib/bots/claw-scan';
import { createBot } from '@/lib/bots/create-bot';
import { apiMessage } from '@/lib/i18n/api-message';
import { getServerApiLocale } from '@/lib/i18n/server-locale';
import { allowBotAction } from '@/lib/security/rate-limit';
import { errorForLog } from '@/lib/shared/log-privacy';

/** 用微信扫码接入个人微信。试用，只有管理员能用 */

const tooMany = async () => NextResponse.json({ error: await apiMessage('tooManyRequests') }, { status: 429 });
const notHere = () => NextResponse.json({ error: 'Not available' }, { status: 404 });

/** 开始一次扫码 */
export async function POST() {
  const { error, session } = await apiRequireWrite('bots', 'create');
  if (error) return error;
  const user = session!.user;
  if (!canScanClaw(user)) return notHere();
  if (!(await allowBotAction(user.id))) return tooMany();
  const id = startClawScan(user.id);
  return id ? NextResponse.json({ id }) : tooMany();
}

const Ask = z.object({ /** 手机上显示的数字 */ code: z.string().regex(/^\d{1,12}$/).optional(), timezone: z.string().max(64).refine(isTimeZone).catch('Asia/Shanghai') });

/** 问一次扫好了没有；扫好了就接入，登录信息不返回给浏览器 */
export async function PUT(request: NextRequest) {
  const { error, session } = await apiRequireWrite('bots', 'create');
  if (error) return error;
  const user = session!.user;
  if (!canScanClaw(user)) return notHere();
  const parsed = Ask.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: await apiMessage('botSettingsInvalid') }, { status: 400 });
  const id = request.nextUrl.searchParams.get('id') ?? '';
  const { code, timezone } = parsed.data;
  const result = checkClawScan(id, user.id, code);
  if (result.state !== 'scanned') return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });

  try {
    const { login } = result;
    const created = await createBot(user, { platform: 'wechat_claw', config: { ...login }, scanned: true });
    if (created instanceof NextResponse) {
      finishClawScan(id, null);
      return created;
    }
    const { bot, existed } = created;
    // 只能拿来自己用，所以不用再问。以前接过的，关没关由他自己定
    if (!existed) await updateBotSettings(bot.id, (old) => ({ ...old, uses: ['self'] }));
    // 扫码的就是他本人，不用再发一次码来认
    const { person } = await connectPerson(bot, user.id, { peerId: login.userId, name: '', timezone });
    if (!savedLang(person)) await saveLang(person.id, langOf(await getServerApiLocale()));
    await writeAuditLog({ actorUserId: user.id, action: 'bot.update', entityType: 'bot', entityId: bot.id, payload: { source: 'claw-scan', existed: Boolean(existed) }, request });
    finishClawScan(id, bot.id);
    return NextResponse.json({ state: 'done', botId: bot.id });
  } catch (e) {
    finishClawScan(id, null);
    console.error('[WechatClaw] connect failed', errorForLog(e));
    return NextResponse.json({ error: await apiMessage('clawFailed') }, { status: 500 });
  }
}
