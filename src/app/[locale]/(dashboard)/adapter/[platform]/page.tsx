import { localizedRedirect } from '@/i18n/server-redirect';
import { requireAuth } from '@/lib/auth/permissions';

/** 不再按平台分开列，留着旧地址 */
export default async function AdapterPlatformPage() {
  await requireAuth();
  await localizedRedirect('/dashboard');
}
