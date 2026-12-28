import { hasChat, isMember, listSharedBotIds } from '@/lib/bots/members';
import type { ChatPeer } from '@/lib/bots/bot-settings';
import { auth } from './next-auth';
import { getBot, hasPermission, hasAnyPermission, listBotsForConsole } from '@/lib/persistence';
import { NextResponse } from 'next/server';
import { jsonApiError } from '@/lib/http/api-wire-error';
import { pickMessage } from '@/lib/i18n/catalog';
import { getServerApiLocale } from '@/lib/i18n/server-locale';
import { localizedRedirect } from '@/i18n/server-redirect';
import type { ExtendedSession } from '@/types/auth';
import type { BotConfig } from '@/types';

// ==================== 服务端权限检查 ====================

/**
 * 在服务端组件中检查用户是否已登录
 */
export async function requireAuth() {
  const session = await auth() as ExtendedSession | null;

  if (!session?.user) {
    await localizedRedirect('/sign-in');
  }

  return session as ExtendedSession;
}

/**
 * 在服务端组件中检查用户是否有指定权限
 */
export async function requirePermission(permission: string | string[]) {
  const session = await requireAuth();

  const required = Array.isArray(permission) ? permission : [permission];

  if (!hasPermission(session.user.permissions || [], required)) {
    await localizedRedirect('/unauthorized');
  }

  return session;
}

/**
 * 在服务端组件中检查用户是否有任一指定权限
 */
export async function requireAnyPermission(permissions: string[]) {
  const session = await requireAuth();

  if (!hasAnyPermission(session.user.permissions || [], permissions)) {
    await localizedRedirect('/unauthorized');
  }

  return session;
}

// ==================== API 路由权限检查 ====================

/**
 * API 路由认证检查
 */
export async function apiRequireAuth() {
  const session = await auth() as ExtendedSession | null;

  if (!session?.user) {
    const locale = await getServerApiLocale();
    return {
      error: jsonApiError(401, 'UNAUTHORIZED', pickMessage(locale, 'Api.unauthorized')),
      session: null,
    };
  }

  return { error: null, session };
}

/**
 * API 路由权限检查
 */
export async function apiRequirePermission(permission: string | string[]) {
  const { error, session } = await apiRequireAuth();
  
  if (error) return { error, session: null };
  
  const required = Array.isArray(permission) ? permission : [permission];
  
  if (!hasPermission(session!.user.permissions || [], required)) {
    const locale = await getServerApiLocale();
    return {
      error: jsonApiError(403, 'FORBIDDEN', pickMessage(locale, 'Api.forbidden')),
      session: null,
    };
  }
  
  return { error: null, session };
}

/**
 * API 路由任一权限检查
 */
export async function apiRequireAnyPermission(permissions: string[]) {
  const { error, session } = await apiRequireAuth();
  
  if (error) return { error, session: null };
  
  if (!hasAnyPermission(session!.user.permissions || [], permissions)) {
    const locale = await getServerApiLocale();
    return {
      error: jsonApiError(403, 'FORBIDDEN', pickMessage(locale, 'Api.forbidden')),
      session: null,
    };
  }
  
  return { error: null, session };
}

/** API 路由写操作检查：需要该资源对应的权限，或管理权限 */
export function apiRequireWrite(resource: 'bots' | 'flows', action: 'create' | 'update' | 'delete') {
  return apiRequireAnyPermission([`${resource}:${action}`, `${resource}:manage`]);
}

/**
 * Bot 多租户：归属于自己的 Bot 可操作；owner_id 为空的遗留数据仅允许具备 bots/adapters 管理类权限的用户。
 */
export function userCanAccessBot(
  session: { user: { id: string; permissions?: string[] } },
  bot: Pick<BotConfig, 'ownerId'> | null,
): boolean {
  if (!bot) return false;
  const uid = session.user.id;
  const ownerRaw = bot.ownerId;
  const owner =
    ownerRaw != null && String(ownerRaw).trim() !== '' ? String(ownerRaw).trim() : null;
  if (owner === uid) return true;
  if (owner == null) {
    return hasAnyPermission(session.user.permissions || [], ['bots:manage', 'adapters:manage']);
  }
  return false;
}

/** 适配器配置是全站共用的，可能含凭据，只给管理适配器的人看 */
export function canReadAdapterConfig(session: { user: { permissions?: string[] } } | null): boolean {
  return hasAnyPermission(session?.user.permissions || [], [
    'adapters:create',
    'adapters:update',
    'adapters:manage',
  ]);
}

/** 流程、触发器、作业：自己的可以改；没有归属的会作用于所有机器人，只允许流程管理员改 */
export function userCanEditOwned(
  session: ExtendedSession,
  ownerId: string | null | undefined
): boolean {
  if (ownerId) return ownerId === session.user.id;
  return hasPermission(session.user.permissions || [], 'flows:manage');
}

