'use client';

import { useCallback, useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Bell, Check, Pencil, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Overlay } from '@/components/ui/overlay';
import { ErrorAlert, LoadingBlock } from '@/components/ui/page';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { repeatOf, sayRepeat, type Repeating } from '@/lib/assistant/todo/repeat';
import { addDays, localOf, sayDate, sayTime } from '@/lib/assistant/todo/time';
import { getJson, reason } from '@/lib/http/get-json';
import { sendJson } from '@/lib/http/send-json';
import { daysOf, REPEATS, type ScheduleTime } from '@/lib/shared/schedule-time';
import { TimeFields, TimeOfDay } from '../../schedule/time-fields';
import { SettingsGroup } from '../settings-group';

type Nag = 'once' | 'off' | 'on';
type Todo = { id: string; text: string | null; repeat: unknown; anchorDay: number | null; occurrenceAt: number | null; at: number | null; nextAt: number | null; /** 他说过晚点叫，到这时再叫 */ again: number | null; nag: Nag; seq: number };

const NAGS: Nag[] = ['once', 'off', 'on'];
/** 提醒按小时重复太吵 */
const KINDS = REPEATS.filter((x) => x !== 'hourly');

/** 要做的：聊天里设，这里能改、能做完、能删 */
export function TodoList({ url, zone, active, canEdit }: { url: string; zone: string; active: boolean; canEdit: boolean }) {
  const t = useTranslations('Assistant.todo');
  const c = useTranslations('Assistant');
  const zh = useLocale().startsWith('zh');
  const [data, setData] = useState<{ items: Todo[]; total: number; /** 读到的时候是几点 */ now: number } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  /** 点了删除，或者还没到时间就点了做完：先问一句 */
  const [asking, setAsking] = useState<{ id: string; what: 'done' | 'delete' } | null>(null);
  const [editing, setEditing] = useState<Todo | null>(null);

  const load = useCallback(async (): Promise<Todo[] | null> => {
    try {
      const read = await getJson<{ items: Todo[]; total: number }>(`${url}/items?kind=todo`, c('loadFailed'));
      setData({ ...read, now: Date.now() });
      setError('');
      return read.items;
    } catch (e) {
      setError(reason(e, c('loadFailed')));
      return null;
    }
  }, [url, c]);
  // 每次切回来都重新读：刚才可能在聊天里加了
  useEffect(() => {
    if (!active) return;
    void load();
    const back = () => void (document.hidden || load());
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [active, load]);

  /** 不成也重新读：多半是刚在聊天里改过 */
  const change = async (id: string, method: 'PATCH' | 'DELETE', body?: object) => {
    setBusy(id);
    const ok = await sendJson(`${url}/items/${encodeURIComponent(id)}`, method, body, c('failed'));
    const fresh = await load();
    // 没存成的留着填好的内容，照最新的再存一次；已经没有了就关上
    if (ok === null && fresh) setEditing((old) => old && (fresh.find((x) => x.id === old.id) ?? null));
    setBusy('');
    setAsking(null);
    return ok !== null;
  };

  const question = (x: Todo, what: 'done' | 'delete') => {
    if (what === 'delete') return x.repeat ? t('askDeleteRepeat') : t('askDelete');
    const when = x.occurrenceAt === null ? '' : sayTime(x.occurrenceAt, zone, data?.now ?? 0, zh);
    return when ? (x.repeat ? t('askSkip', { when }) : t('askDone', { when })) : t('askDoneNoTime');
  };

  return (
    <SettingsGroup icon={Bell} title={t('title')} hint={t('hint')}>
      {error ? <ErrorAlert error={error} /> : null}
      {!data ? (
        error ? null : <LoadingBlock label={c('loading')} />
      ) : data.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('empty')}</p>
      ) : (
        <ul className="divide-y divide-border">
          {data.items.map((x) => {
            const name = x.text ?? '';
            return (
              <li key={x.id} className="flex flex-wrap items-start gap-x-3 gap-y-2 py-2.5 first:pt-0 last:pb-0">
                <div className="min-w-0 flex-1">
                  <p className="text-sm break-words whitespace-pre-wrap">{x.text ?? c('unreadable')}</p>
                  <When item={x} zone={zone} now={data.now} zh={zh} />
                </div>
                {canEdit && asking?.id !== x.id ? (
                  <div className="flex shrink-0 gap-1.5">
                    <Button type="button" size="icon" variant="ghost" disabled={busy !== ''} aria-label={t('doneItem', { name })} title={t('done')} onClick={() => (isDue(x, data.now) ? void change(x.id, 'PATCH', { seq: x.seq, done: true }) : setAsking({ id: x.id, what: 'done' }))}>
                      <Check aria-hidden />
                    </Button>
                    <Button type="button" size="icon" variant="ghost" disabled={busy !== ''} aria-label={t('editItem', { name })} title={t('edit')} onClick={() => setEditing(x)}>
                      <Pencil aria-hidden />
                    </Button>
                    <Button type="button" size="icon" variant="ghost" disabled={busy !== ''} aria-label={c('deleteItem', { name })} title={c('delete')} onClick={() => setAsking({ id: x.id, what: 'delete' })}>
                      <Trash2 aria-hidden />
                    </Button>
                  </div>
                ) : null}
                {canEdit && asking?.id === x.id ? (
                  <div className="flex w-full flex-wrap items-center gap-2" role="group" aria-label={name}>
                    <p className="min-w-0 flex-1 basis-48 text-sm">{question(x, asking.what)}</p>
                    <div className="ml-auto flex gap-2">
                      <Button type="button" size="sm" variant="outline" autoFocus disabled={busy !== ''} onClick={() => setAsking(null)}>
                        {c('cancel')}
                      </Button>
                      {asking.what === 'delete' ? (
                        <Button type="button" size="sm" variant="destructive" disabled={busy !== ''} onClick={() => void change(x.id, 'DELETE')}>
                          {c('delete')}
                        </Button>
                      ) : (
                        <Button type="button" size="sm" disabled={busy !== ''} onClick={() => void change(x.id, 'PATCH', { seq: x.seq, done: true })}>
                          {x.repeat ? t('skip') : t('done')}
                        </Button>
                      )}
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {data && data.total > data.items.length ? <p className="text-xs text-muted-foreground">{c('more', { count: data.total - data.items.length })}</p> : null}
      <Overlay isOpen={editing !== null} onClose={() => setEditing(null)} title={t('editTitle')}>
        {editing ? (
          <Edit
            key={editing.id}
            item={editing}
            zone={zone}
            zh={zh}
            busy={busy !== ''}
            onCancel={() => setEditing(null)}
            onSave={async (body) => {
              if (await change(editing.id, 'PATCH', { seq: editing.seq, ...body })) setEditing(null);
            }}
          />
        ) : null}
      </Overlay>
    </SettingsGroup>
  );
}

/** 到了时间、还没做完的。已经叫完的也算：这台电脑的时间可能慢一点 */
const isDue = (x: Todo, now: number) => x.occurrenceAt !== null && (x.occurrenceAt <= now || (x.at === null && x.nextAt === null));

function When({ item, zone, now, zh }: { item: Todo; zone: string; now: number; zh: boolean }) {
  const t = useTranslations('Assistant.todo');
  const r = repeatOf(item);
  const missed = isDue(item, now);
  const today = localOf(now, zone).date;
  // 叫过没做的，不说过一会儿还要再催的那次，和聊天里一样
  const next = missed ? item.nextAt : item.at;
  return (
    <div className="text-xs text-muted-foreground">
      {missed ? <p className="text-warning">{t('missed', { when: sayTime(item.occurrenceAt!, zone, now, zh) })}{item.again === null ? '' : t('again', { when: sayTime(item.again, zone, now, zh) })}</p> : null}
      {r ? <p>{next === null ? sayRepeat(r, today, zh) : t('next', { rule: sayRepeat(r, today, zh), when: localOf(next, zone).time === r.repeat.time ? sayDate(localOf(next, zone).date, today, zh) : sayTime(next, zone, now, zh) })}</p> : null}
      {!r && next !== null ? <p>{sayTime(next, zone, now, zh)}</p> : null}
      {!r && next === null && !missed ? <p>{t('noTime')}</p> : null}
    </div>
  );
}

/** 常用的重复能在这里改；“每两周”“到哪天为止”这些返回 null，只改几点 */
function toFields(r: Repeating | null, at: number | null, zone: string): ScheduleTime | null {
  const now = localOf(Date.now(), zone);
  const on = at !== null && at > Date.now() ? localOf(at, zone) : { date: addDays(now.date, 1), time: at === null ? '09:00' : localOf(at, zone).time };
  const base: ScheduleTime = { repeat: 'once', time: on.time, weekday: 1, day: 1, date: on.date };
  if (!r) return base;
  const { unit, every, weekdays = [], time, until, from } = r.repeat;
  if (every !== 1 || until) return null;
  if (unit === 'day') return { ...base, repeat: 'daily', time };
  if (unit === 'month') return { ...base, repeat: 'monthly', time, day: r.anchorDay ?? Number(from.slice(8)) };
  if (unit === 'week' && weekdays.join() === '1,2,3,4,5') return { ...base, repeat: 'weekdays', time };
  return unit === 'week' && weekdays.length ? { ...base, repeat: 'weekly', time, weekday: weekdays[0], ...(weekdays.length > 1 ? { days: weekdays } : {}) } : null;
}

function toWhen({ repeat, time, date, weekday, days, day }: ScheduleTime): object {
  if (repeat === 'once') return { date, time };
  return { time, repeat: repeat === 'daily' ? { unit: 'day' } : repeat === 'monthly' ? { unit: 'month', monthDay: day } : { unit: 'week', weekdays: repeat === 'weekdays' ? [1, 2, 3, 4, 5] : daysOf({ weekday, days }) } };
}

function Edit({ item, zone, zh, busy, onSave, onCancel }: { item: Todo; zone: string; zh: boolean; busy: boolean; onSave: (body: object) => Promise<void>; onCancel: () => void }) {
  const t = useTranslations('Assistant.todo');
  const c = useTranslations('Assistant');
  /** 打开时的样子：只交他改过的，不盖掉刚在聊天里改的 */
  const [was] = useState(item);
  const r = repeatOf(item);
  const oldTime = repeatOf(was)?.repeat.time;
  const [first] = useState(() => toFields(r, item.at ?? item.occurrenceAt, zone));
  const [text, setText] = useState(item.text ?? '');
  const [at, setAt] = useState(first);
  const [time, setTime] = useState(r?.repeat.time ?? '09:00');
  const [nag, setNag] = useState(item.nag);
  /** 到点叫过的，框里的时间是新填的，保存就照它再叫 */
  const [called] = useState(() => !r && (item.at === null || item.at <= Date.now()) && item.occurrenceAt !== null);
  const when = at ? (!called && JSON.stringify(at) === JSON.stringify(first) ? null : toWhen(at)) : r && time !== oldTime ? { date: r.repeat.from, time, repeat: { unit: r.repeat.unit, every: r.repeat.every, weekdays: r.repeat.weekdays, monthDay: r.anchorDay ?? undefined, until: r.repeat.until } } : null;
  const body = { ...(text.trim() !== was.text ? { text: text.trim() } : {}), ...(nag !== was.nag ? { nag } : {}), ...(when ? { when } : {}) };
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (Object.keys(body).length) void onSave(body);
        else onCancel();
      }}
    >
      <div className="space-y-2">
        <Label htmlFor="todo-text">{t('what')}</Label>
        <Input id="todo-text" required maxLength={200} value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      <div className="space-y-2">
        <Label htmlFor={at ? 'task-repeat' : undefined}>{t('when')}</Label>
        {at ? (
          <TimeFields at={at} onChange={setAt} timezone={zone} repeats={KINDS} />
        ) : (
          <>
            <TimeOfDay value={time} onChange={setTime} />
            <p className="text-xs text-muted-foreground">{t('rule', { rule: r ? sayRepeat(r, localOf(Date.now(), zone).date, zh) : '' })}</p>
          </>
        )}
      </div>
      <div className="space-y-2">
        <Label htmlFor="todo-nag">{t('nagTitle')}</Label>
        <Select value={nag} onValueChange={(x) => setNag(x as Nag)}>
          <SelectTrigger id="todo-nag" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {NAGS.map((x) => (
              <SelectItem key={x} value={x}>
                {t(`nag.${x}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
          {c('cancel')}
        </Button>
        <Button type="submit" disabled={busy || !text.trim()}>
          {t('save')}
        </Button>
      </div>
    </form>
  );
}
