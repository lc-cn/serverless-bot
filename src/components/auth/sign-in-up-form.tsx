'use client';

import { useState, useEffect, useCallback, useRef, type FormEvent, type ReactNode } from 'react';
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
import { ChevronDown, Loader2 } from 'lucide-react';

export type PublicAuthConfig = {
  registrationEnabled: boolean;
  /** 还没有管理员：要凭安装密钥创建一个 */
  needsFirstAdmin: boolean;
  profilehub: { enabled: boolean };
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
  profilehub: { enabled: false },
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

export function SignInForm({ autoSso = false, signedOut = false }: { autoSso?: boolean; signedOut?: boolean } = {}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const tForm = useTranslations('SignInUpForm');
  const locale = useLocale();
  const callbackUrl = pageAfterSignIn(searchParams.get('callbackUrl'));

  const cfg = usePublicAuthConfig();

  const [loading, setLoading] = useState<string | null>(null);
  const oauthError = searchParams.get('error');
  const [error, setError] = useState<string | null>(null);
  const autoSsoStartedRef = useRef(false);
  const probeHandledRef = useRef(false);
  const changed = Boolean(searchParams.get('changed'));
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');

  useEffect(() => {
    if (!autoSso || autoSsoStartedRef.current) return;
    autoSsoStartedRef.current = true;
    document.cookie = 'sbot_sso_skip=1; Path=/; Max-Age=120; SameSite=Lax';
    try {
      sessionStorage.setItem('sbot_sso_probe', '1');
    } catch {
      // ignore storage errors
    }
    void signIn('profilehub', { callbackUrl: `/${locale}${callbackUrl}` }, { prompt: 'none' });
  }, [autoSso, locale, callbackUrl]);

  useEffect(() => {
    if (!oauthError || probeHandledRef.current) return;
    probeHandledRef.current = true;
    let fromProbe = false;
    try {
      if (sessionStorage.getItem('sbot_sso_probe') === '1') {
        fromProbe = true;
        sessionStorage.removeItem('sbot_sso_probe');
      }
    } catch {
      // ignore storage errors
    }
    if (!fromProbe) {
      setError(tForm(oauthError === 'AccessDenied' ? 'errAccessDenied' : 'errOAuthFailed'));
    }
  }, [oauthError, tForm]);

  const viaProfilehub = async () => {
    setLoading('profilehub');
    setError(null);
    document.cookie = 'sbot_sso_skip=; Path=/; Max-Age=0; SameSite=Lax';
    try {
      sessionStorage.removeItem('sbot_sso_probe');
    } catch {
      // ignore storage errors
    }
    try {
      await signIn('profilehub', { callbackUrl: `/${locale}${callbackUrl}` });
    } catch {
      setError(tForm('errProfilehub'));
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

  if (autoSso) {
    return (
      <Card className="flex flex-col items-center justify-center gap-3 p-8 text-center">
        <Loader2 className="size-5 animate-spin text-muted-foreground" aria-hidden />
        <p className="text-sm text-muted-foreground">正在同步 OneID 登录态…</p>
      </Card>
    );
  }

  if (!cfg) return <AuthLoading />;

  const withProfilehub = cfg.profilehub.enabled;
  // 应急入口平时收起来；ProfileHub 用不了、刚改过密码时直接显示
  const passwordForm = cfg.databaseConfigured ? (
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
      <Button type="submit" size="lg" variant={withProfilehub ? 'outline' : 'default'} className="w-full" disabled={loading !== null}>
        {loading === 'password' ? <Loader2 className="animate-spin" aria-hidden /> : null}
        {tForm('passwordSubmit')}
      </Button>
    </form>
  ) : null;

  return (
    <AuthCard
      title={tForm(withProfilehub && cfg.registrationEnabled ? 'signInOrUpTitle' : 'signInTitle')}
      hint={tForm(changed ? 'passwordChanged' : withProfilehub && cfg.registrationEnabled ? 'signInOrUpHint' : 'signInHint')}
      error={error}
      footer={
        cfg.needsFirstAdmin ? <SwitchLink prefix={tForm('noAdminPrefix')} link={tForm('noAdminLink')} href={authHref('/sign-up', callbackUrl)} /> : undefined
      }
    >
      {!cfg.databaseConfigured ? <p className="text-sm text-warning">{tForm('noDatabase')}</p> : null}

      {signedOut ? (
        <p role="status" className="text-center text-xs text-muted-foreground">
          已退出当前站点。{' '}
          <a
            href="https://id.l2cl.link/logout"
            className="font-medium underline underline-offset-4 hover:text-foreground"
          >
            前往 OneID 退出全局账号
          </a>
        </p>
      ) : null}

      {withProfilehub ? (
        <>
          <Button type="button" size="lg" className="w-full" onClick={() => void viaProfilehub()} disabled={loading !== null}>
            {loading === 'profilehub' ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {tForm(cfg.registrationEnabled ? 'profilehubBoth' : 'profilehub')}
          </Button>
          <p className="text-center text-xs text-muted-foreground">{tForm(cfg.registrationEnabled ? 'profilehubNote' : 'profilehubNoteSignIn')}</p>
          {passwordForm ? (
            <details open={changed} className="group text-sm">
              <summary className="mx-auto flex min-h-11 w-fit cursor-pointer items-center gap-1 text-xs text-muted-foreground">
                {tForm('emergency')}
                <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden />
              </summary>
              <p className="mb-4 text-muted-foreground">{tForm('emergencyHint')}</p>
              {passwordForm}
            </details>
          ) : null}
        </>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">{tForm('noProfilehub')}</p>
          {passwordForm}
        </>
      )}
    </AuthCard>
  );
}

/** 安装后创建第一个管理员，也是 ProfileHub 用不了时的应急账号 */
export function SignUpForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const tForm = useTranslations('SignInUpForm');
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
          ...(installSecret.trim() ? { 'x-install-secret': installSecret.trim() } : {}),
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
        if (code === 'registration_disabled') setError(tForm('errSignUpDisabled'));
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

  return (
    <AuthCard
      title={tForm('firstAdminTitle')}
      hint={tForm('firstAdminHint')}
      error={error}
      footer={<SwitchLink prefix={tForm('haveAccountPrefix')} link={tForm('haveAccountLink')} href={authHref('/sign-in', callbackUrl)} />}
    >
      {!cfg.databaseConfigured ? <p className="text-sm text-warning">{tForm('noDatabase')}</p> : null}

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
        <Button type="submit" size="lg" className="w-full" disabled={loading !== null || !cfg.databaseConfigured}>
          {loading === 'signUp' ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {tForm('firstAdminSubmit')}
        </Button>
      </form>
    </AuthCard>
  );
}
