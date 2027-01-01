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

type Limited = Pick<CreateInput, 'user' | 'resource'>;

/** 0 表示不限。能改平台设置的管理员不受限 */
async function limitOf({ user, resource }: Limited): Promise<number> {
  if (hasPermission(user.permissions ?? [], ['system:platform_settings'])) return 0;
  return ((await getPaidLimits(user.id)) ?? (await getPlatformSettings()))[LIMIT_SETTING[resource]];
}

async function limitReached(resource: OwnedResource, limit: number): Promise<NextResponse> {
  const message = pickMessage(await getServerApiLocale(), `Api.limitReached.${resource}`).replace('{limit}', String(limit));
  return NextResponse.json({ error: message }, { status: 403 });
}

/** 还能不能再建一个。建之前要用户先去别处做些事时，先问一次，免得白做；真正建时仍用 createWithinLimit */
export async function rejectAtLimit(input: Limited): Promise<NextResponse | null> {
  const limit = await limitOf(input);
  return limit > 0 && (await storage.countOwned(input.resource, input.user.id)) >= limit ? limitReached(input.resource, limit) : null;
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
  const limit = await limitOf({ user, resource });
  const saveOrUndo = async () => {
    try {
      await save();
    } catch (error) {
      // 主表和关联表分开写，中途失败会留下半成品，也占数量
      await undo();
      throw error;
    }
  };
  if (limit === 0) {
    await saveOrUndo();
    return null;
  }

  if ((await storage.countOwned(resource, user.id)) < limit) {
    await saveOrUndo();
    if ((await storage.countOwned(resource, user.id)) <= limit) return null;
    await undo();
  }

  return limitReached(resource, limit);
}
