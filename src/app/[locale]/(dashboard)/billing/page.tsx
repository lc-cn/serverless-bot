import { requireAuth } from '@/lib/auth/permissions';
import { BillingDashboardClient } from './billing-dashboard-client';

export default async function BillingDashboardPage() {
  await requireAuth();
  return <BillingDashboardClient />;
}
