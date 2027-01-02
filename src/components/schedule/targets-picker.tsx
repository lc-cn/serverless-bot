'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Bell, Loader2, Send, User, Users, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Segmented } from '@/components/ui/segmented';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { groupHookKind } from '@/lib/bots/hook-notice';
import { canBroadcastToPeople, canPush } from '@/lib/bots/platform-abilities';
import { getJson } from '@/lib/http/get-json';
import { sendJson } from '@/lib/http/send-json';
import { keyOfTarget, MAX_TARGETS, type PublicTarget } from '@/lib/notices/target-rules';

/** 刚填的群地址带 address，保存以后只剩名字 */
export type PickedTarget = PublicTarget & { address?: string };
type Peer = { id: string; name: string };
type Cost = { cost: number; unsure: boolean; left: number | null };
const MANUAL = 'manual';
const HOOK = 'hook';
const ICON = { private: User, group: Users, hook: Bell } as const;

/** 选几个群或人，也可以填飞书、企业微信、钉钉的群。每个都能单独试发 */
export function TargetsPicker({
  bot,
  value,
  onChange,
  test,
}: {
  bot: { id: string; platform: string };
  value: PickedTarget[];
  onChange: (value: PickedTarget[]) => void;
  /** 试发：ready 是内容写好了，body 连同选中的收件人一起交给 url */
  test?: { url: string; body: object; ready: boolean; /** 没写好的是什么，不填就是内容 */ why?: string };
}) {
  const t = useTranslations('TargetsPicker');
  const [peers, setPeers] = useState<PickedTarget[] | null>(null);
  const [round, setRound] = useState(0);
  const [adding, setAdding] = useState<typeof MANUAL | typeof HOOK | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  /** 只有一种能选时直接打开，不抢光标 */
  const [opened, setOpened] = useState(false);
  const push = canPush(bot.platform);
  const people = canBroadcastToPeople(bot.platform);

  useEffect(() => {
    let stale = false;
    setPeers(null);
    setAdding(null);
    if (!push) {
      setAdding(HOOK);
      setOpened(true);
      return void setPeers([]);
    }
    const query = new URLSearchParams({ platform: bot.platform, bot_id: bot.id });
    void Promise.all([
      getJson<{ groups?: Peer[] }>(`/api/chat/groups?${query}`, '').catch(() => ({ groups: [] })),
      // Discord 不许主动私信没同意的人，只能选频道
      people ? getJson<{ contacts?: Peer[] }>(`/api/chat/contacts?${query}`, '').catch(() => ({ contacts: [] })) : { contacts: [] },
    ]).then(([{ groups = [] }, { contacts = [] }]) => {
      if (stale) return;
      setPeers([...groups.map(({ id, name }) => ({ type: 'group' as const, id, name })), ...contacts.map(({ id, name }) => ({ type: 'private' as const, id, name }))]);
    });
    return () => {
      stale = true;
    };
  }, [bot.id, bot.platform, push, people, round]);

  const chosen = new Set(value.map(keyOfTarget));
  const options = (peers ?? []).filter((p) => !chosen.has(keyOfTarget(p)));
  const full = value.length >= MAX_TARGETS;
  const nameOf = (x: PickedTarget) => x.name || (x.type === 'hook' ? t('defaultHook') : x.id);
  const add = (target: PickedTarget) => {
    setAdding(null);
    if (!chosen.has(keyOfTarget(target))) onChange([...value, target]);
  };
  const tryOne = async (target: PickedTarget) => {
    if (!test?.ready) return void toast.error(test?.why ?? t('needText'));
    setTesting(keyOfTarget(target));
    const { type, id, name, address } = target;
    const to = type === 'hook' && address ? { type, name, address } : { type, id, name };
    if (await sendJson(test.url, 'POST', { ...test.body, botId: bot.id, to }, t('testFailed'))) toast.success(t('tested', { name: nameOf(target) }));
    setTesting(null);
  };

  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <Label htmlFor="targets-add">{t('label')}</Label>
        {value.length > 1 ? <span className="text-xs text-muted-foreground">{t('count', { count: value.length, max: MAX_TARGETS })}</span> : null}
      </div>
      {value.length ? (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {value.map((target) => {
            const Icon = ICON[target.type];
            const key = keyOfTarget(target);
            return (
              <li key={key} className="flex items-center gap-2 py-1.5 pl-3 pr-1.5 text-sm">
                <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 flex-1 truncate">{nameOf(target)}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{t(target.type)}</span>
                {test ? (
                  <Button type="button" variant="ghost" size="sm" disabled={testing !== null} aria-label={t('testTo', { name: nameOf(target) })} title={t('testTo', { name: nameOf(target) })} onClick={() => void tryOne(target)}>
                    {testing === key ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />}
                    {t('test')}
                  </Button>
                ) : null}
                <Button type="button" variant="ghost" size="icon-sm" aria-label={t('remove', { name: nameOf(target) })} title={t('remove', { name: nameOf(target) })} onClick={() => onChange(value.filter((x) => x !== target))}>
                  <X />
                </Button>
              </li>
            );
          })}
        </ul>
      ) : null}
      {full ? (
        <p className="text-xs text-muted-foreground">{t('full', { max: MAX_TARGETS })}</p>
      ) : adding && !(opened && value.length) ? (
        adding === HOOK ? <HookFields quiet={opened} onAdd={add} onCancel={() => setAdding(null)} /> : <ManualFields groupsOnly={!people} onAdd={add} onCancel={() => setAdding(null)} />
      ) : (
        <Select
          value=""
          disabled={peers === null}
          onValueChange={(key) => {
            setOpened(false);
            if (key === MANUAL || key === HOOK) return setAdding(key);
            const picked = options.find((p) => keyOfTarget(p) === key);
            if (picked) add(picked);
          }}
        >
          <SelectTrigger id="targets-add" className="text-muted-foreground">
            <SelectValue placeholder={t(peers === null ? 'loading' : value.length ? 'addMore' : 'add')} />
          </SelectTrigger>
          <SelectContent className="max-h-72">
            {options.map((p) => (
              <SelectItem key={keyOfTarget(p)} value={keyOfTarget(p)}>
                {p.type === 'group' ? t('groupName', { name: p.name || p.id }) : p.name || p.id}
              </SelectItem>
            ))}
            <SelectItem value={HOOK}>{t('hookAdd')}</SelectItem>
            {push ? <SelectItem value={MANUAL}>{t('manual')}</SelectItem> : null}
          </SelectContent>
        </Select>
      )}
      {bot.platform === 'line' ? <LineCost botId={bot.id} value={value} /> : null}
      {push && !full && !adding && peers ? (
        <p className="text-xs text-muted-foreground">
          {people ? null : `${t('discord')} `}
          {t(bot.platform === 'discord' ? 'missingDiscord' : 'missing')}{' '}
          <button type="button" className="font-medium text-brand underline underline-offset-4" onClick={() => setRound(round + 1)}>
            {t('refresh')}
          </button>
        </p>
      ) : null}
    </div>
  );
}

