'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/ui/copy-button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { getJson } from '@/lib/http/get-json';
import { sendJson } from '@/lib/http/send-json';
import type { PublicNotice } from '@/lib/notices/store';

const random = () => [...crypto.getRandomValues(new Uint8Array(24))].map((x) => x.toString(16).padStart(2, '0')).join('');

/** 可选：设一个只有两边知道的密钥，光有地址的人发不进来 */
export function HookSigning({ noticeId, app, onSaved }: { noticeId: string; app: 'github' | 'gitee'; onSaved: () => void }) {
  const t = useTranslations('HookNotice.signing');
  const ui = useTranslations('Ui');
  const [signed, setSigned] = useState<boolean | null>(null);
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const url = `/api/notices/${noticeId}`;

  useEffect(() => {
    let stale = false;
    void getJson<{ notice: PublicNotice }>(url, '').then(
      (data) => !stale && setSigned(data.notice.signed),
      () => undefined,
    );
    return () => {
      stale = true;
    };
  }, [url]);

  const save = async (signing: string | null) => {
    setBusy(true);
    const saved = await sendJson<{ notice: PublicNotice }>(url, 'PATCH', { signing }, ui('saveFailed'));
    setBusy(false);
    if (!saved) return;
    setSigned(saved.notice.signed);
    onSaved();
    toast.success(t(signing ? 'done' : 'removed'));
  };

  return (
    <details className="rounded-xl border border-border">
      <summary className="cursor-pointer px-3 py-2.5 text-sm font-medium">
        {t('title')}
        {signed ? <span className="ml-2 font-normal text-success">{t('on')}</span> : null}
      </summary>
      <div className="space-y-3 border-t border-border p-3">
        <p className="text-sm text-muted-foreground">{t(app)}</p>
        <div className="space-y-2">
          <Label htmlFor="hook-secret">{t('secret')}</Label>
          <div className="flex flex-wrap gap-2">
            <Input
              id="hook-secret"
              autoComplete="off"
              maxLength={200}
              className="min-w-0 flex-1 basis-48 font-mono text-xs"
              value={secret}
              placeholder={signed ? t('replace') : ''}
              onChange={(e) => setSecret(e.target.value)}
              onKeyDown={(e) => {
                // 在这一格按回车是保存密钥，不是整张表
                if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                e.preventDefault();
                if (secret.trim() && !busy) void save(secret.trim());
              }}
            />
            {secret ? <CopyButton text={secret} label={t('copy')} /> : null}
            <Button type="button" variant="outline" onClick={() => setSecret(random())}>
              {t('make')}
            </Button>
            <Button type="button" disabled={busy || !secret.trim()} onClick={() => void save(secret.trim())}>
              {t('use')}
            </Button>
          </div>
        </div>
        {signed ? (
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void save(null)}>
            {t('remove')}
          </Button>
        ) : null}
      </div>
    </details>
  );
}
