'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Overlay } from '@/components/ui/overlay';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Link, useRouter } from '@/i18n/navigation';
import type { AutoReply, AutoReplyUpdate } from '@/lib/bots/auto-reply';
import { errorText } from '@/lib/http/api-wire-error';
import { sendJson } from '@/lib/http/send-json';
import { ReplyForm, type ReplyModel, type ReplyVendor } from './reply-form';

type Editable = Exclude<AutoReply, { kind: 'advanced' }>;
export type ReplyOptions = { models: ReplyModel[]; vendors: ReplyVendor[]; canUseAi: boolean };

function EditForm({
  reply,
  models,
  canUseAi,
  onSave,
  onCancel,
}: {
  reply: Editable;
  models: ReplyModel[];
  canUseAi: boolean;
  onSave: (change: AutoReplyUpdate) => Promise<void>;
  onCancel: () => void;
}) {
  const t = useTranslations('AutoReplies');
  const f = useTranslations('Onboarding.reply');
  const [keyword, setKeyword] = useState(reply.keyword);
  const [content, setContent] = useState(reply.kind === 'text' ? reply.text : reply.prompt);
  const [modelId, setModelId] = useState(reply.kind === 'ai' ? (reply.modelId ?? '') : '');
  const [busy, setBusy] = useState(false);
  const agentLocked = reply.kind === 'ai' && (reply.shared || !canUseAi);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    await onSave({
      keyword,
      ...(reply.kind === 'text'
        ? { text: content }
        : agentLocked
          ? {}
          : { prompt: content, ...(modelId ? { modelId } : {}) }),
    });
    setBusy(false);
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="edit-keyword">{f('keyword')}</Label>
        <Input id="edit-keyword" value={keyword} maxLength={200} placeholder={f('keywordPlaceholder')} onChange={(e) => setKeyword(e.target.value)} />
        <p className="text-xs text-muted-foreground">{t('keywordHint')}</p>
      </div>
      {agentLocked ? (
        <p className="text-sm text-muted-foreground">{t(canUseAi ? 'sharedAgent' : 'noAgentPermission')}</p>
      ) : (
        <>
          {reply.kind === 'ai' ? (
            <div className="space-y-2">
              <Label>{f('model')}</Label>
              <Select value={modelId} onValueChange={setModelId}>
                <SelectTrigger aria-label={f('model')}>
                  <SelectValue placeholder={t('chooseModel')} />
                </SelectTrigger>
                <SelectContent>
                  {models.map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          <div className="space-y-2">
            <Label htmlFor="edit-content">{f(reply.kind === 'text' ? 'text' : 'prompt')}</Label>
            <Textarea
              id="edit-content"
              rows={8}
              required={reply.kind === 'text'}
              maxLength={reply.kind === 'text' ? 4000 : 8000}
              value={content}
              onChange={(e) => setContent(e.target.value)}
            />
          </div>
        </>
      )}
      {reply.kind === 'ai' && canUseAi ? (
        <Link href={`/agents/${reply.agentId}`} className="inline-block text-sm text-primary underline-offset-4 hover:underline">
          {t('moreAgent')}
        </Link>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
          {t('cancel')}
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? <Loader2 className="mr-2 size-4 animate-spin" aria-hidden /> : null}
          {t('save')}
        </Button>
      </div>
    </form>
  );
}

type Dialog = { type: 'add' } | { type: 'edit' | 'delete'; reply: Editable } | null;

export function AutoReplies({
  bot,
  options,
  canEdit,
}: {
  bot: { id: string; platform: string };
  options: ReplyOptions;
  canEdit: boolean;
}) {
  const t = useTranslations('AutoReplies');
  const router = useRouter();
  const base = `/api/bots/${encodeURIComponent(bot.id)}/replies`;
  const [replies, setReplies] = useState<AutoReply[] | null>(null);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState<Dialog>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(base, { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(errorText(data, t('loadFailed')));
      setReplies(data.replies);
      setError('');
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : t('loadFailed'));
    }
  }, [base, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const update = async (id: string, change: AutoReplyUpdate) => {
    setBusyId(id);
    const ok = await sendJson(`${base}/${encodeURIComponent(id)}`, 'PATCH', change, t('saveFailed'));
    if (ok) {
      await load();
      setDialog(null);
    }
    setBusyId(null);
  };

  const remove = async (id: string) => {
    setBusyId(id);
    if (await sendJson(`${base}/${encodeURIComponent(id)}`, 'DELETE', undefined, t('deleteFailed'))) {
      await load();
      setDialog(null);
    }
    setBusyId(null);
  };

  return (
    <Card>
      <CardContent className="space-y-4 pt-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">{t('hint')}</p>
          {canEdit ? (
            <Button type="button" size="sm" onClick={() => setDialog({ type: 'add' })}>
              <Plus className="mr-2 size-4" aria-hidden />
              {t('add')}
            </Button>
          ) : null}
        </div>
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        {replies?.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">{t('empty')}</p> : null}
        <ul className="divide-y divide-border">
          {replies?.map((r) => (
            <li key={r.id} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                  <span className="min-w-0 break-words">
                    {r.kind === 'advanced' ? r.name : r.keyword ? t('whenKeyword', { keyword: r.keyword }) : t('whenAny')}
                  </span>
                  <Badge variant="secondary">{t(`kind.${r.kind}`)}</Badge>
                  {!r.enabled ? <Badge variant="outline">{t('off')}</Badge> : null}
                </div>
                <p className="line-clamp-2 break-words text-sm text-muted-foreground">
                  {r.kind === 'text' ? r.text : r.kind === 'ai' ? r.prompt || t('noPrompt') : t('advancedHint')}
                </p>
              </div>
              {r.kind === 'advanced' ? (
                <Button asChild variant="outline" size="sm">
                  <Link href="/flow/message">{t('open')}</Link>
                </Button>
              ) : canEdit ? (
                <div className="flex shrink-0 items-center gap-1">
                  <Switch
                    checked={r.enabled}
                    disabled={busyId !== null}
                    aria-label={t('toggle')}
                    onCheckedChange={(enabled) => void update(r.id, { enabled })}
                  />
                  <Button type="button" variant="ghost" size="icon" aria-label={t('edit')} title={t('edit')} onClick={() => setDialog({ type: 'edit', reply: r })}>
                    <Pencil className="size-4" />
                  </Button>
                  <Button type="button" variant="ghost" size="icon" aria-label={t('delete')} title={t('delete')} onClick={() => setDialog({ type: 'delete', reply: r })}>
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </CardContent>

      <Overlay
        isOpen={dialog !== null}
        onClose={() => setDialog(null)}
        title={dialog ? t(`title.${dialog.type}`) : undefined}
      >
        {dialog?.type === 'add' ? (
          <ReplyForm
            bot={bot}
            {...options}
            backLabel={t('cancel')}
            onBack={() => setDialog(null)}
            onDone={() => {
              setDialog(null);
              toast.success(t('added'));
              void load();
              // 表单里可能新建了模型连接，更新编辑时可选的模型
              router.refresh();
            }}
          />
        ) : dialog?.type === 'edit' ? (
          <EditForm
            key={dialog.reply.id}
            reply={dialog.reply}
            models={options.models}
            canUseAi={options.canUseAi}
            onSave={(change) => update(dialog.reply.id, change)}
            onCancel={() => setDialog(null)}
          />
        ) : dialog ? (
          <div className="space-y-4">
            <p className="text-sm">{t('deleteConfirm')}</p>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setDialog(null)}>
                {t('cancel')}
              </Button>
              <Button type="button" variant="destructive" disabled={busyId !== null} onClick={() => void remove(dialog.reply.id)}>
                {t('delete')}
              </Button>
            </div>
          </div>
        ) : null}
      </Overlay>
    </Card>
  );
}
