import { KeepBots } from '@/components/billing/keep-bots';
import { PlanNotice } from '@/components/billing/plan-notice';
import { requireAuth } from '@/lib/auth/permissions';
import { listOwnBots, runningLimit } from '@/lib/billing/bot-pauses';
import { BillingDashboardClient } from './billing-dashboard-client';

export default async function BillingDashboardPage() {
  const { user } = await requireAuth();
  // 读不出来时不影响页面
  const [bots, limit] = await Promise.all([listOwnBots(user.id), runningLimit(user.id)]).catch(() => [[], null] as const);
  const choose = limit !== null && bots.some((b) => b.paused);
  return (
    <BillingDashboardClient>
      <PlanNotice user={user} choose={choose} />
      {choose ? <KeepBots key={bots.map((b) => `${b.id}${b.paused}`).join()} bots={[...bots]} limit={limit} /> : null}
    </BillingDashboardClient>
  );
}
