'use client';

import { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, Pause, Play } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { FormField } from '@/core/adapter';
import { useRouter } from '@/i18n/navigation';
import type { PublicBot } from '@/lib/bots/bot-secrets';
import type { BotFailure } from '@/lib/bots/failure-alert';
import { sendJson } from '@/lib/http/send-json';
import { AddressNotice, TelegramNotice, useTelegramConnection, WebhookAddress } from './bot-connection';
import { BotEditForm } from './bot-edit-form';
import { BotSettingsForm } from './bot-settings-form';
import { BotStats } from './bot-stats';
import { ChatPanel } from './chat-panel';
import { DeleteBot } from './delete-bot';
import { FailureNotice } from './failure-notice';
import type { BotFlow } from './bot-flows';
import { ReplyEditor, type ReplyEditorHandle } from './reply-editor';
import type { ReplyOptions } from './reply-fields';
import { RunLog } from './run-log';

const TABS = ['reply', 'chat', 'log', 'settings'] as const;
export type BotTab = (typeof TABS)[number];

export function BotHomeClient({
  bot,
  platformName,
  fields,
  reached,
  token,
  failure,
  replyOptions,
  flows,
  canEdit,
  canEditReplies,
  canDelete,
  initialTab,
}: {
  bot: PublicBot;
  platformName: string;
  fields: FormField[];
  /** 平台已经能把消息发过来；Telegram 由接入时自动完成 */
  reached: boolean;
  /** 微信公众号要和地址一起填的 Token，填好以后不再给出 */
  token?: string;
  failure: BotFailure | null;
  replyOptions: ReplyOptions;
  flows: BotFlow[];
  canEdit: boolean;
  canEditReplies: boolean;
  canDelete: boolean;
  initialTab: BotTab;
}) {
  const t = useTranslations('BotHomeClient');
  const router = useRouter();
  const [tab, setTab] = useState<BotTab>(initialTab);
  /** 打开过的标签留在页面上，切走再回来，没保存的内容还在 */
  const [opened, setOpened] = useState<BotTab[]>(['reply', initialTab]);
  const [switching, setSwitching] = useState(false);
  const editor = useRef<ReplyEditorHandle>(null);
  const isTelegram = bot.platform === 'telegram';
  const telegram = useTelegramConnection(bot.id, isTelegram && bot.enabled);

  const setEnabled = async (enabled: boolean) => {
    setSwitching(true);
    // 刚写好还没保存就点开始，先保存
    if (!enabled || !editor.current || (await editor.current.save())) {
      const saved = await sendJson(`/api/adapters/${bot.platform}/bots/${bot.id}`, 'PUT', { enabled }, t('switchFailed'));
      if (saved) router.refresh();
    }
    setSwitching(false);
  };

  const changeTab = (next: string) => {
    setTab(next as BotTab);
    setOpened((list) => [...list, next as BotTab]);
    // 刷新或分享链接时停在同一页
    window.history.replaceState(null, '', next === 'reply' ? window.location.pathname : `?tab=${next}`);
  };

  const keep = (key: BotTab) =>
    opened.includes(key) ? { forceMount: true as const, className: 'data-[state=inactive]:hidden' } : {};
  const state = !reached ? 'address' : bot.enabled ? 'on' : 'off';
  const showStart = canEdit && !bot.enabled;
  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1 basis-60">
          <div className="flex min-w-0 items-center gap-2.5">
            <h1 className="min-w-0 truncate text-2xl font-semibold">{bot.name}</h1>
            <Badge variant={state === 'on' ? 'success' : state === 'address' ? 'warning' : 'secondary'}>{t(`state.${state}`)}</Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            {bot.name === platformName ? null : platformName}
            {telegram.connection?.username ? (
              <>
                {' · '}
                <a
                  href={`https://t.me/${telegram.connection.username}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-brand underline-offset-4 hover:underline"
                >
                  @{telegram.connection.username}
                </a>
              </>
            ) : null}
          </p>
        </div>
        {canEdit ? (
          <Button type="button" variant={bot.enabled ? 'outline' : 'default'} disabled={switching} onClick={() => void setEnabled(!bot.enabled)}>
            {switching ? <Loader2 className="animate-spin" aria-hidden /> : bot.enabled ? <Pause aria-hidden /> : <Play aria-hidden />}
            {t(bot.enabled ? 'stop' : 'start')}
          </Button>
        ) : null}
      </header>

      {!reached ? (
        <AddressNotice platform={bot.platform} platformName={platformName} botId={bot.id} token={token} />
      ) : (
        <TelegramNotice {...telegram} canEdit={canEdit} />
      )}
      {failure ? <FailureNotice failure={failure} /> : null}

      <Tabs value={tab} onValueChange={changeTab}>
        <TabsList>
          {TABS.map((key) => (
            <TabsTrigger key={key} value={key}>
              {t(`tab.${key}`)}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="reply" {...keep('reply')}>
          <ReplyEditor ref={editor} bot={bot} flows={flows} options={replyOptions} canEdit={canEditReplies} primary={!showStart} />
        </TabsContent>
        <TabsContent value="chat" {...keep('chat')}>
          <ChatPanel platform={bot.platform} botId={bot.id} canSend={canEdit} />
        </TabsContent>
        <TabsContent value="log" className="space-y-4">
          <BotStats botId={bot.id} />
          <RunLog query={new URLSearchParams({ platform: bot.platform, bot_id: bot.id }).toString()} />
        </TabsContent>
        <TabsContent value="settings" {...keep('settings')}>
          <div className="max-w-3xl space-y-4">
            <BotSettingsForm bot={bot} canEdit={canEdit} />
            {canEdit ? (
              <BotEditForm bot={bot} fields={fields}>
                {isTelegram || !reached ? null : <WebhookAddress platform={bot.platform} botId={bot.id} />}
              </BotEditForm>
            ) : null}
            {canDelete ? <DeleteBot bot={bot} /> : null}
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
