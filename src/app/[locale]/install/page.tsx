import { localizedRedirect } from '@/i18n/server-redirect';
import { isDatabaseReachable } from '@/lib/database/reachable';
import { getInstallPhase } from '@/lib/install/install-state';
import { InstallWizard, type InstallStep } from './install-wizard';

/** 安装状态要在请求时判断，不能在构建时预渲染 */
export const dynamic = 'force-dynamic';

export default async function InstallPage() {
  const phase = await getInstallPhase();
  if (phase === 'installed') {
    await localizedRedirect('/dashboard');
  }
  if (phase === 'needs_upgrade') {
    await localizedRedirect('/upgrade');
  }

  // 查询失败时 phase 也是 needs_install，要另外确认真的连得上
  const step: InstallStep =
    phase === 'no_database'
      ? 'configure_database'
      : (await isDatabaseReachable())
        ? 'ready'
        : 'database_unreachable';

  return (
    <div className="min-h-screen flex items-center justify-center bg-muted/30 p-4">
      <InstallWizard step={step} />
    </div>
  );
}
