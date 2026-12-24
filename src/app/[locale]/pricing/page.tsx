import { Link } from '@/i18n/navigation';
import { Check, Sparkles, ArrowLeft, ExternalLink } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { getPurchaseUrlsByProduct } from '@/lib/billing/accesshub-events';
import { getAccessHubSettings } from '@/lib/billing/accesshub-settings';
import { formatUsdMicros } from '@/lib/billing/credits';
import { getManagedLlmSettings } from '@/lib/billing/managed-llm-settings';
import { getPlatformSettings } from '@/lib/platform-settings';

export default async function PricingPage() {
  const [accessHub, freeLimits, managedLlm, purchaseUrls] = await Promise.all([
    getAccessHubSettings(),
    getPlatformSettings(),
    getManagedLlmSettings(),
    getPurchaseUrlsByProduct(),
  ]);

  const builtInModels =
    managedLlm.enabled && managedLlm.apiKey.trim()
      ? managedLlm.models.filter((m) => m.enabled)
      : [];

  const paidTiers =
    accessHub.tiers && accessHub.tiers.length > 0
      ? accessHub.tiers.map((t) => ({
          code: t.code,
          name: t.name,
          description: t.description || '解锁更高配额与内置 Claude 模型调用额度',
          priceLabel: t.priceLabel || '按月订阅',
          monthlyCreditUsdMicros: t.monthlyCreditUsdMicros,
          allowManagedModels: t.allowManagedModels,
          limits: t.limits,
          highlights: t.highlights,
          purchaseUrl: t.product ? (purchaseUrls[t.product] ?? null) : null,
        }))
      : [
          {
            code: 'pro',
            name: 'Pro 商业订阅',
            description: '含平台内置 Claude 模型月度调用额度 + 全功能高自定义模型路由',
            priceLabel: '按月订阅',
            monthlyCreditUsdMicros: accessHub.paidMonthlyCreditUsdMicros ?? 10_000_000,
            allowManagedModels: accessHub.paidAllowManagedModels ?? true,
            limits: accessHub.limits,
            highlights: [
              '内置 Claude Sonnet / Opus / Haiku 开箱即用',
              '原生 Anthropic / Gemini / OpenAI 多协议与 Fallback 故障转移链',
              '支持 Extended Thinking、Prompt Caching 与自定义 HTTP 网关',
              '支持自带 API Key (BYOK) 不限调用量',
            ],
            purchaseUrl: accessHub.product ? (purchaseUrls[accessHub.product] ?? null) : null,
          },
        ];

  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto max-w-5xl px-4 py-12 space-y-10">
        <div className="flex items-center justify-between">
          <Button variant="ghost" size="sm" asChild>
            <Link href="/dashboard">
              <ArrowLeft className="mr-1.5 size-4" />
              返回控制台
            </Link>
          </Button>
          <Button variant="outline" size="sm" asChild>
            <Link href="/billing">查看我的订阅</Link>
          </Button>
        </div>

        <div className="text-center space-y-3">
          <Badge variant="secondary" className="gap-1">
            <Sparkles className="size-3.5" />
            ProfileHub 统一登录 · AccessHub 订阅计费
          </Badge>
          <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">
            灵活透明的订阅方案
          </h1>
          <p className="mx-auto max-w-2xl text-muted-foreground">
            免费版即可体验完整多平台机器人编排与 BYOK 自定义模型；订阅 Pro 即可直接调用平台内置 Claude 模型，免配置 API Key。
          </p>
        </div>

        <div className="grid gap-6 md:grid-cols-2">
          <Card className="flex flex-col">
            <CardHeader>
              <CardTitle>Free 免费版</CardTitle>
              <CardDescription>适合个人开发者体验与轻量自建</CardDescription>
              <div className="pt-2 text-3xl font-bold">$0</div>
            </CardHeader>
            <CardContent className="flex-1 space-y-2.5 text-sm">
              <div className="flex items-center gap-2">
                <Check className="size-4 text-primary shrink-0" />
                <span>最多 {freeLimits.maxBotsPerUser || '不限'} 个机器人、{freeLimits.maxFlowsPerUser || '不限'} 条流程</span>
              </div>
              <div className="flex items-center gap-2">
                <Check className="size-4 text-primary shrink-0" />
                <span>支持自带 API Key（Anthropic / Gemini / OpenAI 兼容）</span>
              </div>
              <div className="flex items-center gap-2">
                <Check className="size-4 text-primary shrink-0" />
                <span>
                  每月内置 AI 额度：
                  {accessHub.freeMonthlyCreditUsdMicros
                    ? formatUsdMicros(accessHub.freeMonthlyCreditUsdMicros)
                    : '不含（需升级）'}
                </span>
              </div>
            </CardContent>
            <CardFooter>
              <Button variant="outline" className="w-full" asChild>
                <Link href="/sign-in">免费开始使用</Link>
              </Button>
            </CardFooter>
          </Card>

          {paidTiers.map((tier) => (
            <Card key={tier.code} className="flex flex-col border-primary/50 shadow-sm">
              <CardHeader>
                <div className="flex items-center justify-between">
                  <CardTitle>{tier.name}</CardTitle>
                  <Badge>推荐</Badge>
                </div>
                <CardDescription>{tier.description}</CardDescription>
                <div className="pt-2 text-3xl font-bold">{tier.priceLabel}</div>
              </CardHeader>
              <CardContent className="flex-1 space-y-2.5 text-sm">
                <div className="flex items-center gap-2">
                  <Check className="size-4 text-primary shrink-0" />
                  <span>
                    每月赠送 <strong>{formatUsdMicros(tier.monthlyCreditUsdMicros)}</strong> 内置 Claude 调用额度
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <Check className="size-4 text-primary shrink-0" />
                  <span>
                    最多 {tier.limits.maxBotsPerUser || '不限'} 个机器人、{tier.limits.maxFlowsPerUser || '不限'} 条流程、{tier.limits.maxScheduledTasksPerUser || '不限'} 个定时任务
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <Check className="size-4 text-primary shrink-0" />
                  <span>AI 限速 {tier.limits.aiRequestsPerMinutePerUser || '不限'} 次/分钟</span>
                </div>
                {tier.highlights.map((h, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <Check className="size-4 text-primary shrink-0" />
                    <span>{h}</span>
                  </div>
                ))}
              </CardContent>
              <CardFooter>
                {tier.purchaseUrl ? (
                  <Button className="w-full" asChild>
                    <a href={tier.purchaseUrl} target="_blank" rel="noopener noreferrer">
                      前往 AccessHub 订阅
                      <ExternalLink className="ml-1.5 size-4" />
                    </a>
                  </Button>
                ) : (
                  <Button className="w-full" asChild>
                    <Link href="/billing">进入控制台订阅</Link>
                  </Button>
                )}
              </CardFooter>
            </Card>
          ))}
        </div>

        {builtInModels.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Sparkles className="size-5 text-primary" />
                平台内置 Claude 模型目录
              </CardTitle>
              <CardDescription>
                由平台 Ultra 月度额度池统一托管，按实际 Token 透明扣费
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-3">
              {builtInModels.map((m) => (
                <div key={m.id} className="rounded-lg border p-4 space-y-1">
                  <div className="font-medium">{m.displayName}</div>
                  {m.description && (
                    <p className="text-xs text-muted-foreground">{m.description}</p>
                  )}
                </div>
              ))}
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
