'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ExternalLink, Loader2, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { CopyButton } from '@/components/ui/copy-button';
import { useRouter } from '@/i18n/navigation';
import type { BotConnection } from '@/lib/bots/telegram-connect';
import { errorText } from '@/lib/http/api-wire-error';
import { usePoll } from './use-poll';
import { useWebhookUrl } from './use-webhook-url';

/** 需要在平台后台填写接收地址的平台，说明填在哪里 */
const WHERE_KEYS = ['discord', 'qq', 'wechat_mp', 'line'] as const;

function CopyRow({ label, copyLabel, value }: { label?: string; copyLabel: string; value: string }) {
  return (
    <div className="flex items-center gap-2">
      {label ? <span className="shrink-0 text-xs text-muted-foreground">{label}</span> : null}
      <code className="min-w-0 flex-1 break-all rounded-lg bg-muted px-3 py-2 text-xs sm:text-sm">{value}</code>
      <CopyButton text={value} label={copyLabel} />
    </div>
  );
}

/** 要填到平台后台的接收地址 */
export function WebhookAddress({ platform, botId, token }: { platform: string; botId: string; token?: string }) {
  const t = useTranslations('BotConnection');
  const url = useWebhookUrl(platform, botId);
  const where = WHERE_KEYS.find((key) => key === platform);
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{where ? t(`where.${where}`) : t('where.other')}</p>
      <CopyRow value={url} copyLabel={t('copyAddress')} />
      {token ? <CopyRow label="Token" value={token} copyLabel={t('copyToken')} /> : null}
    </div>
  );
}

function Notice({ title, children, actions }: { title: string; children: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <Card className="flex flex-row flex-wrap items-center gap-x-4 gap-y-3 p-4" role="status">
      <TriangleAlert className="size-5 shrink-0 self-start text-warning" aria-hidden />
      <div className="min-w-0 flex-1 basis-60 space-y-1">
        <h2 className="text-sm font-semibold">{title}</h2>
        {children}
      </div>
      {actions}
    </Card>
  );
}

/** 平台那边还没填地址。平台来核对过一次，这一条就会自动消失 */
export function AddressNotice({ platform, platformName, botId, token }: { platform: string; platformName: string; botId: string; token?: string }) {
  const t = useTranslations('BotConnection');
  const router = useRouter();
  const refresh = useCallback(async () => router.refresh(), [router]);
  usePoll(refresh, 10_000);
  return (
    <Notice title={t('addressTitle', { platform: platformName })}>
      <WebhookAddress platform={platform} botId={botId} token={token} />
      <p className="text-xs text-muted-foreground">{t('addressAuto')}</p>
    </Notice>
  );
}

/** 能直接查有没有接通、也能一键接通的平台 */
export const canCheckConnection = (platform: string) => platform === 'telegram' || platform === 'discord';

export function useBotConnection(platform: string, botId: string, active: boolean) {
  const t = useTranslations('BotConnection');
  const [connection, setConnection] = useState<BotConnection | null>(null);
  const [busy, setBusy] = useState(false);
  const router = useRouter();

  const load = useCallback(
    async (method: 'GET' | 'POST' | 'PATCH', body?: { account: string; allowed: boolean } | { live: boolean }) => {
      setBusy(true);
      const res = await fetch(`/api/adapters/${platform}/bots/${encodeURIComponent(botId)}/connection`, { method, body: body && JSON.stringify(body) }).catch(() => null);
      const data = await res?.json().catch(() => null);
      if (res?.ok) {
        setConnection(data?.connection ?? null);
        // “还差一步”这样的状态也要跟着变
        if (method === 'POST' || (body && 'live' in body)) router.refresh();
      }
      // 自己打开页面时查不到就算了，点了重新接通要说明原因
      else if (method !== 'GET') toast.error(errorText(data, t('checkFailed')));
      setBusy(false);
    },
    [platform, botId, router, t],
  );

  useEffect(() => {
    if (active) void load('GET');
    else setConnection(null);
  }, [active, load]);

  // 邀请在新页面里完成，回来时再查一次，提示就会消失
  const waitingInvite = connection?.state === 'connected' && connection.servers === 0;
  useEffect(() => {
    if (!waitingInvite) return;
    const recheck = () => void load('GET');
    window.addEventListener('focus', recheck);
    return () => window.removeEventListener('focus', recheck);
  }, [waitingInvite, load]);

  return { connection, busy, load };
}

/** 收不到消息时才显示，并可以重新接通。偶尔查不到状态不算问题，不打扰 */
export function ConnectionNotice({ platformName, connection, busy, canEdit, load }: ReturnType<typeof useBotConnection> & { platformName: string; canEdit: boolean }) {
  const t = useTranslations('BotConnection');
  if (connection?.state === 'connected' && connection.servers === 0 && connection.invite) {
    return (
      <Notice
        title={t('inviteTitle')}
        actions={
          <Button asChild size="sm">
            <a href={connection.invite} target="_blank" rel="noopener noreferrer">
              {t('invite')}
              <ExternalLink aria-hidden />
            </a>
          </Button>
        }
      >
        <p className="text-sm text-muted-foreground">{t('inviteHint')}</p>
      </Notice>
    );
  }
  if (!connection || connection.state === 'connected' || connection.state === 'unknown') return null;
  return (
    <Notice
      title={t(`state.${connection.state}`)}
      actions={
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => load(canEdit ? 'POST' : 'GET')}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {t(canEdit ? 'reconnect' : 'check')}
        </Button>
      }
    >
      <p className="text-sm text-muted-foreground">
        {t(`hint.${connection.state}`, { platform: platformName })}
        {connection.pending ? t('pending', { count: connection.pending }) : null}
      </p>
      {connection.detail ? (
        <details className="text-xs text-muted-foreground">
          <summary className="w-fit cursor-pointer">{t('detail')}</summary>
          <p className="mt-1 break-words">{t('platformSays', { platform: platformName, detail: connection.detail })}</p>
        </details>
      ) : null}
    </Notice>
  );
}
