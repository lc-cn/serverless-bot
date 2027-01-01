import { NextRequest, NextResponse } from 'next/server';
import { handleManagerUpdate, type ManagerUpdate } from '@/lib/bots/telegram-managed';
import { readTelegramManager } from '@/lib/bots/telegram-manager';
import { secretEquals } from '@/lib/webhook/verify-secret';

/** 平台的 Telegram 管理机器人收到的消息。用户自己的机器人走 [platform]/[bot_id] */
export async function POST(request: NextRequest) {
  try {
    const manager = await readTelegramManager();
    if (!manager || !secretEquals(request.headers.get('x-telegram-bot-api-secret-token'), manager.secret)) {
      return NextResponse.json({ error: 'Verification failed' }, { status: 401 });
    }
    const update = (await request.json().catch(() => null)) as ManagerUpdate | null;
    if (update) await handleManagerUpdate(manager, update);
    return NextResponse.json({ ok: true });
  } catch (e) {
    // 出错时 Telegram 会再发一次
    console.error('[telegram-manager] 处理失败', e instanceof Error ? e.message : String(e));
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}
