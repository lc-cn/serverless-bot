'use client';

import { Fragment, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowLeftRight, Loader2, Plus, X } from 'lucide-react';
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
import { Switch } from '@/components/ui/switch';
import { withHttps } from '@/lib/shared/with-https';
import { Textarea } from '@/components/ui/textarea';
import { canGiveReason, canPush, hasGroups } from '@/lib/bots/platform-abilities';
import { UNITS } from '@/lib/follow-ups/due';
import { saysLater, silentBefore, checksFor, MEDIA, nextOf, PICKS, repliesTo, VALUE_OPS, type CheckData, type NodeData, type StartData } from '@/lib/canvas/graph';
import { sendJson } from '@/lib/http/send-json';
import { useEditor } from './editor-context';
import { cn } from '@/lib/shared/utils';
import { EventPicker } from './event-picker';
import { Choice, KeepOrSend, More, NameField, People, TagBar, useNames, Words } from './field-parts';
import { newCheck, useJoinWords, WORK_HOURS } from './kinds';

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

/** 分两条路时看什么，怎么算“是” */
function CheckFields({ id, data }: { id: string; data: CheckData }) {
  const t = useTranslations('Canvas');
  const schedule = useTranslations('Dashboard.schedule');
  const { bot, nodes, links, edit, swap } = useEditor();
  const names = useNames(id);
  const start = nodes.find((n) => n.data.kind === 'start')!.data as StartData;
  const by = data.by ?? 'words';
  const set = (patch: Partial<CheckData>) => edit(id, patch);
  const hours = data.hours ?? WORK_HOURS;
  const value = data.value ?? { name: '', op: 'filled' as const, to: '' };
  const toggle = <T,>(list: T[], x: T) => (list.includes(x) ? list.filter((y) => y !== x) : [...list, x]);
  const box = (key: string, label: string, checked: boolean, onChange: () => void) => (
    <label key={key} className="inline-flex min-h-8 items-center gap-1.5 text-sm pointer-coarse:min-h-11">
      <input type="checkbox" className="size-4 accent-primary" checked={checked} onChange={onChange} /> {label}
    </label>
  );
  const fields = () => {
    switch (by) {
      case 'words':
        return <Words label={t('checkLabel')} hint={t(start.event === 'request' ? 'checkReasonHint' : 'checkHint')} value={data.words} match={data.match} onChange={set} />;
      case 'media':
        return (
          <fieldset>
            <legend className="mb-1 text-sm font-medium">{t('mediaLabel')}</legend>
            <div className="flex flex-wrap gap-x-4">{MEDIA.map((x) => box(x, t(`media.${x}`), Boolean(data.media?.includes(x)), () => set({ media: toggle(data.media ?? [], x) })))}</div>
          </fieldset>
        );
      case 'hours':
        return (
          <>
            <div className="space-y-2">
              <Label htmlFor="step-from">{t('hoursLabel')}</Label>
              <div className="flex items-center gap-2">
                <Input id="step-from" type="time" className="w-32" value={hours.from} onChange={(e) => e.target.value && set({ hours: { ...hours, from: e.target.value } })} />
                <span className="text-sm text-muted-foreground">{t('until')}</span>
                <Input type="time" className="w-32" aria-label={t('hoursEnd')} value={hours.to} onChange={(e) => e.target.value && set({ hours: { ...hours, to: e.target.value } })} />
              </div>
            </div>
            <fieldset>
              <legend className="mb-1 text-sm font-medium">{t('daysLabel')}</legend>
              <div className="grid grid-cols-4 gap-x-2">
                {[1, 2, 3, 4, 5, 6, 0].map((day) => box(String(day), schedule(`weekday.${day as 0}`), hours.days.includes(day), () => set({ hours: { ...hours, days: toggle(hours.days, day) } })))}
              </div>
            </fieldset>
            <TimeZoneSelect value={start.timezone} onChange={(timezone) => edit(nodes.find((n) => n.data.kind === 'start')!.id, { timezone })} />
          </>
        );
      case 'people':
        return <People label={t('peopleLabel')} hint={t('checkPeopleHint')} value={data.people ?? []} onChange={(people) => set({ people })} />;
      case 'tag':
        return <TagField value={data.tag ?? ''} hint={t('checkTagHint')} onChange={(tag) => set({ tag })} />;
      case 'value':
        if (names.length === 0) return <p className="text-sm text-muted-foreground">{t('noNames')}</p>;
        return (
          <>
            <Choice id="step-value" label={t('valueLabel')} value={names.includes(value.name) ? value.name : ''} options={names.map((name) => ({ value: name, label: name }))} onChange={(name) => set({ value: { ...value, name } })} />
            <Choice id="step-op" label={t('opLabel')} value={value.op} options={VALUE_OPS.map((op) => ({ value: op, label: t(`op.${op}`) }))} onChange={(op) => set({ value: { ...value, op } })} />
            {value.op === 'filled' ? null : (
              <Input aria-label={t('opValue')} placeholder={t('opValue')} maxLength={200} value={value.to} onChange={(e) => set({ value: { ...value, to: e.target.value } })} />
            )}
          </>
        );
      default:
        return <p className="text-sm text-muted-foreground">{t(by === 'role' ? 'roleHint' : 'placeHint')}</p>;
    }
  };
  return (
    <>
      <Choice id="step-by" label={t('byLabel')} value={by} options={checksFor(bot.platform, start.event).map((x) => ({ value: x, label: t(`by.${x}`) }))} onChange={(next) => {
        const patch = { ...newCheck(next), ...(next === 'value' ? { value: { name: names[0] ?? '', op: 'filled' as const, to: '' } } : {}) };
        // 看是不是管理员，多半是为了不删管理员的话、不禁言管理员
        const yes = nodes.find((n) => n.id === nextOf(links, id, 'yes'))?.data.kind;
        if (next === 'role' && (yes === 'recall' || yes === 'moderate') && !nextOf(links, id, 'no')) swap(id, patch);
        else set(patch);
      }} />
      <Fragment key={by}>{fields()}</Fragment>
      <Button type="button" variant="outline" size="sm" onClick={() => swap(id)}>
        <ArrowLeftRight aria-hidden /> {t('swap')}
      </Button>
    </>
  );
}

