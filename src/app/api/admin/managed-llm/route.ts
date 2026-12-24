import { NextRequest, NextResponse } from 'next/server';
import { apiRequirePermission } from '@/lib/auth/permissions';
import {
  managedLlmSettingsSchema,
  readManagedLlmSettings,
  saveManagedLlmSettings,
} from '@/lib/billing/managed-llm-settings';
import { writeAuditLog } from '@/lib/audit';
import { getPlatformPoolStats } from '@/lib/billing/credits';
import { callManagedModel } from '@/lib/billing/managed-chat';
import { getCurrentBillingMonth } from '@/lib/billing/usage-totals';

async function buildView() {
  const { apiKey, ...rest } = await readManagedLlmSettings();
  const billingMonth = getCurrentBillingMonth();
  const stats = await getPlatformPoolStats(billingMonth);
  return {
    settings: {
      ...rest,
      hasApiKey: Boolean(apiKey.trim()),
    },
    poolStats: {
      billingMonth,
      ...stats,
      monthlyBudgetUsdMicros: rest.monthlyBudgetUsdMicros,
      remainingUsdMicros:
        rest.monthlyBudgetUsdMicros > 0
          ? Math.max(0, rest.monthlyBudgetUsdMicros - stats.spentUsdMicros)
          : null,
      utilizationPercent:
        rest.monthlyBudgetUsdMicros > 0
          ? Math.min(100, Math.round((stats.spentUsdMicros / rest.monthlyBudgetUsdMicros) * 1000) / 10)
          : 0,
    },
  };
}

export async function GET() {
  const { error } = await apiRequirePermission('system:platform_settings');
  if (error) return error;
  return NextResponse.json(await buildView());
}

export async function PUT(req: NextRequest) {
  const { error, session } = await apiRequirePermission('system:platform_settings');
  if (error) return error;

  const raw = await req.json().catch(() => null);
  const parsed = managedLlmSettingsSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'invalid', details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const current = await readManagedLlmSettings();
  const input = parsed.data;

  // 校验 extraJson 格式
  if (input.extraJson.trim()) {
    try {
      JSON.parse(input.extraJson);
    } catch {
      return NextResponse.json({ error: 'invalidExtraJson' }, { status: 400 });
    }
  }

  const nextBaseUrl = input.apiBaseUrl.trim().replace(/\/+$/, '');
  // 密钥随请求发出，只允许 HTTPS
  if (nextBaseUrl && !(URL.canParse(nextBaseUrl) && new URL(nextBaseUrl).protocol === 'https:')) {
    return NextResponse.json({ error: 'invalidUrl' }, { status: 400 });
  }
  if (new Set(input.models.map((m) => m.id)).size !== input.models.length) {
    return NextResponse.json({ error: 'duplicateModel' }, { status: 400 });
  }
  const moved = Boolean(current.apiBaseUrl) && nextBaseUrl !== current.apiBaseUrl;
  const nextApiKey = input.apiKey.trim() || (moved ? '' : current.apiKey);

  if (input.enabled && (!nextBaseUrl || !nextApiKey)) {
    return NextResponse.json({ error: 'incomplete' }, { status: 400 });
  }

  await saveManagedLlmSettings({
    ...input,
    apiBaseUrl: nextBaseUrl,
    apiKey: nextApiKey,
  });
  // 高级设置里可能写了密钥，不记进日志
  const { apiKey: _key, extraJson: _extra, ...payload } = input;
  await writeAuditLog({
    actorUserId: session!.user.id,
    action: 'managed_llm.update',
    entityType: 'platform_settings',
    entityId: 'managed_llm',
    payload: { ...payload, apiBaseUrl: nextBaseUrl },
    request: req,
  });
  return NextResponse.json(await buildView());
}

/** 用已保存的设置试一下 */
export async function POST(req: NextRequest) {
  const { error } = await apiRequirePermission('system:platform_settings');
  if (error) return error;

  const body = (await req.json().catch(() => ({}))) as { modelId?: string };
  const settings = await readManagedLlmSettings();
  if (!settings.apiKey.trim() || !settings.apiBaseUrl.trim()) {
    return NextResponse.json({ error: 'incomplete' }, { status: 400 });
  }

  const targetModel =
    settings.models.find((m) => m.id === body.modelId && m.enabled) ||
    settings.models.find((m) => m.isDefault && m.enabled) ||
    settings.models.find((m) => m.enabled);

  if (!targetModel) {
    return NextResponse.json({ error: 'noModel' }, { status: 400 });
  }

  try {
    const started = Date.now();
    const res = await callManagedModel(settings, targetModel, {
      messages: [{ role: 'user', content: 'Reply with OK.' }],
      maxTokens: settings.maxOutputTokens,
      timeoutMs: 30_000,
    });
    return NextResponse.json({
      ok: true,
      model: targetModel.id,
      reply: res.content.slice(0, 120),
      usage: res.usage ?? null,
      latencyMs: Date.now() - started,
    });
  } catch (e) {
    return NextResponse.json(
      {
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      },
      { status: 502 },
    );
  }
}
