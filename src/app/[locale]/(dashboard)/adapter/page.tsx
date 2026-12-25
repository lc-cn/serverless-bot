import { localizedRedirect } from '@/i18n/server-redirect';
import { requireAuth } from '@/lib/auth/permissions';

/** 机器人列表就是首页，留着旧地址 */
export default async function AdapterPage() {
  await requireAuth();
  await localizedRedirect('/dashboard');
}
