'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from '@/i18n/navigation';
import { Card, CardHeader, CardTitle, CardContent, CardFooter } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Save, Copy } from 'lucide-react';
import type { PublicBot } from '@/lib/bots/bot-secrets';
import { FormUISchema, FormField } from '@/core';

interface BotEditFormProps {
  platform: string;
  bot: PublicBot;
  botConfigSchema?: FormUISchema;
}

export function BotEditForm({ platform, bot, botConfigSchema }: BotEditFormProps) {
  const ui = useTranslations('Ui');
  const tb = useTranslations('Dashboard.botEdit');
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [config, setConfig] = useState<Record<string, unknown>>(bot.config || {});
  const [name, setName] = useState(bot.name);
  const [enabled, setEnabled] = useState(bot.enabled);

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await fetch(`/api/adapters/${platform}/bots/${bot.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, enabled, config }),
      });

      if (res.ok) {
        const saved = ((await res.json()) as { bot: PublicBot }).bot;
        setConfig(saved.config);
        router.refresh();
      }
    } catch (error) {
      console.error('Failed to save bot:', error);
    } finally {
      setSaving(false);
    }
  };

  const getWebhookUrl = () => {
    if (typeof window !== 'undefined') {
      return `${window.location.origin}/api/webhook/${platform}/${bot.id}`;
    }
    return `/api/webhook/${platform}/${bot.id}`;
  };

  const copyWebhookUrl = () => {
    navigator.clipboard.writeText(getWebhookUrl());
  };

  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader>
          <CardTitle>{tb('webhookTitle')}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex items-center gap-2">
            <code className="flex-1 p-2 rounded-md bg-muted text-sm break-all">
              {getWebhookUrl()}
            </code>
            <Button variant="outline" size="icon" onClick={copyWebhookUrl}>
              <Copy className="w-4 h-4" />
            </Button>
          </div>
          <p className="text-sm text-muted-foreground mt-2">{tb('webhookHint')}</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tb('basicTitle')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <label className="block text-sm font-medium mb-1">{tb('botNameLabel')}</label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={tb('botNamePlaceholder')}
            />
          </div>
          <div className="flex items-center justify-between">
            <div>
              <div className="font-medium">{tb('enabledTitle')}</div>
              <div className="text-sm text-muted-foreground">{tb('enabledHint')}</div>
            </div>
            <Switch checked={enabled} onChange={setEnabled} />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tb('configTitle')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {botConfigSchema?.fields?.map((field: FormField) => (
            <div key={field.name}>
              <label className="block text-sm font-medium mb-1">
                {field.label}
                {field.required && <span className="text-red-500"> *</span>}
              </label>
              <Input
                type={field.type || 'text'}
                autoComplete={field.type === 'password' ? 'new-password' : undefined}
                value={(config[field.name] as string) || ''}
                onChange={(e) =>
                  setConfig({ ...config, [field.name]: e.target.value })
                }
                placeholder={
                  config[field.name] === null
                    ? tb('secretCleared')
                    : bot.configuredSecrets.includes(field.name)
                      ? tb('secretSaved')
                      : field.placeholder || ''
                }
              />
              {!field.required &&
                config[field.name] !== null &&
                bot.configuredSecrets.includes(field.name) && (
                  <Button
                    variant="link"
                    size="sm"
                    className="h-auto px-0"
                    onClick={() => setConfig({ ...config, [field.name]: null })}
                  >
                    {tb('secretClear')}
                  </Button>
                )}
            </div>
          ))}
        </CardContent>
        <CardFooter>
          <Button onClick={handleSave} disabled={saving}>
            <Save className="w-4 h-4 mr-2" />
            {saving ? ui('saving') : ui('saveBotConfig')}
          </Button>
        </CardFooter>
      </Card>
    </div>
  );
}
