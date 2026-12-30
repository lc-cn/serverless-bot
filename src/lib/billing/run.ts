import { listPlanUsers, syncBotPauses } from './bot-pauses';
import { getBillingSettings } from './billing-settings';
import { resumeRefunds } from './orders/admin';
import { repairMissingGrants } from './orders/entitle';
import { reconcileIfDue } from './orders/reconcile';
import { closeStaleOrders } from './orders/store';
import { sendReports } from './reports';
import { remindExpiry } from './plan-reminders';

const UNPAID_MS = 30 * 60_000;

const PLANS_EVERY_MS = 5 * 60_000;
let plansCheckedAt = 0;

/** 到期提醒，以及暂停和恢复机器人。两样都可以重复执行，几个进程同时做也没关系 */
export async function checkPlans(): Promise<void> {
  const { enabled } = await getBillingSettings();
  for (const userId of await listPlanUsers()) {
    try {
      // 关掉付费版以后不再限制，已经暂停的会恢复
      await syncBotPauses(userId);
      if (enabled) await remindExpiry(userId);
    } catch (error) {
      console.error('[billing] 检查套餐到期失败', { userId }, error);
    }
  }
}

async function checkPlansIfDue(): Promise<void> {
  if (Date.now() - plansCheckedAt < PLANS_EVERY_MS - 5000) return;
  plansCheckedAt = Date.now();
  await checkPlans();
}

/** 由每分钟的定时任务调用，接着做完中途断开的步骤。失败只记日志，不影响用户的定时任务 */
export async function runBilling(): Promise<void> {
  // 先处理退款：已登记退款的订单不用再补权益
  for (const step of [resumeRefunds, repairMissingGrants, reconcileIfDue, () => closeStaleOrders(Date.now() - UNPAID_MS), sendReports, checkPlansIfDue]) {
    try {
      await step();
    } catch (error) {
      console.error('[billing] 定时处理失败', error);
    }
  }
}