/** 控制台页面可以展示的机器人，规则与 userCanAccessBot 一致 */
export async function listAccessibleBots(platform?: string): Promise<BotConfig[]> {
  const session = await requireAuth();
  return listBotsForConsole(
    session.user.id,
    hasAnyPermission(session.user.permissions || [], ['bots:manage', 'adapters:manage']),
    platform
  );
}

/** 控制台页面读取单个机器人；无权访问时按不存在处理 */
export async function getAccessibleBot(botId: string): Promise<BotConfig | null> {
  const session = await requireAuth();
  const bot = await getBot(botId);
  return userCanAccessBot(session, bot) ? bot : null;
}

export type BotAccessLevel = 'read' | 'write' | 'admin';

export const BOT_ACCESS_PERM: Record<BotAccessLevel, string[]> = {
  read: ['bots:read', 'bots:create', 'bots:update', 'bots:delete', 'bots:manage', 'adapters:manage'],
  write: ['bots:update', 'bots:manage', 'adapters:manage'],
  admin: ['bots:manage', 'adapters:manage'],
};

/** 校验登录 + 对指定 botId 的归属/权限（防 IDOR） */
export async function apiRequireBotAccess(botId: string, level: BotAccessLevel): Promise<{
  error: NextResponse | null;
  session: ExtendedSession | null;
  bot: BotConfig | null;
}> {
  const { error, session } = await apiRequireAuth();
  if (error || !session) return { error, session: null, bot: null };

  return checkBotAccess(session as ExtendedSession, await getBot(botId), level);
}

async function checkBotAccess(sess: ExtendedSession, bot: BotConfig | null, level: BotAccessLevel) {
  const locale = await getServerApiLocale();
  if (!bot || !userCanAccessBot(sess, bot)) {
    return {
      error: jsonApiError(403, 'FORBIDDEN', pickMessage(locale, 'Api.botInaccessible')),
      session: sess,
      bot: null,
    };
  }

  if (!hasAnyPermission(sess.user.permissions || [], BOT_ACCESS_PERM[level])) {
    return {
      error: jsonApiError(403, 'FORBIDDEN', pickMessage(locale, 'Api.forbidden')),
      session: sess,
      bot: null,
    };
  }

  return { error: null, session: sess, bot };
}

/**
 * 会话页的接口：主人按原来的权限；被请来一起接待的同事也可以。
 * 只用在看会话、回客人和客户资料上，其他接口一律用 apiRequireBotAccess
 */
export async function apiRequireChatAccess(
  botId: string,
  level: 'read' | 'write',
  /** 要主动发给谁：同事只能发给和机器人聊过的人 */
  to?: ChatPeer,
): Promise<{
  error: NextResponse | null;
  session: ExtendedSession | null;
  bot: BotConfig | null;
}> {
  const { error, session } = await apiRequireAuth();
  if (error || !session) return { error, session: null, bot: null };
  const [member, bot] = await Promise.all([isMember(botId, session.user.id), getBot(botId)]);
  if (member) {
    if (bot && to && !userCanAccessBot(session, bot) && !(await hasChat(bot, to))) return { error: NextResponse.json({ error: 'chat not found' }, { status: 404 }), session: null, bot: null };
    if (bot) return { error: null, session, bot };
  }
  return checkBotAccess(session, bot, level);
}

/** 请我一起接待的机器人；自己的不算 */
export async function listSharedBots(): Promise<BotConfig[]> {
  const { user } = await requireAuth();
  const bots = await Promise.all((await listSharedBotIds(user.id)).map(getBot));
  return bots.filter((bot): bot is BotConfig => bot !== null && bot.ownerId !== user.id);
}

// ==================== 权限常量 ====================

export const PERMISSIONS = {
  // 适配器
  ADAPTERS_READ: 'adapters:read',
  ADAPTERS_CREATE: 'adapters:create',
  ADAPTERS_UPDATE: 'adapters:update',
  ADAPTERS_DELETE: 'adapters:delete',
  ADAPTERS_MANAGE: 'adapters:manage',
  
  // 机器人
  BOTS_READ: 'bots:read',
  BOTS_CREATE: 'bots:create',
  BOTS_UPDATE: 'bots:update',
  BOTS_DELETE: 'bots:delete',
  BOTS_MANAGE: 'bots:manage',
  
  // 流程
  FLOWS_READ: 'flows:read',
  FLOWS_CREATE: 'flows:create',
  FLOWS_UPDATE: 'flows:update',
  FLOWS_DELETE: 'flows:delete',
  FLOWS_MANAGE: 'flows:manage',

  AGENTS_READ: 'agents:read',
  AGENTS_MANAGE: 'agents:manage',
  
  // 用户
  USERS_READ: 'users:read',
  USERS_CREATE: 'users:create',
  USERS_UPDATE: 'users:update',
  USERS_DELETE: 'users:delete',
  USERS_MANAGE: 'users:manage',
  
  // 角色
  ROLES_READ: 'roles:read',
  ROLES_CREATE: 'roles:create',
  ROLES_UPDATE: 'roles:update',
  ROLES_DELETE: 'roles:delete',
  ROLES_MANAGE: 'roles:manage',

  AUDIT_READ: 'audit:read',
} as const;
