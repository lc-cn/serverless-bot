'use client';

import { useState, type FormEvent, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { FormField } from '@/core/adapter';
import { useRouter } from '@/i18n/navigation';
import type { PublicBot } from '@/lib/bots/bot-secrets';
import { sendJson } from '@/lib/http/send-json';

/** 名称和平台凭据；children 是接收地址 */
export function BotEditForm({ bot, fields, children }: { bot: PublicBot; fields: FormField[]; children?: ReactNode }) {
  const t = useTranslations('Dashboard.botEdit');
  const router = useRouter();
  const [config, setConfig] = useState<Record<string, unknown>>(bot.config);
  const [name, setName] = useState(bot.name);
  const [busy, setBusy] = useState(false);

  const save = async (body: Record<string, unknown>) => {
    setBusy(true);
    const saved = await sendJson<{ bot: PublicBot }>(`/api/adapters/${bot.platform}/bots/${bot.id}`, 'PUT', body, t('saveFailed'));
    if (saved) {
      // 认领时不提交配置，保留表单里还没保存的修改
      if (body.config) setConfig(saved.bot.config);
      toast.success(t('saved'));
      router.refresh();
    }
    setBusy(false);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void save({ name, config });
  };

  return (
    <>
      {!bot.ownerId ? (
        <Card className="flex flex-wrap items-center justify-between gap-4 p-5 sm:p-6">
          <div className="min-w-0 flex-1 basis-60">
            <h2 className="text-base font-semibold">{t('unownedTitle')}</h2>
            <p className="text-sm text-muted-foreground">{t('unownedHint')}</p>
          </div>
          <Button type="button" variant="outline" onClick={() => void save({ claim: true })} disabled={busy}>
            {t('claim')}
          </Button>
        </Card>
      ) : null}

      <Card className="p-5 sm:p-6">
        <form onSubmit={submit} className="space-y-5">
          <h2 className="text-base font-semibold">{t('configTitle')}</h2>
          {bot.configUnreadable ? (
            <Alert variant="destructive">
              <AlertDescription>{t('configUnreadable')}</AlertDescription>
            </Alert>
          ) : null}
          {children}
          <div className="space-y-2">
            <Label htmlFor="edit-name">{t('botNameLabel')}</Label>
            <Input id="edit-name" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          {fields.map((field) => {
            const cleared = config[field.name] === null;
            const configured = bot.configuredSecrets.includes(field.name);
            return (
              <div key={field.name} className="space-y-2">
                <div className="flex items-baseline justify-between gap-3">
                  <Label htmlFor={`edit-${field.name}`}>{field.label}</Label>
                  {!field.required && !cleared && configured ? (
                    <button
                      type="button"
                      className="text-xs text-muted-foreground underline-offset-4 hover:underline"
                      onClick={() => setConfig({ ...config, [field.name]: null })}
                    >
                      {t('secretClear')}
                    </button>
                  ) : null}
                </div>
                <Input
                  id={`edit-${field.name}`}
                  type={field.type || 'text'}
                  autoComplete={field.type === 'password' ? 'new-password' : 'off'}
                  value={(config[field.name] as string) || ''}
                  placeholder={cleared ? t('secretCleared') : configured ? t('secretSaved') : field.placeholder}
                  onChange={(e) => setConfig({ ...config, [field.name]: e.target.value })}
                />
              </div>
            );
          })}
          <div className="flex justify-end">
            <Button type="submit" variant="outline" disabled={busy}>
              {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
              {t('save')}
            </Button>
          </div>
        </form>
      </Card>
    </>
  );
}