function TagField({ value, hint, onChange }: { value: string; hint: string; onChange: (tag: string) => void }) {
  const t = useTranslations('Canvas');
  return (
    <div className="space-y-2">
      <Label htmlFor="step-tag">{t('tagLabel')}</Label>
      <Input id="step-tag" maxLength={20} value={value} placeholder={t('tagPlaceholder')} onChange={(e) => onChange(e.target.value)} />
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

function LaterFields({ id, data }: { id: string; data: Extract<NodeData, { kind: 'later' }> }) {
  const t = useTranslations('Canvas');
  const { edit, nodes, links } = useEditor();
  const set = (patch: Partial<typeof data>) => edit(id, patch);
  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="step-later">{t('laterAfter')}</Label>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id="step-later"
            type="number"
            min={1}
            max={365}
            className="w-24"
            defaultValue={data.amount}
            onChange={(e) => {
              const amount = Math.round(Number(e.target.value));
              if (amount >= 1 && amount <= 365) set({ amount });
            }}
          />
          <Segmented label={t('laterUnit')} value={data.unit} onChange={(unit) => set({ unit })} options={UNITS.map((x) => ({ value: x, label: t(`unit.${x}`) }))} />
        </div>
        {data.unit === 'minute' ? null : <p className="text-xs text-muted-foreground">{t('laterQuiet')}</p>}
      </div>
      <Choice
        id="step-keeps"
        label={t('laterHeard')}
        value={data.keeps ? 'go' : 'stop'}
        options={(['stop', 'go'] as const).map((x) => ({ value: x, label: t(`heard.${x}`) }))}
        onChange={(x) => set({ keeps: x === 'go' })}
      />
      {silentBefore({ nodes, links }, id) ? <p className="rounded-lg bg-primary-soft px-3 py-2 text-[13px]">{t('laterUsual')}</p> : null}
    </>
  );
}

function StartFields({ id, data }: { id: string; data: StartData }) {
  const t = useTranslations('Canvas');
  const rules = useTranslations('ReplyRules');
  const schedule = useTranslations('Dashboard.schedule');
  const { bot, edit } = useEditor();
  const { event } = data;
  const set = (patch: Partial<StartData>) => edit(id, patch);
  const people = (
    <More label={t('onlyPeople')} filled={Boolean(data.people?.length)}>
      <People label={t('peopleLabel')} hint={t('peopleHint')} value={data.people ?? []} onChange={(people) => set({ people })} />
    </More>
  );
  const fields = () => {
    if (event === 'time') {
      return (
        <>
          <RecipientPicker bot={bot} value={data.to} onChange={(to) => set({ to })} />
          <div className="space-y-2">
            <Label htmlFor="task-repeat">{schedule('when')}</Label>
            <TimeFields timezone={data.timezone} at={data.at} onChange={(at) => set({ at })}>
              <TimeZoneSelect value={data.timezone} onChange={(timezone) => set({ timezone })} />
            </TimeFields>
          </div>
        </>
      );
    }
    if (event === 'message') {
      return (
        <>
          <Words label={t(data.match === 'regex' ? 'startPatternLabel' : 'startWordsLabel')} hint={t('startWordsHint')} value={data.words} match={data.match} onChange={set} />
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
          {people}
        </>
      );
    }
    return (
      <>
        <p className="text-sm text-muted-foreground">{t(`eventHint.${event}`)}</p>
        {event === 'menu' ? <MenuKeys value={data.words} onChange={(words) => set({ words })} /> : null}
        {bot.platform === 'qq' || (bot.platform === 'telegram' && event === 'request') ? (
          <p className="rounded-lg bg-warning-soft px-3 py-2 text-[13px]">{t(bot.platform === 'telegram' ? 'needs.telegram' : event === 'request' ? 'needs.qqRequest' : 'needs.qq')}</p>
        ) : null}
        {bot.platform === 'discord' && !bot.live && (event === 'join' || event === 'leave') ? <p className="rounded-lg bg-warning-soft px-3 py-2 text-[13px]">{t('needs.discord')}</p> : null}
        {['join', 'leave', 'request', 'added'].includes(event) ? people : null}
      </>
    );
  };
  return (
    <>
      <EventPicker platform={bot.platform} value={event} onPick={(next) => set({ event: next, where: 'all', words: [], match: undefined, people: undefined })} />
      <Fragment key={event}>{fields()}</Fragment>
    </>
  );
}

/** 点了哪一个菜单：公众号后台里给菜单填的 KEY */
function MenuKeys({ value, onChange }: { value: string[]; onChange: (keys: string[]) => void }) {
  const t = useTranslations('Canvas');
  const joinWords = useJoinWords();
  const [text, setText] = useState(joinWords(value));
  return (
    <div className="space-y-2">
      <Label htmlFor="step-keys">{t('menuKeys')}</Label>
      <Input
        id="step-keys"
        maxLength={1000}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          onChange([...new Set(e.target.value.split(/[,，、\n]+/).map((x) => x.trim().slice(0, 200)).filter(Boolean))].slice(0, 20));
        }}
      />
      <p className="text-xs text-muted-foreground">{t('menuKeysHint')}</p>
    </div>
  );
}

