'use client';

import { useState, useEffect, useCallback, type FormEvent, type ReactNode } from 'react';
import { signIn } from 'next-auth/react';
import { useLocale, useTranslations } from 'next-intl';
import { Link, useRouter } from '@/i18n/navigation';
import { useSearchParams } from 'next/navigation';
import { pageAfterSignIn } from '@/lib/auth/after-sign-in';
import { ErrorAlert, LoadingBlock } from '@/components/ui/page';
import { Card } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PasswordInput } from './password-input';
import { Github, Gitlab, Chrome, Loader2, Fingerprint, type LucideIcon } from 'lucide-react';

export type PublicAuthConfig = {
  registrationEnabled: boolean;
  /** 还没有超级管理员：注册的账号会成为管理员，需要安装密钥 */
  needsFirstAdmin: boolean;
  passwordLoginEnabled: boolean;
  /** 新账号统一在 ProfileHub 注册 */
  signUpUsesProfilehub: boolean;
  github: { enabled: boolean; allowBind: boolean; allowSignup: boolean };
  google: { enabled: boolean; allowBind: boolean; allowSignup: boolean };
  gitlab: { enabled: boolean; allowBind: boolean; allowSignup: boolean };
  profilehub: { enabled: boolean; allowBind: boolean; allowSignup: boolean };
  passkey: { enabled: boolean; allowBind: boolean; allowSignup: boolean };
  databaseConfigured: boolean;
  sponsor?: {
    enabled: boolean;
    primaryUrl: string | null;
    links: { url: string; label?: string }[];
  };
};

const FALLBACK_CFG: PublicAuthConfig = {
  registrationEnabled: false,
  needsFirstAdmin: false,
  passwordLoginEnabled: true,
  signUpUsesProfilehub: false,
  github: { enabled: false, allowBind: true, allowSignup: true },
  google: { enabled: false, allowBind: true, allowSignup: true },
  gitlab: { enabled: false, allowBind: true, allowSignup: true },
  profilehub: { enabled: false, allowBind: true, allowSignup: true },
  passkey: { enabled: false, allowBind: true, allowSignup: false },
  databaseConfigured: false,
};

function usePublicAuthConfig(): PublicAuthConfig | null {
  const [cfg, setCfg] = useState<PublicAuthConfig | null>(null);

  const loadCfg = useCallback(async () => {
    try {
      const r = await fetch('/api/auth/public-config', { cache: 'no-store' });
      const d = await r.json();
      setCfg(d as PublicAuthConfig);
    } catch {
      setCfg(FALLBACK_CFG);
    }
  }, []);

  useEffect(() => {
    void loadCfg();
  }, [loadCfg]);

  return cfg;
}

function authHref(path: '/sign-in' | '/sign-up', callbackUrl: string): string {
  if (callbackUrl === '/dashboard') return path;
  return `${path}?${new URLSearchParams({ callbackUrl }).toString()}`;
}

const OAUTH = [
  { id: 'github', icon: Github, failed: 'errGithub' },
  { id: 'google', icon: Chrome, failed: 'errGoogle' },
  { id: 'gitlab', icon: Gitlab, failed: 'errGitlab' },
] as const;

/** 标题、说明和白色卡片，登录和注册共用 */
function AuthCard({ title, hint, error, footer, children }: { title: string; hint: string; error: string | null; footer?: ReactNode; children: ReactNode }) {
  return (
    <>
      <div className="space-y-1.5 text-center">
        <h1 className="text-balance text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="text-balance text-sm text-muted-foreground">{hint}</p>
      </div>
      <Card className="gap-4 p-5 sm:p-6">
        {error ? <ErrorAlert error={error} /> : null}
        {children}
      </Card>
      {footer}
    </>
  );
}

function AuthLoading() {
  const t = useTranslations('Ui');
  return (
    <Card className="p-6">
      <LoadingBlock label={t('loading')} lines={5} />
    </Card>
  );
}

