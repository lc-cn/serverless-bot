'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { CircleCheck, CircleHelp, ExternalLink, Loader2, RefreshCw, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Link } from '@/i18n/navigation';
import type { Card, Needs } from '@/lib/groups/cards';
import type { GroupsOverview } from '@/lib/groups/overview';
import type { GroupAbility } from '@/types';
import { useCommunityName } from './community-name';

type Community = GroupsOverview['communities'][number] & { needs: Needs };
const SHOWN = 5;

/**
 * 这张卡片在一个群里还缺什么。unknown：平台不让查，或者还没查过。
 * unheard：QQ 没说有没有打开“接收全部消息”，也从没收到过不 @ 机器人的话，很可能没打开
 */
export function missingIn(platform: string, { access, needs: { must, nice } }: Pick<Community, 'access' | 'needs'>) {
  const lacks = (x: GroupAbility) => access?.can[x] === false;
  const unheard = platform === 'qq' && must.includes('hear') && access?.can.hear === undefined;
  return { unheard, must: must.filter(lacks), nice: nice.filter(lacks), unknown: !access || access.state === 'unknown' || must.some((x) => access.can[x] === undefined) };
}

/** 缺的权限去哪里开 */
function Steps({ bot, missing, invite, supergroup }: { bot: { id: string; platform: string }; missing: GroupAbility[]; invite?: string; supergroup: boolean }) {
  const t = useTranslations('Groups.access');
  const a = useTranslations('Groups.ability');
  const has = (...some: GroupAbility[]) => missing.some((x) => some.includes(x));
  const names = (some: GroupAbility[]) => missing.filter((x) => some.includes(x)).map((x) => a(x)).join(t('comma'));
  const steps: React.ReactNode[] = [];
  if (bot.platform === 'qq') {
    if (has('hear')) steps.push(t('qq.hear'));
    if (has('speak')) steps.push(t('qq.speak'));
    if (has('delete', 'mute', 'approve')) steps.push(t(has('delete') ? 'qq.adminRecall' : 'qq.admin'));
    if (has('remove')) steps.push(t('qq.remove'));
  } else if (bot.platform === 'telegram') {
    const rights = names(['delete', 'mute', 'remove', 'approve']);
    if (rights) steps.push(t('telegram.admin', { rights }));
    else if (has('hear')) steps.push(t('telegram.hear'));
    if (has('speak')) steps.push(t('telegram.speak'));
    if (supergroup && has('mute')) steps.push(t('telegram.supergroup'));
  } else {
    if (has('hear', 'join')) {
      steps.push(
        <>
          {t('discord.live')}{' '}
          <Link href={`/adapter/discord/${bot.id}?tab=settings`} className="font-medium text-brand underline underline-offset-4">
            {t('discord.openSettings')}
          </Link>
        </>,
      );
    }
    const rights = names(['delete', 'mute', 'remove', 'speak']);
    if (rights) {
      steps.push(
        <>
          {t('discord.rights', { rights })}{' '}
          {invite ? (
            <a href={invite} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-brand underline underline-offset-4">
              {t('discord.again')}
              <ExternalLink className="size-3" aria-hidden />
            </a>
          ) : null}
        </>,
      );
    }
  }
  return (
    <ol className="list-decimal space-y-1 pl-5">
      {steps.map((step, i) => (
        <li key={i}>{step}</li>
      ))}
    </ol>
  );
}

/** 打开了的卡片在每个群里能不能真的做事。做不了的直说，不能看着像是开好了 */
export function AccessPart({
  card,
  bot,
  communities,
  canEdit,
  recheck,
  invite,
}: {
  card: Card;
  bot: { id: string; platform: string };
  communities: Community[];
  canEdit: boolean;
  recheck: () => Promise<void>;
  invite?: string;
}) {
  const t = useTranslations('Groups.access');
  const g = useTranslations('Groups');
  const a = useTranslations('Groups.ability');
  const nameOf = useCommunityName(bot.platform);
  const [checking, setChecking] = useState(false);
  const [all, setAll] = useState(false);
  if (!communities.length) return null;
  const rows = communities.map((community) => ({ community, ...missingIn(bot.platform, community) }));
  const blocked = rows.filter((x) => x.must.length);
  const partly = rows.filter((x) => !x.must.length && x.nice.length);
  const unheard = rows.filter((x) => !x.must.length && !x.nice.length && x.unheard);
  const unknown = rows.filter((x) => !x.must.length && !x.nice.length && x.unknown);
  const broken = [...blocked, ...partly, ...unheard];
  /** 只开了审批的群，缺的不是发欢迎语 */
  const onlyReview = blocked.every((x) => x.must.every((need) => need === 'approve'));
  const again = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="w-fit"
      disabled={checking}
      onClick={async () => {
        setChecking(true);
        await recheck();
        setChecking(false);
      }}
    >
      {checking ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />}
      {t('recheck')}
    </Button>
  );
  if (!broken.length) {
    const Icon = unknown.length ? CircleHelp : CircleCheck;
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
        <p className="flex min-w-0 flex-1 basis-56 items-start gap-2 text-muted-foreground">
          <Icon className={unknown.length ? 'mt-0.5 size-4 shrink-0' : 'mt-0.5 size-4 shrink-0 text-success'} aria-hidden />
          {t(unknown.length ? (bot.platform === 'qq' ? 'unknownQq' : 'unknown') : 'ready')}
        </p>
        {canEdit ? again : null}
      </div>
    );
  }
  const missing = [...new Set(broken.flatMap((x) => [...x.must, ...x.nice, ...(x.unheard ? (['hear'] as const) : [])]))];
  return (
    <div className="space-y-3 rounded-lg bg-warning-soft px-3 py-3 text-[13px]" role="status">
      <div className="flex items-start gap-2">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
        <p className="min-w-0 font-medium">{blocked.length ? (onlyReview ? t('cantApprove', { count: blocked.length }) : g(`${card}.blocked`, { count: blocked.length })) : partly.length ? t('partly') : t('unheard', { count: unheard.length })}</p>
      </div>
      <ul className="space-y-1">
        {broken.slice(0, all ? undefined : SHOWN).map(({ community, must, nice, unheard: silent }) => (
          <li key={community.id} className="break-words">
            {must.length + nice.length ? <p>{t('lacks', { name: nameOf(community), rights: [...must, ...nice].map((x) => a(x)).join(t('comma')) })}</p> : null}
            {silent ? <p>{t('silent', { name: nameOf(community) })}</p> : null}
          </li>
        ))}
      </ul>
      {broken.length > SHOWN && !all ? (
        <button type="button" className="font-medium text-brand underline underline-offset-4" onClick={() => setAll(true)}>
          {t('showAll', { count: broken.length })}
        </button>
      ) : null}
      <Steps bot={bot} missing={missing} invite={invite} supergroup={broken.some((x) => x.community.access?.needsSupergroup)} />
      {canEdit ? again : null}
    </div>
  );
}
