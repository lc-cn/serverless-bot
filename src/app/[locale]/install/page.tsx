import { localizedRedirect } from '@/i18n/server-redirect';
import { getLibsqlEnvSnapshot } from '@/lib/data-layer';
import { getInstallPhase } from '@/lib/install/install-state';
import { InstallWizard } from './install-wizard';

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

  const libsqlEnv = getLibsqlEnvSnapshot();

  return (
    <div className="min-h-screen flex items-center justify-center bg-muted/30 p-4">
      <InstallWizard initialPhase={phase} initialLibsqlEnv={libsqlEnv} />
    </div>
  );
}