/** LINE 按收到的人数扣条数，选好以后说清楚这样发一次用几条、够不够 */
function LineCost({ botId, value }: { botId: string; value: PickedTarget[] }) {
  const t = useTranslations('TargetsPicker');
  const groups = value.filter((x) => x.type === 'group').map((x) => x.id);
  const people = value.filter((x) => x.type === 'private').length;
  const query = new URLSearchParams(groups.map((id) => ['group', id])).toString();
  const some = groups.length + people > 0;
  const [found, setFound] = useState<Cost | null>(null);
  useEffect(() => {
    let stale = false;
    setFound(null);
    if (some) void getJson<Cost>(`/api/bots/${encodeURIComponent(botId)}/push-cost?${query}`, '').then((x) => void (stale || setFound(x)), () => undefined);
    return () => {
      stale = true;
    };
  }, [botId, query, some]);
  if (!found || found.cost + people === 0) return <p className="text-xs text-muted-foreground">{t('line')}</p>;
  const cost = found.cost + people;
  const short = found.left !== null && found.left < cost;
  return (
    <p className={short ? 'text-xs text-warning' : 'text-xs text-muted-foreground'}>
      {[t('lineCost', { cost }), found.unsure ? t('lineUnsure') : '', found.left === null ? '' : t(short ? 'lineShort' : 'lineLeft', { left: found.left })].filter(Boolean).join(' ')}
    </p>
  );
}

const Actions = ({ ready, onAdd, onCancel }: { ready: boolean; onAdd: () => void; onCancel: () => void }) => {
  const t = useTranslations('TargetsPicker');
  return (
    <div className="flex gap-2">
      <Button type="button" size="sm" disabled={!ready} onClick={onAdd}>
        {t('confirm')}
      </Button>
      <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
        {t('cancel')}
      </Button>
    </div>
  );
};

/** 在这几格里按回车是“加上”，不是保存整张表 */
const onEnter = (ready: boolean, run: () => void) => (e: React.KeyboardEvent) => {
  if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
  e.preventDefault();
  if (ready) run();
};

function ManualFields({ groupsOnly, onAdd, onCancel }: { groupsOnly: boolean; onAdd: (target: PickedTarget) => void; onCancel: () => void }) {
  const t = useTranslations('TargetsPicker');
  const [type, setType] = useState<'group' | 'private'>('group');
  const [id, setId] = useState('');
  const ready = Boolean(id.trim());
  const add = () => onAdd({ type, id: id.trim(), name: '' });
  return (
    <div className="space-y-3 rounded-xl border border-border bg-sunken p-3">
      <div className="flex flex-wrap items-center gap-2">
        {groupsOnly ? null : <Segmented label={t('type')} value={type} onChange={setType} options={(['group', 'private'] as const).map((x) => ({ value: x, label: t(x) }))} />}
        <Input autoFocus id="targets-add" className="min-w-0 flex-1 basis-40" aria-label={t('id')} placeholder={t('id')} maxLength={200} value={id} onChange={(e) => setId(e.target.value)} onKeyDown={onEnter(ready, add)} />
      </div>
      <Actions ready={ready} onAdd={add} onCancel={onCancel} />
    </div>
  );
}

function HookFields({ quiet, onAdd, onCancel }: { quiet?: boolean; onAdd: (target: PickedTarget) => void; onCancel: () => void }) {
  const t = useTranslations('TargetsPicker');
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const kind = groupHookKind(address);
  const bad = Boolean(address.trim()) && !kind;
  // id 只在这一页里用来分清是哪一个，保存时换成新的
  const add = () => onAdd({ type: 'hook', id: crypto.randomUUID(), name: name.trim() || t('defaultHook'), address: address.trim() });
  return (
    <div className="space-y-3 rounded-xl border border-border bg-sunken p-3">
      <Input autoFocus={!quiet} id="targets-add" inputMode="url" autoComplete="off" aria-label={t('hookUrl')} placeholder={t('hookUrl')} maxLength={500} value={address} aria-invalid={bad} onChange={(e) => setAddress(e.target.value)} onKeyDown={onEnter(Boolean(kind), add)} />
      <Input aria-label={t('hookName')} placeholder={t('hookName')} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={onEnter(Boolean(kind), add)} />
      <p className={bad ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>{t(bad ? 'hookBad' : kind === 'dingtalk' ? 'dingtalk' : 'hookHint')}</p>
      <Actions ready={Boolean(kind)} onAdd={add} onCancel={onCancel} />
    </div>
  );
}
