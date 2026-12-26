import { NextRequest, NextResponse } from 'next/server';
import { adapterRegistry } from '@/core';
import { apiRequireChatAccess } from '@/lib/auth/permissions';
import { keyOfPeer, lookOfPeers, type Peer } from '@/lib/chat/peer-name';
import { readImage, within } from '@/lib/http/read-image';
import { safeFetch } from '@/lib/net/safe-fetch';

import '@/adapters';

const MAX_BYTES = 1024 * 1024;
const TIMEOUT_MS = 10_000;
/** 只存在本人的浏览器里；没有头像的过一阵再问 */
const KEEP = { found: 'private, max-age=86400', none: 'private, max-age=3600', failed: 'private, max-age=60' };

/** 会话里的人或群的头像。由服务器代取：Telegram 的地址里有机器人的密钥，其他平台的地址在有的地区打不开 */
export async function GET(req: NextRequest) {
  const query = req.nextUrl.searchParams;
  const botId = query.get('bot_id');
  const id = query.get('peer_id');
  if (!botId || !id) return NextResponse.json({ error: 'bot_id and peer_id required' }, { status: 400 });
  const { error, bot: config } = await apiRequireChatAccess(botId, 'read');
  if (error) return error;

  const peer: Peer = { type: query.get('peer_type') === 'group' ? 'group' : 'contact', id };
  // 没有头像很常见，不算出错
  const none = (keep = KEEP.none) => new NextResponse(null, { status: 204, headers: { 'Cache-Control': keep } });
  try {
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    const saved = (await lookOfPeers(config!, [peer])).get(keyOfPeer(peer))?.avatar;
    const bot = adapterRegistry.get(config!.platform)?.getOrCreateBot(config!);
    const response = saved ? await safeFetch(saved, { signal }) : bot && (await within(bot.openAvatar(id, signal), signal));
    if (!response) return none();
    const { type, bytes } = await readImage(response, MAX_BYTES);
    return new NextResponse(bytes, {
      headers: { 'Content-Type': type, 'Cache-Control': KEEP.found, 'X-Content-Type-Options': 'nosniff' },
    });
  } catch (e) {
    console.warn('[Chat] load avatar failed', e instanceof Error ? e.message : e);
    return none(KEEP.failed);
  }
}
