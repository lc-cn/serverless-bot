import { NextResponse } from 'next/server';
import { hasPermission, storage } from '@/lib/persistence';
import type { OwnedResource } from '@/lib/persistence/data';
import { getPaidLimits } from '@/lib/billing/plan';
import { getPlatformSettings } from '@/lib/platform-settings';
import type { UserLimitKey } from '@/lib/security/user-limit-keys';
import { pickMessage } from '@/lib/i18n/catalog';
import { getServerApiLocale } from '@/lib/i18n/server-locale';

const LIMIT_SETTING = {
  bots: 'maxBotsPerUser',
  flows: 'maxFlowsPerUser',
  triggers: 'maxTriggersPerUser',
  jobs: 'maxJobsPerUser',
  scheduled_tasks: 'maxScheduledTasksPerUser',
} as const satisfies Record<OwnedResource, UserLimitKey>;

interface CreateInput {
  user: { id: string; permissions?: string[] };
  resource: OwnedResource;
  save: () => Promise<void>;
  /** 撤销刚才的保存 */
  undo: () => Promise<void>;
}

/**
 * 在用户当前套餐的数量上限内创建，超过时返回 403 响应，成功时返回 null。
 * 保存后再数一次，并发请求也不会超过上限。能改平台设置的管理员不受限。
 */
export async function createWithinLimit({
  user,
  resource,
  save,
  undo,
}: CreateInput): Promise<NextResponse | null> {
  const key = LIMIT_SETTING[resource];
  const limit = ((await getPaidLimits(user.id)) ?? (await getPlatformSettings()))[key];
  const saveOrUndo = async () => {
    try {
      await save();
    } catch (error) {
      // 主表和关联表分开写，中途失败会留下半成品，也占数量
      await undo();
      throw error;
    }
  };
  if (limit === 0 || hasPermission(user.permissions ?? [], ['system:platform_settings'])) {
    await saveOrUndo();
    return null;
  }

  if ((await storage.countOwned(resource, user.id)) < limit) {
    await saveOrUndo();
    if ((await storage.countOwned(resource, user.id)) <= limit) return null;
    await undo();
  }

  const locale = await getServerApiLocale();
  const message = pickMessage(locale, `Api.limitReached.${resource}`).replace('{limit}', String(limit));
  return NextResponse.json({ error: message }, { status: 403 });
}
