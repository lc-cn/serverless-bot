'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/ui/copy-button';
import { errorText } from '@/lib/http/api-wire-error';
import type { BotConnection as Connection } from '@/lib/bots/telegram-connect';
import { useWebhookUrl } from './use-webhook-url';

/** 需要在平台后台填写接收地址的平台，说明填在哪里 */
const WHERE_KEYS = ['discord', 'qq', 'wechat_mp'] as const;

function WebhookAddress({ platform, botId }: { platform: string; botId: string }) {
  const t = useTranslations('BotConnection');
  const url = useWebhookUrl(platform, botId);
  const where = WHERE_KEYS.find((key) => key === platform);
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">{where ? t(`where.${where}`) : t('where.other')}</p>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 break-all rounded-md bg-muted p-2 text-xs sm:text-sm">{url}</code>
        <CopyButton text={url} label={t('copyAddress')} />
      </div>
    </div>
  );
}

function TelegramStatus({ botId, enabled, canEdit }: { botId: string; enabled: boolean; canEdit: boolean }) {
  const t = useTranslations('BotConnection');
  const [connection, setConnection] = useState<Connection | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(enabled);

  const load = useCallback(
    async (method: 'GET' | 'POST') => {
      setBusy(true);
      setError('');
      try {
        const res = await fetch(`/api/adapters/telegram/bots/${botId}/connection`, { method });
        const data = await res.json().catch(() => null);
        if (res.ok) setConnection(data?.connection ?? null);
        else setError(errorText(data, t('checkFailed')));
      } catch {
        setError(t('checkFailed'));
      } finally {
        setBusy(false);
      }
    },
    [botId, t],
  );

  useEffect(() => {
    if (enabled) void load('GET');
  }, [enabled, load]);

  if (!enabled) return <p className="text-sm text-muted-foreground">{t('botDisabled')}</p>;

  const connected = connection?.state === 'connected';
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {busy ? (
          <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label={t('checking')} />
        ) : connection ? (
          <Badge variant={connected ? 'success' : 'secondary'}>{t(`state.${connection.state}`)}</Badge>
        ) : null}
        {connection?.username ? (
          <a
            href={`https://t.me/${connection.username}`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm font-medium text-primary underline-offset-4 hover:underline"
          >
            @{connection.username}
          </a>
        ) : null}
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => load('GET')}>
          {t('check')}
        </Button>
        {canEdit && connection && !connected ? (
          <Button type="button" size="sm" disabled={busy} onClick={() => load('POST')}>
            {t('reconnect')}
          </Button>
        ) : null}
      </div>
      {connection && !busy ? (
        <p className="text-sm text-muted-foreground">{t(`hint.${connection.state}`)}</p>
      ) : null}
      {connection?.detail ? (
        <p className="break-words text-sm text-destructive">{t('platformSays', { detail: connection.detail })}</p>
      ) : null}
      {connection?.pending ? (
        <p className="text-sm text-muted-foreground">{t('pending', { count: connection.pending })}</p>
      ) : null}
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}

/** 机器人有没有接通：Telegram 可以直接查，其他平台给出要填写的地址 */
export function BotConnection({
  platform,
  botId,
  enabled,
  canEdit,
}: {
  platform: string;
  botId: string;
  enabled: boolean;
  canEdit: boolean;
}) {
  return platform === 'telegram' ? (
    <TelegramStatus botId={botId} enabled={enabled} canEdit={canEdit} />
  ) : (
    <WebhookAddress platform={platform} botId={botId} />
  );
}
