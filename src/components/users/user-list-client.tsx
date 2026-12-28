'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ExternalLink, Trash2 } from 'lucide-react';
import { useRouter } from '@/i18n/navigation';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Overlay } from '@/components/ui/overlay';
import { PageHeader } from '@/components/ui/page';
import { Switch } from '@/components/ui/switch';
import type { UserListItem } from '@/lib/auth/user-list';
import { sendJson } from '@/lib/http/send-json';

interface UserListClientProps {
  title: string;
  description: string;
  initialUsers: UserListItem[];
  me: string;
  profilehubUrl?: string;
}

/** 名称、邮箱和角色都在 ProfileHub 改，这里只管能不能用本站 */
export function UserListClient({ title, description, initialUsers, me, profilehubUrl }: UserListClientProps) {
  const t = useTranslations('Ui');
  const tu = useTranslations('Dashboard.users');
  const router = useRouter();
  const [users, setUsers] = useState(initialUsers);
  const [deleting, setDeleting] = useState<UserListItem | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (user: UserListItem, method: 'PUT' | 'DELETE', body?: unknown): Promise<boolean> => {
    setBusy(true);
    const ok = Boolean(await sendJson(`/api/users/${user.id}`, method, body, t(method === 'DELETE' ? 'deleteFailed' : 'saveFailed')));
    setBusy(false);
    if (ok) router.refresh();
    return ok;
  };

  const toggle = async (user: UserListItem, isActive: boolean) => {
    if (await submit(user, 'PUT', { isActive })) setUsers((list) => list.map((u) => (u.id === user.id ? { ...u, isActive } : u)));
  };

  const remove = async () => {
    if (!deleting || !(await submit(deleting, 'DELETE'))) return;
    setUsers((list) => list.filter((u) => u.id !== deleting.id));
    setDeleting(null);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={title}
        description={description}
        actions={
          profilehubUrl ? (
            <Button asChild variant="outline">
              <a href={profilehubUrl} target="_blank" rel="noreferrer">
                <ExternalLink aria-hidden />
                {tu('openProfilehub')}
              </a>
            </Button>
          ) : undefined
        }
      />

      <Card className="gap-0 p-0">
        <ul className="divide-y divide-border">
          {users.map((user) => (
            <li key={user.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 p-4">
              {user.image ? (
                <img src={user.image} alt="" className="size-10 rounded-full" />
              ) : (
                <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted" aria-hidden>
                  {Array.from(user.name)[0]?.toUpperCase()}
                </span>
              )}
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  <span className="min-w-0 truncate">{user.name}</span>
                  {user.identity ? <Badge variant="outline">{tu(user.identity)}</Badge> : null}
                  {user.linked || user.identity === 'emergency' ? null : <Badge variant="secondary">{tu('cannotSignIn')}</Badge>}
                  {user.isActive ? null : <Badge variant="secondary">{t('inactive')}</Badge>}
                </p>
                <p className="truncate text-sm text-muted-foreground">{user.email || t('noEmail')}</p>
              </div>
              {user.id === me ? (
                <span className="text-sm text-muted-foreground">{tu('me')}</span>
              ) : (
                <div className="flex items-center gap-2">
                  <Switch
                    aria-label={tu('allowUse', { name: user.name })}
                    checked={user.isActive}
                    disabled={busy}
                    onCheckedChange={(v) => void toggle(user, v)}
                  />
                  <Button variant="ghost" size="icon" aria-label={tu('remove', { name: user.name })} onClick={() => setDeleting(user)}>
                    <Trash2 className="text-destructive" />
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </Card>

      <Overlay isOpen={deleting !== null} onClose={() => setDeleting(null)} title={t('titleDeleteUser')}>
        <div className="space-y-4">
          <p>{t('confirmDeleteNamed', { name: deleting?.name ?? '' })}</p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setDeleting(null)}>
              {t('cancel')}
            </Button>
            <Button variant="destructive" onClick={() => void remove()} disabled={busy}>
              {t('delete')}
            </Button>
          </div>
        </div>
      </Overlay>
    </div>
  );
}
