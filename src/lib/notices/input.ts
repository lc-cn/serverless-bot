import { NextResponse } from 'next/server';
import { z } from 'zod';
import { apiRequireAuth, apiRequireWrite } from '@/lib/auth/permissions';
import { canBroadcastToPeople, canPush } from '@/lib/bots/platform-abilities';
import { isMissingTable } from '@/lib/groups/missing-tables';
import { apiMessage } from '@/lib/i18n/api-message';
import { storage } from '@/lib/persistence';
import type { BotConfig } from '@/types';
import { configSchema, NoticeBasicsSchema, type NoticeConfig, type NoticeKind } from './settings';
import { getNoticeForUser, type Notice } from './store';
import { MAX_TARGETS, sealTargets, TargetInputSchema, type Target, type TargetInput } from './targets';

/** 自动消息接口共用的检查 */

type MessageKey = Parameters<typeof apiMessage>[0];
export const refuse = async (key: MessageKey, status: number, values?: Parameters<typeof apiMessage>[1]) => NextResponse.json({ error: await apiMessage(key, values) }, { status });

/** 页面交上来的。收件人、设置另外检查 */
export const NoticeInputSchema = NoticeBasicsSchema.extend({
  botId: z.string().min(1).max(200),
  targets: z.array(TargetInputSchema).min(1).max(MAX_TARGETS),
  config: z.unknown(),
  enabled: z.boolean().optional(),
  /** 签名用的密钥。没交就不动，null 去掉；接口只说有没有设 */
  signing: z.string().trim().min(1).max(200).nullable().optional(),
});
export type NoticeInput = z.infer<typeof NoticeInputSchema>;

/** 只能用自己的机器人，同事的不行 */
export async function ownBot(botId: string, userId: string): Promise<BotConfig | null> {
  const bot = await storage.getBot(botId);
  return bot?.ownerId === userId ? bot : null;
}

/** 平台不能主动发的只能发到飞书这些群；Discord 不许主动私信 */
export const reaches = (platform: string, { type }: Pick<TargetInput, 'type'>) => type === 'hook' || (type === 'group' ? canPush(platform) : canBroadcastToPeople(platform));

export async function checkTargets(platform: string, inputs: TargetInput[], saved?: readonly Target[]): Promise<{ targets: Target[] } | { error: NextResponse }> {
  if (!inputs.every((x) => reaches(platform, x))) return { error: await refuse('notices.cannotReach', 400) };
  const targets = sealTargets(inputs, saved);
  return targets ? { targets } : { error: await refuse('notify.badAddress', 400) };
}

export async function checkConfig(kind: NoticeKind, input: unknown): Promise<{ config: NoticeConfig } | { error: NextResponse }> {
  const parsed = configSchema(kind).safeParse(input ?? {});
  return parsed.success ? { config: parsed.data } : { error: await refuse('notices.incomplete', 400) };
}

/** 登录、权限和归属一起查；别人的按不存在处理 */
export async function loadNotice(id: string, action: 'read' | 'update' | 'delete'): Promise<{ error: NextResponse } | { error: null; userId: string; notice: Notice }> {
  const { error, session } = action === 'read' ? await apiRequireAuth() : await apiRequireWrite('flows', action);
  if (error) return { error };
  const userId = session!.user.id;
  const notice = await getNoticeForUser(id, userId).catch((e) => {
    if (isMissingTable(e)) return null;
    throw e;
  });
  return notice ? { error: null, userId, notice } : { error: NextResponse.json({ error: 'Not found' }, { status: 404 }) };
}

/** 出错时写日志；还没执行数据库迁移的说清楚 */
export async function failed(where: string, e: unknown): Promise<NextResponse> {
  if (isMissingTable(e)) return refuse('notices.needUpgrade', 503);
  console.error(where, String(e).slice(0, 300));
  return NextResponse.json({ error: 'Failed' }, { status: 500 });
}
