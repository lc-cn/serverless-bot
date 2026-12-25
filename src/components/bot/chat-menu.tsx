'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, PanelBottom, Plus, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ErrorAlert, LoadingBlock } from '@/components/ui/page';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { menuProblem, menuRulesFor, type ChatMenu as Menu, type MenuItem, type MenuLeaf, type MenuRules } from '@/lib/bots/chat-menu';
import { getJson, reason } from '@/lib/http/get-json';
import { sendJson } from '@/lib/http/send-json';
import { FailureText } from './failure-notice';
import { SettingsGroup } from './settings-group';

type Do = MenuItem['do'];

/** 换一种动作，名字留着 */
function blank(name: string, kind: Do): MenuItem {
  switch (kind) {
    case 'open':
      return { name, do: 'open', url: '' };
    case 'mini':
      return { name, do: 'mini', appId: '', path: '', url: '' };
    case 'group':
      return { name, do: 'group', items: [{ name: '', do: 'say', text: '' }] };
    default:
      return { name, do: 'say', text: '' };
  }
}

/** 名字、点了以后做什么、做这件事要填的内容 */
function ItemFields({ item, label, rules, inGroup, onChange, onRemove }: { item: MenuItem; label: string; rules: MenuRules; inGroup?: boolean; onChange: (item: MenuItem) => void; onRemove: () => void }) {
  const t = useTranslations('ChatMenu');
  const name = item.name.trim() || label;
  const kinds: Do[] = [...rules.kinds.filter((kind) => !inGroup || kind !== 'group'), ...(item.do === 'keep' ? (['keep'] as const) : [])];
  return (
    <div className="flex items-start gap-2">
      <div className="flex min-w-0 flex-1 flex-wrap gap-2">
        <Input className="min-w-0 flex-1 basis-32" aria-label={label} maxLength={40} value={item.name} placeholder={t('namePlaceholder')} onChange={(e) => onChange({ ...item, name: e.target.value })} />
        {kinds.length > 1 ? (
        <Select value={item.do} onValueChange={(x) => onChange(blank(item.name, x as Do))}>
          <SelectTrigger className="min-w-0 flex-1 basis-36" aria-label={t('does', { name })}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {kinds.map((kind) => (
              <SelectItem key={kind} value={kind}>
                {t(`do.${kind}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        ) : null}
        {item.do === 'say' && !rules.saysName ? (
          <Input className="basis-full" aria-label={t('say')} title={t('say')} maxLength={120} value={item.text} placeholder={t('sayPlaceholder')} onChange={(e) => onChange({ ...item, text: e.target.value })} />
        ) : null}
        {item.do === 'mini' ? (
          <>
            <Input className="min-w-0 flex-1 basis-40" aria-label={t('appId')} maxLength={50} value={item.appId} placeholder={t('appId')} onChange={(e) => onChange({ ...item, appId: e.target.value })} />
            <Input className="min-w-0 flex-1 basis-40" aria-label={t('path')} maxLength={500} value={item.path} placeholder={t('path')} onChange={(e) => onChange({ ...item, path: e.target.value })} />
          </>
        ) : null}
        {item.do === 'open' || item.do === 'mini' ? (
          <Input
            type="url"
            inputMode="url"
            className="basis-full"
            aria-label={t(item.do === 'mini' ? 'miniUrl' : 'url')}
            maxLength={1000}
            value={item.url}
            placeholder={item.do === 'mini' ? t('miniUrl') : 'https://'}
            onChange={(e) => onChange({ ...item, url: e.target.value })}
          />
        ) : null}
      </div>
      <Button type="button" variant="ghost" size="icon" aria-label={t('remove', { name })} onClick={onRemove}>
        <X className="size-4" />
      </Button>
    </div>
  );
}

function MenuEditor({ items, rules, onChange }: { items: MenuItem[]; rules: MenuRules; onChange: (items: MenuItem[]) => void }) {
  const t = useTranslations('ChatMenu');
  const newItem: MenuLeaf = { name: '', do: 'say', text: '' };
  return (
    <div className="space-y-3">
      {items.length ? (
        <ol className="space-y-3">
          {items.map((item, i) => (
            <li key={i} className="space-y-2 rounded-xl border border-border p-3">
              <ItemFields item={item} label={t('name', { n: i + 1 })} rules={rules} onChange={(x) => onChange(items.with(i, x))} onRemove={() => onChange(items.toSpliced(i, 1))} />
              {item.do === 'group' ? (
                <div className="space-y-2 border-l-2 border-border pl-3 max-sm:space-y-5">
                  {item.items.map((sub, j) => (
                    <ItemFields
                      key={j}
                      item={sub}
                      label={t('subName', { group: item.name.trim() || t('nth', { n: i + 1 }), n: j + 1 })}
                      rules={rules}
                      inGroup
                      onChange={(x) => onChange(items.with(i, { ...item, items: item.items.with(j, x as MenuLeaf) }))}
                      onRemove={() => onChange(items.with(i, { ...item, items: item.items.toSpliced(j, 1) }))}
                    />
                  ))}
                  {item.items.length < rules.sub ? (
                    <Button type="button" variant="ghost" size="sm" onClick={() => onChange(items.with(i, { ...item, items: [...item.items, newItem] }))}>
                      <Plus aria-hidden />
                      {t('addSub')}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-sm text-muted-foreground">{t('empty')}</p>
      )}
      {!rules.saysName && items.some((x) => x.do === 'say' || x.do === 'group') ? <p className="text-xs text-muted-foreground">{t('sayHint')}</p> : null}
      {items.length < rules.top ? (
        <Button type="button" variant="ghost" size="sm" className="-mx-2" onClick={() => onChange([...items, newItem])}>
          <Plus aria-hidden />
          {t('add')}
        </Button>
      ) : null}
    </div>
  );
}

/** 不能从这里改时，只列出来 */
function MenuNames({ items }: { items: MenuItem[] }) {
  const t = useTranslations('ChatMenu');
  if (!items.length) return null;
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">{t('current')}</p>
      <ul className="flex flex-wrap items-start gap-2 text-sm">
        {items.map((item, i) => (
          <li key={i} className="rounded-lg border border-border px-3 py-2">
            {item.name}
            {item.do === 'group' ? (
              <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                {item.items.map((sub, j) => (
                  <li key={j}>{sub.name}</li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 聊天窗口底部的菜单，改完单独发布。没有菜单的平台不显示 */
export function ChatMenu({ bot }: { bot: { id: string; platform: string } }) {
  const rules = menuRulesFor(bot.platform);
  return rules ? <MenuCard bot={bot} rules={rules} /> : null;
}

function MenuCard({ bot, rules }: { bot: { id: string; platform: string }; rules: MenuRules }) {
  const t = useTranslations('ChatMenu');
  const url = `/api/bots/${encodeURIComponent(bot.id)}/menu`;
  const [menu, setMenu] = useState<Menu | null>(null);
  const [items, setItems] = useState<MenuItem[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setMenu(null);
    setError('');
    try {
      const { menu: live } = await getJson<{ menu: Menu }>(url, t('loadFailed'));
      setMenu(live);
      setItems(live.items);
    } catch (e) {
      setError(reason(e, t('loadFailed')));
    }
    // 页面刷新时 t 会变，不能跟着重新载入，免得盖掉正在改的内容
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);
  useEffect(() => void load(), [load]);

  const dirty = Boolean(menu) && JSON.stringify(items) !== JSON.stringify(menu!.items);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  /** 第一处没填好的地方 */
  const firstProblem = (): string | null => {
    const say = (item: MenuItem, inGroup: boolean) => {
      const problem = menuProblem(item, rules, inGroup);
      const max = inGroup ? rules.subName : rules.topName;
      return problem && t(`problem.${problem === 'url' && rules.httpsOnly ? 'urlHttps' : problem}`, { name: item.name.trim(), max: max / 2, letters: max });
    };
    for (const item of items) {
      const problem = say(item, false) ?? (item.do === 'group' ? item.items.map((x) => say(x, true)).find(Boolean) : null);
      if (problem) return problem;
    }
    return null;
  };
  const publish = async () => {
    const problem = firstProblem();
    if (problem) return void toast.error(problem);
    setBusy(true);
    const saved = await sendJson<{ items: MenuItem[] }>(url, 'PUT', { items }, t('publishFailed'));
    if (saved) {
      setMenu({ ...menu!, items: saved.items });
      setItems(saved.items);
      toast.success(t(!saved.items.length ? 'removed' : bot.platform === 'wechat_mp' ? 'published' : 'publishedNow'));
    }
    setBusy(false);
  };

  const retry = (
    <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => void load()}>
      {t('retry')}
    </Button>
  );
  return (
    <SettingsGroup icon={PanelBottom} title={t('title')} hint={t(rules.saysName ? 'hintSay' : 'hint')}>
      {error ? (
        <>
          <ErrorAlert error={error} />
          {retry}
        </>
      ) : !menu ? (
        <LoadingBlock label={t('loading')} lines={3} />
      ) : menu.error ? (
        <>
          <FailureText error={menu.error} />
          {retry}
        </>
      ) : !menu.canEdit ? (
        <>
          <MenuNames items={menu.items} />
          {t.has(`readOnly.${bot.platform}`) ? <p className="text-sm text-muted-foreground">{t(`readOnly.${bot.platform}`)}</p> : null}
        </>
      ) : (
        <fieldset disabled={busy} className="min-w-0 space-y-4">
          <MenuEditor items={items} rules={rules} onChange={setItems} />
          {t.has(`note.${bot.platform}`) ? <p className="text-xs text-muted-foreground">{t(`note.${bot.platform}`)}</p> : null}
          {dirty ? (
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setItems(menu.items)}>
                {t('undo')}
              </Button>
              <Button type="button" onClick={() => void publish()}>
                {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
                {t(busy ? 'publishing' : 'publish')}
              </Button>
            </div>
          ) : null}
        </fieldset>
      )}
    </SettingsGroup>
  );
}
