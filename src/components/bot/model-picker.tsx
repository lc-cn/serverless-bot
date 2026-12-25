'use client';

import { useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ExternalLink, Loader2 } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Link } from '@/i18n/navigation';
import type { ModelConnection } from '@/lib/bots/auto-reply';
import { errorText } from '@/lib/http/api-wire-error';

export const NEW_MODEL = 'new';
/** 英文界面里的厂商名 */
const LATIN: Record<string, string> = {
  zhipu: 'Zhipu GLM',
  siliconflow: 'SiliconFlow',
  dashscope: 'Alibaba Cloud (Qwen)',
  volcengine_ark: 'Volcengine Ark',
  baidu_qianfan: 'Baidu Qianfan',
  tencent_hunyuan: 'Tencent Hunyuan',
  anthropic: 'Anthropic Claude',
  google_gemini: 'Google Gemini',
  openai_compatible: 'Other (OpenAI-compatible)',
};

export type ReplyModel = { id: string; name: string };
export type ReplyVendor = { id: string; label: string; baseUrl: string; keyUrl?: string };

/** 便宜又快、适合聊天的一款；看不出来时选第一个能聊天的 */
export function suggestModel(names: string[]): string {
  const chat = names.filter((n) => !/embed|rerank|tts|whisper|audio|image|vision|ocr|moderation|realtime|transcri|dall|video/i.test(n));
  return chat.find((n) => /flash|mini|haiku|turbo|lite|deepseek-chat/i.test(n)) ?? chat[0] ?? names[0] ?? '';
}

export type ModelDraft = { modelId: string; vendorId: string; apiBaseUrl: string; apiKey: string; model: string };

/** modelId 为 null 时选第一个可用的模型，没有就填自己的密钥 */
export function newModelDraft(models: ReplyModel[], vendors: ReplyVendor[], modelId?: string | null): ModelDraft {
  const vendor = vendors.find((v) => v.baseUrl) ?? vendors[0];
  return {
    modelId: modelId ?? models[0]?.id ?? NEW_MODEL,
    vendorId: vendor?.id ?? '',
    apiBaseUrl: vendor?.baseUrl ?? '',
    apiKey: '',
    model: '',
  };
}

/** 提交给接口的内容；还没填完时返回 null */
export function modelInput(
  draft: ModelDraft,
  vendors: ReplyVendor[],
): { modelId: string } | { connection: ModelConnection } | null {
  if (draft.modelId !== NEW_MODEL) return { modelId: draft.modelId };
  const apiKey = draft.apiKey.trim();
  const apiBaseUrl = draft.apiBaseUrl.trim();
  const model = draft.model.trim();
  if (!apiKey || !apiBaseUrl || !model) return null;
  const vendorName = vendors.find((v) => v.id === draft.vendorId)?.label ?? draft.vendorId;
  return { connection: { vendorKind: draft.vendorId, vendorName, apiBaseUrl, apiKey, model } };
}

type Lookup = { state: 'idle' | 'loading' | 'failed'; error?: string } | { state: 'ready'; models: string[] };

/** 填好密钥后查出可选的模型 */
function useVendorModels({ vendorId, apiBaseUrl, apiKey }: ModelDraft, active: boolean, fallback: string, insecure: string): Lookup {
  const [lookup, setLookup] = useState<Lookup>({ state: 'idle' });
  const url = apiBaseUrl.trim();
  const key = apiKey.trim();
  useEffect(() => {
    if (!active || !key || !URL.canParse(url)) {
      setLookup({ state: 'idle' });
      return;
    }
    // 没有加密的地址不自动发送密钥，模型名自己填
    if (!url.startsWith('https://')) {
      setLookup({ state: 'failed', error: insecure });
      return;
    }
    const abort = new AbortController();
    setLookup({ state: 'loading' });
    // 等输入停下来再查
    const timer = setTimeout(async () => {
      const res = await fetch('/api/llm/vendor-models-lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vendorKind: vendorId, apiBaseUrl: url, apiKey: key }),
        signal: abort.signal,
      }).catch(() => null);
      const data = await res?.json().catch(() => null);
      if (abort.signal.aborted) return;
      setLookup(
        res?.ok && data?.models?.length
          ? { state: 'ready', models: data.models }
          : { state: 'failed', error: res?.ok ? undefined : errorText(data, fallback) },
      );
    }, 600);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [active, vendorId, url, key, fallback, insecure]);
  return lookup;
}

