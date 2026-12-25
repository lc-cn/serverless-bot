'use client';

import { useState } from 'react';
import { UserRound, Users } from 'lucide-react';
import type { ChatThread } from '@/lib/chat/threads';
import { cn } from '@/lib/shared/utils';

const TINTS = 6;

/** 同一个人的颜色一直不变，没有名字和头像时也分得清 */
function tintOf(id: string): number {
  let sum = 0;
  for (const char of id) sum = (sum * 31 + char.codePointAt(0)!) >>> 0;
  return sum % TINTS;
}

/** 平台给的头像；没有或打不开时，用名字的第一个字或人形，配上按编号定的颜色 */
export function PeerAvatar({ peer, className }: { peer: Pick<ChatThread, 'type' | 'id' | 'name' | 'unnamed' | 'avatar'>; className?: string }) {
  const [shown, setShown] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const Icon = peer.type === 'group' ? Users : UserRound;
  return (
    <span
      className={cn('peer-avatar relative flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-full text-sm font-semibold', className)}
      data-tint={tintOf(peer.id)}
      aria-hidden
    >
      {peer.type === 'group' || peer.unnamed ? <Icon className="size-[45%]" /> : Array.from(peer.name.trim())[0]?.toUpperCase()}
      {peer.avatar && failed !== peer.avatar ? (
        // eslint-disable-next-line @next/next/no-img-element -- 要带登录状态，由接口代取
        <img
          src={peer.avatar}
          alt=""
          loading="lazy"
          decoding="async"
          className={cn('absolute inset-0 size-full object-cover', shown !== peer.avatar && 'opacity-0')}
          onLoad={() => setShown(peer.avatar)}
          onError={() => setFailed(peer.avatar)}
        />
      ) : null}
    </span>
  );
}
