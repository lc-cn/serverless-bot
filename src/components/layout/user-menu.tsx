'use client';

import { useLocale, useTranslations } from 'next-intl';
import { signOut } from 'next-auth/react';
import { useTheme } from 'next-themes';
import { ChevronDown, HeartHandshake, LogOut, Monitor, Moon, Sun, UserRound } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Link, usePathname, useRouter } from '@/i18n/navigation';
import { routing } from '@/i18n/routing';

export type DashboardShellUser = {
  name: string;
  email?: string;
  image?: string | null;
};

const THEMES = [
  { value: 'light', icon: Sun, label: 'themeLight' },
  { value: 'dark', icon: Moon, label: 'themeDark' },
  { value: 'system', icon: Monitor, label: 'themeSystem' },
] as const;

/** 顶栏右边唯一的入口：账户、语言和深浅色都在里面，和 zhin console 一致 */
export function UserMenu({ user, sponsorPrimaryUrl }: { user: DashboardShellUser; sponsorPrimaryUrl: string | null }) {
  const locale = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const { theme, setTheme } = useTheme();
  const tc = useTranslations('Common');
  const t = useTranslations('DashboardLayout');
  const ts = useTranslations('Sponsor');

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="console-user-menu-trigger" aria-label={t('userMenu')}>
          {user.image ? (
            <img src={user.image} alt="" className="size-5 rounded-full object-cover" referrerPolicy="no-referrer" />
          ) : (
            <UserRound className="size-4" aria-hidden />
          )}
          <span className="max-w-24 truncate max-sm:hidden">{user.name}</span>
          <ChevronDown className="size-3.5 opacity-60" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-60">
        <DropdownMenuLabel className="grid gap-0.5">
          <strong className="truncate text-sm font-medium">{user.name}</strong>
          {user.email && user.email !== user.name ? (
            <span className="truncate text-xs font-normal text-muted-foreground">{user.email}</span>
          ) : null}
        </DropdownMenuLabel>
        <DropdownMenuItem asChild>
          <Link href="/profile">
            <UserRound aria-hidden />
            {t('goProfile')}
          </Link>
        </DropdownMenuItem>
        {sponsorPrimaryUrl ? (
          <DropdownMenuItem asChild>
            <a href={sponsorPrimaryUrl} target="_blank" rel="noopener noreferrer" aria-label={ts('openInNewTabAria')}>
              <HeartHandshake aria-hidden />
              {ts('supportProject')}
            </a>
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">{tc('language')}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={locale}
          onValueChange={(next) => {
            router.replace(`${pathname}${window.location.search}`, { locale: next });
            router.refresh();
          }}
        >
          {routing.locales.map((l) => (
            <DropdownMenuRadioItem key={l} value={l}>
              {tc(l === 'zh-CN' ? 'localeZh' : 'localeEn')}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">{tc('theme')}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={theme ?? 'system'} onValueChange={setTheme}>
          {THEMES.map(({ value, icon: Icon, label }) => (
            <DropdownMenuRadioItem key={value} value={value}>
              <Icon aria-hidden />
              {tc(label)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="danger" onSelect={() => void signOut({ callbackUrl: `/${locale}/sign-in` })}>
          <LogOut aria-hidden />
          {tc('signOut')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
