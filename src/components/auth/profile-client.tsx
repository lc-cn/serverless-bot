'use client';

import { useLocale, useTranslations } from 'next-intl';
import { signIn, signOut } from 'next-auth/react';
import { useRouter } from '@/i18n/navigation';
import { useCallback, useEffect, useState } from 'react';
import { sendJson } from '@/lib/http/send-json';
import { toast } from 'sonner';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { LogOut, Github, Gitlab, Chrome, CircleUser, Fingerprint, Loader2 } from 'lucide-react';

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

  const row = 'flex flex-wrap items-center gap-x-3 gap-y-2 py-3 first:pt-0 last:pb-0';
  return (
    <>
      <Card className="flex flex-row items-center gap-4 p-5">
        {user.image ? (
          <img src={user.image} alt="" className="size-14 rounded-full max-sm:size-11" />
        ) : (
          <span className="flex size-14 shrink-0 items-center max-sm:size-11 justify-center rounded-full bg-primary-soft text-xl font-semibold text-brand" aria-hidden>
            {Array.from(user.name)[0]?.toUpperCase()}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold">
            <span className="min-w-0 truncate">{user.name}</span>
            {user.roles.map((role) => (
              <Badge key={role} variant="outline">
                {role}
              </Badge>
            ))}
          </h2>
          <p className="truncate text-sm text-muted-foreground">
            {[user.username && user.username !== user.name ? user.username : '', user.email || ui('noEmail')].filter(Boolean).join(' · ')}
          </p>
        </div>
        <Button variant="outline" onClick={() => void signOut({ callbackUrl: `/${locale}/sign-in` })}>
          <LogOut aria-hidden />
          {tCommon('signOut')}
        </Button>
      </Card>

      {providers.length > 0 || showPasskeys ? (
        <Card className="gap-4 p-5">
          <div>
            <h2 className="text-base font-semibold">{tProfile('loginMethod')}</h2>
            <p className="text-sm text-muted-foreground">{tProfile('loginCredentialsHint')}</p>
          </div>
          <ul className="divide-y divide-border">
            {providers.map(({ id, name, icon: Icon }) => {
              const linked = user.linked.includes(id);
              return (
                <li key={id} className={row}>
                  <Icon className="size-5" aria-hidden />
                  <span className="text-sm font-medium">{name}</span>
                  {linked ? <Badge variant="success">{tProfile('linked')}</Badge> : null}
                  <Button
                    type="button"
                    size="sm"
                    className="ml-auto"
                    variant={linked ? 'ghost' : 'outline'}
                    disabled={busy !== null}
                    onClick={() => void (linked ? unlink(id) : bind(id))}
                  >
                    {busy === id ? <Loader2 className="animate-spin" aria-hidden /> : null}
                    {tProfile(linked ? 'unlink' : 'bind')}
                  </Button>
                </li>
              );
            })}
            {showPasskeys ? (
              <li className={row}>
                <Fingerprint className="size-5" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{tProfile('passkeysTitle')}</span>
                  <span className="block text-xs text-muted-foreground">{tProfile('passkeysHint')}</span>
                </span>
                {cfg?.passkey.enabled && cfg.passkey.allowBind ? (
                  <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => void addPasskey()}>
                    {busy === 'pk' ? <Loader2 className="animate-spin" aria-hidden /> : null}
                    {tProfile('addPasskey')}
                  </Button>
                ) : null}
              </li>
            ) : null}
            {passkeys.map((p) => (
              <li key={p.id} className={row}>
                <span className="min-w-0 flex-1 truncate pl-8 text-sm">{p.deviceName || p.id.slice(0, 8)}</span>
                <Button type="button" size="sm" variant="ghost" disabled={busy !== null} onClick={() => void removePasskey(p.id)}>
                  {busy === `pk-${p.id}` ? <Loader2 className="animate-spin" aria-hidden /> : null}
                  {ui('delete')}
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </>
  );
}