type FetchData = Extract<NodeData, { kind: 'fetch' }>;
const PLAIN_REQUEST: NonNullable<FetchData['custom']> = { method: 'GET', headers: [], body: '', path: '' };

function FetchFields({ id, data, canSend }: { id: string; data: FetchData; canSend: boolean }) {
  const t = useTranslations('Canvas');
  const { edit } = useEditor();
  const set = (patch: Partial<FetchData>) => edit(id, patch);
  const { custom } = data;
  const change = (patch: Partial<typeof PLAIN_REQUEST>) => set({ custom: { ...(custom ?? PLAIN_REQUEST), ...patch } });
  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="step-url">{t('urlLabel')}</Label>
        <Input id="step-url" data-tags type="text" inputMode="url" maxLength={2000} value={data.url} placeholder="https://" onChange={(e) => set({ url: e.target.value })} onBlur={() => set({ url: withHttps(data.url) })} />
        {custom ? null : <p className="text-xs text-muted-foreground">{t('urlHint')}</p>}
      </div>
      <Choice
        id="step-request"
        label={t('requestLabel')}
        value={custom ? 'custom' : 'simple'}
        options={(['simple', 'custom'] as const).map((x) => ({ value: x, label: t(`request.${x}`) }))}
        onChange={(next) => set({ custom: next === 'custom' ? PLAIN_REQUEST : undefined })}
      />
      {custom ? (
        <>
          <Choice id="step-method" label={t('methodLabel')} value={custom.method} onChange={(method) => change({ method })} options={(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const).map((x) => ({ value: x, label: x }))} />
          <div className="space-y-2">
            <p className="text-sm font-medium">{t('headersLabel')}</p>
            {custom.headers.map((h, i) => (
              <div key={i} className="flex items-center gap-2">
                <Input className="min-w-0 flex-1" aria-label={t('headerName')} placeholder="Authorization" maxLength={100} value={h.name} onChange={(e) => change({ headers: custom.headers.with(i, { ...h, name: e.target.value }) })} />
                <Input className={cn('min-w-0 flex-[2]', /auth|key|token|secret/i.test(h.name) && 'not-focus:[-webkit-text-security:disc]')} data-tags aria-label={t('headerValue')} placeholder={t('headerValue')} maxLength={2000} value={h.value} onChange={(e) => change({ headers: custom.headers.with(i, { ...h, value: e.target.value }) })} />
                <Button type="button" variant="ghost" size="icon-sm" aria-label={t('removeHeader')} onClick={() => change({ headers: custom.headers.toSpliced(i, 1) })}>
                  <X />
                </Button>
              </div>
            ))}
            {custom.headers.length < 10 ? (
              <Button type="button" variant="ghost" size="sm" onClick={() => change({ headers: [...custom.headers, { name: '', value: '' }] })}>
                <Plus aria-hidden /> {t('addHeader')}
              </Button>
            ) : null}
          </div>
          {custom.method === 'GET' ? null : (
            <div className="space-y-2">
              <Label htmlFor="step-body">{t('bodyLabel')}</Label>
              <Textarea id="step-body" rows={4} maxLength={8000} className="font-mono text-[13px]" value={custom.body} placeholder={'{"id": "{…}"}'} onChange={(e) => change({ body: e.target.value })} />
            </div>
          )}
          <TagBar id={id} />
          <div className="space-y-2">
            <Label htmlFor="step-path">{t('pathLabel')}</Label>
            <Input id="step-path" maxLength={200} value={custom.path} placeholder="data.status" onChange={(e) => change({ path: e.target.value })} />
            <p className="text-xs text-muted-foreground">{t('pathHint')}</p>
          </div>
        </>
      ) : null}
      <KeepOrSend value={data.save} canSend={canSend} defaultName={t('defaultName.result')} onChange={(save) => set({ save })} />
      {custom ? (
        <div className="space-y-2">
          {custom.more?.length ? <p className="text-sm font-medium">{t('moreFields')}</p> : null}
          {(custom.more ?? []).map((x, i, all) => (
            <div key={i} className="flex items-center gap-2">
              <Input className="min-w-0 flex-[3]" aria-label={t('pathLabel')} placeholder="data.count" maxLength={200} value={x.path} onChange={(e) => change({ more: all.with(i, { ...x, path: e.target.value }) })} />
              <Input className="min-w-0 flex-[2]" aria-label={t('nameLabel')} placeholder={t('nameLabel')} maxLength={20} value={x.name} onChange={(e) => change({ more: all.with(i, { ...x, name: e.target.value.replace(/[{}]/g, '') }) })} />
              <Button type="button" variant="ghost" size="icon-sm" aria-label={t('removeHeader')} onClick={() => change({ more: all.toSpliced(i, 1) })}>
                <X />
              </Button>
            </div>
          ))}
          {(custom.more?.length ?? 0) < 8 ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => change({ more: [...(custom.more ?? []), { path: '', name: '' }] })}>
              <Plus aria-hidden /> {t('addField')}
            </Button>
          ) : null}
        </div>
      ) : null}
      <Choice
        id="step-fail"
        label={t('failLabel')}
        value={data.goesOn ? 'goOn' : 'stop'}
        options={(['stop', 'goOn'] as const).map((x) => ({ value: x, label: t(`fail.${x}`) }))}
        hint={data.goesOn ? t('failHint') : undefined}
        onChange={(x) => set({ goesOn: x === 'goOn' || undefined })}
      />
    </>
  );
}

