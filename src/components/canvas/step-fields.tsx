'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowLeftRight, Loader2 } from 'lucide-react';
import { AskFields } from '@/components/bot/ask-fields';
import { modelInput, ModelPicker, NEW_MODEL, newModelDraft } from '@/components/bot/model-picker';
import { ReplyFields, toDraft } from '@/components/bot/reply-fields';
import { RecipientPicker } from '@/components/schedule/recipient-picker';
import { TimeFields } from '@/components/schedule/time-fields';
import { TimeZoneSelect } from '@/components/schedule/time-zone';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Segmented } from '@/components/ui/segmented';
import { Textarea } from '@/components/ui/textarea';
import { canPush, hasGroups } from '@/lib/bots/platform-abilities';
import type { NodeData } from '@/lib/canvas/graph';
import { sendJson } from '@/lib/http/send-json';
import { useEditor } from './editor-context';
import { useJoinWords, useTags } from './kinds';

const splitWords = (text: string) => [...new Set(text.split(/[,，、\n]+/).map((w) => w.trim()).filter(Boolean))].slice(0, 20);

function Words({ label, hint, value, onChange }: { label: string; hint: string; value: string[]; onChange: (words: string[]) => void }) {
  const t = useTranslations('Canvas');
  // 逗号还没打完时也要原样显示
  const joinWords = useJoinWords();
  const [text, setText] = useState(joinWords(value));
  return (
    <div className="space-y-2">
      <Label htmlFor="step-words">{label}</Label>
      <Input
        id="step-words"
        value={text}
        maxLength={1000}
        placeholder={t('wordsPlaceholder')}
        onChange={(e) => {
          setText(e.target.value);
          onChange(splitWords(e.target.value));
        }}
      />
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

function ModelField({ modelId, onChange }: { modelId: string; onChange: (id: string) => void }) {
  const t = useTranslations('Canvas');
  const { bot, models, vendors, addModel } = useEditor();
  const [draft, setDraft] = useState(() => newModelDraft(models, vendors, modelId || null));
  const [busy, setBusy] = useState(false);
  const input = modelInput(draft, vendors);
  const add = async () => {
    if (!input || !('connection' in input)) return;
    setBusy(true);
    const saved = await sendJson<{ model: { id: string; name: string } }>(`/api/bots/${encodeURIComponent(bot.id)}/models`, 'POST', input.connection, t('modelFailed'));
    if (saved) {
      addModel(saved.model);
      setDraft(newModelDraft([saved.model], vendors, saved.model.id));
      onChange(saved.model.id);
    }
    setBusy(false);
  };
  return (
    <>
      <ModelPicker
        id="step"
        models={models}
        vendors={vendors}
        value={draft}
        onChange={(next) => {
          setDraft(next);
          if (next.modelId !== draft.modelId) onChange(next.modelId === NEW_MODEL ? '' : next.modelId);
        }}
      />
      {draft.modelId === NEW_MODEL ? (
        <Button type="button" variant="outline" disabled={busy || !input} onClick={() => void add()}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {t('useModel')}
        </Button>
      ) : null}
    </>
  );
}

/** 这一步的内容。电脑上展开在节点下方，手机上从底部弹出 */
export function StepFields({ id, data }: { id: string; data: NodeData }) {
  const t = useTranslations('Canvas');
  const rules = useTranslations('ReplyRules');
  const schedule = useTranslations('Dashboard.schedule');
  const tags = useTags();
  const { bot, models, vendors, canUseImages, edit, swap } = useEditor();
  const set = (patch: Partial<NodeData>) => edit(id, patch);

  switch (data.kind) {
    case 'start':
      if (data.event === 'join') return <p className="text-sm text-muted-foreground">{t('joinHint')}</p>;
      if (data.event === 'time') {
        return (
          <>
            <RecipientPicker bot={bot} value={data.to} onChange={(to) => set({ to })} />
            <div className="space-y-2">
              <Label htmlFor="task-repeat">{schedule('when')}</Label>
              <TimeFields at={data.at} onChange={(at) => set({ at })}>
                <TimeZoneSelect value={data.timezone} onChange={(timezone) => set({ timezone })} />
              </TimeFields>
            </div>
          </>
        );
      }
      return (
        <>
          <Words label={t('startWordsLabel')} hint={t('startWordsHint')} value={data.words} onChange={(words) => set({ words })} />
          {hasGroups(bot.platform) ? (
            <div className="space-y-2">
              <Label className="block">{rules('whereLabel')}</Label>
              <Segmented
                label={rules('whereLabel')}
                value={data.where}
                onChange={(where) => set({ where })}
                options={(['all', 'private', 'group'] as const).map((value) => ({ value, label: rules(`where.${value}`) }))}
              />
              {data.where !== 'private' && data.words.length > 0 ? <p className="text-xs text-muted-foreground">{rules('groupHint')}</p> : null}
            </div>
          ) : null}
        </>
      );
    case 'reply':
      return (
        <>
          <ReplyFields
            id="step"
            bot={bot}
            kind="text"
            draft={{ ...toDraft([], { models, vendors, canUseImages, canUseAi: true }, ''), texts: data.texts, extras: data.extras ?? {} }}
            onChange={({ texts, extras }) => set({ texts, extras })}
            options={{ models, vendors, canUseImages, canUseAi: true }}
          />
          <p className="text-xs text-muted-foreground">{t('nameHint', { tag: tags.name })}</p>
        </>
      );
    case 'ai':
      return (
        <>
          <div className="space-y-2">
            <Label htmlFor="step-prompt">{t('promptLabel')}</Label>
            <Textarea id="step-prompt" rows={5} maxLength={8000} value={data.prompt} onChange={(e) => set({ prompt: e.target.value })} />
            <p className="text-xs text-muted-foreground">{t('promptHint')}</p>
          </div>
          <ModelField modelId={data.modelId} onChange={(modelId) => set({ modelId })} />
        </>
      );
    case 'ask':
      return <AskFields id="step" items={data.items} onChange={(items) => set({ items })} />;
    case 'check':
      return (
        <>
          <Words label={t('checkLabel')} hint={t('checkHint')} value={data.words} onChange={(words) => set({ words })} />
          <Button type="button" variant="outline" size="sm" onClick={() => swap(id)}>
            <ArrowLeftRight aria-hidden /> {t('swap')}
          </Button>
        </>
      );
    case 'human':
      return (
        <>
          <p className="text-sm text-muted-foreground">{t('humanText')}</p>
          {canPush(bot.platform) ? <RecipientPicker bot={bot} optional value={data.to} onChange={(to) => set({ to })} /> : null}
        </>
      );
    case 'notify':
      return (
        <>
          <RecipientPicker bot={bot} value={data.to} onChange={(to) => set({ to })} />
          <div className="space-y-2">
            <Label htmlFor="step-notify">{t('notifyLabel')}</Label>
            <Textarea id="step-notify" rows={3} maxLength={2000} value={data.text} onChange={(e) => set({ text: e.target.value })} />
            <p className="text-xs text-muted-foreground">{t('notifyHint', tags)}</p>
          </div>
        </>
      );
    case 'fetch':
      return (
        <div className="space-y-2">
          <Label htmlFor="step-url">{t('urlLabel')}</Label>
          <Input id="step-url" type="url" maxLength={2000} value={data.url} placeholder="https://" onChange={(e) => set({ url: e.target.value })} />
          <p className="text-xs text-muted-foreground">{t('urlHint')}</p>
        </div>
      );
    case 'wait':
      return (
        <div className="space-y-2">
          <Label htmlFor="step-wait">{t('waitLabel')}</Label>
          <Input
            id="step-wait"
            type="number"
            min={1}
            max={30}
            className="w-28"
            defaultValue={data.seconds}
            onChange={(e) => {
              const seconds = Math.round(Number(e.target.value));
              if (seconds >= 1 && seconds <= 30) set({ seconds });
            }}
          />
          <p className="text-xs text-muted-foreground">{t('waitHint')}</p>
        </div>
      );
  }
}
