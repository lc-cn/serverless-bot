'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { CopyButton } from '@/components/ui/copy-button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ShortTime } from '@/components/ui/short-time';
import { sendJson } from '@/lib/http/send-json';

export interface AfdianView {
  hasToken: boolean;
  noticeUrl: string | null;
  sync: { at: number; ok: boolean } | null;
}

interface Props {
  view: AfdianView;
  /** 已保存的账号，没保存时不能核对 */
  savedUserId: string;
  userId: string;
  token: string;
  onChange: (next: { userId?: string; token?: string }) => void;
}

export function AfdianCard({ view, savedUserId, userId, token, onChange }: Props) {
  const t = useTranslations('BillingSettingsPage.afdian');
  const [sync, setSync] = useState(view.sync);
  const [busy, setBusy] = useState(false);

  const check = async () => {
    setBusy(true);
    const done = await sendJson<{ count: number; sync: AfdianView['sync'] }>('/api/admin/billing/sync', 'POST', undefined, t('checkFailed'));
    setBusy(false);
    if (!done) return;
    setSync(done.sync);
    toast.success(t('checked', { count: done.count }));
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>
          {t.rich('desc', {
            link: (chunks) => (
              <a href="https://afdian.com/dashboard/dev" target="_blank" rel="noopener noreferrer" className="text-primary underline-offset-4 hover:underline">
                {chunks}
              </a>
            ),
          })}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="afdian-user">user_id</Label>
            <Input id="afdian-user" autoComplete="off" maxLength={128} value={userId} onChange={(e) => onChange({ userId: e.target.value })} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="afdian-token">{t('token')}</Label>
            <Input
              id="afdian-token"
              type="password"
              autoComplete="new-password"
              maxLength={256}
              value={token}
              onChange={(e) => onChange({ token: e.target.value })}
              placeholder={view.hasToken ? t('tokenKeep') : undefined}
            />
          </div>
        </div>
        {view.noticeUrl ? (
          <div className="space-y-2">
            <Label htmlFor="afdian-notice">{t('noticeUrl')}</Label>
            <div className="flex gap-2">
              <Input id="afdian-notice" readOnly value={view.noticeUrl} onFocus={(e) => e.target.select()} aria-describedby="afdian-notice-hint" />
              <CopyButton text={view.noticeUrl} label={t('copyNotice')} />
            </div>
            <p id="afdian-notice-hint" className="text-xs text-muted-foreground">{t('noticeHint')}</p>
          </div>
        ) : null}
        {savedUserId && view.hasToken ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" variant="outline" onClick={() => void check()} disabled={busy}>
              {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
              {t('check')}
            </Button>
            <span className="text-sm text-muted-foreground">
              {sync ? t.rich(sync.ok ? 'lastCheck' : 'lastCheckFailed', { time: () => <ShortTime value={sync.at} /> }) : t('neverChecked')}
            </span>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
