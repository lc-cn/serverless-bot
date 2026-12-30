import { db } from '@/lib/data-layer';
import { readBillingSettings, writeSettingsRow, type BillingSettings } from '../billing-settings';
import { CHANNEL_NAMES, getChannel, type ChannelName } from '../channels';
import { settlePayment } from './settle';
import { findKnownTradeNos, getOrdersByReference } from './store';

export interface ChannelSync {
  /** 上次完整核对时最新一页的渠道订单号；往回读到其中任何一笔为止 */
  cursor: string[] | null;
  /** 积压太多、一次读不完时，下次从这一页接着读；newest 是读完后的新位置 */
  resume?: { page: number; newest: string[] };
  at: number;
  ok: boolean;
}

const rowId = (channel: string) => `billing_sync_${channel}`;

/** 换了渠道账号以后，原来的位置不能再用 */
export async function resetChannelSync(channel: ChannelName): Promise<void> {
  await db.execute('DELETE FROM platform_settings WHERE id = ?', [rowId(channel)]);
}

export async function getChannelSync(channel: string): Promise<ChannelSync | null> {
  const row = await db.queryOne<{ settings_json: string }>('SELECT settings_json FROM platform_settings WHERE id = ?', [rowId(channel)]);
  return row && (JSON.parse(row.settings_json) as ChannelSync);
}

const MAX_PAGES = 20;
/** 先下单、后付款的，付款时可能已经不在第一页，所以每次多读几页 */
const MIN_PAGES = 3;

/** 读渠道的付款记录，补上漏掉的通知。返回新记下的笔数 */
export async function reconcile(name: ChannelName, settings: BillingSettings): Promise<number> {
  const channel = getChannel(name)!;
  const last = await getChannelSync(name);
  const save = (sync: Omit<ChannelSync, 'at'>) => writeSettingsRow(rowId(name), { ...sync, at: Date.now() });
  const cursor = last?.cursor ?? null;
  const resume = last?.resume;
  let newest = resume?.newest ?? null;
  let added = 0;
  let failed = false;
  try {
    // 第一次核对没有位置，之前的付款都算旧的
    let old = cursor === null;
    // 接着读时，新来的付款只会把旧的往后推，不会漏
    const from = resume?.page ?? 1;
    for (let page = from; ; page++) {
      const { items, more } = await channel.listPayments(settings, page);
      newest ??= items.map((i) => i.tradeNo);
      const known = await findKnownTradeNos(name, items.map((i) => i.tradeNo));
      for (const { tradeNo, payment } of items) {
        if (cursor?.includes(tradeNo)) old = true;
        if (!payment || known.has(tradeNo)) continue;
        // 旧的付款只认带着本站订单编号的，免得把开始收费之前的赞助都当成对不上的订单
        if (old && !(payment.reference && (await getOrdersByReference(name, payment.reference)).length > 0)) continue;
        try {
          if (await settlePayment(name, payment)) added += 1;
        } catch (error) {
          failed = true;
          console.error('[billing] 补记付款失败', { channel: name, tradeNo }, error);
        }
      }
      const count = page - from + 1;
      if (!more || (old && count >= MIN_PAGES)) break;
      if (!old && count >= MAX_PAGES) {
        await save(failed ? { cursor, resume, ok: false } : { cursor, resume: { page, newest }, ok: true });
        return added;
      }
    }
  } catch (error) {
    await save({ cursor, resume, ok: false });
    throw error;
  }
  // 有一笔没记上时不移动位置，下次再读
  await save(failed ? { cursor, resume, ok: false } : { cursor: newest, ok: true });
  return added;
}

const INTERVAL_MS = 5 * 60_000;

export async function reconcileIfDue(): Promise<void> {
  const settings = await readBillingSettings();
  for (const name of CHANNEL_NAMES) {
    if (!getChannel(name)!.ready(settings)) continue;
    const last = await getChannelSync(name);
    // 定时任务每分钟一次，留几秒余量
    if (last && Date.now() - last.at < INTERVAL_MS - 5000) continue;
    await reconcile(name, settings);
  }
}
