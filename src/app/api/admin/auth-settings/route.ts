import { storage } from '@/lib/persistence';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { apiMessage } from '@/lib/i18n/api-message';
import { apiRequirePermission } from '@/lib/auth/permissions';
import {
  getAuthSettings,
  saveAuthSettings,
  type AuthSettings,
  authSettingsSchema,
} from '@/lib/auth';

function redactSecrets(s: AuthSettings): AuthSettings {
  const o = structuredClone(s);
  if (o.providers.profilehub.clientSecret) {
    o.providers.profilehub.clientSecret = '********';
  }
  if (o.providers.profilehub.webhookSecret) {
    o.providers.profilehub.webhookSecret = '********';
  }
  if (o.email.smtp.password) {
    o.email.smtp.password = '********';
  }
  return o;
}

const emailTemplatePatchSchema = z.object({
  subject: z.string().optional(),
  html: z.string().optional(),
  text: z.string().optional(),
});

const baseUrlSchema = z
  .union([z.literal(''), z.url({ protocol: /^https?$/ })])
  .nullable()
  .optional();

const patchSchema = z
  .object({
    registrationEnabled: z.boolean().optional(),
    providers: z
      .object({
        profilehub: z
          .object({
            enabled: z.boolean().optional(),
            clientId: z.string().nullable().optional(),
            clientSecret: z.string().nullable().optional(),
            webhookSecret: z.string().trim().max(512).nullable().optional(),
            baseUrl: baseUrlSchema,
            // 与 ProfileHub 的角色编码规则一致
            adminRole: z.string().trim().regex(/^[a-z0-9_-]*$/).max(64).nullable().optional(),
          })
          .optional(),
      })
      .optional(),
    email: z
      .object({
        enabled: z.boolean().optional(),
        smtp: z
          .object({
            host: z.string().optional(),
            port: z.number().optional(),
            secure: z.boolean().optional(),
            user: z.string().nullable().optional(),
            password: z.string().nullable().optional(),
            fromEmail: z.string().nullable().optional(),
            fromName: z.string().nullable().optional(),
          })
          .optional(),
        templates: z
          .object({
            generic: emailTemplatePatchSchema.optional(),
          })
          .optional(),
      })
      .optional(),
  })
  .optional();

function mergeEmailTemplate(
  base: AuthSettings['email']['templates']['generic'],
  patch?: z.infer<typeof emailTemplatePatchSchema>,
): AuthSettings['email']['templates']['generic'] {
  if (!patch) return base;
  return {
    subject: patch.subject ?? base.subject,
    html: patch.html ?? base.html,
    text: patch.text ?? base.text,
  };
}

/** 没传或传回星号时保留原来的，传空表示清除 */
function patchSecret(current: string | undefined, next: string | null | undefined): string | undefined {
  if (next === undefined || next === '********') return current;
  return next || undefined;
}

function buildPatchedSettings(current: AuthSettings, patch: NonNullable<z.infer<typeof patchSchema>>): AuthSettings {
  const phPatch = patch.providers?.profilehub;
  const ph = { ...current.providers.profilehub, ...phPatch };

  const em = patch.email;
  let smtpPassword = current.email.smtp.password;
  if (em?.smtp && 'password' in em.smtp) {
    const p = em.smtp.password;
    if (p != null && p !== '' && p !== '********') smtpPassword = p;
    if (p === '' || p === null) smtpPassword = undefined;
  }

  const smtpBase = current.email.smtp;
  const smtpPatch = em?.smtp ?? {};
  const nextSmtp = {
    host: smtpPatch.host ?? smtpBase.host,
    port: smtpPatch.port ?? smtpBase.port,
    secure: smtpPatch.secure ?? smtpBase.secure,
    user: smtpPatch.user != null ? smtpPatch.user : smtpBase.user,
    password: smtpPassword,
    fromEmail: smtpPatch.fromEmail != null ? smtpPatch.fromEmail : smtpBase.fromEmail,
    fromName: smtpPatch.fromName != null ? smtpPatch.fromName : smtpBase.fromName,
  };

  const tpl = current.email.templates;
  const tplPatch = em?.templates;
  const nextTemplates = {
    generic: mergeEmailTemplate(tpl.generic, tplPatch?.generic),
  };

  return {
    ...current,
    registrationEnabled: patch.registrationEnabled ?? current.registrationEnabled,
    providers: {
      profilehub: {
        ...ph,
        clientId: ph.clientId ?? undefined,
        clientSecret: patchSecret(current.providers.profilehub.clientSecret, phPatch?.clientSecret),
        webhookSecret: patchSecret(current.providers.profilehub.webhookSecret, phPatch?.webhookSecret),
        baseUrl: ph.baseUrl?.trim() ? ph.baseUrl.trim().replace(/\/+$/, '') : undefined,
        adminRole: ph.adminRole || undefined,
      },
    },
    email: {
      enabled: em?.enabled ?? current.email.enabled,
      smtp: nextSmtp,
      templates: nextTemplates,
    },
  };
}

export async function GET() {
  const { error } = await apiRequirePermission('system:auth_settings');
  if (error) return error;

  const settings = await getAuthSettings();
  return NextResponse.json({ settings: redactSecrets(settings) });
}

export async function PATCH(req: NextRequest) {
  const { error } = await apiRequirePermission('system:auth_settings');
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
  }

  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'validation_error' }, { status: 400 });
  }

  const patch = parsed.data;
  if (!patch || Object.keys(patch).length === 0) {
    return NextResponse.json({ error: 'empty_patch' }, { status: 400 });
  }

  const current = await getAuthSettings();
  const candidate = buildPatchedSettings(current, patch);

  const valid = authSettingsSchema.safeParse(candidate);
  if (!valid.success) {
    return NextResponse.json({ error: 'invalid_settings' }, { status: 400 });
  }

  // 管理员改由 ProfileHub 决定之前，要确认还有人能用密码进来，否则填错了没人能改回去
  if (valid.data.providers.profilehub.adminRole && !(await storage.hasEmergencyAdmin())) {
    return NextResponse.json({ error: await apiMessage('auth.needEmergencyAdmin') }, { status: 400 });
  }

  await saveAuthSettings(valid.data);
  const saved = await getAuthSettings();
  return NextResponse.json({ settings: redactSecrets(saved) });
}
