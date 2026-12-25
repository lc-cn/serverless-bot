'use client';

import { useCallback, useEffect, useState } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { useLocale, useTranslations } from 'next-intl';
import { signOut } from 'next-auth/react';
import { Link } from '@/i18n/navigation';
import { cn } from '@/lib/shared/utils';
import { Breadcrumb, SidebarNav } from '@/components/layout/sidebar';
import { LanguageSwitcher } from '@/components/layout/language-switcher';
import { ThemeSwitcher } from '@/components/layout/theme-switcher';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { HeartHandshake, LogOut, Menu, PanelLeftClose, PanelLeftOpen, User } from 'lucide-react';

export type DashboardShellUser = {
  name: string;
  email?: string;
  image?: string | null;
};

function UserMenu({
  user,
  sponsorPrimaryUrl,
}: {
  user: DashboardShellUser;
  sponsorPrimaryUrl: string | null;
}) {
  const locale = useLocale();
  const tc = useTranslations('Common');
  const t = useTranslations('DashboardLayout');
  const ts = useTranslations('Sponsor');

  const initial =
    user.name
      .trim()
      .split(/\s/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0])
      .join('')
      .toUpperCase() || '?';

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="size-8 shrink-0 overflow-hidden rounded-full bg-primary-soft text-xs font-semibold text-brand outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          aria-label={t('userMenu')}
        >
          {user.image ? (
            <img src={user.image} alt="" className="size-full object-cover" referrerPolicy="no-referrer" />
          ) : (
            initial
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="font-normal">
          <div className="flex flex-col space-y-1">
            <p className="text-sm font-medium leading-none">{user.name}</p>
            {user.email ? (
              <p className="truncate text-xs leading-snug text-muted-foreground">{user.email}</p>
            ) : null}
          </div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href="/profile" className="cursor-pointer">
            <User className="size-4" />
            {t('goProfile')}
          </Link>
        </DropdownMenuItem>
        {sponsorPrimaryUrl ? (
          <DropdownMenuItem asChild>
            <a
              href={sponsorPrimaryUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="cursor-pointer"
              aria-label={ts('openInNewTabAria')}
            >
              <HeartHandshake className="size-4" />
              {ts('supportProject')}
            </a>
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          variant="danger"
          className="cursor-pointer"
          onClick={() => void signOut({ callbackUrl: `/${locale}/sign-in` })}
        >
          <LogOut className="size-4" />
          {tc('signOut')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const SIDEBAR_COLLAPSED_KEY = 'dashboard-sidebar-collapsed';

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
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    try {
      if (localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1') setCollapsed(true);
    } catch {
      /* ignore */
    }
  }, []);

  const toggleCollapsed = useCallback(() => {
    setCollapsed((c) => {
      try {
        localStorage.setItem(SIDEBAR_COLLAPSED_KEY, c ? '0' : '1');
      } catch {
        /* ignore */
      }
      return !c;
    });
  }, []);

  const CollapseIcon = collapsed ? PanelLeftOpen : PanelLeftClose;
  return (
    <div className="console-app-shell flex h-dvh min-h-0 overflow-hidden">
      <aside className={cn('console-sidebar max-md:hidden', collapsed && 'is-collapsed')} aria-label={t('sidebarLabel')}>
        <SidebarNav collapsed={collapsed} sponsorPrimaryUrl={sponsorPrimaryUrl} />
      </aside>

      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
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
              <button
                type="button"
                className="console-sidebar-collapse max-md:hidden"
                aria-label={collapsed ? t('expandSidebar') : t('collapseSidebar')}
                aria-expanded={!collapsed}
                onClick={toggleCollapsed}
              >
                <CollapseIcon aria-hidden />
              </button>
              <Breadcrumb />
            </div>
            <div className="console-topbar-actions">
              <ThemeSwitcher />
              <LanguageSwitcher />
              <UserMenu user={user} sponsorPrimaryUrl={sponsorPrimaryUrl} />
            </div>
          </header>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-10 pt-5 sm:px-6 sm:pt-6">
          <div className="mx-auto w-full max-w-6xl">{children}</div>
        </div>
      </main>

      <DialogPrimitive.Root open={mobileOpen} onOpenChange={setMobileOpen}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="console-dialog-overlay" />
          <DialogPrimitive.Content className="console-sidebar is-mobile outline-none" aria-describedby={undefined}>
            <DialogPrimitive.Title className="sr-only">{t('navigationMenu')}</DialogPrimitive.Title>
            <SidebarNav collapsed={false} onLinkClick={() => setMobileOpen(false)} sponsorPrimaryUrl={sponsorPrimaryUrl} />
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </div>
  );
}
