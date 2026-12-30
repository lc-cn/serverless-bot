'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Loader2 } from 'lucide-react';
import type { AuthSettings } from '@/lib/auth';

export function AuthSettingsClient() {
  const t = useTranslations('AuthSettingsPage');
  const [settings, setSettings] = useState<AuthSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const [phClientId, setPhClientId] = useState('');
  const [phClientSecret, setPhClientSecret] = useState('');
  const [phWebhookSecret, setPhWebhookSecret] = useState('');
  const [phBaseUrl, setPhBaseUrl] = useState('');
  const [phAdminRole, setPhAdminRole] = useState('');
  const [smtpPassword, setSmtpPassword] = useState('');
  const [testTo, setTestTo] = useState('');
  const [testSending, setTestSending] = useState(false);
  const [testMsg, setTestMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch('/api/admin/auth-settings');
      const d = await r.json();
      if (r.ok) {
        setSettings(d.settings);
        setSmtpPassword('');
        setPhClientId(d.settings?.providers?.profilehub?.clientId ?? '');
        setPhClientSecret('');
        setPhWebhookSecret('');
        setPhBaseUrl(d.settings?.providers?.profilehub?.baseUrl ?? '');
        setPhAdminRole(d.settings?.providers?.profilehub?.adminRole ?? '');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const patch = async (body: Record<string, unknown>) => {
    setSaving(true);
    setMsg(null);
    try {
      const r = await fetch('/api/admin/auth-settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const d = await r.json();
      if (!r.ok) {
        setMsg(d.error || t('saveFailed'));
        return;
      }
      setSettings(d.settings);
      setSmtpPassword('');
      setPhClientId(d.settings?.providers?.profilehub?.clientId ?? '');
      setPhClientSecret('');
      setPhWebhookSecret('');
      setPhBaseUrl(d.settings?.providers?.profilehub?.baseUrl ?? '');
      setPhAdminRole(d.settings?.providers?.profilehub?.adminRole ?? '');
      setMsg(t('saved'));
    } finally {
      setSaving(false);
    }
  };

  const saveEmailBlock = async (email: AuthSettings['email']) => {
    const smtp: Record<string, unknown> = {
      host: email.smtp.host,
      port: email.smtp.port,
      secure: email.smtp.secure,
      user: email.smtp.user,
      fromEmail: email.smtp.fromEmail,
      fromName: email.smtp.fromName,
    };
    if (smtpPassword.trim().length > 0) {
      smtp.password = smtpPassword;
    }
    await patch({
      email: {
        enabled: email.enabled,
        smtp,
        templates: email.templates,
      },
    });
  };

  const sendTest = async () => {
    setTestMsg(null);
    if (!testTo.trim()) {
      setTestMsg(t('testEmailNeedTo'));
      return;
    }
    setTestSending(true);
    try {
      const r = await fetch('/api/admin/auth-settings/test-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: testTo.trim() }),
      });
      const d = await r.json();
      if (!r.ok) {
        setTestMsg(d.detail || d.error || t('testEmailFailed'));
        return;
      }
      setTestMsg(t('testEmailOk'));
    } finally {
      setTestSending(false);
    }
  };

  if (loading || !settings) {
    return (
      <div className="flex justify-center py-12">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const ph = settings.providers.profilehub;

  const saveProfilehubOAuth = () => {
    void patch({
      providers: {
        profilehub: {
          clientId: phClientId.trim() || null,
          baseUrl: phBaseUrl.trim() || null,
          adminRole: phAdminRole.trim() || null,
          ...(phClientSecret.trim() ? { clientSecret: phClientSecret.trim() } : {}),
          ...(phWebhookSecret.trim() ? { webhookSecret: phWebhookSecret.trim() } : {}),
        },
      },
    });
  };
  const em = settings.email;

  return (
    <div className="space-y-6">
      {msg && <p className="text-sm text-muted-foreground">{msg}</p>}

      <Card>
        <CardHeader>
          <CardTitle>{t('profilehubTitle')}</CardTitle>
          <CardDescription>{t('profilehubDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <Label htmlFor="phe">{t('providerEnabled')}</Label>
            <Switch id="phe" checked={ph.enabled} onCheckedChange={(v) => void patch({ providers: { profilehub: { enabled: v } } })} disabled={saving} />
          </div>
          <div className="flex items-center justify-between gap-4">
            <Label htmlFor="reg" className="min-w-0">
              <span className="block">{t('registrationEnabled')}</span>
              <span className="block text-xs font-normal text-muted-foreground">{t('registrationHint')}</span>
            </Label>
            <Switch id="reg" checked={settings.registrationEnabled} onCheckedChange={(v) => void patch({ registrationEnabled: v })} disabled={saving} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="ph-base-url">{t('profilehubBaseUrl')}</Label>
            <Input
              id="ph-base-url"
              value={phBaseUrl}
              onChange={(e) => setPhBaseUrl(e.target.value)}
              placeholder={t('profilehubBaseUrlPlaceholder')}
              autoComplete="off"
              disabled={saving}
            />
            <p className="text-xs text-muted-foreground">{t('profilehubBaseUrlHint')}</p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="ph-client-id">{t('profilehubClientId')}</Label>
            <Input
              id="ph-client-id"
              value={phClientId}
              onChange={(e) => setPhClientId(e.target.value)}
              placeholder={t('profilehubClientIdPlaceholder')}
              autoComplete="off"
              disabled={saving}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="ph-client-secret">{t('profilehubClientSecret')}</Label>
            <Input
              id="ph-client-secret"
              type="password"
              value={phClientSecret}
              onChange={(e) => setPhClientSecret(e.target.value)}
              placeholder={t('profilehubClientSecretPlaceholder')}
              autoComplete="new-password"
              disabled={saving}
            />
            <p className="text-xs text-muted-foreground">{t('profilehubClientSecretHint')}</p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="ph-webhook-secret">{t('profilehubWebhookSecret')}</Label>
            <Input
              id="ph-webhook-secret"
              type="password"
              value={phWebhookSecret}
              onChange={(e) => setPhWebhookSecret(e.target.value)}
              placeholder={ph.webhookSecret ? t('profilehubWebhookSecretKeep') : ''}
              autoComplete="new-password"
              disabled={saving}
              aria-describedby="ph-webhook-secret-hint"
            />
            <p id="ph-webhook-secret-hint" className="text-xs text-muted-foreground">
              {ph.webhookSecret ? t('profilehubWebhookSecretHint') : t('profilehubWebhookSecretMissing')}
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="ph-admin-role">{t('profilehubAdminRole')}</Label>
            <Input
              id="ph-admin-role"
              value={phAdminRole}
              onChange={(e) => setPhAdminRole(e.target.value)}
              placeholder="admin"
              autoComplete="off"
              disabled={saving}
              aria-describedby="ph-admin-role-hint"
            />
            <p id="ph-admin-role-hint" className="text-xs text-muted-foreground">{t('profilehubAdminRoleHint')}</p>
          </div>
          <Button type="button" variant="secondary" onClick={saveProfilehubOAuth} disabled={saving}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
            {t('saveProfilehubOAuth')}
          </Button>
        </CardContent>
      </Card>

      <EmailSettingsCard
        em={em}
        saving={saving}
        smtpPassword={smtpPassword}
        setSmtpPassword={setSmtpPassword}
        testTo={testTo}
        setTestTo={setTestTo}
        testSending={testSending}
        testMsg={testMsg}
        onPatch={patch}
        onSaveBlock={saveEmailBlock}
        onSendTest={sendTest}
        t={t}
      />

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Button type="button" variant="outline" onClick={() => void load()} disabled={saving}>
          {t('reload')}
        </Button>
        <p className="text-sm text-muted-foreground">
          <Link href="/settings/platform" className="text-primary underline-offset-4 hover:underline">
            {t('linkToPlatform')}
          </Link>
        </p>
      </div>
    </div>
  );
}

function EmailSettingsCard({
  em,
  saving,
  smtpPassword,
  setSmtpPassword,
  testTo,
  setTestTo,
  testSending,
  testMsg,
  onPatch,
  onSaveBlock,
  onSendTest,
  t,
}: {
  em: AuthSettings['email'];
  saving: boolean;
  smtpPassword: string;
  setSmtpPassword: (v: string) => void;
  testTo: string;
  setTestTo: (v: string) => void;
  testSending: boolean;
  testMsg: string | null;
  onPatch: (body: Record<string, unknown>) => Promise<void>;
  onSaveBlock: (email: AuthSettings['email']) => Promise<void>;
  onSendTest: () => Promise<void>;
  t: (key: string) => string;
}) {
  const [draft, setDraft] = useState(em);

  useEffect(() => {
    setDraft(em);
  }, [em]);

  const setTpl = (field: 'subject' | 'html' | 'text', value: string) => {
    setDraft((d) => ({ ...d, templates: { generic: { ...d.templates.generic, [field]: value } } }));
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('emailTitle')}</CardTitle>
        <CardDescription>{t('emailDesc')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="flex items-center justify-between">
          <Label htmlFor="em-enabled">{t('emailEnabled')}</Label>
          <Switch
            id="em-enabled"
            checked={draft.enabled}
            onCheckedChange={(v) => {
              setDraft((d) => ({ ...d, enabled: v }));
              void onPatch({ email: { enabled: v } });
            }}
            disabled={saving}
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="smtp-host">{t('smtpHost')}</Label>
            <Input
              id="smtp-host"
              value={draft.smtp.host}
              onChange={(e) =>
                setDraft((d) => ({ ...d, smtp: { ...d.smtp, host: e.target.value } }))
              }
              placeholder="smtp.example.com"
              disabled={saving}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="smtp-port">{t('smtpPort')}</Label>
            <Input
              id="smtp-port"
              type="number"
              min={1}
              max={65535}
              value={draft.smtp.port}
              onChange={(e) =>
                setDraft((d) => ({
                  ...d,
                  smtp: { ...d.smtp, port: Number(e.target.value) || 587 },
                }))
              }
              disabled={saving}
            />
          </div>
          <div className="flex items-end gap-2 pb-2">
            <Switch
              id="smtp-secure"
              checked={draft.smtp.secure}
              onCheckedChange={(v) =>
                setDraft((d) => ({ ...d, smtp: { ...d.smtp, secure: v } }))
              }
              disabled={saving}
            />
            <Label htmlFor="smtp-secure">{t('smtpSecure')}</Label>
          </div>
          <div className="space-y-2">
            <Label htmlFor="smtp-user">{t('smtpUser')}</Label>
            <Input
              id="smtp-user"
              value={draft.smtp.user}
              onChange={(e) =>
                setDraft((d) => ({ ...d, smtp: { ...d.smtp, user: e.target.value } }))
              }
              autoComplete="off"
              disabled={saving}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="smtp-pass">{t('smtpPassword')}</Label>
            <Input
              id="smtp-pass"
              type="password"
              value={smtpPassword}
              onChange={(e) => setSmtpPassword(e.target.value)}
              placeholder={t('smtpPasswordPlaceholder')}
              autoComplete="new-password"
              disabled={saving}
            />
            <p className="text-xs text-muted-foreground">{t('smtpPasswordHint')}</p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="smtp-from">{t('smtpFromEmail')}</Label>
            <Input
              id="smtp-from"
              type="email"
              value={draft.smtp.fromEmail}
              onChange={(e) =>
                setDraft((d) => ({ ...d, smtp: { ...d.smtp, fromEmail: e.target.value } }))
              }
              disabled={saving}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="smtp-from-name">{t('smtpFromName')}</Label>
            <Input
              id="smtp-from-name"
              value={draft.smtp.fromName}
              onChange={(e) =>
                setDraft((d) => ({ ...d, smtp: { ...d.smtp, fromName: e.target.value } }))
              }
              disabled={saving}
            />
          </div>
        </div>

        <div className="space-y-2">
          <Label>{t('emailTemplates')}</Label>
          <p className="text-xs text-muted-foreground">{t('templateHint_generic')}</p>
          <div className="space-y-2">
            <Label htmlFor="sub-generic">{t('templateSubject')}</Label>
            <Input
              id="sub-generic"
              value={draft.templates.generic.subject}
              onChange={(e) => setTpl('subject', e.target.value)}
              disabled={saving}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="html-generic">{t('templateHtml')}</Label>
            <Textarea
              id="html-generic"
              rows={6}
              value={draft.templates.generic.html}
              onChange={(e) => setTpl('html', e.target.value)}
              disabled={saving}
              className="font-mono text-sm"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="text-generic">{t('templateText')}</Label>
            <Textarea
              id="text-generic"
              rows={4}
              value={draft.templates.generic.text}
              onChange={(e) => setTpl('text', e.target.value)}
              disabled={saving}
              className="font-mono text-sm"
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button type="button" onClick={() => void onSaveBlock(draft)} disabled={saving}>
            {saving ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                {t('saveEmail')}
              </>
            ) : (
              t('saveEmail')
            )}
          </Button>
        </div>

        <div className="rounded-lg border p-4 space-y-3">
          <p className="text-sm font-medium">{t('testEmailTitle')}</p>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="flex-1 space-y-2">
              <Label htmlFor="test-to">{t('testEmailTo')}</Label>
              <Input
                id="test-to"
                type="email"
                value={testTo}
                onChange={(e) => setTestTo(e.target.value)}
                disabled={testSending || saving}
              />
            </div>
            <Button
              type="button"
              variant="secondary"
              onClick={() => void onSendTest()}
              disabled={testSending || saving || !draft.enabled}
            >
              {testSending ? <Loader2 className="h-4 w-4 animate-spin" /> : t('testEmailSend')}
            </Button>
          </div>
          {testMsg && <p className="text-sm text-muted-foreground">{testMsg}</p>}
          <p className="text-xs text-muted-foreground">{t('testEmailHint')}</p>
        </div>
      </CardContent>
    </Card>
  );
}
