'use client';

import { useCallback, useEffect, useState } from 'react';
import { Loader2, Plus, Trash2, Sparkles, CheckCircle2, AlertTriangle } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

interface ManagedModelItem {
  id: string;
  displayName: string;
  description: string;
  upstreamModel: string;
  inputPricePerMtokMicros: number;
  outputPricePerMtokMicros: number;
  cacheReadPricePerMtokMicros: number;
  cacheWritePricePerMtokMicros: number;
  requiresPaidPlan: boolean;
  enabled: boolean;
  isDefault: boolean;
}

interface ManagedLlmView {
  settings: {
    enabled: boolean;
    providerId: string;
    providerName: string;
    protocol: 'anthropic' | 'openai_compatible' | 'gemini';
    apiBaseUrl: string;
    extraJson: string;
    monthlyBudgetUsdMicros: number;
    budgetAlertPercent: number;
    exhaustedAction: 'block' | 'fallback';
    fallbackModelId: string;
    models: ManagedModelItem[];
    hasApiKey: boolean;
  };
  poolStats: {
    billingMonth: string;
    spentUsdMicros: number;
    requestCount: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    monthlyBudgetUsdMicros: number;
    remainingUsdMicros: number | null;
    utilizationPercent: number;
  };
}

function formatUsd(micros: number): string {
  const usd = micros / 1_000_000;
  if (usd === 0) return '$0.00';
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

export function ManagedLlmPanel() {
  const [view, setView] = useState<ManagedLlmView | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [providerName, setProviderName] = useState('Ultra Claude 订阅额度池');
  const [protocol, setProtocol] = useState<'anthropic' | 'openai_compatible' | 'gemini'>('anthropic');
  const [apiBaseUrl, setApiBaseUrl] = useState('https://api.anthropic.com/v1');
  const [apiKey, setApiKey] = useState('');
  const [extraJson, setExtraJson] = useState('');
  const [budgetUsd, setBudgetUsd] = useState('200');
  const [alertPercent, setAlertPercent] = useState('80');
  const [exhaustedAction, setExhaustedAction] = useState<'block' | 'fallback'>('block');
  const [fallbackModelId, setFallbackModelId] = useState('claude-haiku-4-5');
  const [models, setModels] = useState<ManagedModelItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  const hydrate = useCallback((next: ManagedLlmView) => {
    setView(next);
    const s = next.settings;
    setEnabled(s.enabled);
    setProviderName(s.providerName);
    setProtocol(s.protocol);
    setApiBaseUrl(s.apiBaseUrl);
    setApiKey('');
    setExtraJson(s.extraJson || '');
    setBudgetUsd(String(s.monthlyBudgetUsdMicros / 1_000_000));
    setAlertPercent(String(s.budgetAlertPercent));
    setExhaustedAction(s.exhaustedAction);
    setFallbackModelId(s.fallbackModelId || '');
    setModels(s.models);
  }, []);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/admin/managed-llm');
      if (res.ok) {
        hydrate((await res.json()) as ManagedLlmView);
      } else {
        setMsg('读取内置模型池配置失败');
      }
    } catch {
      setMsg('读取内置模型池配置失败');
    } finally {
      setBusy(false);
    }
  }, [hydrate]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const budgetNum = Number(budgetUsd);
      const alertNum = Number(alertPercent);
      const res = await fetch('/api/admin/managed-llm', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled,
          providerId: view?.settings.providerId || 'ultra_claude',
          providerName: providerName.trim() || 'Ultra Claude 订阅额度池',
          protocol,
          apiBaseUrl: apiBaseUrl.trim(),
          apiKey: apiKey.trim(),
          extraJson,
          monthlyBudgetUsdMicros: Number.isFinite(budgetNum) && budgetNum >= 0 ? Math.round(budgetNum * 1_000_000) : 200_000_000,
          budgetAlertPercent: Number.isFinite(alertNum) ? Math.min(100, Math.max(1, Math.round(alertNum))) : 80,
          exhaustedAction,
          fallbackModelId: fallbackModelId.trim(),
          models,
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        setMsg(
          body.error === 'incomplete'
            ? '启用内置模型池前请填写上游 Base URL 与 API Key'
            : body.error === 'invalidExtraJson'
              ? '高级 HTTP JSON 格式无效'
              : '保存失败，请检查表单内容',
        );
        return;
      }
      hydrate(body as ManagedLlmView);
      setMsg('已保存内置 Claude 模型池配置');
    } catch {
      setMsg('保存失败');
    } finally {
      setBusy(false);
    }
  };

  const testConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await fetch('/api/admin/managed-llm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setTestResult({
          ok: true,
          text: `连通成功（${data.model}，耗时 ${data.latencyMs}ms）：${data.reply}`,
        });
      } else {
        setTestResult({
          ok: false,
          text: data.error || '连通测试失败，请先保存配置并核对 Key / Base URL',
        });
      }
    } catch {
      setTestResult({ ok: false, text: '网络错误，无法完成测试' });
    } finally {
      setTesting(false);
    }
  };

  const addModel = () => {
    setModels((prev) => [
      ...prev,
      {
        id: `claude-custom-${prev.length + 1}`,
        displayName: '新内置模型',
        description: '',
        upstreamModel: 'claude-sonnet-4-6',
        inputPricePerMtokMicros: 3_000_000,
        outputPricePerMtokMicros: 15_000_000,
        cacheReadPricePerMtokMicros: 300_000,
        cacheWritePricePerMtokMicros: 3_750_000,
        requiresPaidPlan: true,
        enabled: true,
        isDefault: false,
      },
    ]);
  };

  if (!view) {
    return (
      <div className="flex justify-center py-12">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const stats = view.poolStats;
  const isNearLimit = stats.utilizationPercent >= view.settings.budgetAlertPercent;
  const isExhausted =
    stats.monthlyBudgetUsdMicros > 0 && stats.spentUsdMicros >= stats.monthlyBudgetUsdMicros;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Sparkles className="size-5 text-primary" />
            Ultra 月度额度池监控（{stats.billingMonth}）
            <Badge variant={isExhausted ? 'destructive' : isNearLimit ? 'secondary' : 'default'}>
              {stats.utilizationPercent}%
            </Badge>
          </CardTitle>
          <CardDescription>
            所有通过内置 Claude 模型产生的调用按实际 Token 单价计费，同时扣减用户月度额度与此处全局预算池（默认 $200/月，按 UTC 自然月自动重置）。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">本月已消耗 / 月度上限</span>
              <span className="font-medium tabular-nums">
                {formatUsd(stats.spentUsdMicros)} /{' '}
                {stats.monthlyBudgetUsdMicros > 0
                  ? formatUsd(stats.monthlyBudgetUsdMicros)
                  : '不限'}
              </span>
            </div>
            <div className="h-2.5 w-full overflow-hidden rounded-full bg-secondary">
              <div
                className={`h-full transition-all ${
                  isExhausted ? 'bg-destructive' : isNearLimit ? 'bg-amber-500' : 'bg-primary'
                }`}
                style={{ width: `${Math.min(100, stats.utilizationPercent)}%` }}
              />
            </div>
          </div>
          <div className="grid grid-cols-3 gap-4 pt-1 text-sm">
            <div className="rounded-md border p-3">
              <div className="text-xs text-muted-foreground">本月调用次数</div>
              <div className="mt-1 text-lg font-semibold tabular-nums">{stats.requestCount}</div>
            </div>
            <div className="rounded-md border p-3">
              <div className="text-xs text-muted-foreground">输入 Token</div>
              <div className="mt-1 text-lg font-semibold tabular-nums">
                {stats.totalInputTokens.toLocaleString()}
              </div>
            </div>
            <div className="rounded-md border p-3">
              <div className="text-xs text-muted-foreground">输出 Token</div>
              <div className="mt-1 text-lg font-semibold tabular-nums">
                {stats.totalOutputTokens.toLocaleString()}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>上游通道与 $200 预算池设置</CardTitle>
          <CardDescription>
            支持直连官方 Anthropic Messages API（/v1/messages）或配置任意 OpenAI 兼容网关，凭据加密存储于服务端。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between">
            <Label htmlFor="managed-enabled">启用平台内置 Claude 模型池</Label>
            <Switch id="managed-enabled" checked={enabled} onCheckedChange={setEnabled} />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="provider-name">通道名称</Label>
              <Input
                id="provider-name"
                value={providerName}
                onChange={(e) => setProviderName(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label>上游协议</Label>
              <Select
                value={protocol}
                onValueChange={(v) => setProtocol(v as 'anthropic' | 'openai_compatible' | 'gemini')}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="anthropic">Anthropic 原生 Messages API（推荐）</SelectItem>
                  <SelectItem value="openai_compatible">OpenAI 兼容网关（/chat/completions）</SelectItem>
                  <SelectItem value="gemini">Google Gemini 原生 API</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="managed-base-url">上游 Base URL</Label>
              <Input
                id="managed-base-url"
                value={apiBaseUrl}
                onChange={(e) => setApiBaseUrl(e.target.value)}
                placeholder="https://api.anthropic.com/v1"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="managed-api-key">上游 API Key</Label>
              <Input
                id="managed-api-key"
                type="password"
                autoComplete="new-password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={view.settings.hasApiKey ? '已保存（留空则保持不变）' : 'sk-ant-...'}
              />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-2">
              <Label htmlFor="budget-usd">月度总预算上限（USD）</Label>
              <Input
                id="budget-usd"
                type="number"
                min={0}
                step="1"
                value={budgetUsd}
                onChange={(e) => setBudgetUsd(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="alert-pct">预警阈值（%）</Label>
              <Input
                id="alert-pct"
                type="number"
                min={1}
                max={100}
                value={alertPercent}
                onChange={(e) => setAlertPercent(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label>达上限后策略</Label>
              <Select
                value={exhaustedAction}
                onValueChange={(v) => setExhaustedAction(v as 'block' | 'fallback')}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="block">硬熔断（拒绝内置调用，提示切 BYOK）</SelectItem>
                  <SelectItem value="fallback">自动降级到指定轻量模型</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {exhaustedAction === 'fallback' && (
            <div className="space-y-2">
              <Label htmlFor="fallback-model-id">降级目标模型 ID</Label>
              <Input
                id="fallback-model-id"
                value={fallbackModelId}
                onChange={(e) => setFallbackModelId(e.target.value)}
                placeholder="claude-haiku-4-5"
              />
            </div>
          )}

          <div className="space-y-2">
            <Label htmlFor="managed-extra-json">高级 HTTP 定制 JSON（可选）</Label>
            <Textarea
              id="managed-extra-json"
              rows={3}
              value={extraJson}
              onChange={(e) => setExtraJson(e.target.value)}
              placeholder='例如：{"http":{"auth":"bearer","headers":{"X-Custom":"value"}}}'
              className="font-mono text-xs"
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <div>
            <CardTitle>内置 Claude 模型清单与单价</CardTitle>
            <CardDescription>
              单价单位为 USD / 百万 Token（MTok），用于精确扣减用户月度额度与 Ultra $200 预算池。
            </CardDescription>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={addModel}>
            <Plus className="mr-1 size-4" />
            添加模型
          </Button>
        </CardHeader>
        <CardContent className="space-y-4">
          {models.map((m, idx) => (
            <div key={idx} className="space-y-3 rounded-lg border p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-3">
                  <Switch
                    checked={m.enabled}
                    onCheckedChange={(checked) =>
                      setModels((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, enabled: checked } : item)),
                      )
                    }
                  />
                  <span className="font-medium">{m.displayName || m.id}</span>
                  <Badge variant={m.requiresPaidPlan ? 'default' : 'secondary'}>
                    {m.requiresPaidPlan ? '付费可用' : '免费可用'}
                  </Badge>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setModels((prev) => prev.filter((_, i) => i !== idx))}
                >
                  <Trash2 className="size-4 text-destructive" />
                </Button>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-1">
                  <Label className="text-xs">内部 ID</Label>
                  <Input
                    value={m.id}
                    onChange={(e) =>
                      setModels((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, id: e.target.value } : item)),
                      )
                    }
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">展示名称</Label>
                  <Input
                    value={m.displayName}
                    onChange={(e) =>
                      setModels((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, displayName: e.target.value } : item,
                        ),
                      )
                    }
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">上游 Model 名</Label>
                  <Input
                    value={m.upstreamModel}
                    onChange={(e) =>
                      setModels((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, upstreamModel: e.target.value } : item,
                        ),
                      )
                    }
                  />
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-4">
                <div className="space-y-1">
                  <Label className="text-xs">输入单价 ($/MTok)</Label>
                  <Input
                    type="number"
                    step="0.01"
                    min={0}
                    value={m.inputPricePerMtokMicros / 1_000_000}
                    onChange={(e) =>
                      setModels((prev) =>
                        prev.map((item, i) =>
                          i === idx
                            ? {
                                ...item,
                                inputPricePerMtokMicros: Math.max(
                                  0,
                                  Math.round(Number(e.target.value || 0) * 1_000_000),
                                ),
                              }
                            : item,
                        ),
                      )
                    }
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">输出单价 ($/MTok)</Label>
                  <Input
                    type="number"
                    step="0.01"
                    min={0}
                    value={m.outputPricePerMtokMicros / 1_000_000}
                    onChange={(e) =>
                      setModels((prev) =>
                        prev.map((item, i) =>
                          i === idx
                            ? {
                                ...item,
                                outputPricePerMtokMicros: Math.max(
                                  0,
                                  Math.round(Number(e.target.value || 0) * 1_000_000),
                                ),
                              }
                            : item,
                        ),
                      )
                    }
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">缓存读 ($/MTok)</Label>
                  <Input
                    type="number"
                    step="0.01"
                    min={0}
                    value={m.cacheReadPricePerMtokMicros / 1_000_000}
                    onChange={(e) =>
                      setModels((prev) =>
                        prev.map((item, i) =>
                          i === idx
                            ? {
                                ...item,
                                cacheReadPricePerMtokMicros: Math.max(
                                  0,
                                  Math.round(Number(e.target.value || 0) * 1_000_000),
                                ),
                              }
                            : item,
                        ),
                      )
                    }
                  />
                </div>
                <div className="flex items-end gap-2 pb-1">
                  <Switch
                    checked={m.requiresPaidPlan}
                    onCheckedChange={(checked) =>
                      setModels((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, requiresPaidPlan: checked } : item,
                        ),
                      )
                    }
                  />
                  <Label className="text-xs">仅付费订阅</Label>
                </div>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

      {testResult && (
        <Alert variant={testResult.ok ? 'default' : 'destructive'}>
          {testResult.ok ? (
            <CheckCircle2 className="size-4" />
          ) : (
            <AlertTriangle className="size-4" />
          )}
          <AlertDescription>{testResult.text}</AlertDescription>
        </Alert>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" onClick={() => void save()} disabled={busy}>
          {busy ? <Loader2 className="mr-2 size-4 animate-spin" /> : null}
          保存内置模型池
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => void testConnection()}
          disabled={testing || busy}
        >
          {testing ? <Loader2 className="mr-2 size-4 animate-spin" /> : null}
          测试上游连通性
        </Button>
        {msg && (
          <p role="status" className="text-sm text-muted-foreground">
            {msg}
          </p>
        )}
      </div>
    </div>
  );
}
