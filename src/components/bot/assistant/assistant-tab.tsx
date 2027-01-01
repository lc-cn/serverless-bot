'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { NotebookPen, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { LocalTime } from '@/components/ui/local-time';
import { Overlay } from '@/components/ui/overlay';
import { ErrorAlert, LoadingBlock } from '@/components/ui/page';
import type { PublicBot } from '@/lib/bots/bot-secrets';
import { getJson, reason } from '@/lib/http/get-json';
import { sendJson } from '@/lib/http/send-json';
import { TimeZoneSelect } from '../../schedule/time-zone';
import { Connect, type Pending } from './connect';
import { ItemList } from './item-list';
import { Terms, type WhichAi } from './terms';
import { TodoList } from './todo-list';
import { TryIt } from './try-it';

export type AssistantState = {
  on: boolean;
  paused: boolean;
  person: { name: string; timezone: string; agreed: boolean; stale: boolean } | null;
  link: Pending | null;
  ai: WhichAi;
  /** 哪几样已经做好了 */
  ready: { todo: boolean; note: boolean };
  /** 最近一条提醒没发出去 */
  trouble: { at: number; unsure: boolean } | null;
};

const POLL_MS = 3_000;

/** 主人自己用的助手：连账号、同意，然后是要做的和记下的 */
export function AssistantTab({ bot, platformName, username, active, canEdit }: { bot: PublicBot; platformName: string; /** Telegram 机器人的用户名，知道了才能直接打开 */ username?: string; active: boolean; canEdit: boolean }) {
  const t = useTranslations('Assistant');
  const url = `/api/bots/${encodeURIComponent(bot.id)}/assistant`;
  const [state, setState] = useState<AssistantState | null>(null);
  const [error, setError] = useState('');
  const [moving, setMoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  /** 删过、试过几次：两块内容要重新读 */
  const [wiped, setWiped] = useState(0);

  const load = useCallback(async () => {
    try {
      setState(await getJson<AssistantState>(url, t('loadFailed')));
      setError('');
    } catch (e) {
      setError(reason(e, t('loadFailed')));
    }
  }, [url, t]);
  useEffect(() => {
    if (active) void load();
  }, [active, load]);
  // 等他在聊天软件里发码
  const waiting = active && Boolean(state?.link && !state.link.peer);
  useEffect(() => {
    if (!waiting) return;
    const check = () => void (document.hidden || load());
    const timer = setInterval(check, POLL_MS);
    // 从聊天软件切回来马上看一次
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [waiting, load]);

  const change = async (method: 'PATCH' | 'DELETE', body?: object, query = '') => {
    setBusy(true);
    const ok = await sendJson(url + query, method, body, t('failed'));
    await load();
    setBusy(false);
    return ok !== null;
  };

  if (!state) return error ? <ErrorAlert error={error} /> : <LoadingBlock label={t('loading')} />;
  const { person, link, ai } = state;
  const connected = person && !person.stale;
  if (!connected || moving || link) {
    return (
      <Connect
        url={url}
        bot={bot}
        platformName={platformName}
        username={username}
        link={link}
        stale={Boolean(person?.stale)}
        agreed={Boolean(person?.agreed)}
        ai={ai}
        canEdit={canEdit}
        onChanged={load}
        onDone={() => setMoving(false)}
        onCancel={connected ? () => setMoving(false) : undefined}
      />
    );
  }
  if (!person.agreed) return <Agree ai={ai} platformName={platformName} platform={bot.platform} busy={busy || !canEdit} onAgree={() => void change('PATCH', { agree: true })} />;

  const remove = async (unlink: boolean) => {
    if (!(await change('DELETE', undefined, unlink ? '?unlink=1' : ''))) return;
    setAsking(false);
    setWiped((n) => n + 1);
  };
  return (
    <div className="space-y-4">
      {state.paused ? <Warning>{t('paused')}</Warning> : null}
      {state.trouble ? (
        <Warning>
          {t(state.trouble.unsure ? 'unsure' : 'trouble')} <LocalTime value={state.trouble.at} zone={person.timezone} />
        </Warning>
      ) : null}
      {ai ? null : <Warning>{t('noAi')}</Warning>}
      {state.ready.todo && canEdit && !state.paused ? (
        <TryIt botId={bot.id} platformName={platformName} chatLink={username ? `https://t.me/${username}` : undefined} notes={state.ready.note} onDone={() => setWiped((n) => n + 1)} />
      ) : null}
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <TodoList key={`todo.${wiped}.${person.timezone}`} url={url} zone={person.timezone} active={active} canEdit={canEdit} />
        <ItemList key={`note.${wiped}`} url={url} kind="note" icon={NotebookPen} zone={person.timezone} active={active} canEdit={canEdit} />
      </div>
      <Card className="flex flex-row flex-wrap items-center gap-x-4 gap-y-3 p-4 text-sm">
        <p className="min-w-0 flex-1 basis-40 truncate">{person.name ? t('connectedAs', { name: person.name }) : t('connected')}</p>
        {canEdit ? (
          <>
            <TimeZoneSelect value={person.timezone} onChange={(timezone) => void change('PATCH', { timezone })} />
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setMoving(true)}>
                {t('move')}
              </Button>
              <Button type="button" size="sm" variant="danger-text" disabled={busy} onClick={() => setAsking(true)}>
                {t('wipe')}
              </Button>
            </div>
          </>
        ) : null}
      </Card>
      <Overlay isOpen={asking} onClose={() => setAsking(false)} title={t('wipeTitle')}>
        <div className="space-y-5">
          <p className="text-sm">{t('wipeAbout')}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={() => setAsking(false)}>
              {t('cancel')}
            </Button>
            <Button type="button" variant="danger-text" disabled={busy} onClick={() => void remove(true)}>
              {t('unlink')}
            </Button>
            <Button type="button" variant="destructive" disabled={busy} onClick={() => void remove(false)}>
              {t('wipe')}
            </Button>
          </div>
        </div>
      </Overlay>
    </div>
  );
}

const Warning = ({ children }: { children: React.ReactNode }) => (
  <Card className="flex flex-row items-start gap-3 p-4 text-sm" role="status">
    <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
    <p className="min-w-0 flex-1">{children}</p>
  </Card>
);

/** 连上了还没同意的。平时在点“是我”时一起同意 */
function Agree({ ai, platform, platformName, busy, onAgree }: { ai: WhichAi; platform: string; platformName: string; busy: boolean; onAgree: () => void }) {
  const t = useTranslations('Assistant.agree');
  return (
    <Card className="max-w-2xl gap-4 p-5">
      <div>
        <h2 className="text-base font-semibold">{t('title')}</h2>
        <p className="text-sm text-muted-foreground">{t('hint')}</p>
      </div>
      <Terms ai={ai} platform={platform} platformName={platformName} />
      <div>
        <Button type="button" className="max-sm:w-full" disabled={busy} onClick={onAgree}>
          {t('submit')}
        </Button>
      </div>
    </Card>
  );
}
