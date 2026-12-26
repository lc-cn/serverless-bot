'use client';

import { useTranslations } from 'next-intl';
import { Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Link } from '@/i18n/navigation';
import type { AutoReply, AutoReplyUpdate } from '@/lib/bots/auto-reply';
import { cleanExtras, type ReplyExtras } from '@/lib/bots/reply-extras';
import { modelInput, ModelPicker, newModelDraft, type ModelDraft, type ReplyModel, type ReplyVendor } from './model-picker';
import { ReplyExtrasFields } from './reply-extras-fields';

export type ReplyOptions = { models: ReplyModel[]; vendors: ReplyVendor[]; canUseAi: boolean; /** 数据库升级后才能存图片 */ canUseImages: boolean };
export type SimpleReply = Exclude<AutoReply, { kind: 'advanced' }>;
export type ReplyKind = SimpleReply['kind'];

/** 正在编辑的回复方式；两种内容都留着，来回切换不会丢 */
export type ReplyDraft = { texts: string[]; extras: ReplyExtras; prompt: string; model: ModelDraft };

/** 从已有的回复开始编辑，没有的部分用默认值 */
export function toDraft(replies: (SimpleReply | undefined)[], options: ReplyOptions, defaultPrompt: string): ReplyDraft {
  const text = replies.find((r) => r?.kind === 'text');
  const ai = replies.find((r) => r?.kind === 'ai');
  return {
    texts: text?.texts ?? [''],
    extras: text?.extras ?? {},
    prompt: ai ? ai.prompt : defaultPrompt,
    model: newModelDraft(options.models, options.vendors, ai?.modelId),
  };
}

type Content = Pick<AutoReplyUpdate, 'texts' | 'extras' | 'prompt' | 'modelId' | 'connection'>;

/** 提交给接口的内容；没填完时返回缺了什么 */
export function draftContent(kind: ReplyKind, draft: ReplyDraft, vendors: ReplyVendor[]): Content | 'needText' | 'needButton' | 'needModel' | 'needKey' {
  if (kind === 'text') {
    const texts = draft.texts.map((x) => x.trim()).filter(Boolean);
    const extras = cleanExtras(draft.extras);
    if (!extras) return 'needButton';
    return texts.length || extras.image ? { texts: texts.length ? texts : [''], extras } : 'needText';
  }
  const model = modelInput(draft.model, vendors);
  return model ? { prompt: draft.prompt, ...model } : draft.model.apiKey.trim() ? 'needModel' : 'needKey';
}

/** 用在别处的 Agent 或者没有权限时，AI 的内容不能在这里改 */
export const isLocked = (reply: SimpleReply | undefined, options: ReplyOptions) =>
  reply?.kind === 'ai' && (reply.shared || !options.canUseAi);

/** 回什么：固定内容，或者交给 AI */
export function ReplyFields({
  id,
  bot,
  kind,
  draft,
  onChange,
  options,
  reply,
  disabled,
  unanswered,
  label,
}: {
  id: string;
  bot: { id: string; platform: string };
  kind: ReplyKind;
  draft: ReplyDraft;
  onChange: (draft: ReplyDraft) => void;
  options: ReplyOptions;
  /** 正在修改的那一条 */
  reply?: SimpleReply;
  disabled?: boolean;
  /** 点了这个按钮，只会再收到同一句话 */
  unanswered?: (text: string) => boolean;
  /** 不写时是“回复内容” */
  label?: string;
}) {
  const t = useTranslations('ReplyFields');
  const { texts } = draft;
  const setText = (i: number, value: string) => onChange({ ...draft, texts: texts.with(i, value) });

  if (kind === 'text') {
    return (
      <fieldset disabled={disabled} className="min-w-0 space-y-3">
        <div className="space-y-2">
          <Label htmlFor={`${id}-text-0`}>{label && texts.length < 2 ? label : t(texts.length > 1 ? 'textsRandom' : 'text')}</Label>
          {texts.map((text, i) => (
            <div key={i} className="flex items-start gap-2">
              <Textarea
                id={`${id}-text-${i}`}
                aria-label={i > 0 ? t('textN', { n: i + 1 }) : undefined}
                rows={texts.length > 1 || id === 'rule' ? 2 : 4}
                maxLength={4000}
                value={text}
                placeholder={i === 0 ? t('textPlaceholder') : undefined}
                onChange={(e) => setText(i, e.target.value)}
              />
              {texts.length > 1 ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t('removeText', { n: i + 1 })}
                  onClick={() => onChange({ ...draft, texts: texts.toSpliced(i, 1) })}
                >
                  <X className="size-4" />
                </Button>
              ) : null}
            </div>
          ))}
        </div>
        <ReplyExtrasFields id={id} bot={bot} value={draft.extras} canUseImages={options.canUseImages} disabled={disabled} unanswered={unanswered} onChange={(extras) => onChange({ ...draft, extras })}>
          {!disabled && texts.length < 10 ? (
            <Button type="button" variant="ghost" size="sm" className="h-auto min-h-8 max-w-full whitespace-normal text-left" onClick={() => onChange({ ...draft, texts: [...texts, ''] })}>
              <Plus aria-hidden />
              {t('addText')}
            </Button>
          ) : null}
        </ReplyExtrasFields>
      </fieldset>
    );
  }

  const locked = isLocked(reply, options);
  return (
    <fieldset disabled={disabled || locked} className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor={`${id}-prompt`}>{t('prompt')}</Label>
        <Textarea
          id={`${id}-prompt`}
          rows={5}
          maxLength={8000}
          value={draft.prompt}
          onChange={(e) => onChange({ ...draft, prompt: e.target.value })}
        />
      </div>
      {locked || disabled ? null : (
        <ModelPicker
          id={id}
          models={options.models}
          vendors={options.vendors}
          value={draft.model}
          onChange={(model) => onChange({ ...draft, model })}
        />
      )}
      {locked && reply?.kind === 'ai' ? (
        <p className="text-xs text-muted-foreground">
          {options.canUseAi
            ? t.rich('shared', {
                link: (chunks) => (
                  <Link href={`/agents/${reply.agentId}`} className="text-brand underline underline-offset-4">
                    {chunks}
                  </Link>
                ),
              })
            : t('noPermission')}
        </p>
      ) : null}
    </fieldset>
  );
}
