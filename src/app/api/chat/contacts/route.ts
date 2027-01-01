import { NextRequest, NextResponse } from 'next/server';
import { adapterRegistry, flowProcessor } from '@/core';
import { getBot } from '@/lib/persistence';
import { storage } from '@/lib/persistence';
import { type NoticeEvent } from '@/types';
import { getChatStore, type ContactRecord } from '@/lib/persistence';
import { splitPeer } from '@/adapters/telegram/personal-accounts';
import { keyOfPeer, lookOfPeers } from '@/lib/chat/peer-name';
import { privatePeers } from '@/lib/persistence/chat-store';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { allowBotAction } from '@/lib/security/rate-limit';
import { getOrCreateTraceId } from '@/lib/runtime/request-trace';
import { orMissing, personOfOwner, stillTheirs } from '@/lib/assistant/people';
import { canPush } from '@/lib/bots/platform-abilities';
import { isBotOn } from '@/lib/bots/is-bot-on';

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const platform = searchParams.get('platform');
    const botId = searchParams.get('bot_id');
    const groupId = searchParams.get('group_id') || undefined;

    if (!platform || !botId) {
      return NextResponse.json({ error: 'platform and bot_id required' }, { status: 400 });
    }

    const gate = await apiRequireBotAccess(botId, 'read');
    if (gate.error) return gate.error;

    const store = getChatStore();
    // 连了助手的主人私聊它，不记在会话里；选发给谁时也要选得到自己，只给他本人看
    const userId = gate.session!.user.id;
    const mine = !groupId && canPush(platform) && gate.bot!.ownerId === userId ? await orMissing(personOfOwner(botId, userId), null) : null;
    const me = mine && stillTheirs(mine, gate.bot!) ? mine : null;
    const named = async (found: ContactRecord[]) => {
      const contacts = me && !found.some((c) => c.id === me.peerId) ? [{ id: me.peerId, name: me.name || me.peerId }, ...found] : found;
      const looks = await lookOfPeers({ id: botId, platform }, contacts.map((c) => ({ type: 'contact', ...c })));
      return contacts.map((c) => ({ ...c, name: c.id === me?.peerId && me.name ? me.name : looks.get(keyOfPeer({ type: 'contact', id: c.id }))!.name }));
    };

    // 优先调用适配器获取实时联系人（如果提供 group_id 则取群成员）
    try {
      const adapter = adapterRegistry.get(platform);
      const botConfig = await getBot(botId);
      // 次数用完时只读缓存
      if (
        adapter &&
        isBotOn(botConfig) &&
        (await allowBotAction(botConfig.ownerId || 'global'))
      ) {
        const bot = adapter.getOrCreateBot(botConfig);
        const users = await bot.getUserList(groupId);
        if (users && users.length > 0) {
          const contacts: ContactRecord[] = users.map((u) => ({ id: u.id, name: u.name, role: u.role }));
          // 缓存一份，避免频繁请求并写入 DB
          for (const c of contacts) {
            await store.upsertContact({ platform, botId, contact: c, groupId });
          }
          return NextResponse.json({ contacts: await named(contacts) });
        }
      }
    } catch (err) {
      console.warn('Failed to load contacts from adapter, fallback to cache', err);
    }

    // 回退到存储（PG 优先，KV 兜底）
    const all = await store.listContacts({ platform, botId, groupId: groupId || undefined });
    // QQ 群里的人和私聊的人编号不同，没私聊过就发不到
    const reachable = platform === 'qq' && !groupId ? await privatePeers(botId) : null;
    const contacts = all.filter((c) =>
      reachable
        ? reachable.has(c.id)
        : // 这里选的是提醒谁、发给谁；客人在主人个人账号里的聊天不能选，会把别人的消息发给他
          platform !== 'telegram' || !splitPeer(c.id).accountId,
    );

    return NextResponse.json({ contacts: await named(contacts) });
  } catch (error) {
    console.error('Failed to get contacts', error);
    return NextResponse.json({ error: 'Failed to get contacts' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const traceId = getOrCreateTraceId(req.headers);
    const body = await req.json();
    const { platform, bot_id: botId, contact, group_id: groupId } = body as { platform?: string; bot_id?: string; contact?: ContactRecord; group_id?: string };

    if (!platform || !botId || !contact || !contact.id || !contact.name) {
      return NextResponse.json({ error: 'platform, bot_id and contact{id,name} required' }, { status: 400 });
    }

    const gate = await apiRequireBotAccess(String(botId), 'write');
    if (gate.error) return gate.error;

    const store = getChatStore();
    await store.upsertContact({ platform, botId, contact, groupId: groupId || undefined });

    // Trigger flow for contact added (custom notice)
    try {
      const adapter = adapterRegistry.get(platform);
      const botConfig = await getBot(botId);
      if (adapter && isBotOn(botConfig)) {
        const bot = adapter.getOrCreateBot(botConfig);
        const event: NoticeEvent = {
          id: `${Date.now()}`,
          type: 'notice',
          subType: 'custom',
          platform: platform,
          botId: botId,
          timestamp: Date.now(),
          sender: { userId: 'web', role: 'normal' },
          extra: { contact },
        };
        const owner = botConfig.ownerId ?? null;
        const { flows, jobs, triggers } = await storage.getWebhookFlowRuntimeSnapshot(owner);
        await flowProcessor.process(event as any, bot, { flows, jobs, triggers }, { traceId });
      }
    } catch (e) {
      console.warn(`[trace:${traceId}] Flow processing failed in contacts POST:`, e);
    }

    return NextResponse.json({ success: true, contact });
  } catch (error) {
    console.error('Failed to add contact', error);
    return NextResponse.json({ error: 'Failed to add contact' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const body = await req.json();
    const { platform, bot_id: botId, id } = body as { platform?: string; bot_id?: string; id?: string };

    if (!platform || !botId || !id) {
      return NextResponse.json({ error: 'platform, bot_id and id required' }, { status: 400 });
    }

    const gate = await apiRequireBotAccess(String(botId), 'write');
    if (gate.error) return gate.error;

    const store = getChatStore();
    await store.deleteContact({ platform, botId, id });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Failed to delete contact', error);
    return NextResponse.json({ error: 'Failed to delete contact' }, { status: 500 });
  }
}