/** 禁言多少分钟 */
const MUTES = [10, 60, 720, 1440, 10_080, 43_200];

/** 这一步的内容。电脑上展开在节点下方，手机上从底部弹出 */
export function StepFields({ id, data }: { id: string; data: NodeData }) {
  return (
    <div data-step-fields className="space-y-4">
      <Fields id={id} data={data} />
    </div>
  );
}

function Fields({ id, data }: { id: string; data: NodeData }) {
  const t = useTranslations('Canvas');
  const { bot, nodes, links, models, vendors, canUseImages, edit } = useEditor();
  const set = (patch: Partial<NodeData>) => edit(id, patch);
  const start = nodes.find((n) => n.data.kind === 'start')!.data as StartData;
  const canSend = repliesTo(bot.platform, start.event) !== null;

  switch (data.kind) {
    case 'start':
      return <StartFields id={id} data={data} />;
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
          <TagBar id={id} />
          {start.event === 'message' ? (
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <Label htmlFor="step-later">{t('laterLabel')}</Label>
                <p className="text-xs text-muted-foreground">{t('laterHint')}</p>
              </div>
              <Switch id="step-later" checked={saysLater({ nodes, links }, { id, data })} onCheckedChange={(later) => set({ later })} />
            </div>
          ) : null}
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
          <TagBar id={id} />
          <ModelField modelId={data.modelId} onChange={(modelId) => set({ modelId })} />
          <KeepOrSend value={data.save} canSend={canSend} defaultName={t('defaultName.answer')} onChange={(save) => set({ save })} />
        </>
      );
    case 'ask':
      return <AskFields id="step" items={data.items} onChange={(items) => set({ items })} />;
    case 'check':
      return <CheckFields id={id} data={data} />;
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
          </div>
          <TagBar id={id} />
        </>
      );
    case 'fetch':
      return <FetchFields id={id} data={data} canSend={canSend} />;
    case 'pick':
      return (
        <>
          <Choice id="step-what" label={t('pickLabel')} value={data.what} options={PICKS.map((x) => ({ value: x, label: t(`pick.${x}`) }))} onChange={(what) => set({ what, pattern: '' })} />
          {data.what === 'after' || data.what === 'regex' ? (
            <div className="space-y-2">
              <Label htmlFor="step-pattern">{t(`pickPattern.${data.what}`)}</Label>
              <Input id="step-pattern" maxLength={200} value={data.pattern} placeholder={t(`pickPlaceholder.${data.what}`)} onChange={(e) => set({ pattern: e.target.value })} />
              {data.what === 'regex' ? <p className="text-xs text-muted-foreground">{t('patternHint')}</p> : null}
            </div>
          ) : null}
          <NameField value={data.name} onChange={(name) => set({ name })} />
          <p className="text-xs text-muted-foreground">{t('pickHint')}</p>
        </>
      );
    case 'tag':
      return (
        <>
          <Segmented label={t('tagOpLabel')} value={data.op} onChange={(op) => set({ op })} options={(['add', 'remove'] as const).map((x) => ({ value: x, label: t(`tagOp.${x}`) }))} />
          <TagField value={data.tag} hint={t(hasGroups(bot.platform) && start.event === 'message' ? 'tagHintGroups' : 'tagHint')} onChange={(tag) => set({ tag })} />
        </>
      );
    case 'forward':
      return (
        <>
          <RecipientPicker bot={bot} value={data.to} onChange={(to) => set({ to })} />
          <p className="text-xs text-muted-foreground">{t('forwardHint')}</p>
        </>
      );
    case 'recall':
      return <p className="text-sm text-muted-foreground">{t(bot.platform === 'qq' ? 'recallHintQq' : bot.platform === 'discord' ? 'recallHintDiscord' : 'recallHint')}</p>;
    case 'moderate':
      return (
        <>
          <Segmented label={t('moderateLabel')} value={data.remove ? 'remove' : 'mute'} onChange={(x) => set({ remove: x === 'remove' })} options={(['mute', 'remove'] as const).map((x) => ({ value: x, label: t(`moderate.${x}`) }))} />
          {data.remove ? null : (
            <Choice
              id="step-mute"
              label={t('muteLabel')}
              value={String(data.minutes)}
              options={[...new Set([...MUTES, data.minutes])].sort((a, b) => a - b).map((x) => ({ value: String(x), label: x % 1440 === 0 ? t('days', { count: x / 1440 }) : x % 60 === 0 ? t('hours', { count: x / 60 }) : t('minutes', { count: x }) }))}
              onChange={(x) => set({ minutes: Number(x) })}
            />
          )}
          <p className="text-xs text-muted-foreground">{t(bot.platform === 'discord' ? 'moderateHintDiscord' : data.remove ? 'removeHint' : 'muteHint')}</p>
        </>
      );
    case 'approve':
      return (
        <>
          <Segmented label={t('approveLabel')} value={data.accept ? 'yes' : 'no'} onChange={(x) => set({ accept: x === 'yes' })} options={(['yes', 'no'] as const).map((x) => ({ value: x, label: t(`approve.${x}`) }))} />
          {!data.accept && canGiveReason(bot.platform) ? (
            <div className="space-y-2">
              <Label htmlFor="step-reason">{t('reasonLabel')}</Label>
              <Textarea id="step-reason" rows={2} maxLength={200} value={data.reason} onChange={(e) => set({ reason: e.target.value })} />
            </div>
          ) : null}
          <p className="text-xs text-muted-foreground">{t('approveHint')}</p>
        </>
      );
    case 'later':
      return <LaterFields id={id} data={data} />;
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
