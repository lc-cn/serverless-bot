'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, PartyPopper, Send, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Overlay } from '@/components/ui/overlay';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { splitWords } from '@/lib/bots/match-words';
import { canReview, reviewLacks, type WelcomeSettings } from '@/lib/groups/welcome-settings';
import { sendJson } from '@/lib/http/send-json';
import { useCommunityName } from './community-name';
import { GroupCard, type GroupCardProps } from './group-card';

/** 与 welcome-settings 里的上限一致 */
const MAX_TEXT = 1000;
const MAX_QUESTION = 100;
const MAX_ANSWERS = 20;
const MAX_ANSWER = 50;

/** 卡片里的一件事，可以单独关 */
function Part({ title, hint, on, disabled, onChange, children }: { title: string; hint: string; on: boolean; disabled: boolean; onChange: (on: boolean) => void; children: ReactNode }) {
  const id = useId();
  return (
    <div className="space-y-4 border-t border-border pt-4">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <Label htmlFor={id}>{title}</Label>
          <p className="text-[13px] text-muted-foreground">{hint}</p>
        </div>
        <Switch id={id} checked={on} disabled={disabled} onCheckedChange={onChange} />
      </div>
      {on ? children : null}
    </div>
  );
}

/** 选一个群，把正在写的欢迎语发过去看看 */
function TryIt({ bot, communities, text, onClose }: Pick<GroupCardProps, 'bot' | 'communities'> & { text: string; onClose: () => void }) {
  const t = useTranslations('Groups.welcome.try');
  const nameOf = useCommunityName(bot.platform);
  const [id, setId] = useState(communities[0].id);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    const sent = await sendJson(`/api/bots/${encodeURIComponent(bot.id)}/groups/welcome`, 'POST', { communityId: id, text }, t('failed'));
    setBusy(false);
    if (!sent) return;
    toast.success(t('sent'));
    onClose();
  };
  return (
    <Overlay isOpen onClose={onClose} title={t('title')}>
      <div className="space-y-5">
        <p className="text-sm text-muted-foreground">{t('public')}</p>
        <div className="space-y-2">
          <Label htmlFor="welcome-try-group">{t('where')}</Label>
          <Select value={id} onValueChange={setId} disabled={busy}>
            <SelectTrigger id="welcome-try-group">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {communities.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {nameOf(c)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button type="button" disabled={busy} onClick={() => void send()}>
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />}
            {t('send')}
          </Button>
        </div>
      </div>
    </Overlay>
  );
}

type Draft = { text?: string; question?: string; answers?: string };
/** 换一个群看时卡片会重新建，没保存的先放在这里，换回来还在 */
const drafts = new Map<string, Draft>();

