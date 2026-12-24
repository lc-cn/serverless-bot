import { NextRequest, NextResponse } from 'next/server';
import { apiRequirePermission } from '@/lib/auth/permissions';
import {
  clearManagedLlmCache,
  getManagedLlmSettings,
  managedLlmSettingsSchema,
  readManagedLlmSettings,
  saveManagedLlmSettings,
} from '@/lib/billing/managed-llm-settings';
import {
  getCurrentBillingMonth,
  getPlatformPoolStats,
} from '@/lib/billing/credits';
import { getLlmAdapterByProtocol } from '@/llm/registry';
import { parseVendorProfileExtraJson } from '@/llm/vendor-http-options';

async function buildView() {
  const { apiKey, ...rest } = await getManagedLlmSettings();
  const billingMonth = getCurrentBillingMonth();
  const stats = await getPlatformPoolStats(rest.providerId, billingMonth);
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
  const { error } = await apiRequirePermission('system:platform_settings');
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
  clearManagedLlmCache();
  return NextResponse.json(await buildView());
}

/** 测试内置 Claude 池上游连通性 */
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
    const adapter = getLlmAdapterByProtocol(settings.protocol);
    const started = Date.now();
    const res = await adapter.chat({
      apiKey: settings.apiKey,
      baseUrl: settings.apiBaseUrl,
      model: targetModel.upstreamModel,
      messages: [{ role: 'user', content: 'Reply with OK.' }],
      maxTokens: 32,
      timeoutMs: 20_000,
      vendorHttp: parseVendorProfileExtraJson(settings.extraJson),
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
