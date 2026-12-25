'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from '@/i18n/navigation';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { PageHeader } from '@/components/ui/page';
import { Overlay } from '@/components/ui/overlay';
import { Switch } from '@/components/ui/switch';
import { Plus, Trash2, Edit, Shield, Key, Github, Gitlab, CircleUser, Chrome } from 'lucide-react';
import { errorText } from '@/lib/http/api-wire-error';
import { SYSTEM_ROLES, type Role } from '@/types/auth';

interface UserInfo {
  id: string;
  name: string;
  email?: string;
  image?: string;
  roleIds: string[];
  roles: string[];
  isActive: boolean;
  hasGithub: boolean;
  hasGoogle: boolean;
  hasGitlab: boolean;
  hasProfilehub: boolean;
  createdAt: string;
  lastLoginAt?: string;
}

interface UserListClientProps {
  title: string;
  description: string;
  initialUsers: UserInfo[];
  roles: Role[];
}

const EMPTY_FORM = { name: '', email: '', roleIds: [SYSTEM_ROLES.MEMBER.id] };

export function UserListClient({ title, description, initialUsers, roles }: UserListClientProps) {
  const t = useTranslations('Ui');
  const router = useRouter();
  const [users, setUsers] = useState<UserInfo[]>(initialUsers);
  const [showCreateOverlay, setShowCreateOverlay] = useState(false);
  const [showEditOverlay, setShowEditOverlay] = useState(false);
  const [showDeleteOverlay, setShowDeleteOverlay] = useState(false);
  const [selectedUser, setSelectedUser] = useState<UserInfo | null>(null);
  const [formData, setFormData] = useState(EMPTY_FORM);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refreshUsers = async () => {
    try {
      const res = await fetch('/api/users');
      const data = await res.json();
      setUsers(data.users || []);
    } catch (error) {
      console.error('Failed to refresh users:', error);
    }
  };

  /** 成功后刷新列表并返回 true，失败时显示原因 */
  const submit = async (url: string, method: string, body?: unknown): Promise<boolean> => {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!res.ok) {
        setError(errorText(await res.json().catch(() => null), t('saveFailed')));
        return false;
      }
      await refreshUsers();
      router.refresh();
      return true;
    } catch {
      setError(t('saveFailed'));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const closeForm = () => {
    setShowCreateOverlay(false);
    setShowEditOverlay(false);
    setShowDeleteOverlay(false);
    setSelectedUser(null);
    setFormData(EMPTY_FORM);
    setError(null);
  };

  const handleSave = async () => {
    const ok = selectedUser
      ? await submit(`/api/users/${selectedUser.id}`, 'PUT', formData)
      : await submit('/api/users', 'POST', formData);
    if (ok) closeForm();
  };

  const handleToggleActive = (user: UserInfo) =>
    submit(`/api/users/${user.id}`, 'PUT', { isActive: !user.isActive });

  const handleDelete = async () => {
    if (selectedUser && (await submit(`/api/users/${selectedUser.id}`, 'DELETE'))) closeForm();
  };

  const openEditOverlay = (user: UserInfo) => {
    setSelectedUser(user);
    setFormData({
      name: user.name,
      email: user.email || '',
      roleIds: user.roleIds,
    });
    setShowEditOverlay(true);
  };

  const toggleRole = (roleId: string) => {
    setFormData((prev) => ({
      ...prev,
      roleIds: prev.roleIds.includes(roleId)
        ? prev.roleIds.filter((id) => id !== roleId)
        : [...prev.roleIds, roleId],
    }));
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={title}
        description={description}
        actions={
          <Button onClick={() => setShowCreateOverlay(true)}>
            <Plus aria-hidden />
            {t('addUser')}
          </Button>
        }
      />
      {error && !showCreateOverlay && !showEditOverlay && !showDeleteOverlay && (
        <p role="alert" className="mb-4 rounded-md bg-destructive/10 p-3 text-sm text-destructive">
          {error}
        </p>
      )}

      {users.length === 0 ? (
        <Card className="p-8 text-center">
          <div className="text-muted-foreground mb-4">{t('emptyUsers')}</div>
        </Card>
      ) : (
        <div className="space-y-4">
          {users.map((user) => (
            <Card key={user.id}>
              <CardContent className="p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
                    {user.image ? (
                      <img
                        src={user.image}
                        alt={user.name}
                        className="w-10 h-10 rounded-full"
                      />
                    ) : (
                      <div className="w-10 h-10 rounded-full bg-muted flex items-center justify-center">
                        {user.name.charAt(0).toUpperCase()}
                      </div>
                    )}
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-medium">{user.name}</span>
                        {user.hasGithub && (
                          <Github className="w-4 h-4 text-muted-foreground" aria-hidden />
                        )}
                        {user.hasGoogle && (
                          <Chrome className="w-4 h-4 text-muted-foreground" aria-hidden />
                        )}
                        {user.hasGitlab && (
                          <Gitlab className="w-4 h-4 text-muted-foreground" aria-hidden />
                        )}
                        {user.hasProfilehub && (
                          <CircleUser className="w-4 h-4 text-muted-foreground" aria-hidden />
                        )}
                      </div>
                      <div className="text-sm text-muted-foreground">
                        {user.email || t('noEmail')}
                      </div>
                    </div>
                    <div className="flex gap-1">
                      {user.roles.map((role) => (
                        <Badge key={role} variant="outline">
                          <Shield className="w-3 h-3 mr-1" />
                          {role}
                        </Badge>
                      ))}
                    </div>
                    <Badge variant={user.isActive ? 'success' : 'secondary'}>
                      {user.isActive ? t('active') : t('inactive')}
                    </Badge>
                  </div>

                  <div className="flex items-center gap-2">
                    <Switch
                      checked={user.isActive}
                      disabled={busy}
                      onCheckedChange={() => handleToggleActive(user)}
                    />
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() => openEditOverlay(user)}
                    >
                      <Edit className="w-4 h-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() => {
                        setSelectedUser(user);
                        setShowDeleteOverlay(true);
                      }}
                    >
                      <Trash2 className="w-4 h-4 text-destructive" />
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {/* 创建/编辑用户 Overlay */}
      <Overlay
        isOpen={showCreateOverlay || showEditOverlay}
        onClose={closeForm}
        title={showEditOverlay ? t('editUser') : t('addUser')}
      >
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium mb-1">{t('fieldUsername')}</label>
            <Input
              value={formData.name}
              onChange={(e) =>
                setFormData({ ...formData, name: e.target.value })
              }
              placeholder={t('placeholderUsername')}
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">{t('fieldEmail')}</label>
            <Input
              type="email"
              value={formData.email}
              onChange={(e) =>
                setFormData({ ...formData, email: e.target.value })
              }
              placeholder={t('placeholderEmailOptional')}
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">{t('fieldRoles')}</label>
            <div className="flex flex-wrap gap-2 mt-2">
              {roles.map((role) => (
                <label
                  key={role.id}
                  className="flex items-center gap-2 p-2 rounded border cursor-pointer hover:bg-muted"
                >
                  <input
                    type="checkbox"
                    checked={formData.roleIds.includes(role.id)}
                    onChange={() => toggleRole(role.id)}
                  />
                  <span>{role.name}</span>
                  {role.isSystem && (
                    <Badge variant="secondary" className="text-xs">
                      {t('system')}
                    </Badge>
                  )}
                </label>
              ))}
            </div>
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="flex gap-2 justify-end">
            <Button
              variant="outline"
              onClick={closeForm}
            >
              {t('cancel')}
            </Button>
            <Button onClick={handleSave} disabled={busy}>
              {showEditOverlay ? t('save') : t('create')}
            </Button>
          </div>
        </div>
      </Overlay>

      {/* 删除确认 Overlay */}
      <Overlay
        isOpen={showDeleteOverlay}
        onClose={closeForm}
        title={t('titleDeleteUser')}
      >
        <div className="space-y-4">
          <p>{t('confirmDeleteNamed', { name: selectedUser?.name ?? '' })}</p>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="flex gap-2 justify-end">
            <Button variant="outline" onClick={closeForm}>
              {t('cancel')}
            </Button>
            <Button variant="destructive" onClick={handleDelete} disabled={busy}>
              {t('delete')}
            </Button>
          </div>
        </div>
      </Overlay>
    </div>
  );
}
