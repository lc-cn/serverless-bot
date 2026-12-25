'use client';

import { Fragment, type ComponentType } from 'react';
import { useSession } from 'next-auth/react';
import { useTranslations } from 'next-intl';
import {
  Bot,
  BookOpen,
  Briefcase,
  ChevronRight,
  CircleHelp,
  Clock,
  Code2,
  CreditCard,
  FlaskConical,
  Gauge,
  Hash,
  KeyRound,
  Layers,
  ListChecks,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Users,
  Workflow,
  Wrench,
  Zap,
} from 'lucide-react';
import { BrandMark } from '@/components/ui/brand-mark';
import { Switch } from '@/components/ui/switch';
import { Link, usePathname } from '@/i18n/navigation';
import { cn } from '@/lib/shared/utils';
import { usePageCrumb } from './page-crumb';
import { useDeveloperMode } from './use-developer-mode';

type NavItem = {
  href: string;
  labelKey: string;
  icon: ComponentType<{ 'aria-hidden'?: boolean }>;
  /** 需要该权限才显示；不填则始终显示 */
  permission?: string;
};

const MAIN: NavItem[] = [
  { href: '/dashboard', labelKey: 'navBots', icon: Bot },
  { href: '/schedule', labelKey: 'navSchedule', icon: Clock },
  { href: '/billing', labelKey: 'navUsage', icon: Gauge },
  { href: '/help', labelKey: 'navHelp', icon: CircleHelp },
];

const ADMIN: NavItem[] = [
  { href: '/users', labelKey: 'navUsers', icon: Users, permission: 'users:read' },
  { href: '/roles', labelKey: 'navRoles', icon: Shield, permission: 'roles:read' },
  { href: '/settings/auth', labelKey: 'navAuthSettings', icon: KeyRound, permission: 'system:auth_settings' },
  { href: '/settings/platform', labelKey: 'navPlatformSettings', icon: SlidersHorizontal, permission: 'system:platform_settings' },
  { href: '/settings/billing', labelKey: 'navBillingSettings', icon: CreditCard, permission: 'system:platform_settings' },
];

/** 界面上的规则在底层由这些拼成，平时用不到 */
const DEVELOPER: NavItem[] = [
  { href: '/flow', labelKey: 'navFlow', icon: Workflow },
  { href: '/trigger', labelKey: 'navTrigger', icon: Zap },
  { href: '/job', labelKey: 'navJob', icon: Briefcase },
  { href: '/step', labelKey: 'navStep', icon: ListChecks },
  { href: '/agents', labelKey: 'navAgents', icon: Sparkles },
  { href: '/llm/vendors', labelKey: 'navVendors', icon: Layers },
  { href: '/llm/skills', labelKey: 'navSkills', icon: BookOpen },
  { href: '/llm/tools', labelKey: 'navTools', icon: Wrench },
  { href: '/llm/mcp', labelKey: 'navMcp', icon: Plug },
  { href: '/chat', labelKey: 'navChat', icon: FlaskConical },
  { href: '/discord/commands', labelKey: 'navDiscord', icon: Hash },
  { href: '/qq/settings', labelKey: 'navQq', icon: MessageSquare },
];

const isUnder = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);
/** 机器人的页面都在 /adapter 下，列表就是首页 */
const isActive = (pathname: string, href: string) =>
  isUnder(pathname, href) || (href === '/dashboard' && isUnder(pathname, '/adapter'));

