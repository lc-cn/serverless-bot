import { resumeRefunds } from './orders/admin';
import { repairMissingGrants } from './orders/entitle';
import { reconcileIfDue } from './orders/reconcile';
import { closeStaleOrders } from './orders/store';

const UNPAID_MS = 30 * 60_000;

/** 由每分钟的定时任务调用，接着做完中途断开的步骤。失败只记日志，不影响用户的定时任务 */
export async function runBilling(): Promise<void> {
  // 先处理退款：已登记退款的订单不用再补权益
  for (const step of [resumeRefunds, repairMissingGrants, reconcileIfDue, () => closeStaleOrders(Date.now() - UNPAID_MS)]) {
    try {
      await step();
    } catch (error) {
      console.error('[billing] 定时处理失败', error);
    }
  }
}
