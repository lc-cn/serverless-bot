import { NextRequest, NextResponse } from 'next/server';
import { writeAuditLog } from '@/lib/audit';
import { apiRequirePermission } from '@/lib/auth/permissions';
import { removeTelegramManager, saveTelegramManager, telegramManagerStatus } from '@/lib/bots/telegram-manager';
import { apiMessage } from '@/lib/i18n/api-message';

const audit = (request: NextRequest, actorUserId: string, action: string) =>
  writeAuditLog({ actorUserId, action, entityType: 'platform_settings', entityId: 'telegram_manager', request });

const view = async () => NextResponse.json({ manager: await telegramManagerStatus() });

export async function GET() {
  const { error } = await apiRequirePermission('system:platform_settings');
  return error ?? view();
}

export async function PUT(request: NextRequest) {
  const { error, session } = await apiRequirePermission('system:platform_settings');
  if (error) return error;
  const body = (await request.json().catch(() => null)) as { token?: unknown } | null;
  const token = String(body?.token ?? '').trim();
  // 会拼进网址，先看格式
  const problem = /^\d+:[\w-]+$/.test(token) ? await saveTelegramManager(token) : 'tokenInvalid';
  if (problem) return NextResponse.json({ error: await apiMessage(`telegramManager.${problem}`) }, { status: 400 });
  await audit(request, session!.user.id, 'telegram_manager.update');
  return view();
}

export async function DELETE(request: NextRequest) {
  const { error, session } = await apiRequirePermission('system:platform_settings');
  if (error) return error;
  await removeTelegramManager();
  await audit(request, session!.user.id, 'telegram_manager.remove');
  return view();
}