export function SidebarNav({
  collapsed,
  onLinkClick,
  onToggleCollapsed,
}: {
  collapsed: boolean;
  onLinkClick?: () => void;
  /** 手机上的抽屉不能收起 */
  onToggleCollapsed?: () => void;
}) {
  const pathname = usePathname();
  const t = useTranslations('Sidebar');
  const td = useTranslations('DashboardLayout');
  const toggleLabel = td(collapsed ? 'expandSidebar' : 'collapseSidebar');
  const { data: session } = useSession();
  const permissions = session?.user?.permissions ?? [];
  const [developer, setDeveloper] = useDeveloperMode();
  // 从链接直接进到底层页面时也要看得到自己在哪
  const showDeveloper = developer || DEVELOPER.some((item) => isActive(pathname, item.href));

  const groups = [
    { key: 'main', label: null, items: MAIN },
    { key: 'admin', label: t('groupAdmin'), items: ADMIN.filter((i) => permissions.includes(i.permission!)) },
    { key: 'developer', label: t('groupDeveloper'), items: showDeveloper ? DEVELOPER : [] },
  ].filter((group) => group.items.length > 0);

  return (
    <>
      <div className="console-sidebar-header">
        <Link href="/dashboard" onClick={onLinkClick} className="console-sidebar-brand">
          <BrandMark />
          <span className={cn('console-sidebar-brand-text', collapsed && 'sr-only')}>
            <strong>{t('brand')}</strong>
            <small>{t('tagline')}</small>
          </span>
        </Link>
      </div>

      <nav className="console-sidebar-nav min-h-0 flex-1 overflow-y-auto overscroll-contain" aria-label={t('navAriaLabel')}>
        {groups.map(({ key, label, items }) => (
          <div key={key} role="group" aria-label={label ?? undefined} className="console-nav-group">
            {label ? (
              collapsed ? (
                <div className="console-nav-group-rule" />
              ) : (
                <div className="console-nav-group-label">{label}</div>
              )
            ) : null}
            {items.map(({ href, labelKey, icon: Icon }) => {
              const active = isActive(pathname, href);
              return (
                <Link
                  key={href}
                  href={href}
                  title={collapsed ? t(labelKey) : undefined}
                  aria-current={active ? 'page' : undefined}
                  onClick={onLinkClick}
                  className={cn('console-nav-item', active && 'is-active')}
                >
                  <span className="console-nav-icon">
                    <Icon aria-hidden />
                  </span>
                  <span className={cn('truncate', collapsed && 'sr-only')}>{t(labelKey)}</span>
                </Link>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="console-sidebar-secondary">
        <label className="console-nav-item cursor-pointer" title={collapsed ? t('developerMode') : undefined}>
          <span className="console-nav-icon">
            <Code2 aria-hidden />
          </span>
          <span className={cn('flex-1 truncate', collapsed && 'sr-only')}>{t('developerMode')}</span>
          <Switch className={cn('origin-right scale-[.8]', collapsed && 'sr-only')} checked={developer} onCheckedChange={setDeveloper} />
        </label>
      </div>
      {onToggleCollapsed ? (
        <div className="console-sidebar-footer">
          <button
            type="button"
            className="console-sidebar-collapse"
            aria-label={toggleLabel}
            title={toggleLabel}
            aria-expanded={!collapsed}
            onClick={onToggleCollapsed}
          >
            {collapsed ? <PanelLeftOpen aria-hidden /> : <PanelLeftClose aria-hidden />}
          </button>
        </div>
      ) : (
        <div className="h-3" />
      )}
    </>
  );
}

const SEGMENT_LABELS = [
  'dashboard', 'help', 'job', 'flow', 'trigger', 'schedule', 'chat', 'step', 'agents', 'users', 'roles', 'profile', 'llm',
  'vendors', 'skills', 'tools', 'mcp', 'discord', 'qq', 'settings', 'auth', 'platform', 'billing', 'message', 'request',
  'notice', 'commands', 'new', 'edit',
] as const;

/** 只是网址里的一层，没有自己的页面，不能点 */
const SEGMENTS_WITHOUT_PAGE = ['/llm', '/settings', '/discord', '/qq'];

/** 顶栏里的当前位置 */
export function Breadcrumb() {
  const pathname = usePathname();
  const t = useTranslations('Breadcrumb');
  const page = usePageCrumb();
  const segments = pathname.split('/').filter(Boolean);
  const crumbs =
    segments[0] === 'adapter'
      ? [
          { href: '/dashboard', label: t('dashboard') },
          { href: pathname, label: segments[1] === 'new' ? t('addBot') : (page ?? '') },
        ]
      : segments.map((segment, i) => ({
          href: `/${segments.slice(0, i + 1).join('/')}`,
          // 其余是记录的 id，对用户没有意义
          label: t(SEGMENT_LABELS.find((key) => key === segment) ?? 'detail'),
        }));

  return (
    <div className="console-breadcrumb">
      {crumbs.map(({ href, label }, i) => (
        <Fragment key={href}>
          {i > 0 ? <ChevronRight className="console-breadcrumb-sep" aria-hidden /> : null}
          {i === crumbs.length - 1 ? (
            <span className="console-breadcrumb-current">{label}</span>
          ) : SEGMENTS_WITHOUT_PAGE.includes(href) ? (
            <span className="console-breadcrumb-group">{label}</span>
          ) : (
            <Link href={href} className="console-breadcrumb-link">
              {label}
            </Link>
          )}
        </Fragment>
      ))}
    </div>
  );
}
