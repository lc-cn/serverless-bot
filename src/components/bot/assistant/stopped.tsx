'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { AlarmClockOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SettingsGroup } from '../settings-group';
import { NoteList } from './note-list';
import { TodoList } from './todo-list';

/** 关掉“自己用”以后：内容还在，写明有多少，能看能删 */
export function Stopped({ url, zone, stale, kept, active, canEdit, busy, onWipe, onHide }: { url: string; zone: string; /** 机器人换成了别的账号 */ stale: boolean; kept: { todo: number; note: number }; active: boolean; canEdit: boolean; busy: boolean; onWipe: () => void; /** 可能删过几条，重新数 */ onHide: () => void }) {
  const t = useTranslations('Assistant.stopped');
  const c = useTranslations('Assistant');
  const [open, setOpen] = useState(false);
  const any = kept.todo + kept.note > 0;
  return (
    <>
      <SettingsGroup icon={AlarmClockOff} title={t('title')} hint={any ? `${t('kept', kept)}${t(stale ? 'reconnect' : 'back')}` : t('none')}>
        <div className="flex flex-wrap gap-2">
          {any ? (
            <Button type="button" variant="outline" aria-expanded={open} onClick={() => {
                if (open) onHide();
                setOpen(!open);
              }}>
              {t(open ? 'hide' : 'show')}
            </Button>
          ) : null}
          {canEdit ? (
            <Button type="button" variant="danger-text" disabled={busy} onClick={onWipe}>
              {c('wipe')}
            </Button>
          ) : null}
        </div>
        <p className="text-sm text-muted-foreground">{t('asCustomer')}</p>
      </SettingsGroup>
      {open && any ? (
        <div className="grid items-start gap-4 xl:grid-cols-2">
          {kept.todo ? <TodoList url={url} zone={zone} active={active} canEdit={canEdit} /> : null}
          {kept.note ? <NoteList url={url} zone={zone} active={active} canEdit={canEdit} /> : null}
        </div>
      ) : null}
    </>
  );
}
