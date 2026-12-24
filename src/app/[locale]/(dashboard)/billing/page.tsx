import { requireAuth } from '@/lib/auth/permissions';
import { BillingDashboardClient } from './billing-dashboard-client';

export default async function BillingDashboardPage() {
  await requireAuth();
  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <BillingDashboardClient />
    </div>
  );
}
