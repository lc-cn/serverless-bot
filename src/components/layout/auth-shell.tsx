import type { ReactNode } from 'react';
import { getTranslations } from 'next-intl/server';
import { LanguageSwitcher } from '@/components/layout/language-switcher';
import { ThemeSwitcher } from '@/components/layout/theme-switcher';
import { BrandMark } from '@/components/ui/brand-mark';
import { Link } from '@/i18n/navigation';
import { cn } from '@/lib/shared/utils';

/** 没有侧栏的页面：登录、注册、首次添加机器人 */
export async function AuthShell({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  const t = await getTranslations('Sidebar');
  return (
    <div className="auth-shell flex min-h-dvh flex-col bg-background px-4 pb-10 pt-3">
      <header className={cn('mx-auto flex w-full items-center justify-between gap-3', wide ? 'max-w-3xl xl:max-w-5xl 2xl:max-w-[88rem]' : 'max-w-[440px]')}>
        <Link href="/" className="flex min-h-11 items-center gap-2.5 rounded-lg font-semibold focus-visible:outline-2 focus-visible:outline-ring">
          <BrandMark />
          {t('brand')}
        </Link>
        <div className="flex items-center gap-1">
          <ThemeSwitcher />
          <LanguageSwitcher />
        </div>
      </header>
      <main className={cn('mx-auto flex w-full flex-1 flex-col', wide ? 'max-w-3xl xl:max-w-5xl 2xl:max-w-[88rem] pt-6 sm:pt-10' : 'max-w-[440px] justify-center gap-5 py-8')}>
        {children}
      </main>
    </div>
  );
}
