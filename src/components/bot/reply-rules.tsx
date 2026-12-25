'use client';

import { useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Overlay } from '@/components/ui/overlay';
import { Segmented } from '@/components/ui/segmented';
import { Switch } from '@/components/ui/switch';
import { Link } from '@/i18n/navigation';
import type { AutoReply, ReplyWhere } from '@/lib/bots/auto-reply';
import { sendJson } from '@/lib/http/send-json';
import { draftContent, isLocked, ReplyFields, toDraft, type ReplyKind, type ReplyOptions, type SimpleReply } from './reply-fields';

/** 只有私聊的平台，不用选在哪里生效 */
const PRIVATE_ONLY = ['wechat_mp'];
const splitWords = (text: string) => text.split(/[,，、\n]+/).map((w) => w.trim()).filter(Boolean);

/** 「地址」「在哪」 */
function useWordList() {
  const t = useTranslations('ReplyRules');
  return (words: string[]) => words.map((word) => t('quoted', { word })).join(t('or'));
}

function RuleForm({
  bot,
  reply,
  options,
  onDone,
  onCancel,
}: {
  bot: { id: string; platform: string };
  /** 不传时新建 */
  reply?: SimpleReply;
  options: ReplyOptions;
  onDone: () => Promise<void>;
  onCancel: () => void;
}) {
  const t = useTranslations('ReplyRules');
  const f = useTranslations('ReplyFields');
  const base = `/api/bots/${encodeURIComponent(bot.id)}/replies`;
  const oldWords = reply?.words.join('，') ?? '';
  const [words, setWords] = useState(oldWords);
  const [where, setWhere] = useState<ReplyWhere>(reply?.where ?? 'all');
  const [kind, setKind] = useState<ReplyKind>(reply?.kind ?? 'text');
  const [draft, setDraft] = useState(() => toDraft([reply], options, f('defaultPrompt')));
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const same = reply?.kind === kind;
    const locked = same && isLocked(reply, options);
    const content = locked ? {} : draftContent(kind, draft, options.vendors);
    if (typeof content === 'string') {
      toast.error(f(content));
      return;
    }
    setBusy(true);
    // 没动过的词原样保留，里面可能本来就有逗号
    const when = { where, ...(reply && words === oldWords ? { words: reply.words } : { words: splitWords(words) }) };
    const url = reply ? `${base}/${encodeURIComponent(reply.id)}` : base;
    let saved = same
      ? await sendJson(url, 'PATCH', { ...when, ...content }, t('saveFailed'))
      : await sendJson(base, 'POST', { ...when, reply: { kind, ...content } }, t('saveFailed'));
    // 换了回复方式等于换一条：新的建好再删旧的
    if (saved && reply && !same) saved = await sendJson(url, 'DELETE', undefined, t('saveFailed'));
    if (saved) await onDone();
    setBusy(false);
  };

  return (
    <form onSubmit={submit} className="space-y-5">
      <div className="space-y-2">
        <Label htmlFor="rule-words">{t('whenLabel')}</Label>
        <Input
          id="rule-words"
          required
          value={words}
          maxLength={1000}
          placeholder={t('wordsPlaceholder')}
          onChange={(e) => setWords(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">{t('wordsHint')}</p>
      </div>
      {PRIVATE_ONLY.includes(bot.platform) ? null : (
        <div className="space-y-2">
          <Label>{t('whereLabel')}</Label>
          <Segmented
            label={t('whereLabel')}
            value={where}
            onChange={setWhere}
            options={(['all', 'private', 'group'] as const).map((value) => ({ value, label: t(`where.${value}`) }))}
          />
        </div>
      )}
      <div className="space-y-4">
        <div className="space-y-2">
          <Label>{t('thenLabel')}</Label>
          <Segmented
            label={t('thenLabel')}
            value={kind}
            onChange={setKind}
            options={[
              { value: 'text', label: t('then.text') },
              { value: 'ai', label: t('then.ai'), disabled: !options.canUseAi },
            ]}
          />
        </div>
        <ReplyFields
          id="rule"
          kind={kind}
          draft={draft}
          onChange={setDraft}
          options={options}
          reply={reply?.kind === kind ? reply : undefined}
        />
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
          {t('cancel')}
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {t('save')}
        </Button>
      </div>
    </form>
  );
}

/** 在流程页面里写的复杂配置，用一句话说明它做什么 */
function AdvancedText({ reply }: { reply: Extract<AutoReply, { kind: 'advanced' }> }) {
  const t = useTranslations('ReplyRules');
  const step = useTranslations('StepTypes.labels');
  const list = useWordList();
  const when = reply.conditions.map(({ type, pattern }) =>
    type === 'always' ? null : type === 'regex' ? t('matchesRegex', { pattern }) : t('says', { words: list([pattern]) }),
  );
  const conditions = when.every(Boolean) ? when.join(t('or')) : '';
  const names = reply.steps.slice(0, 3).map((type) => step(type)).join(t('and'));
  const actions =
    reply.agentName !== null
      ? t('askAgent', { name: reply.agentName })
      : names
        ? t(reply.steps.length > 3 ? 'doMore' : 'do', { steps: names })
        : t('doNothing');
  return (
    <>
      <p className="break-words font-medium">
        {t('advancedWhen', { event: t(`event.${reply.eventType}`), conditions: conditions ? t('andCondition', { conditions }) : '' })}
      </p>
      <p className="line-clamp-2 break-words text-muted-foreground">{actions}</p>
      <p className="break-words text-xs text-muted-foreground">
        {reply.name}
        {reply.elsewhere ? ` · ${t('elsewhere')}` : null}
        {reply.own ? null : ` · ${t('global')}`}
      </p>
    </>
  );
}

type Dialog = { type: 'add' } | { type: 'edit' | 'delete'; reply: SimpleReply } | null;

/** “当对方说到……时，就……”的列表 */
export function ReplyRules({
  bot,
  replies,
  options,
  canEdit,
  onChanged,
}: {
  bot: { id: string; platform: string };
  replies: AutoReply[];
  options: ReplyOptions;
  canEdit: boolean;
  onChanged: () => Promise<void>;
}) {
  const t = useTranslations('ReplyRules');
  const list = useWordList();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [busy, setBusy] = useState(false);
  const url = (id: string) => `/api/bots/${encodeURIComponent(bot.id)}/replies/${encodeURIComponent(id)}`;

  const done = async () => {
    await onChanged();
    setDialog(null);
  };
  const run = async (request: Promise<unknown>) => {
    setBusy(true);
    if (await request) await done();
    setBusy(false);
  };

  return (
    <Card className="space-y-4 p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">{t('title')}</h2>
          <p className="text-sm text-muted-foreground">{t('hint')}</p>
        </div>
        {canEdit ? (
          <Button type="button" variant="outline" size="sm" onClick={() => setDialog({ type: 'add' })}>
            <Plus aria-hidden />
            {t('add')}
          </Button>
        ) : null}
      </div>
      {replies.length > 0 ? (
        <ul className="divide-y divide-border">
          {replies.map((r) => (
            <li key={r.id} className="flex items-start gap-3 py-3 text-sm first:pt-0 last:pb-0">
              <div className="min-w-0 flex-1 space-y-0.5">
                {r.kind === 'advanced' ? (
                  <AdvancedText reply={r} />
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-2 font-medium">
                      <span className="min-w-0 break-words">
                        {r.words.length ? t('when', { words: list(r.words) }) : t('whenAny')}
                      </span>
                      {r.where !== 'all' ? <Badge variant="secondary">{t(`where.${r.where}`)}</Badge> : null}
                    </div>
                    <p className="line-clamp-2 break-words text-muted-foreground">
                      {r.kind === 'ai'
                        ? t('replyAi', { prompt: r.prompt || t('noPrompt') })
                        : r.texts.length > 1
                          ? t('replyRandom', { count: r.texts.length, text: r.texts[0] })
                          : t('replyText', { text: r.texts[0] })}
                    </p>
                  </>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {r.kind === 'advanced' ? (
                  <Button asChild variant="ghost" size="sm">
                    <Link href={`/flow/${r.eventType}`}>{t('open')}</Link>
                  </Button>
                ) : canEdit ? (
                  <>
                    <Button type="button" variant="ghost" size="icon-sm" aria-label={t('edit')} title={t('edit')} onClick={() => setDialog({ type: 'edit', reply: r })}>
                      <Pencil />
                    </Button>
                    <Button type="button" variant="ghost" size="icon-sm" aria-label={t('delete')} title={t('delete')} onClick={() => setDialog({ type: 'delete', reply: r })}>
                      <Trash2 />
                    </Button>
                  </>
                ) : null}
                <Switch
                  checked={r.enabled}
                  disabled={busy || !canEdit || (r.kind === 'advanced' && !r.own)}
                  aria-label={t('toggle')}
                  onCheckedChange={(enabled) => void run(sendJson(url(r.id), 'PATCH', { enabled }, t('saveFailed')))}
                />
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      <Overlay isOpen={dialog !== null} onClose={() => setDialog(null)} title={dialog ? t(`dialog.${dialog.type}`) : ''}>
        {dialog?.type === 'delete' ? (
          <div className="space-y-5">
            <p className="text-sm">{t('deleteConfirm')}</p>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setDialog(null)}>
                {t('cancel')}
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={busy}
                onClick={() => void run(sendJson(url(dialog.reply.id), 'DELETE', undefined, t('saveFailed')))}
              >
                {t('delete')}
              </Button>
            </div>
          </div>
        ) : dialog ? (
          <RuleForm
            bot={bot}
            reply={dialog.type === 'edit' ? dialog.reply : undefined}
            options={options}
            onDone={done}
            onCancel={() => setDialog(null)}
          />
        ) : null}
      </Overlay>
    </Card>
  );
}
