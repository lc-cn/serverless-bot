'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Info, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { LocalTime } from '@/components/ui/local-time';
import { ErrorAlert, LoadingBlock } from '@/components/ui/page';
import type { PublicBot } from '@/lib/bots/bot-secrets';
import { getJson, reason } from '@/lib/http/get-json';
import { sendJson } from '@/lib/http/send-json';
import { TimeZoneSelect } from '../../schedule/time-zone';
import { usePlatformText } from '../platform-text';
import { useRefresh } from '../use-refresh';
import { Connect, type Pending } from './connect';
import { NoteList } from './note-list';
import { Stopped } from './stopped';
import { Terms, type WhichAi } from './terms';
import { TodoList } from './todo-list';
import { ClawScan } from '../claw-scan';
import { planTry, TryIt } from './try-it';
import { WipeDialog } from './wipe';

export type AssistantState = {
  on: boolean;
  /** 关掉以后还留着几条 */
  kept: { todo: number; note: number } | null;
  paused: boolean;
  person: { name: string; timezone: string; agreed: boolean; stale: boolean } | null;
  link: Pending | null;
  ai: WhichAi;
  /** 哪几样已经做好了 */
  ready: { todo: boolean; note: boolean };
  /** 最近一条提醒没发出去 */
  trouble: { at: number; unsure: boolean } | null;
  /** 微信里送不到时从哪里告诉他；别的平台没有 */
  backup?: { kind: 'chat'; platform: string; name: string } | { kind: 'hook' | 'email' } | null;
};

const POLL_MS = 3_000;

/** 主人自己用的助手：连账号、同意，然后是要做的和记下的。关掉以后只写还留着什么 */
export function AssistantTab({ lost = false, bot, platformName, username, on, active, canEdit }: { /** 个人微信的登录失效了，要重新扫码 */ lost?: boolean; bot: PublicBot; platformName: string; /** Telegram 机器人的用户名，知道了才能直接打开 */ username?: string; on: boolean; active: boolean; canEdit: boolean }) {
  const t = useTranslations('Assistant');
  const url = `/api/bots/${encodeURIComponent(bot.id)}/assistant`;
  const [state, setState] = useState<AssistantState | null>(null);
  const [error, setError] = useState('');
  const [moving, setMoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  /** 删过、试过几次：两块内容要重新读 */
  const [wiped, setWiped] = useState(0);

  // 左边菜单和概览上写着连没连好
  const refresh = useRefresh();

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
    if (ok !== null) refresh();
    setBusy(false);
    return ok !== null;
  };

  const remove = async (unlink: boolean) => {
    if (!(await change('DELETE', undefined, unlink ? '?unlink=1' : ''))) return;
    setAsking(false);
    setWiped((n) => n + 1);
  };
  const dialog = <WipeDialog isOpen={asking} busy={busy} onClose={() => setAsking(false)} onWipe={(unlink) => void remove(unlink)} />;

  const isClaw = bot.platform === 'wechat_claw';

  // 从没用过的，只有下面那个“打开”
  if (!state) return error ? <ErrorAlert error={error} /> : on ? <LoadingBlock label={t('loading')} /> : null;
  const { person, link, ai, kept } = state;
  if (!on) {
    return person && kept ? (
      <>
        <Stopped key={wiped} url={url} zone={person.timezone} stale={person.stale} kept={kept} active={active} canEdit={canEdit} busy={busy} onWipe={() => setAsking(true)} onHide={() => void load()} />
        {dialog}
      </>
    ) : null;
  }
  const connected = person && !person.stale;
  if (isClaw && canEdit && (!connected || moving || lost)) {
    const done = () => {
      setMoving(false);
      // 重新扫过也要他先说一句，微信才让发
      planTry(bot.id);
      void load();
      refresh();
    };
    return (
      <Card className="max-w-2xl gap-4 p-5">
        <h2 className="text-base font-semibold">{t(moving ? 'claw.move' : 'claw.lost')}</h2>
        <ClawScan onDone={done} />
        {moving ? (
          <div>
            <Button type="button" variant="outline" onClick={() => setMoving(false)}>
              {t('cancel')}
            </Button>
          </div>
        ) : null}
      </Card>
    );
  }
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
        onDone={() => {
          setMoving(false);
          refresh();
        }}
        onCancel={connected ? () => setMoving(false) : undefined}
      />
    );
  }
  if (!person.agreed) return <Agree ai={ai} platformName={platformName} platform={bot.platform} busy={busy || !canEdit} onAgree={() => void change('PATCH', { agree: true })} />;

  return (
    <div className="space-y-4">
      {state.paused ? <Warning>{t('paused')}</Warning> : null}
      {state.trouble ? (
        <Warning>
          {t(isClaw ? (state.trouble.unsure ? 'claw.unsure' : 'claw.trouble') : state.trouble.unsure ? 'unsure' : 'trouble')} <LocalTime value={state.trouble.at} zone={person.timezone} />
        </Warning>
      ) : null}
      {ai ? null : <Warning>{t(isClaw ? 'claw.noAi' : 'noAi')}</Warning>}
      {isClaw ? <ClawLimits backup={state.backup} /> : null}
      {state.ready.todo && canEdit && !state.paused ? (
        <TryIt botId={bot.id} platformName={platformName} chatLink={username ? `https://t.me/${username}` : undefined} notes={state.ready.note} onDone={() => setWiped((n) => n + 1)} />
      ) : null}
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <TodoList key={`todo.${wiped}.${person.timezone}`} url={url} zone={person.timezone} active={active} canEdit={canEdit} />
        <NoteList key={`note.${wiped}`} url={url} zone={person.timezone} active={active} canEdit={canEdit} />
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
            <p className="basis-full text-muted-foreground">{t('zoneHint')}</p>
          </>
        ) : null}
      </Card>
      {dialog}
    </div>
  );
}

const Warning = ({ children }: { children: React.ReactNode }) => (
  <Card className="flex flex-row items-start gap-3 p-4 text-sm" role="status">
    <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
    <p className="min-w-0 flex-1">{children}</p>
  </Card>
);

/** 微信的限制，和送不到时怎么办 */
function ClawLimits({ backup }: { backup: AssistantState['backup'] }) {
  const t = useTranslations('Assistant.claw');
  const text = usePlatformText();
  return (
    <Card className="flex flex-row items-start gap-3 p-4 text-sm">
      {backup ? <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden /> : <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />}
      <p className="min-w-0 flex-1">
        {t('limits')} {!backup ? t('noBackup') : backup.kind === 'chat' ? t('backupChat', { platform: text.name(backup.platform, PLATFORM[backup.platform] ?? backup.platform), name: backup.name }) : t(backup.kind === 'hook' ? 'backupHook' : 'backupEmail')}
      </p>
    </Card>
  );
}
const PLATFORM: Record<string, string> = { telegram: 'Telegram', qq: 'QQ', discord: 'Discord', line: 'LINE' };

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
