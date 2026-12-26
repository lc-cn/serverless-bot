'use client';

import { useEffect, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { Loader2, Link2, UserPlus, Users, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/ui/copy-button';
import { Input } from '@/components/ui/input';
import { getJson } from '@/lib/http/get-json';
import { sendJson } from '@/lib/http/send-json';
import { SettingsGroup } from './settings-group';

type Member = { id: string; name: string };

/** 请同事一起接待。改了马上生效，不用点保存 */
export function TeamSettings({ botId }: { botId: string }) {
  const t = useTranslations('Team');
  const locale = useLocale();
  const format = useFormatter();
  const url = `/api/bots/${encodeURIComponent(botId)}/members`;
  const [members, setMembers] = useState<Member[] | null>(null);
  const [until, setUntil] = useState<number | null>(null);
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void getJson<{ members: Member[]; inviteUntil: number | null }>(url, '').then(
      (data) => {
        setMembers(data.members);
        setUntil(data.inviteUntil);
      },
      // 刚升级、还没更新数据库时没有这张表，不显示
      () => undefined,
    );
  }, [url]);
  if (!members) return null;

  const invite = async () => {
    setBusy(true);
    const data = await sendJson<{ token: string; inviteUntil: number }>(url, 'POST', undefined, t('failed'));
    if (data) {
      setLink(`${window.location.origin}/${locale}/join/${data.token}`);
      setUntil(data.inviteUntil);
    }
    setBusy(false);
  };
  const cancel = async () => {
    setBusy(true);
    if (await sendJson(url, 'DELETE', undefined, t('failed'))) {
      setLink('');
      setUntil(null);
      toast.success(t('cancelled'));
    }
    setBusy(false);
  };
  const remove = async (member: Member) => {
    setBusy(true);
    const data = await sendJson<{ members: Member[] }>(`${url}/${encodeURIComponent(member.id)}`, 'DELETE', undefined, t('failed'));
    if (data) {
      setMembers(data.members);
      const hadLink = until !== null;
      setLink('');
      setUntil(null);
      toast.success(t('removed', { name: member.name }), hadLink ? { description: t('removedLink') } : undefined);
    }
    setBusy(false);
  };

  return (
    <SettingsGroup icon={Users} title={t('title')} hint={t('hint')}>
      {members.length > 0 ? (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {members.map((member) => (
            <li key={member.id} className="flex items-center justify-between gap-3 py-1.5 pl-4 pr-2 text-sm">
              <span className="min-w-0 truncate">{member.name}</span>
              <Button type="button" variant="ghost" size="icon-sm" disabled={busy} aria-label={t('remove', { name: member.name })} title={t('remove', { name: member.name })} onClick={() => void remove(member)}>
                <X aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {link ? (
        <div className="space-y-2">
          <div className="flex gap-2">
            <Input readOnly value={link} aria-label={t('link')} onFocus={(e) => e.target.select()} />
            <CopyButton text={link} />
          </div>
          <p className="text-xs text-muted-foreground">{t('linkHint')}</p>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={() => void invite()}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : link ? <Link2 aria-hidden /> : <UserPlus aria-hidden />}
          {t(until ? 'renew' : 'invite')}
        </Button>
        {until ? (
          <Button type="button" variant="ghost" disabled={busy} onClick={() => void cancel()}>
            {t('cancel')}
          </Button>
        ) : null}
      </div>
      {until && !link ? <p className="text-xs text-muted-foreground">{t('active', { date: format.dateTime(until, { month: 'long', day: 'numeric' }) })}</p> : null}
    </SettingsGroup>
  );
}
