import { requireInstalled } from '@/lib/install/install-phase';

/** 全屏页面，不带控制台的侧栏。登录和归属由每个页面自己检查 */
export default async function CanvasLayout({ children }: { children: React.ReactNode }) {
  await requireInstalled();
  return children;
}
