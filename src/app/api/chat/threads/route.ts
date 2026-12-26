import { NextRequest, NextResponse } from 'next/server';
import { apiRequireChatAccess } from '@/lib/auth/permissions';
import { listAssignees, listTeam } from '@/lib/bots/members';
import { listThreads } from '@/lib/chat/threads';

/** 会话列表：最后一句、是不是在等回复、有没有人接手；q 按名字和说过的话查 */
export async function GET(req: NextRequest) {
  const botId = req.nextUrl.searchParams.get('bot_id');
  if (!botId) return NextResponse.json({ error: 'bot_id required' }, { status: 400 });
  const { error, bot, session } = await apiRequireChatAccess(botId, 'read');
  if (error) return error;
  const [threads, team, assignees] = await Promise.all([
    listThreads(bot!, req.nextUrl.searchParams.get('q')?.trim().slice(0, 100)),
    listTeam(bot!).catch(() => []),
    listAssignees(bot!.id).catch(() => new Map<string, string>()),
  ]);
  if (team.length === 0) return NextResponse.json({ threads });
  const known = new Set(team.map((m) => m.id));
  return NextResponse.json({
    // 已经离开的同事不再算
    threads: threads.map((x) => {
      const id = assignees.get(`${x.type}:${x.id}`);
      return id && known.has(id) ? { ...x, assignee: id } : x;
    }),
    team,
    me: session!.user.id,
  });
}