function SwitchLink({ prefix, link, href }: { prefix: string; link: string; href: string }) {
  return (
    <p className="text-center text-sm text-muted-foreground">
      {prefix}{' '}
      <Link href={href} className="inline-flex min-h-11 items-center font-medium text-brand underline-offset-4 hover:underline">
        {link}
      </Link>
    </p>
  );
}

export function SignInForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const tForm = useTranslations('SignInUpForm');
  const locale = useLocale();
  const callbackUrl = pageAfterSignIn(searchParams.get('callbackUrl'));

  const cfg = usePublicAuthConfig();

  const [loading, setLoading] = useState<string | null>(null);
  const oauthError = searchParams.get('error');
  const [error, setError] = useState<string | null>(
    oauthError && tForm(oauthError === 'AccessDenied' ? 'errAccessDenied' : 'errOAuthFailed'),
  );
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');

  const oauth = async (provider: 'profilehub' | (typeof OAUTH)[number]['id'], failed: 'errProfilehub' | (typeof OAUTH)[number]['failed']) => {
    setLoading(provider);
    setError(null);
    try {
      await signIn(provider, { callbackUrl: `/${locale}${callbackUrl}` });
    } catch {
      setError(tForm(failed));
      setLoading(null);
    }
  };

  const handlePasswordSignIn = async (e: FormEvent) => {
    e.preventDefault();
    if (!identifier.trim() || !password) {
      setError(tForm('errPasswordFields'));
      return;
    }
    setLoading('password');
    setError(null);
    // 断网时 next-auth 会跳到出错页，填的内容就没了
    if (!(await fetch('/api/auth/public-config', { cache: 'no-store' }).then((r) => r.ok, () => false))) {
      setError(tForm('errOffline'));
      setLoading(null);
      return;
    }
    try {
      const res = await signIn('credentials-password', {
        identifier: identifier.trim(),
        password,
        callbackUrl,
        redirect: false,
      });
      if (res?.error) {
        setError(tForm(res.code === 'rate_limited' ? 'errRateLimited' : 'errPasswordInvalid'));
        setLoading(null);
        return;
      }
      router.push(callbackUrl);
      router.refresh();
    } catch {
      setError(tForm('errPasswordFailed'));
      setLoading(null);
    }
  };

  const handlePasskeySignIn = async () => {
    setLoading('passkey');
    setError(null);
    try {
      const { startAuthentication } = await import('@simplewebauthn/browser');
      const optRes = await fetch('/api/webauthn/login/options', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (!optRes.ok) {
        let msg = tForm('errPasskeyOptions');
        try {
          const j = (await optRes.json()) as { error?: string };
          if (optRes.status === 403 && j?.error === 'passkey_disabled') {
            msg = tForm('errPasskeyDisabled');
          } else if (optRes.status === 429) {
            msg = tForm('errRateLimited');
          }
        } catch {
          /* 非 JSON 等忽略 */
        }
        setError(msg);
        setLoading(null);
        return;
      }
      const optionsJSON = await optRes.json();
      const as = await startAuthentication({ optionsJSON });
      const res = await signIn('passkey', {
        payload: JSON.stringify(as),
        callbackUrl,
        redirect: false,
      });
      if (res?.error) {
        setError(tForm('errPasskeyVerify'));
        setLoading(null);
        return;
      }
      router.push(callbackUrl);
      router.refresh();
    } catch {
      setError(tForm('errPasskeyFailed'));
      setLoading(null);
    }
  };

  if (!cfg) return <AuthLoading />;

  const withPassword = cfg.passwordLoginEnabled && cfg.databaseConfigured;
  const others: { id: 'passkey' | (typeof OAUTH)[number]['id']; icon: LucideIcon; label: string; run: () => Promise<void> }[] = [
    ...(cfg.passkey.enabled && cfg.databaseConfigured
      ? [{ id: 'passkey' as const, icon: Fingerprint, label: tForm('passkeySubmit'), run: handlePasskeySignIn }]
      : []),
    ...OAUTH.filter(({ id }) => cfg[id].enabled).map(({ id, icon, failed }) => ({ id, icon, label: tForm(id), run: () => oauth(id, failed) })),
  ];

  return (
    <AuthCard
      title={tForm('signInTitle')}
      hint={tForm(searchParams.get('changed') ? 'passwordChanged' : 'signInHint')}
      error={error}
      footer={
        cfg.registrationEnabled || cfg.needsFirstAdmin ? (
          <SwitchLink
            prefix={tForm(cfg.needsFirstAdmin ? 'noAdminPrefix' : 'noAccountPrefix')}
            link={tForm(cfg.needsFirstAdmin ? 'noAdminLink' : 'noAccountLink')}
            href={authHref('/sign-up', callbackUrl)}
          />
        ) : undefined
      }
    >
      {!cfg.databaseConfigured ? <p className="text-sm text-warning">{tForm('noDatabase')}</p> : null}

      {withPassword ? (
        <form onSubmit={handlePasswordSignIn} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="signin-id">{tForm('identifierLabel')}</Label>
            <Input
              id="signin-id"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              disabled={loading !== null}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="signin-pw">{tForm('passwordLabel')}</Label>
            <PasswordInput
              id="signin-pw"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={loading !== null}
            />
          </div>
          <Button type="submit" size="lg" className="w-full" disabled={loading !== null}>
            {loading === 'password' ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {tForm('passwordSubmit')}
          </Button>
          <details className="text-sm text-muted-foreground">
            <summary className="w-fit cursor-pointer">{tForm('forgot')}</summary>
            <p className="mt-2">{tForm(cfg.profilehub.enabled ? 'forgotProfilehub' : 'forgotHint')}</p>
          </details>
        </form>
      ) : null}

      {withPassword && (cfg.profilehub.enabled || others.length > 0) ? (
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <span className="h-px flex-1 bg-border" />
          {tForm('or')}
          <span className="h-px flex-1 bg-border" />
        </div>
      ) : null}

      {cfg.profilehub.enabled ? (
        <Button
          type="button"
          size="lg"
          variant={withPassword ? 'outline' : 'default'}
          className="w-full"
          onClick={() => void oauth('profilehub', 'errProfilehub')}
          disabled={loading !== null}
        >
          {loading === 'profilehub' ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {tForm('profilehub')}
        </Button>
      ) : null}
      {others.map(({ id, icon: Icon, label, run }) => (
        <Button key={id} type="button" size="lg" variant="outline" className="w-full" onClick={() => void run()} disabled={loading !== null}>
          {loading === id ? <Loader2 className="animate-spin" aria-hidden /> : <Icon aria-hidden />}
          {label}
        </Button>
      ))}
    </AuthCard>
  );
}

export function SignUpForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const tForm = useTranslations('SignInUpForm');
  const locale = useLocale();
  const callbackUrl = pageAfterSignIn(searchParams.get('callbackUrl'));

  const cfg = usePublicAuthConfig();

  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [regUsername, setRegUsername] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [installSecret, setInstallSecret] = useState('');

  const handleSignUp = async (e: FormEvent) => {
    e.preventDefault();
    setLoading('signUp');
    setError(null);
    try {
      const r = await fetch('/api/auth/register', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(cfg?.needsFirstAdmin && installSecret.trim()
            ? { 'x-install-secret': installSecret.trim() }
            : {}),
        },
        body: JSON.stringify({
          username: regUsername.trim(),
          email: regEmail.trim(),
          password: regPassword,
        }),
      });
      const d = await r.json();
      if (!r.ok) {
        const code = d.error as string;
        if (code === 'use_profilehub') setError(tForm('errUseProfilehub'));
        else if (code === 'registration_disabled') setError(tForm('errSignUpDisabled'));
        else if (code === 'install_secret_required') setError(tForm('errInstallSecret'));
        else if (code === 'rate_limited') setError(tForm('errRateLimited'));
        else if (code === 'username_taken') setError(tForm('errUsernameTaken'));
        else if (code === 'email_taken') setError(tForm('errEmailTaken'));
        else if (code === 'validation_error') setError(tForm('errSignUpValidation'));
        else setError(tForm('errSignUpFailed'));
        setLoading(null);
        return;
      }
      const res = await signIn('credentials-password', {
        identifier: regUsername.trim().toLowerCase(),
        password: regPassword,
        callbackUrl,
        redirect: false,
      });
      if (res?.error) {
        setError(tForm(res.code === 'rate_limited' ? 'errRateLimited' : 'errPasswordInvalid'));
        setLoading(null);
        return;
      }
      router.push(callbackUrl);
      router.refresh();
    } catch {
      setError(tForm('errSignUpFailed'));
      setLoading(null);
    }
  };

  if (!cfg) return <AuthLoading />;

  const viaProfilehub = cfg.signUpUsesProfilehub && !cfg.needsFirstAdmin;
  const hint = cfg.needsFirstAdmin ? 'firstAdminHint' : viaProfilehub ? 'profilehubSignUpHint' : 'signUpHint';

  return (
    <AuthCard
      title={tForm(cfg.needsFirstAdmin ? 'firstAdminTitle' : 'signUpTitle')}
      hint={tForm(hint)}
      error={error}
      footer={<SwitchLink prefix={tForm('haveAccountPrefix')} link={tForm('haveAccountLink')} href={authHref('/sign-in', callbackUrl)} />}
    >
      {!cfg.databaseConfigured ? <p className="text-sm text-warning">{tForm('noDatabase')}</p> : null}

      {viaProfilehub ? (
        <Button
          type="button"
          size="lg"
          className="w-full"
          disabled={loading !== null}
          onClick={() => {
            setLoading('profilehub');
            signIn('profilehub', { callbackUrl: `/${locale}${callbackUrl}` }).catch(() => {
              setError(tForm('errProfilehub'));
              setLoading(null);
            });
          }}
        >
          {loading === 'profilehub' ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {tForm('profilehubSignUp')}
        </Button>
      ) : (
        <form onSubmit={handleSignUp} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="signup-user">{tForm('signUpUsername')}</Label>
            <Input
              id="signup-user"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              value={regUsername}
              onChange={(e) => setRegUsername(e.target.value)}
              disabled={loading !== null}
              aria-describedby="signup-user-hint"
              required
            />
            <p id="signup-user-hint" className="text-xs text-muted-foreground">{tForm('signUpUsernameHint')}</p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="signup-email">{tForm('signUpEmail')}</Label>
            <Input
              id="signup-email"
              type="email"
              autoComplete="email"
              value={regEmail}
              onChange={(e) => setRegEmail(e.target.value)}
              disabled={loading !== null}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="signup-pw">{tForm('signUpPassword')}</Label>
            <PasswordInput
              id="signup-pw"
              autoComplete="new-password"
              value={regPassword}
              onChange={(e) => setRegPassword(e.target.value)}
              disabled={loading !== null}
              required
              minLength={8}
            />
          </div>
          {cfg.needsFirstAdmin ? (
            <div className="space-y-2">
              <Label htmlFor="signup-install-secret">{tForm('installSecretLabel')}</Label>
              <PasswordInput
                id="signup-install-secret"
                autoComplete="off"
                value={installSecret}
                onChange={(e) => setInstallSecret(e.target.value)}
                disabled={loading !== null}
              />
            </div>
          ) : null}
          <Button type="submit" size="lg" className="w-full" disabled={loading !== null || !cfg.databaseConfigured}>
            {loading === 'signUp' ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {tForm(cfg.needsFirstAdmin ? 'firstAdminSubmit' : 'signUpSubmit')}
          </Button>
        </form>
      )}
    </AuthCard>
  );
}