/** 迎接新人：进群时说的话，和申请进群时要答对的问题 */
export function WelcomeCard(props: GroupCardProps<'welcome'>) {
  const t = useTranslations('Groups.welcome');
  const { bot, settings, communities, canEdit, busy, save } = props;
  const id = useId();
  /** 改了还没保存的，没动过的跟着已经保存的走 */
  const draftKey = `${bot.id}:${props.scope}`;
  const [draft, keep] = useState<Draft>(() => drafts.get(draftKey) ?? {});
  const setDraft = (next: Draft) => {
    drafts.set(draftKey, next);
    keep(next);
  };
  const [trying, setTrying] = useState(false);
  const text = draft.text ?? settings.text;
  const question = draft.question ?? settings.question;
  const answers = draft.answers ?? settings.answers.join(t('comma'));
  const list = splitWords(answers);
  // 关掉审批以后看不到答案，不能因为它保存不了别的
  const tooMany = settings.review && (list.length > MAX_ANSWERS || list.some((x) => x.length > MAX_ANSWER));
  const locked = !canEdit || busy;

  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  // 关着的那件事里没保存的先不管，它的输入框看不到
  const patch: Partial<WelcomeSettings> = {
    ...(settings.greet && text.trim() !== settings.text ? { text: text.trim() } : {}),
    ...(settings.review && question.trim() !== settings.question ? { question: question.trim() } : {}),
    ...(settings.review && !same(list, settings.answers) ? { answers: list } : {}),
  };
  const dirty = Object.keys(patch).length > 0;
  useEffect(() => {
    if (!dirty || !canEdit) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, canEdit]);
  const nameOf = useCommunityName(bot.platform);
  const all = useTranslations('Groups')('all');
  const here = communities.find((c) => c.id === props.scope);
  /** 切到别的群时卡片会拆掉，提醒一声，免得忘了回来保存 */
  const leaving = useRef('');
  useEffect(() => {
    leaving.current = dirty && canEdit ? t('left', { name: props.scope ? (here ? nameOf(here) : props.scope) : all }) : '';
  });
  useEffect(
    () => () => {
      if (leaving.current) toast.warning(leaving.current);
    },
    [],
  );
  const store = async () => {
    if (await save(patch)) setDraft({});
  };
  /** 第一次打开时先写好一句，不用从空白开始 */
  const turn = (next: Partial<WelcomeSettings>) => save((next.enabled || next.greet) && !settings.text ? { text: t('defaultText'), ...next } : next);

  const lacks = reviewLacks(bot.platform, { question: settings.question, answers: settings.answers });
  const platform = bot.platform === 'qq' ? 'qq' : 'telegram';
  const [before, after] = /\{\s*(?:名字|称呼|name)\s*\}/i.test(text) ? text.split(/\{\s*(?:名字|称呼|name)\s*\}([\s\S]*)/i) : ['', ` ${text}`];

  return (
    <GroupCard card="welcome" icon={PartyPopper} hint={canReview(bot.platform) ? undefined : t('hintDiscord')} {...props} save={turn}>
      <Part title={t('greet')} hint={t(bot.platform === 'discord' ? 'greetHintDiscord' : 'greetHint')} on={settings.greet} disabled={locked} onChange={(greet) => void turn({ greet })}>
        <div className="space-y-3">
          <Textarea id={`${id}-text`} aria-label={t('text')} className="min-h-28" maxLength={MAX_TEXT} disabled={locked} value={text} placeholder={t('textPlaceholder')} onChange={(e) => setDraft({ ...draft, text: e.target.value })} />
          {text.trim() ? (
            <div className="space-y-1.5 rounded-lg bg-muted px-3 py-2.5">
              <p className="text-xs text-muted-foreground">{t('preview')}</p>
              <p className="whitespace-pre-wrap break-words text-sm">
                {before}
                <span className="text-brand">@{t('sample')}</span>
                {after}
              </p>
            </div>
          ) : (
            <p className="text-[13px] text-warning">{t('textEmpty')}</p>
          )}
          {canEdit && communities.length > 0 ? (
            <Button type="button" variant="outline" size="sm" disabled={busy || !text.trim()} onClick={() => setTrying(true)}>
              <Send aria-hidden />
              {t('try.open')}
            </Button>
          ) : null}
        </div>
      </Part>

      {canReview(bot.platform) ? (
        <Part title={t('review')} hint={t(`reviewHint.${platform}`)} on={settings.review} disabled={locked} onChange={(review) => void save({ review })}>
          <div className="space-y-4">
            {lacks ? (
              <p className="flex items-start gap-2 rounded-lg bg-warning-soft px-3 py-2 text-[13px]" role="status">
                <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                {t(`lacks.${lacks}`)}
              </p>
            ) : null}
            <div className="space-y-2">
              <Label htmlFor={`${id}-question`}>{t('question')}</Label>
              <Input id={`${id}-question`} maxLength={MAX_QUESTION} disabled={locked} value={question} placeholder={t('questionPlaceholder')} onChange={(e) => setDraft({ ...draft, question: e.target.value })} />
              <p className="text-xs text-muted-foreground">{t(`questionHint.${platform}`)}</p>
            </div>
            <div className="space-y-2">
              <Label htmlFor={`${id}-answers`}>{t('answers')}</Label>
              <Input id={`${id}-answers`} disabled={locked} aria-invalid={tooMany} value={answers} placeholder={t('answersPlaceholder')} onChange={(e) => setDraft({ ...draft, answers: e.target.value })} />
              <p className={tooMany ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>{t(tooMany ? 'answersTooMany' : 'answersHint')}</p>
            </div>
            <p className="text-[13px] text-muted-foreground">{t(`wrong.${platform}`)}</p>
          </div>
        </Part>
      ) : null}

      {dirty && canEdit ? (
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
          <p className="mr-auto text-[13px] text-muted-foreground" role="status">
            {t('unsaved')}
          </p>
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setDraft({})}>
            {t('undo')}
          </Button>
          <Button type="button" size="sm" disabled={busy || tooMany} onClick={() => void store()}>
            {t('save')}
          </Button>
        </div>
      ) : null}
      {trying ? <TryIt bot={bot} communities={communities} text={text.trim()} onClose={() => setTrying(false)} /> : null}
    </GroupCard>
  );
}
