'use client';

import { useEffect, useId, useRef, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, RotateCcw, type LucideIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import type { Card as CardName, GroupSettings, Needs } from '@/lib/groups/cards';
import type { GroupsOverview } from '@/lib/groups/overview';
import { AccessPart } from './access-part';

/** 三张卡片都收到这些。scope 为空是所有群共用的设置，不然只改这一个群 */
export type GroupCardProps<C extends CardName = CardName> = {
  bot: { id: string; platform: string };
  scope: string;
  /** 现在这个范围实际用的 */
  settings: GroupSettings[C];
  /** 这个群单独改过哪些项 */
  changed: string[];
  /** 这个范围里的群，带权限、试运行状态和频道，还有照那个群的设置要哪些权限 */
  communities: (GroupsOverview['communities'][number] & { needs: Needs })[];
  /** 有事通知哪里 */
  notify: GroupsOverview['notify'];
  canEdit: boolean;
  busy: boolean;
  /** 从别处点过来要看的就是这张 */
  focused: boolean;
  /** 打开时会先走选通知、停掉自己搭的流程这几步，都办好才存。返回有没有存好 */
  save: (patch: Partial<GroupSettings[C]>) => Promise<boolean>;
  /** 用回共用的设置 */
  reset: () => Promise<boolean>;
  recheck: () => Promise<void>;
  /** 重新读一遍页面上的内容，改了试运行状态这些以后用 */
  reload: () => Promise<void>;
  /** 某一个群实际用的，可能单独改过 */
  settingsIn: (communityId: string) => GroupSettings[C];
  /** Discord 重新授权的网址 */
  invite?: string;
};

/** 一张卡片的外框：标题、开关、单独改过的标记、还缺哪些权限。children 是打开后才显示的内容 */
export function GroupCard<C extends CardName>({
  card,
  icon: Icon,
  hint,
  children,
  settings,
  scope,
  changed,
  canEdit,
  busy,
  focused,
  save,
  reset,
  ...rest
}: GroupCardProps<C> & { card: C; icon: LucideIcon; /** 这个平台上的说明不一样时才写 */ hint?: string; children?: ReactNode }) {
  const t = useTranslations('Groups');
  const id = useId();
  const name: CardName = card;
  const on = settings.enabled;
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focused) box.current?.scrollIntoView({ block: 'nearest' });
  }, [focused]);
  return (
    <Card ref={box} className="scroll-mt-4 gap-4 p-5" data-card={card} aria-labelledby={id} role="region">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-brand" aria-hidden>
          <Icon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h2 id={id} className="text-base font-semibold">
              {t(`${name}.title`)}
            </h2>
            {scope && changed.length > 0 ? <Badge variant="secondary">{t('changed')}</Badge> : null}
          </div>
          <p className="text-sm text-muted-foreground">{hint ?? t(`${name}.hint`)}</p>
        </div>
        {busy ? <Loader2 className="mt-1 size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden /> : null}
        <Switch checked={on} disabled={!canEdit || busy} aria-labelledby={id} onCheckedChange={(enabled) => void save({ enabled } as Partial<GroupSettings[C]>)} />
      </div>
      {on ? <AccessPart card={card} canEdit={canEdit} {...rest} /> : null}
      {on ? children : null}
      {scope && changed.length > 0 && canEdit ? (
        <Button type="button" variant="ghost" size="sm" className="w-fit" disabled={busy} onClick={() => void reset()}>
          <RotateCcw aria-hidden />
          {t('reset')}
        </Button>
      ) : null}
    </Card>
  );
}
