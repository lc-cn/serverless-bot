'use client';

import { useLocale, useTranslations } from 'next-intl';
import { signIn, signOut } from 'next-auth/react';
import { useRouter } from '@/i18n/navigation';
import { useCallback, useEffect, useState } from 'react';
import { sendJson } from '@/lib/http/send-json';
import { toast } from 'sonner';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { LogOut, Github, Gitlab, Chrome, CircleUser, Shield, Fingerprint, Loader2 } from 'lucide-react';

const PROVIDERS = [
  { id: 'profilehub', name: 'ProfileHub', icon: CircleUser },
  { id: 'github', name: 'GitHub', icon: Github },
  { id: 'google', name: 'Google', icon: Chrome },
  { id: 'gitlab', name: 'GitLab', icon: Gitlab },
] as const;
type Provider = (typeof PROVIDERS)[number]['id'];
type Capability = { enabled: boolean; allowBind: boolean };

interface ProfileClientProps {
  user: {
    id: string;
    name: string;
    username?: string;
    email?: string;
    image?: string;
    roleIds: string[];
    roles: string[];
    linked: string[];
  };
  passkeys: { id: string; deviceName: string | null; createdAt: string | null }[];
}

export function ProfileClient({ user, passkeys: initialPasskeys }: ProfileClientProps) {
  const locale = useLocale();
  const router = useRouter();
  const tProfile = useTranslations('Dashboard.profile');
  const tCommon = useTranslations('Common');
  const ui = useTranslations('Ui');
  const [passkeys, setPasskeys] = useState(initialPasskeys);
  const [busy, setBusy] = useState<string | null>(null);
  const [cfg, setCfg] = useState<Record<Provider | 'passkey', Capability> | null>(null);

  // 没有开放的登录方式不显示；已经关联的仍要能解除
  const providers = PROVIDERS.filter(
    ({ id }) => user.linked.includes(id) || (cfg?.[id].enabled && cfg[id].allowBind),
  );
  const showPasskeys = Boolean(cfg?.passkey.enabled) || passkeys.length > 0;

  const refreshPasskeys = useCallback(async () => {
    const r = await fetch('/api/webauthn/credentials');
    if (!r.ok) return;
    const d = await r.json();
    setPasskeys(
      (d.credentials || []).map(
        (c: { id: string; deviceName: string | null; createdAt: string | null }) => ({
          id: c.id,
          deviceName: c.deviceName,
          createdAt: c.createdAt,
        }),
      ),
    );
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const r = await fetch('/api/auth/public-config', { cache: 'no-store' });
        const d = await r.json();
        setCfg({ github: d.github, google: d.google, gitlab: d.gitlab, profilehub: d.profilehub, passkey: d.passkey });
      } catch {
        setCfg(null);
      }
    })();
  }, []);

  const handleLogout = async () => {
    await signOut({ callbackUrl: `/${locale}/sign-in` });
  };

  const bind = async (provider: Provider) => {
    setBusy(provider);
    if (await sendJson(`/api/auth/prepare-${provider}-link`, 'POST', undefined, tProfile('bindFailed'))) {
      await signIn(provider, { callbackUrl: `/${locale}/profile` });
    }
    setBusy(null);
  };

  const unlink = async (provider: Provider) => {
    setBusy(provider);
    if (await sendJson(`/api/auth/oauth/${provider}`, 'DELETE', undefined, tProfile('unlinkFailed'))) {
      router.refresh();
    }
    setBusy(null);
  };

  const addPasskey = async () => {
    setBusy('pk');
    try {
      const { startRegistration } = await import('@simplewebauthn/browser');
      const failed = tProfile('passkeyFailed');
      const options = await sendJson('/api/webauthn/register/options', 'POST', undefined, failed);
      if (!options) return;
      type Options = Parameters<typeof startRegistration>[0]['optionsJSON'];
      const attestation = await startRegistration({ optionsJSON: options as unknown as Options });
      if (await sendJson('/api/webauthn/register/verify', 'POST', attestation, failed)) await refreshPasskeys();
    } catch (e) {
      // 用户自己取消时不提示
      if ((e as Error)?.name !== 'NotAllowedError') toast.error(tProfile('passkeyFailed'));
    } finally {
      setBusy(null);
    }
  };

  const removePasskey = async (id: string) => {
    setBusy(`pk-${id}`);
    const url = `/api/webauthn/credentials/${encodeURIComponent(id)}`;
    if (await sendJson(url, 'DELETE', undefined, ui('deleteFailed'))) {
      await refreshPasskeys();
      router.refresh();
    }
    setBusy(null);
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>{tProfile('personalInfo')}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex items-center gap-4">
            {user.image ? (
              <img src={user.image} alt={user.name} className="w-16 h-16 rounded-full" />
            ) : (
              <div className="w-16 h-16 rounded-full bg-muted flex items-center justify-center text-2xl">
                {user.name.charAt(0).toUpperCase()}
              </div>
            )}
            <div>
              <h3 className="text-xl font-semibold">{user.name}</h3>
              {user.username && (
                <p className="text-sm text-muted-foreground">
                  {tProfile('username')}: {user.username}
                </p>
              )}
              <p className="text-muted-foreground">{user.email || ui('noEmail')}</p>
              <div className="flex gap-2 mt-2 flex-wrap">
                {user.roles.map((role) => (
                  <Badge key={role} variant="outline">
                    <Shield className="w-3 h-3 mr-1" />
                    {role}
                  </Badge>
                ))}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {providers.length > 0 || showPasskeys ? (
      <Card>
        <CardHeader>
          <CardTitle>{tProfile('loginMethod')}</CardTitle>
          <CardDescription>{tProfile('loginCredentialsHint')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {providers.map(({ id, name, icon: Icon }) => {
            const linked = user.linked.includes(id);
            return (
              <div key={id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
                <div className="flex items-center gap-3">
                  <Icon className="size-5" aria-hidden />
                  <span className="font-medium">{name}</span>
                  <Badge variant={linked ? 'success' : 'secondary'}>
                    {tProfile(linked ? 'linked' : 'notLinked')}
                  </Badge>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant={linked ? 'ghost' : 'outline'}
                  disabled={busy !== null}
                  onClick={() => void (linked ? unlink(id) : bind(id))}
                >
                  {busy === id ? <Loader2 className="mr-2 size-4 animate-spin" /> : null}
                  {tProfile(linked ? 'unlink' : 'bind')}
                </Button>
              </div>
            );
          })}

          {showPasskeys ? (
          <div className="space-y-2 rounded-lg border p-3">
            <div className="flex items-center gap-2 font-medium">
              <Fingerprint className="w-5 h-5" />
              {tProfile('passkeysTitle')}
            </div>
            {cfg?.passkey.enabled && cfg.passkey.allowBind && (
              <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => void addPasskey()}>
                {busy === 'pk' ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                {tProfile('addPasskey')}
              </Button>
            )}
            <ul className="text-sm space-y-1 mt-2">
              {passkeys.length === 0 ? (
                <li className="text-muted-foreground">{tProfile('noPasskeys')}</li>
              ) : (
                passkeys.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-2 py-1">
                    <span>{p.deviceName || p.id.slice(0, 8)}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busy !== null}
                      onClick={() => void removePasskey(p.id)}
                    >
                      {busy === `pk-${p.id}` ? <Loader2 className="h-4 w-4 animate-spin" /> : ui('delete')}
                    </Button>
                  </li>
                ))
              )}
            </ul>
          </div>
          ) : null}
        </CardContent>
      </Card>
      ) : null}

      <Card>
        <CardContent className="pt-6">
          <Button variant="destructive" onClick={handleLogout}>
            <LogOut className="w-4 h-4 mr-2" />
            {tCommon('signOut')}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