export function ModelPicker({
  id,
  models,
  vendors,
  value,
  onChange,
}: {
  id: string;
  models: ReplyModel[];
  vendors: ReplyVendor[];
  value: ModelDraft;
  onChange: (value: ModelDraft) => void;
}) {
  const t = useTranslations('ModelPicker');
  const locale = useLocale();
  const own = value.modelId === NEW_MODEL;
  const vendor = vendors.find((v) => v.id === value.vendorId);
  const fixedUrl = vendor?.baseUrl;
  // 自己填的地址写完才查，免得把密钥发到只写了一半的地址
  const [finishedUrl, setFinishedUrl] = useState('');
  const lookup = useVendorModels(
    { ...value, apiBaseUrl: fixedUrl || (finishedUrl === value.apiBaseUrl ? finishedUrl : '') },
    own,
    t('lookupFailed'),
    t('insecureUrl'),
  );
  const set = (patch: Partial<ModelDraft>) => onChange({ ...value, ...patch });
  // 查到以后先选好一个，不懂模型的人不用再挑
  const suggested = own && lookup.state === 'ready' && !value.model ? suggestModel(lookup.models) : '';
  const latest = useRef(set);
  latest.current = set;
  useEffect(() => {
    if (suggested) latest.current({ model: suggested });
  }, [suggested]);
  // 正在用的模型可能已经不在可选列表里，也要显示出来
  const items =
    own || models.some((m) => m.id === value.modelId) ? models : [{ id: value.modelId, name: t('current') }, ...models];

  return (
    <div className="space-y-4">
      {items.length > 0 ? (
        <div className="space-y-2">
          <div className="flex items-baseline justify-between gap-3">
            <Label htmlFor={`${id}-model`}>{t('model')}</Label>
            <Link href="/llm/vendors" className="text-xs text-brand underline-offset-4 hover:underline">
              {t('manage')}
            </Link>
          </div>
          <Select value={value.modelId} onValueChange={(modelId) => modelId && set({ modelId })}>
            <SelectTrigger id={`${id}-model`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {items.map((m) => (
                <SelectItem key={m.id} value={m.id}>
                  {m.name}
                </SelectItem>
              ))}
              <SelectItem value={NEW_MODEL}>{t('ownKey')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{t('bringKey')}</p>
      )}
      {own ? (
        <div className="grid gap-4 rounded-xl bg-muted p-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor={`${id}-vendor`}>{t('vendor')}</Label>
            <Select
              value={value.vendorId}
              onValueChange={(vendorId) =>
                vendorId && set({ vendorId, apiBaseUrl: vendors.find((v) => v.id === vendorId)?.baseUrl ?? '', apiKey: '', model: '' })
              }
            >
              <SelectTrigger id={`${id}-vendor`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {vendors.map((v) => (
                  <SelectItem key={v.id} value={v.id}>
                    {/* 括号里是协议说明，选厂商时用不到 */}
                    {(locale === 'en' && LATIN[v.id]) || v.label.replace(/（.*）$/, '')}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <div className="flex items-baseline justify-between gap-3">
              <Label htmlFor={`${id}-key`}>{t('apiKey')}</Label>
              {vendor?.keyUrl ? (
                <a
                  href={vendor.keyUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs text-brand underline-offset-4 hover:underline"
                >
                  {t('getKey')}
                  <ExternalLink className="size-3" aria-hidden />
                </a>
              ) : null}
            </div>
            <Input
              id={`${id}-key`}
              type="password"
              autoComplete="new-password"
              value={value.apiKey}
              onChange={(e) => set({ apiKey: e.target.value })}
            />
          </div>
          {fixedUrl ? null : (
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor={`${id}-url`}>{t('apiBaseUrl')}</Label>
              <Input
                id={`${id}-url`}
                type="url"
                value={value.apiBaseUrl}
                placeholder="https://"
                onChange={(e) => set({ apiBaseUrl: e.target.value })}
                onBlur={() => setFinishedUrl(value.apiBaseUrl)}
              />
            </div>
          )}
          <div className="space-y-2 sm:col-span-2" aria-live="polite">
            {lookup.state === 'idle' ? <p className="text-xs text-muted-foreground">{t('keyFirst')}</p> : null}
            {lookup.state === 'loading' ? (
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="size-4 animate-spin" aria-hidden />
                {t('looking')}
              </p>
            ) : null}
            {lookup.state === 'ready' ? (
              <>
                <Label htmlFor={`${id}-name`}>{t('modelName')}</Label>
                <Select value={value.model} onValueChange={(model) => model && set({ model })}>
                  <SelectTrigger id={`${id}-name`}>
                    <SelectValue placeholder={t('choose')} />
                  </SelectTrigger>
                  <SelectContent>
                    {lookup.models.map((m) => (
                      <SelectItem key={m} value={m}>
                        {m}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">{t('modelHint')}</p>
              </>
            ) : null}
            {lookup.state === 'failed' ? (
              <>
                <p className="break-words text-xs text-destructive">{lookup.error ?? t('noModels')}</p>
                <Label htmlFor={`${id}-name`}>{t('modelName')}</Label>
                <Input
                  id={`${id}-name`}
                  value={value.model}
                  placeholder={t('typeModel')}
                  onChange={(e) => set({ model: e.target.value })}
                />
              </>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
