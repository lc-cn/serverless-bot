'use client';

import { useEffect, useState } from 'react';
import { Link } from '@/i18n/navigation';
import {
  CreditCard,
  ExternalLink,
  Loader2,
  Sparkles,
  CheckCircle2,
  XCircle,
  ArrowUpRight,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

interface BillingSummary {
  billingMonth: string;
  accessHubEnabled: boolean;
  profilehubLinked: boolean;
  plan: {
    paid: boolean;
    tierCode: string;
    tierName: string;
    expiresAt: number | null;
    monthlyCreditUsdMicros: number;
    allowManagedModels: boolean;
    limits: Record<string, number>;
  };
  resourceCounts: Record<string, number>;
  aiUsage: {
    managedSpendMicros: number;
    totalRequests: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    monthlyCreditUsdMicros: number;
    remainingCreditUsdMicros: number;
  };
  managedPool: {
    enabled: boolean;
    providerName: string;
    monthlyBudgetUsdMicros: number;
    spentUsdMicros: number;
    models: Array<{
      id: string;
      displayName: string;
      description: string;
      requiresPaidPlan: boolean;
      inputPricePerMtokMicros: number;
      outputPricePerMtokMicros: number;
    }>;
  };
  purchaseUrl: string | null;
  ledger: Array<{
    id: string;
    source: string;
    modelId: string;
    protocol: string;
    inputTokens: number;
    outputTokens: number;
    costUsdMicros: number;
    latencyMs: number;
    status: string;
    createdAt: number;
  }>;
}

function fmtUsd(micros: number): string {
  const usd = micros / 1_000_000;
  if (usd === 0) return '$0.00';
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

export function BillingDashboardClient() {
  const [data, setData] = useState<BillingSummary | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch('/api/billing/summary')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setData(d))
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <div className="flex justify-center py-16">
        <Loader2 className="size-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!data) {
    return <p className="text-sm text-destructive">无法加载订阅与用量数据</p>;
  }

  const creditTotal = data.aiUsage.monthlyCreditUsdMicros;
  const creditUsed = data.aiUsage.managedSpendMicros;
  const creditPct = creditTotal > 0 ? Math.min(100, Math.round((creditUsed / creditTotal) * 100)) : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">订阅与 AI 额度</h1>
          <p className="text-sm text-muted-foreground">
            管理你的 AccessHub 订阅权益、内置 Claude 模型月度额度与 Token 调用明细。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" asChild>
            <Link href="/pricing">
              查看定价方案
              <ArrowUpRight className="ml-1 size-4" />
            </Link>
          </Button>
          {data.purchaseUrl && (
            <Button asChild>
              <a href={data.purchaseUrl} target="_blank" rel="noopener noreferrer">
                <CreditCard className="mr-1.5 size-4" />
                {data.plan.paid ? '续费订阅' : '升级 Pro 订阅'}
                <ExternalLink className="ml-1.5 size-3.5" />
              </a>
            </Button>
          )}
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between">
              <span>当前套餐</span>
              <Badge variant={data.plan.paid ? 'default' : 'secondary'}>
                {data.plan.tierName}
              </Badge>
            </CardTitle>
            <CardDescription>
              {data.plan.expiresAt
                ? `有效期至 ${new Date(data.plan.expiresAt).toLocaleString()}`
                : '当前为免费版，升级后可解锁内置 Claude 模型与更高并发配额'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="grid grid-cols-2 gap-2">
              <div className="flex justify-between rounded-md border px-3 py-2">
                <span className="text-muted-foreground">机器人</span>
                <span className="tabular-nums font-medium">
                  {data.resourceCounts.bots} / {data.plan.limits.maxBotsPerUser || '不限'}
                </span>
              </div>
              <div className="flex justify-between rounded-md border px-3 py-2">
                <span className="text-muted-foreground">流程</span>
                <span className="tabular-nums font-medium">
                  {data.resourceCounts.flows} / {data.plan.limits.maxFlowsPerUser || '不限'}
                </span>
              </div>
              <div className="flex justify-between rounded-md border px-3 py-2">
                <span className="text-muted-foreground">定时任务</span>
                <span className="tabular-nums font-medium">
                  {data.resourceCounts.scheduled_tasks} / {data.plan.limits.maxScheduledTasksPerUser || '不限'}
                </span>
              </div>
              <div className="flex justify-between rounded-md border px-3 py-2">
                <span className="text-muted-foreground">AI 每分钟限速</span>
                <span className="tabular-nums font-medium">
                  {data.plan.limits.aiRequestsPerMinutePerUser || '不限'}
                </span>
              </div>
            </div>
            {!data.profilehubLinked && data.accessHubEnabled && (
              <p className="text-xs text-amber-600 dark:text-amber-400">
                请先在 <Link href="/profile" className="underline">个人资料</Link> 绑定 ProfileHub 账号，AccessHub 购买后将自动同步权益。
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Sparkles className="size-4 text-primary" />
              内置 Claude 月度额度（{data.billingMonth}）
            </CardTitle>
            <CardDescription>
              {data.managedPool.enabled
                ? `由平台 ${data.managedPool.providerName} 提供，自带 API Key (BYOK) 调用不消耗此额度。`
                : '平台暂未启用内置 Claude 模型池，你仍可使用自定义 API Key (BYOK)。'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">已用 / 本月额度</span>
                <span className="font-medium tabular-nums">
                  {fmtUsd(creditUsed)} / {creditTotal > 0 ? fmtUsd(creditTotal) : '$0.00'}
                </span>
              </div>
              <div className="h-2.5 w-full overflow-hidden rounded-full bg-secondary">
                <div
                  className="h-full bg-primary transition-all"
                  style={{ width: `${creditPct}%` }}
                />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2 text-center text-xs">
              <div className="rounded-md border p-2">
                <div className="text-muted-foreground">本月请求</div>
                <div className="mt-0.5 text-sm font-semibold tabular-nums">
                  {data.aiUsage.totalRequests}
                </div>
              </div>
              <div className="rounded-md border p-2">
                <div className="text-muted-foreground">输入 Token</div>
                <div className="mt-0.5 text-sm font-semibold tabular-nums">
                  {data.aiUsage.totalInputTokens.toLocaleString()}
                </div>
              </div>
              <div className="rounded-md border p-2">
                <div className="text-muted-foreground">输出 Token</div>
                <div className="mt-0.5 text-sm font-semibold tabular-nums">
                  {data.aiUsage.totalOutputTokens.toLocaleString()}
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {data.managedPool.enabled && data.managedPool.models.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>可用内置 Claude 模型</CardTitle>
            <CardDescription>
              在「AI Agent」中可直接选择以下内置模型，无需自行申请 API Key。
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-3">
            {data.managedPool.models.map((m) => (
              <div key={m.id} className="rounded-lg border p-3 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-sm">{m.displayName}</span>
                  <Badge variant={m.requiresPaidPlan ? 'default' : 'secondary'} className="text-[10px]">
                    {m.requiresPaidPlan ? 'Pro' : 'Free'}
                  </Badge>
                </div>
                {m.description && (
                  <p className="text-xs text-muted-foreground">{m.description}</p>
                )}
                <p className="text-[11px] text-muted-foreground tabular-nums">
                  输入 {fmtUsd(m.inputPricePerMtokMicros)}/MTok · 输出 {fmtUsd(m.outputPricePerMtokMicros)}/MTok
                </p>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>最近 AI 调用明细</CardTitle>
          <CardDescription>展示最近 30 次模型调用的 Token 消耗与费用记录</CardDescription>
        </CardHeader>
        <CardContent>
          {data.ledger.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">暂无 AI 调用记录</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs text-muted-foreground">
                    <th className="py-2 pr-4">时间</th>
                    <th className="py-2 pr-4">模型</th>
                    <th className="py-2 pr-4">来源</th>
                    <th className="py-2 pr-4 text-right">Tokens (入/出)</th>
                    <th className="py-2 pr-4 text-right">费用</th>
                    <th className="py-2 pr-4 text-right">耗时</th>
                    <th className="py-2 text-right">状态</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {data.ledger.map((row) => (
                    <tr key={row.id}>
                      <td className="py-2 pr-4 text-xs text-muted-foreground whitespace-nowrap">
                        {new Date(row.createdAt).toLocaleString()}
                      </td>
                      <td className="py-2 pr-4 font-mono text-xs">{row.modelId}</td>
                      <td className="py-2 pr-4">
                        <Badge variant={row.source === 'managed' ? 'default' : 'outline'} className="text-[10px]">
                          {row.source === 'managed' ? '内置 Claude' : 'BYOK'}
                        </Badge>
                      </td>
                      <td className="py-2 pr-4 text-right tabular-nums text-xs">
                        {row.inputTokens.toLocaleString()} / {row.outputTokens.toLocaleString()}
                      </td>
                      <td className="py-2 pr-4 text-right tabular-nums text-xs">
                        {row.source === 'managed' ? fmtUsd(row.costUsdMicros) : '-'}
                      </td>
                      <td className="py-2 pr-4 text-right tabular-nums text-xs text-muted-foreground">
                        {row.latencyMs}ms
                      </td>
                      <td className="py-2 text-right">
                        {row.status === 'ok' ? (
                          <CheckCircle2 className="inline size-4 text-emerald-500" />
                        ) : (
                          <XCircle className="inline size-4 text-destructive" />
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
