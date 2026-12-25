'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { useTranslations } from 'next-intl';
import { Menu } from 'lucide-react';
import { Breadcrumb, SidebarNav } from '@/components/layout/sidebar';
import { UserMenu, type DashboardShellUser } from '@/components/layout/user-menu';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/shared/utils';

const SIDEBAR_COLLAPSED_KEY = 'dashboard-sidebar-collapsed';

/** 平板和更窄的屏幕。和 zhin-shell.css 里 data-auto 的宽度一致 */
const NARROW = '(width < 75rem)';
const useNarrow = () =>
  useSyncExternalStore(
    (changed) => {
      const media = window.matchMedia(NARROW);
      media.addEventListener('change', changed);
      return () => media.removeEventListener('change', changed);
    },
    () => window.matchMedia(NARROW).matches,
    () => false,
  );

export function DashboardAppShell({
  children,
  user,
  sponsorPrimaryUrl = null,
}: {
  children: React.ReactNode;
  user: DashboardShellUser;
  sponsorPrimaryUrl?: string | null;
}) {
  const t = useTranslations('DashboardLayout');
  const [mobileOpen, setMobileOpen] = useState(false);
  /** null：用户没选过，按屏幕宽度来 */
  const [chosen, setChosen] = useState<boolean | null>(null);
  const narrow = useNarrow();
  const collapsed = chosen ?? narrow;

  useEffect(() => {
    try {
      const saved = localStorage.getItem(SIDEBAR_COLLAPSED_KEY);
      if (saved) setChosen(saved === '1');
    } catch {
      /* ignore */
    }
  }, []);

  const toggleCollapsed = () => {
    setChosen(!collapsed);
    try {
      localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? '0' : '1');
    } catch {
      /* ignore */
    }
  };

  return (
    <div className="console-app-shell flex h-dvh min-h-0 overflow-hidden">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:rounded-lg focus:bg-card focus:px-4 focus:py-2">
        {t('skip')}
      </a>
      <aside data-auto={chosen === null || undefined} className={cn('console-sidebar max-md:hidden', collapsed && 'is-collapsed')} aria-label={t('sidebarLabel')}>
        <SidebarNav collapsed={collapsed} onToggleCollapsed={toggleCollapsed} />
      </aside>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="console-topbar-chrome">
          <header className="console-topbar">
            <div className="console-topbar-location flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="md:hidden"
                aria-label={t('openMenu')}
                onClick={() => setMobileOpen(true)}
              >
                <Menu className="size-5" />
              </Button>
              <Breadcrumb />
            </div>
            <div className="console-topbar-actions">
              <UserMenu user={user} sponsorPrimaryUrl={sponsorPrimaryUrl} />
            </div>
          </header>
        </div>

        <main id="main" tabIndex={-1} className="console-main min-h-0 flex-1 overflow-y-auto overscroll-contain outline-none">
          <div className="console-main-inner">{children}</div>
        </main>
      </div>

      <DialogPrimitive.Root open={mobileOpen} onOpenChange={setMobileOpen}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="console-dialog-overlay" />
          <DialogPrimitive.Content className="console-sidebar is-mobile outline-none" aria-describedby={undefined}>
            <DialogPrimitive.Title className="sr-only">{t('navigationMenu')}</DialogPrimitive.Title>
            <SidebarNav collapsed={false} onLinkClick={() => setMobileOpen(false)} />
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </div>
  );
}
