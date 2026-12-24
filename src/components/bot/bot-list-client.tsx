'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from '@/i18n/navigation';
import { Link } from '@/i18n/navigation';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Overlay } from '@/components/ui/overlay';
import { Switch } from '@/components/ui/switch';
import { Plus, Trash2, Edit } from 'lucide-react';
import { BotConfig } from '@/types';
import { FormUISchema, FormField } from '@/core';
import { sendJson } from '@/lib/http/send-json';

interface BotListClientProps {
  platform: string;
  bots: BotConfig[];
  botConfigSchema?: FormUISchema;
  canCreate: boolean;
  canEdit: boolean;
  /** 创建弹层由页面标题旁的按钮打开 */
  showCreateOverlay: boolean;
  setShowCreateOverlay: (open: boolean) => void;
}

export function BotListClient({
  platform,
  bots,
  botConfigSchema,
  canCreate,
  canEdit,
  showCreateOverlay,
  setShowCreateOverlay,
}: BotListClientProps) {
  const t = useTranslations('Ui');
  const router = useRouter();
  
  // 根据 schema 初始化配置对象
  const getInitialConfig = () => {
    if (!botConfigSchema?.fields) {
      return { accessToken: '', secret: '' }; // Fallback to Telegram defaults
    }
    const config: Record<string, string> = {};
    botConfigSchema.fields.forEach((field: FormField) => {
      config[field.name] = '';
    });
    return config;
  };

  const [showDeleteOverlay, setShowDeleteOverlay] = useState(false);
  const [selectedBot, setSelectedBot] = useState<BotConfig | null>(null);
  const [newBot, setNewBot] = useState({
    name: '',
    config: getInitialConfig(),
  });

  const [saving, setSaving] = useState(false);

  const handleCreate = async () => {
    setSaving(true);
    const data = await sendJson<{ bot: BotConfig }>(`/api/adapters/${platform}/bots`, 'POST', newBot, t('createFailed'));
    setSaving(false);
    if (!data) return;
    setShowCreateOverlay(false);
    setNewBot({ name: '', config: getInitialConfig() });
    // 机器人页面会显示有没有接通，或者要填到平台后台的地址
    router.push(`/adapter/${platform}/${data.bot.id}`);
  };

  const handleToggleEnabled = async (bot: BotConfig) => {
    const url = `/api/adapters/${platform}/bots/${bot.id}`;
    if (await sendJson(url, 'PUT', { enabled: !bot.enabled }, t('saveFailed'))) router.refresh();
  };

  const handleDelete = async () => {
    if (!selectedBot) return;
    const url = `/api/adapters/${platform}/bots/${selectedBot.id}`;
    if (!(await sendJson(url, 'DELETE', undefined, t('deleteFailed')))) return;
    setShowDeleteOverlay(false);
    setSelectedBot(null);
    router.refresh();
  };

  return (
    <>
      {bots.length === 0 ? (
        <Card className="p-8 text-center">
          <div className="text-muted-foreground mb-4">{t('emptyBots')}</div>
          {canCreate ? (
            <Button type="button" onClick={() => setShowCreateOverlay(true)}>
              <Plus className="mr-2 h-4 w-4" />
              {t('createFirstBot')}
            </Button>
          ) : null}
        </Card>
      ) : (
        <div className="space-y-4">
          {bots.map((bot) => (
            <Card key={bot.id}>
              <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
                <div className="flex min-w-0 items-center gap-3">
                  <Link
                    href={`/adapter/${platform}/${bot.id}`}
                    className="min-w-0 truncate font-medium underline-offset-4 hover:underline"
                  >
                    {bot.name}
                  </Link>
                  <Badge variant={bot.enabled ? 'success' : 'secondary'}>
                    {bot.enabled ? t('enabled') : t('disabled')}
                  </Badge>
                </div>
                <div className="flex items-center gap-2">
                  <Button asChild variant="outline" size="sm">
                    <Link href={`/adapter/${platform}/${bot.id}`}>{t('openBot')}</Link>
                  </Button>
                  {canEdit ? (
                    <>
                      <Switch
                        checked={bot.enabled}
                        aria-label={t('enabled')}
                        onChange={() => handleToggleEnabled(bot)}
                      />
                      <Button asChild variant="ghost" size="icon">
                        <Link href={`/adapter/${platform}/${bot.id}/edit`} aria-label={t('editConfig')} title={t('editConfig')}>
                          <Edit className="size-4" />
                        </Link>
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t('delete')}
                        title={t('delete')}
                        onClick={() => {
                          setSelectedBot(bot);
                          setShowDeleteOverlay(true);
                        }}
                      >
                        <Trash2 className="size-4 text-destructive" />
                      </Button>
                    </>
                  ) : null}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {/* 创建机器人 Overlay */}
      <Overlay
        isOpen={showCreateOverlay}
        onClose={() => setShowCreateOverlay(false)}
        title={t('overlayAddBot')}
      >
        <div className="min-w-0 space-y-4">
          <div>
            <label className="block text-sm font-medium mb-1">{t('botNameLabel')}</label>
            <Input
              value={newBot.name}
              onChange={(e) => setNewBot({ ...newBot, name: e.target.value })}
              placeholder={t('botNamePlaceholder')}
            />
          </div>
          {botConfigSchema?.fields?.map((field: FormField) => (
            <div key={field.name}>
              <label className="block text-sm font-medium mb-1">
                {field.label}
                {field.required && <span className="text-red-500"> *</span>}
              </label>
              <Input
                type={field.type || 'text'}
                value={(newBot.config[field.name] as string) || ''}
                onChange={(e) =>
                  setNewBot({
                    ...newBot,
                    config: { ...newBot.config, [field.name]: e.target.value },
                  })
                }
                placeholder={field.placeholder || ''}
              />
            </div>
          ))}
          <div className="flex gap-2 justify-end pt-2">
            <Button variant="outline" onClick={() => setShowCreateOverlay(false)}>
              {t('cancel')}
            </Button>
            <Button onClick={handleCreate} disabled={saving}>
              {saving ? t('saving') : t('create')}
            </Button>
          </div>
        </div>
      </Overlay>

      {/* 删除确认 Overlay */}
      <Overlay
        isOpen={showDeleteOverlay}
        onClose={() => setShowDeleteOverlay(false)}
        title={t('titleDeleteBot')}
      >
        <div className="space-y-4">
          <p>{t('confirmDeleteNamed', { name: selectedBot?.name ?? '' })}</p>
          <div className="flex gap-2 justify-end">
            <Button variant="outline" onClick={() => setShowDeleteOverlay(false)}>
              {t('cancel')}
            </Button>
            <Button variant="destructive" onClick={handleDelete}>
              {t('delete')}
            </Button>
          </div>
        </div>
      </Overlay>
    </>
  );
}
