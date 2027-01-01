'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { sendJson } from '@/lib/http/send-json';
import type { AdminNotice } from '@/lib/notices/store';

type Data = { enabled: boolean; blockedHosts: string[]; notices: AdminNotice[]; stoppedUsers: string[] };

/** 管理员停掉全部、某个人的或某一条自动消息。点了马上生效 */
export function NoticesCard() {
  const t = useTranslations('PlatformSettingsPage');
  const [data, setData] = useState<Data | null>(null);
  const [busy, setBusy] = useState(false);

  const [find, setFind] = useState('');
  /** 改到一半的名单；没改过时是 null */
  const [blocked, setBlocked] = useState<string | null>(null);

  const load = useCallback(async (q = '') => {
    const [list, platform] = await Promise.all([`/api/admin/notices?q=${encodeURIComponent(q)}`, '/api/admin/platform-settings'].map((url) => fetch(url).then((r) => (r.ok ? r.json() : null), () => null)));
    if (list && platform) setData({ ...list, enabled: platform.settings.noticesEnabled, blockedHosts: platform.settings.noticesBlockedHosts });
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  if (!data) return null;

  const change = async (url: string, method: 'PATCH' | 'POST', body: object) => {
    setBusy(true);
    await sendJson(url, method, body, t('noticeFailed'));
    await load(find);
    setBusy(false);
  };
  const saveBlocked = async () => {
    // 贴了整个网址的，只留域名
    const noticesBlockedHosts = [...new Set((blocked ?? '').split(/[\s,，]+/).map((x) => x.toLowerCase().replace(/^https?:\/\//, '').replace(/^\*?\.|[/:?#].*$/g, '')).filter(Boolean))];
    setBusy(true);
    if (await sendJson('/api/admin/platform-settings', 'PATCH', { noticesBlockedHosts }, t('noticeFailed'))) {
      toast.success(t('noticesBlockedSaved'));
      await load(find);
      setBlocked(null);
    }
    setBusy(false);
  };
  const set = (body: object) => void change('/api/admin/notices', 'POST', body);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('noticesTitle')}</CardTitle>
        <CardDescription>{t('noticesDesc')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="notices-on">{t('noticesEnabled')}</Label>
          <Switch id="notices-on" checked={data.enabled} disabled={busy} onCheckedChange={(noticesEnabled) => void change('/api/admin/platform-settings', 'PATCH', { noticesEnabled })} />
        </div>
        <div className="space-y-1">
          <p className="text-sm font-medium">{t('noticesList')}</p>
          <p className="text-xs text-muted-foreground">{t('noticesHint')}</p>
        </div>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void load(find);
          }}
        >
          <Input aria-label={t('noticesFind')} placeholder={t('noticesFind')} maxLength={100} value={find} onChange={(e) => setFind(e.target.value)} />
          <Button type="submit" variant="outline">
            {t('noticesSearch')}
          </Button>
        </form>
        {data.notices.length ? (
          <ul className="max-h-96 divide-y divide-border overflow-y-auto rounded-xl border border-border">
            {data.notices.map((n) => {
              const userStopped = data.stoppedUsers.includes(n.ownerId);
              return (
                <li key={n.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                  <span className="min-w-0 flex-1 basis-48">
                    <span className="block truncate font-medium">{n.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {n.owner} · {n.botName}
                    </span>
                  </span>
                  {n.stopped ? <Badge variant="destructive">{t('noticeStopped')}</Badge> : null}
                  {userStopped ? <Badge variant="destructive">{t('noticeUserStopped')}</Badge> : null}
                  <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => set({ id: n.id, stopped: !n.stopped })}>
                    {t(n.stopped ? 'noticeAllow' : 'noticeStop')}
                  </Button>
                  <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => set({ userId: n.ownerId, stopped: !userStopped })}>
                    {t(userStopped ? 'noticeAllowUser' : 'noticeStopUser')}
                  </Button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">{t('noticesNone')}</p>
        )}
        <div className="space-y-2">
          <Label htmlFor="notices-blocked">{t('noticesBlocked')}</Label>
          <Textarea id="notices-blocked" rows={3} value={blocked ?? data.blockedHosts.join('\n')} placeholder="example.com" onChange={(e) => setBlocked(e.target.value)} />
          <p className="text-xs text-muted-foreground">{t('noticesBlockedHint')}</p>
          <Button type="button" variant="outline" size="sm" disabled={busy || blocked === null} onClick={() => void saveBlocked()}>
            {t('noticesBlockedSave')}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
