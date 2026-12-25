import { Bot } from 'lucide-react';
import { cn } from '@/lib/shared/utils';

/** 单色平台标志，取自 zhinjs/console 的 PlatformGlyph；tone 是标志底色的编号 */
const GLYPHS: Record<string, { tone: number; path: string }> = {
  qq: {
    tone: 1,
    path: 'M12 2.2c-3.85 0-6.25 2.75-6.4 6.85 0 .45.03.9.1 1.35-1.35 1.15-2.2 2.95-2.2 4.6 0 1.05.45 1.55 1.05 1.35.6-.2 1.05-.9 1.5-1.8.3 1.2 1.05 2.25 1.95 2.95-.75.35-1.5.9-1.5 1.55 0 .75 1.2 1.15 3.15 1.15 1.05 0 1.85-.15 2.35-.45.5.3 1.3.45 2.35.45 1.95 0 3.15-.4 3.15-1.15 0-.65-.75-1.2-1.5-1.55.9-.7 1.65-1.75 1.95-2.95.45.9.9 1.6 1.5 1.8.6.2 1.05-.3 1.05-1.35 0-1.65-.85-3.45-2.2-4.6.07-.45.1-.9.1-1.35C18.25 4.95 15.85 2.2 12 2.2z',
  },
  telegram: {
    tone: 4,
    path: 'M21.4 3.7L2.6 11c-1.3.5-1.3 1.3-.2 1.6l4.8 1.5 1.8 5.5c.2.6.5.8 1.1.8.5 0 .8-.3 1.1-.6l2.4-2.3 4.8 3.5c.9.5 1.5.2 1.8-.9l3.1-14.8c.3-1.3-.5-1.9-1.9-1.6zm-3.5 3.8l-8.1 7.3-.3 3.3-1.2-3.7 9.6-6.9z',
  },
  discord: {
    tone: 2,
    path: 'M19.8 5.1A17.8 17.8 0 0 0 15.4 3.7l-.5 1a16 16 0 0 0-5.8 0l-.5-1a17.8 17.8 0 0 0-4.4 1.4C1.5 9.1.7 13.1 1.1 17a18 18 0 0 0 5.4 2.7l1.2-1.9a11.6 11.6 0 0 1-1.8-.9l.4-.3a12.8 12.8 0 0 0 11.4 0l.4.3c-.6.3-1.2.6-1.8.9l1.2 1.9a18 18 0 0 0 5.4-2.7c.5-4.5-.8-8.5-3.1-11.9zM8.4 14.6c-1.1 0-1.9-1-1.9-2.1s.8-2.1 1.9-2.1 1.9 1 1.9 2.1-.8 2.1-1.9 2.1zm7.2 0c-1.1 0-1.9-1-1.9-2.1s.8-2.1 1.9-2.1 1.9 1 1.9 2.1-.8 2.1-1.9 2.1z',
  },
  wechat_mp: {
    tone: 3,
    path: 'M9.6 3.7C5.2 3.7 1.9 6.6 1.9 10.2c0 2 1.1 3.8 2.7 5l-.7 2.4 2.6-1.3c1 .3 2 .4 3.1.4h.6a6 6 0 0 1-.3-1.8c0-3.2 3-5.7 6.6-5.7h.8C16.5 6 13.3 3.7 9.6 3.7zm6.9 6.9c-3 0-5.4 2-5.4 4.5s2.4 4.5 5.4 4.5c.8 0 1.5-.2 2.1-.4l2 1-.5-1.8c1.2-.9 2-2.1 2-3.3 0-2.5-2.5-4.5-5.6-4.5z',
  },
};

export function PlatformGlyph({ platform, className }: { platform: string; className?: string }) {
  const glyph = GLYPHS[platform];
  return glyph ? (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className={className}>
      <path d={glyph.path} />
    </svg>
  ) : (
    <Bot className={className} aria-hidden />
  );
}

/** 平台图标块，用在选平台的地方 */
export function PlatformTile({ platform, className }: { platform: string; className?: string }) {
  return (
    <span data-tone={GLYPHS[platform]?.tone ?? 1} className={cn('console-platform-tile', className)}>
      <PlatformGlyph platform={platform} className="size-1/2" />
    </span>
  );
}

/** 机器人头像：名字的第一个字，右下角是平台 */
export function BotAvatar({ name, platform, state, className }: { name: string; platform: string; state?: string; className?: string }) {
  const tone = GLYPHS[platform]?.tone ?? 1;
  return (
    <span data-state={state} className={cn('console-bot-card-avatar-wrap', className)} aria-hidden>
      <span data-tone={tone} className="console-bot-card-avatar-fallback">
        {Array.from(name.trim())[0]?.toUpperCase() ?? <Bot className="size-6" />}
      </span>
      <span data-tone={tone} className="console-bot-card-platform-badge">
        <PlatformGlyph platform={platform} className="console-bot-card-platform-svg" />
      </span>
    </span>
  );
}
