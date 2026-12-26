import { AuthShell } from '@/components/layout/auth-shell';
import { requireInstalled } from '@/lib/install/install-phase';

export default async function JoinLayout({ children }: { children: React.ReactNode }) {
  await requireInstalled();
  return <AuthShell>{children}</AuthShell>;
}
