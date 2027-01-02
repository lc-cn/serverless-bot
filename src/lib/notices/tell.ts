import { adapterRegistry } from '@/core';
import { DEFAULT_BOT_SETTINGS, getBotSettings } from '@/lib/bots/bot-settings';
import { emailOwner } from '@/lib/bots/failure-alert';
import { ownerReadsChinese, tellOwner } from '@/lib/bots/owner-notice';
import { getKvRedis } from '@/lib/data-layer';
import { storage } from '@/lib/persistence';
import { getPublicAppUrl } from '@/lib/runtime/public-url';
import type { OutgoingTarget, Source } from './outbox';
import { troubleOf } from './send-errors';
import { sourceOf } from './sources';
import '@/adapters';

/** 同一条每小时最多说一次；邮件每人每小时最多一封 */
const EVERY_SEC = 60 * 60;
/** 照样在发、只是请主人看一眼的，一天最多说一次 */
const CHECK_EVERY_SEC = 24 * 60 * 60;
const MAX_LISTED = 5;

/** source：网站读不到了这类来源自己的问题，原因写在 reason 里。check：能收能发，但内容可能不对 */
export type Trouble = 'late' | 'error' | 'partial' | 'unsure' | 'source' | 'check';

const HEAD: Record<Trouble, { zh: string; en: string }> = {
  late: { zh: '到点时服务器没能处理，晚了太久就没有发。要发的话，点「现在补发」。', en: 'The server could not handle it on time, and it was too late to send. Use “Send now” if you still want it out.' },
  source: { zh: '现在收不到新内容，请去看一下。', en: 'We cannot get new content right now. Please take a look.' },
  check: { zh: '请去看一下。', en: 'Please take a look.' },
  error: { zh: '没发出去。', en: 'It was not sent.' },
  partial: { zh: '只发出了一部分。', en: 'Only part of it was sent.' },
  unsure: { zh: '不确定有没有送到，没有再发，免得对方收到两遍。', en: 'We cannot tell if it arrived, and did not send it again to avoid duplicates.' },
};

/** 一个收件人为什么没收到，说成主人看得懂的话 */
export function whyMissed({ state, error }: Pick<OutgoingTarget, 'state' | 'error'>, zh: boolean): string {
  const say = (a: string, b: string) => (zh ? a : b);
  if (state === 'late') return say('晚了没发', 'too late to send');
  if (state === 'partial') return say('内容长，只发出了前面一部分', 'long message, only the first part went out');
  if (state === 'unknown') return say('没等到平台的回应，不确定有没有送到', 'no answer from the platform, may or may not have arrived');
  if (state === 'blocked') return say('机器人不在群里、被拉黑，或没有发言权限', 'the bot was removed, blocked, or may not post there');
  const trouble = troubleOf(error ?? '');
  if (trouble === 'usedUp') return say('这个月能发的条数用完了', 'this month’s message quota is used up');
  if (trouble === 'limited') return say('平台说发得太快，一直没轮到', 'the platform kept saying too many messages');
  return (error ?? '').slice(0, 120);
}

/** 一条主动消息没发成：发到主人设好的“有事通知哪里”，发不到就改发邮件。这里出错不影响别的 */
export async function tellTrouble(about: { botId: string; ownerId: string; source: Source; name: string; trouble: Trouble; missed?: OutgoingTarget[]; reason?: string }): Promise<void> {
  const { botId, ownerId, source, name, trouble, missed = [], reason } = about;
  try {
    const config = await storage.getBot(botId);
    const adapter = config && adapterRegistry.get(config.platform);
    if (!config || !adapter) return;
    // 来源的问题另外算，不能盖过真的没发出去
    if ((await getKvRedis().set(`notices:told:${source.kind}:${source.id}${trouble === 'source' || trouble === 'check' ? `:${trouble}` : ''}`, 1, { nx: true, ex: trouble === 'check' ? CHECK_EVERY_SEC : EVERY_SEC })) == null) return;
    const settings = await getBotSettings(botId).catch(() => DEFAULT_BOT_SETTINGS);
    const zh = ownerReadsChinese(config.name + name, settings);
    const lines = missed.slice(0, MAX_LISTED).map((t) => (zh ? `· ${t.target.name || t.target.id}：${whyMissed(t, zh)}` : `· ${t.target.name || t.target.id}: ${whyMissed(t, zh)}`));
    if (missed.length > MAX_LISTED) lines.push(zh ? `· 还有 ${missed.length - MAX_LISTED} 个` : `· ${missed.length - MAX_LISTED} more`);
    if (reason) lines.push(reason.slice(0, 200));
    const url = getPublicAppUrl();
    const { what, subject, path, by } = sourceOf(source.kind).tell;
    const text = [
      zh ? `⚠️ 机器人「${config.name}」的${what.zh}「${name}」${HEAD[trouble].zh}` : `⚠️ ${what.en} “${name}” of your bot (机器人) “${config.name}”: ${HEAD[trouble].en}`,
      ...lines,
      ...(url ? [`${zh ? '查看' : 'Details'}：${url}${path}`] : []),
    ].join('\n');
    if (by !== 'email' && (await tellOwner(adapter.getOrCreateBot(config), settings, text)) === true) return;
    // 邮件写的是没有发成，只用在真的没发成时
    if (!settings.alertEmail || trouble === 'check') return;
    await emailOwner(ownerId, { key: 'notice-email', everySec: EVERY_SEC }, subject, [
      '你设置的一条消息没有发成。原因和处理办法在这个页面里：',
      'One of your messages was not sent. See the reason on this page:',
      `${url}${path}`,
      '每小时最多提醒一次，可以在机器人的“设置”里关闭。',
      'Sent at most once an hour. You can turn this off in the bot settings.',
    ]);
  } catch (e) {
    console.warn('[notices] tell owner failed', { botId, source: source.id }, String(e).slice(0, 120));
  }
}
