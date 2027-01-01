'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Segmented } from '@/components/ui/segmented';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { getJson } from '@/lib/http/get-json';

export type Recipient = { type: 'private' | 'group'; id: string; name: string };
type Peer = { id: string; name: string };
const MANUAL = 'manual';
const NONE = 'none';
const AUTO = 'auto';
const keyOf = (r: Recipient) => `${r.type}:${r.id}`;

/** 从和机器人说过话的人和群里选；不在里面的可以手动填编号 */
export function RecipientPicker({
  bot,
  value,
  optional = false,
  auto,
  label,
  onChange,
}: {
  bot: { id: string; platform: string };
  value: Recipient;
  /** 可以谁都不发 */
  optional?: boolean;
  /** 没选人时有个自动的去处，也可以改成谁都不发 */
  auto?: { label: string; on: boolean; onPick: (on: boolean) => void };
  label?: string;
  onChange: (value: Recipient) => void;
}) {
  const t = useTranslations('RecipientPicker');
  const [peers, setPeers] = useState<Recipient[] | null>(null);
  const [manual, setManual] = useState(false);
  const [round, setRound] = useState(0);
  /** 点刷新后只多出来一个人，那就是刚给机器人发过话的自己 */
  const before = useRef<{ botId: string; keys: Set<string> } | null>(null);
  const choose = useRef(onChange);
  choose.current = value.id ? () => undefined : onChange;

  useEffect(() => {
    let stale = false;
    const query = new URLSearchParams({ platform: bot.platform, bot_id: bot.id });
    setPeers(null);
    setManual(false);
    void Promise.all([
      getJson<{ groups?: Peer[] }>(`/api/chat/groups?${query}`, '').catch(() => ({ groups: [] })),
      getJson<{ contacts?: Peer[] }>(`/api/chat/contacts?${query}`, '').catch(() => ({ contacts: [] })),
    ]).then(([{ groups = [] }, { contacts = [] }]) => {
      if (stale) return;
      const list = [
        ...groups.map(({ id, name }) => ({ type: 'group' as const, id, name })),
        ...contacts.map(({ id, name }) => ({ type: 'private' as const, id, name })),
      ];
      setPeers(list);
      const known = before.current?.botId === bot.id ? before.current.keys : null;
      const fresh = known ? list.filter((p) => !known.has(keyOf(p))) : [];
      if (fresh.length === 1) choose.current(fresh[0]);
      before.current = { botId: bot.id, keys: new Set(list.map(keyOf)) };
    });
    return () => {
      stale = true;
    };
  }, [bot.id, bot.platform, round]);

  // 之前选的人可能已经不在列表里
  const options = peers && value.id && !peers.some((p) => keyOf(p) === keyOf(value)) ? [value, ...peers] : (peers ?? []);
  const none = peers?.length === 0;
  return (
    <div className="space-y-2">
      <Label htmlFor="recipient">{label ?? t('label')}</Label>
      {peers === null || peers.length > 0 || auto ? (
        <Select
          value={manual ? MANUAL : value.id ? keyOf(value) : auto?.on ? AUTO : optional ? NONE : ''}
          disabled={peers === null}
          onValueChange={(key) => {
            setManual(key === MANUAL);
            if (auto && (key === AUTO || key === NONE)) return auto.onPick(key === AUTO);
            const picked = options.find((p) => keyOf(p) === key);
            onChange(picked ?? { type: 'private', id: '', name: '' });
          }}
        >
          <SelectTrigger id="recipient" className={value.id || manual || optional ? undefined : 'text-muted-foreground'}>
            <SelectValue placeholder={t(peers === null ? 'loading' : 'choose')} />
          </SelectTrigger>
          <SelectContent>
            {auto ? <SelectItem value={AUTO}>{auto.label}</SelectItem> : null}
            {optional ? <SelectItem value={NONE}>{t('none')}</SelectItem> : null}
            {options.map((p) => (
              <SelectItem key={keyOf(p)} value={keyOf(p)}>
                {p.type === 'group' ? t('groupName', { name: p.name || p.id }) : p.name || p.id}
              </SelectItem>
            ))}
            <SelectItem value={MANUAL}>{t('manual')}</SelectItem>
          </SelectContent>
        </Select>
      ) : null}
      {peers?.length && !manual && !value.id && !auto?.on ? (
        <p className="text-xs text-muted-foreground">
          {optional ? `${t('nobodyHint')} ` : null}
          {t('missing')}{' '}
          <button type="button" className="font-medium text-brand underline underline-offset-4" onClick={() => setRound(round + 1)}>
            {t('refresh')}
          </button>
        </p>
      ) : null}
      {none && !manual && !auto?.on ? (
        <div className="space-y-3 rounded-xl border border-border bg-sunken p-4 text-sm">
          <p>{t('emptyHint')}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setRound(round + 1)}>
              <RefreshCw aria-hidden />
              {t('refresh')}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setManual(true)}>
              {t('manual')}
            </Button>
          </div>
        </div>
      ) : null}
      {manual ? (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">{t('manualHint')}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Segmented
              label={t('type')}
              value={value.type}
              onChange={(type) => onChange({ ...value, type })}
              options={(['private', 'group'] as const).map((type) => ({ value: type, label: t(type) }))}
            />
            <Input
              id={none ? 'recipient' : 'recipient-id'}
              className="min-w-0 flex-1 basis-40"
              aria-label={t('id')}
              placeholder={t('id')}
              maxLength={200}
              value={value.id}
              onChange={(e) => onChange({ ...value, id: e.target.value, name: '' })}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
