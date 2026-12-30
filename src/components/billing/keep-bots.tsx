'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { PlatformMark } from '@/components/bot/platform-mark';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useRouter } from '@/i18n/navigation';
import { sendJson } from '@/lib/http/send-json';

/** 付费版到期后，选哪几个机器人继续运行 */
export function KeepBots({ bots, limit }: { bots: { id: string; name: string; platform: string; enabled: boolean; paused: boolean }[]; limit: number }) {
  const t = useTranslations('KeepBots');
  const router = useRouter();
  const saved = bots.filter((b) => !b.paused).map((b) => b.id);
  const [kept, setKept] = useState(saved);
  const [busy, setBusy] = useState(false);
  const changed = kept.length !== saved.length || kept.some((id) => !saved.includes(id));

  const save = async () => {
    setBusy(true);
    const ok = await sendJson('/api/billing/active-bots', 'PUT', { ids: kept }, t('failed'));
    setBusy(false);
    if (!ok) return;
    toast.success(t('saved'));
    router.refresh();
  };

  return (
    <Card className="gap-4 p-5">
      <fieldset className="space-y-3" disabled={busy}>
        <legend className="text-base font-semibold">{t('title')}</legend>
        <p className="text-sm text-muted-foreground">{t('desc', { limit })}</p>
        <ul className="divide-y divide-border">
          {bots.map((b) => {
            const checked = kept.includes(b.id);
            const full = !checked && kept.length >= limit;
            return (
              <li key={b.id}>
                <label className={`flex items-center gap-3 py-3 text-sm ${full ? 'cursor-not-allowed text-muted-foreground' : 'cursor-pointer'}`}>
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    checked={checked}
                    disabled={full}
                    onChange={() => setKept(checked ? kept.filter((id) => id !== b.id) : [...kept, b.id])}
                  />
                  <PlatformMark platform={b.platform} className="size-8" />
                  <span className="min-w-0 flex-1 truncate font-medium">{b.name}</span>
                  {b.paused || !b.enabled ? <span className="text-xs text-muted-foreground">{t(b.enabled ? 'paused' : 'off')}</span> : null}
                </label>
              </li>
            );
          })}
        </ul>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-sm text-muted-foreground">{t('count', { count: kept.length, limit })}</span>
          <Button type="button" onClick={() => void save()} disabled={busy || !changed || kept.length < limit}>
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {t('save')}
          </Button>
        </div>
      </fieldset>
    </Card>
  );
}
