'use client';

import { useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { errorText } from '@/lib/http/api-wire-error';

const NEW_MODEL = 'new';

export type ReplyModel = { id: string; name: string };
export type ReplyVendor = { id: string; label: string; baseUrl: string };

export function ReplyForm({
  bot,
  models,
  vendors,
  canUseAi,
  backLabel,
  onBack,
  onDone,
}: {
  bot: { id: string; platform: string };
  models: ReplyModel[];
  vendors: ReplyVendor[];
  canUseAi: boolean;
  backLabel?: string;
  onBack: () => void;
  /** 参数是适合拿来试的一句话 */
  onDone: (sample: string) => void;
}) {
  const t = useTranslations('Onboarding.reply');
  const [kind, setKind] = useState('text');
  const [keyword, setKeyword] = useState('');
  const [text, setText] = useState('');
  const [prompt, setPrompt] = useState(t('defaultPrompt'));
  const [modelId, setModelId] = useState(models[0]?.id ?? NEW_MODEL);
  const firstVendor = vendors.find((v) => v.baseUrl) ?? vendors[0];
  const [vendorId, setVendorId] = useState(firstVendor?.id ?? '');
  const [apiBaseUrl, setApiBaseUrl] = useState(firstVendor?.baseUrl ?? '');
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    const connection = {
      vendorKind: vendorId,
      vendorName: vendors.find((v) => v.id === vendorId)?.label ?? vendorId,
      apiBaseUrl: apiBaseUrl.trim(),
      apiKey,
      model,
    };
    try {
      const res = await fetch(`/api/bots/${encodeURIComponent(bot.id)}/replies`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          keyword,
          reply:
            kind === 'text'
              ? { kind, text }
              : { kind, prompt, ...(modelId === NEW_MODEL ? { connection } : { modelId }) },
        }),
      });
      if (!res.ok) {
        setError(errorText(await res.json().catch(() => null), t('failed')));
        return;
      }
      onDone(keyword.trim() || t('sample'));
    } catch {
      setError(t('failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-5">
      <div className="space-y-2">
        <Label htmlFor="keyword">{t('keyword')}</Label>
        <Input
          id="keyword"
          value={keyword}
          maxLength={200}
          placeholder={t('keywordPlaceholder')}
          onChange={(e) => setKeyword(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">
          {t(bot.platform === 'discord' ? 'keywordHintDiscord' : 'keywordHint')}
        </p>
      </div>

      <Tabs value={kind} onValueChange={setKind}>
        <TabsList>
          <TabsTrigger value="text">{t('kindText')}</TabsTrigger>
          <TabsTrigger value="ai" disabled={!canUseAi}>
            {t('kindAi')}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="text" className="space-y-2 pt-2">
          <Label htmlFor="reply-text">{t('text')}</Label>
          <Textarea
            id="reply-text"
            required
            rows={4}
            maxLength={4000}
            value={text}
            placeholder={t('textPlaceholder')}
            onChange={(e) => setText(e.target.value)}
          />
        </TabsContent>
        <TabsContent value="ai" className="space-y-4 pt-2">
          {models.length > 0 ? (
            <div className="space-y-2">
              <Label>{t('model')}</Label>
              <Select value={modelId} onValueChange={setModelId}>
                <SelectTrigger aria-label={t('model')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {models.map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.name}
                    </SelectItem>
                  ))}
                  <SelectItem value={NEW_MODEL}>{t('newModel')}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{t('bringKey')}</p>
          )}
          {modelId === NEW_MODEL ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>{t('vendor')}</Label>
                <Select
                  value={vendorId}
                  onValueChange={(id) => {
                    setVendorId(id);
                    setApiBaseUrl(vendors.find((v) => v.id === id)?.baseUrl ?? '');
                  }}
                >
                  <SelectTrigger aria-label={t('vendor')}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {vendors.map((v) => (
                      <SelectItem key={v.id} value={v.id}>
                        {v.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="ai-model">{t('modelName')}</Label>
                <Input id="ai-model" required value={model} placeholder={t('modelNamePlaceholder')} onChange={(e) => setModel(e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="ai-url">{t('apiBaseUrl')}</Label>
                <Input id="ai-url" type="url" required value={apiBaseUrl} placeholder="https://" onChange={(e) => setApiBaseUrl(e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="ai-key">{t('apiKey')}</Label>
                <Input id="ai-key" type="password" autoComplete="new-password" required value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
              </div>
            </div>
          ) : null}
          <div className="space-y-2">
            <Label htmlFor="ai-prompt">{t('prompt')}</Label>
            <Textarea id="ai-prompt" rows={4} maxLength={8000} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          </div>
        </TabsContent>
      </Tabs>

      {error ? (
        <Alert variant="destructive">
          <AlertDescription className="break-words">{error}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={onBack}>
          {backLabel ?? t('back')}
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? <Loader2 className="mr-2 size-4 animate-spin" aria-hidden /> : null}
          {busy && kind === 'ai' && modelId === NEW_MODEL ? t('testingModel') : t('submit')}
        </Button>
      </div>
    </form>
  );
}
