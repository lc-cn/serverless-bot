'use client';

import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Segmented } from '@/components/ui/segmented';
import { Link, useRouter } from '@/i18n/navigation';
import type { AutoReply } from '@/lib/bots/auto-reply';
import { startOf } from '@/lib/canvas/graph';
import { errorText } from '@/lib/http/api-wire-error';
import { sendJson } from '@/lib/http/send-json';
import { BotFlows, type BotFlow } from './bot-flows';
import { Knowledge } from './knowledge';
import { draftContent, isLocked, ReplyFields, toDraft, type ReplyDraft, type ReplyKind, type ReplyOptions, type SimpleReply } from './reply-fields';
import { ReplyRules } from './reply-rules';
import { TryChat } from './try-chat';

/** none：平时不回复，只按规则 */
type Mode = ReplyKind | 'none';
type Edited = { mode: Mode; draft: ReplyDraft };

export type ReplyEditorHandle = {
  /** 有修改时保存；没有修改直接返回 true */
  save: () => Promise<boolean>;
};

const isMain = (r: AutoReply): r is SimpleReply => r.kind !== 'advanced' && r.words.length === 0 && r.where === 'all';

/** 机器人平时怎么回答，加上例外的规则，右边可以马上试 */
export function ReplyEditor({
  bot,
  flows,
  options,
  canEdit,
  primary,
  ref,
}: {
  bot: { id: string; platform: string };
  flows: BotFlow[];
  options: ReplyOptions;
  canEdit: boolean;
  /** 页面上没有更重要的按钮时，“保存”用主色 */
  primary: boolean;
  ref?: Ref<ReplyEditorHandle>;
}) {
  const t = useTranslations('ReplyEditor');
  const f = useTranslations('ReplyFields');
  const router = useRouter();
  const base = `/api/bots/${encodeURIComponent(bot.id)}/replies`;
  const [replies, setReplies] = useState<AutoReply[] | null>(null);
  const [edited, setEdited] = useState<Edited | null>(null);
  /** 和服务器上一致的内容 */
  const [saved, setSaved] = useState<Edited | null>(null);
  const [error, setError] = useState('');
  const loaded = useRef(false);
  const [saving, setSaving] = useState(false);

  /** 停用的那条留着原来的内容，切回去时接着用 */
  const mains = (list: AutoReply[]) => list.filter(isMain).sort((a, b) => Number(b.enabled) - Number(a.enabled));
  const mainOf = (list: AutoReply[], kind: Mode) => mains(list).find((r) => r.kind === kind);

  const fetchReplies = useCallback(async (): Promise<AutoReply[] | null> => {
    const res = await fetch(base, { cache: 'no-store' }).catch(() => null);
    const data = await res?.json().catch(() => null);
    if (!res?.ok) {
      const message = errorText(data, t('loadFailed'));
      // 已经载入过时只提示，不能把正在写的内容换掉
      if (loaded.current) toast.error(message);
      else setError(message);
      return null;
    }
    loaded.current = true;
    setError('');
    setReplies(data.replies);
    return data.replies;
  }, [base, t]);

  /** 从服务器重新载入，放弃没保存的修改 */
  const reload = async () => {
    const list = await fetchReplies();
    if (!list) return;
    const draft = toDraft(mains(list), options, f('defaultPrompt'));
    const active = mains(list).find((r) => r.enabled);
    const current: Edited = { mode: active?.kind ?? 'none', draft };
    setSaved(current);
    // 一条都没设置过时，先替他选好最省事的方式
    setEdited(list.length > 0 || !canEdit ? current : { mode: options.canUseAi && options.models.length > 0 ? 'ai' : 'text', draft });
  };

  useEffect(() => {
    void reload();
    // 只在打开页面时载入一次，之后由保存触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base]);

  const mode = edited?.mode ?? 'none';
  const main = replies ? mainOf(replies, mode) : undefined;
  const locked = isLocked(main, options);
  const dirty = Boolean(
    canEdit &&
      edited &&
      saved &&
      (edited.mode !== saved.mode ||
        (mode === 'text' && JSON.stringify(edited.draft.texts) !== JSON.stringify(saved.draft.texts)) ||
        (mode === 'ai' &&
          !locked &&
          (edited.draft.prompt !== saved.draft.prompt || JSON.stringify(edited.draft.model) !== JSON.stringify(saved.draft.model)))),
  );

  const save = async (): Promise<boolean> => {
    if (!dirty || !edited || !replies) return true;
    const content = mode === 'none' || locked ? {} : draftContent(mode, edited.draft, options.vendors);
    if (typeof content === 'string') {
      toast.error(f(content));
      return false;
    }
    setSaving(true);
    const url = (id: string) => `${base}/${encodeURIComponent(id)}`;
    // 同时只能有一条回复所有消息，先停掉原来的
    const others = mains(replies).filter((r) => r.enabled && r.id !== main?.id);
    const stopped: SimpleReply[] = [];
    let ok = true;
    for (const other of others) {
      ok = Boolean(await sendJson(url(other.id), 'PATCH', { enabled: false }, t('saveFailed')));
      if (!ok) break;
      stopped.push(other);
    }
    if (ok && mode !== 'none') {
      ok = Boolean(
        main
          ? await sendJson(url(main.id), 'PATCH', { enabled: true, ...content }, t('saveFailed'))
          : await sendJson(base, 'POST', { reply: { kind: mode, ...content } }, t('saveFailed')),
      );
    }
    if (ok) {
      await reload();
      // 可能新添加了模型，也要更新机器人的状态
      router.refresh();
    } else {
      for (const other of stopped) await sendJson(url(other.id), 'PATCH', { enabled: true }, t('saveFailed'));
    }
    setSaving(false);
    return ok;
  };
  useImperativeHandle(ref, () => ({ save }));

  if (error) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    );
  }
  if (!edited || !replies) {
    return <Loader2 className="mx-auto my-16 size-5 animate-spin text-muted-foreground" aria-label={t('loading')} />;
  }

  // 停用的“回复所有消息”是切换方式时留下的，不当成规则列出来
  const rules = replies.filter((r) => !isMain(r));
  // 不挑内容的流程会先处理所有消息，平时的回答就轮不到了
  const taking = flows.find((flow) => {
    const { event, words, where } = startOf(flow.graph).data;
    return flow.enabled && event === 'message' && words.length === 0 && where === 'all';
  });
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="min-w-0 space-y-4">
        <Card className="space-y-5 p-5 sm:p-6">
          <h2 className="text-base font-semibold">{t('title')}</h2>
          {taking && mode !== 'none' ? (
            <p className="rounded-xl bg-warning-soft px-3.5 py-2.5 text-sm text-warning">{t('takenOver', { name: taking.name })}</p>
          ) : null}
          <Segmented
            label={t('title')}
            value={mode}
            onChange={(next) => setEdited({ ...edited, mode: next })}
            options={(['ai', 'text', 'none'] as const).map((value) => ({
              value,
              label: t(`mode.${value}`),
              disabled: !canEdit || (value === 'ai' && !options.canUseAi && !mainOf(replies, 'ai')),
            }))}
          />
          {mode === 'none' ? (
            <p className="text-sm text-muted-foreground">{t('noneHint')}</p>
          ) : (
            <ReplyFields
              id="main"
              kind={mode}
              draft={edited.draft}
              onChange={(draft) => setEdited({ ...edited, draft })}
              options={options}
              reply={main}
              disabled={!canEdit}
            />
          )}
          {bot.platform === 'discord' ? (
            <p className="text-sm text-muted-foreground">
              {t.rich('discordHint', {
                link: (chunks) => (
                  <Link href="/discord/commands" className="text-brand underline underline-offset-4">
                    {chunks}
                  </Link>
                ),
              })}
            </p>
          ) : null}
          {canEdit ? (
            <div className="flex items-center gap-3">
              <Button type="button" variant={primary ? 'default' : 'outline'} disabled={!dirty || saving} onClick={() => void save()}>
                {saving ? <Loader2 className="animate-spin" aria-hidden /> : null}
                {t(dirty ? 'save' : 'saved')}
              </Button>
              {main ? null : dirty ? <span className="text-xs text-muted-foreground">{t('notYet')}</span> : null}
            </div>
          ) : null}
          {mode === 'ai' ? (
            <div className="border-t border-border pt-5">
              <Knowledge botId={bot.id} canEdit={canEdit} />
            </div>
          ) : null}
        </Card>
        <ReplyRules
          bot={bot}
          replies={rules}
          options={options}
          canEdit={canEdit}
          onChanged={async () => {
            await fetchReplies();
            router.refresh();
          }}
        />
        <BotFlows bot={bot} flows={flows} canUseAi={options.canUseAi} canEdit={canEdit} />
      </div>
      <TryChat botId={bot.id} dirty={dirty} onSave={save} />
    </div>
  );
}
