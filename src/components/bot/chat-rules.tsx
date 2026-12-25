'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import type { AutoReply } from '@/lib/bots/auto-reply';
import { asAskRule, asHumanRule, takesAll } from '@/lib/canvas/graph';
import { getJson } from '@/lib/http/get-json';
import { useExtrasText } from './reply-extras-fields';
import { useWordList } from './rule-form';
import type { BotFlow } from './special-cases';

/** 大屏幕上放在对话右边：机器人现在会怎么答，回客户时不用切走去看 */
export function ChatRules({ bot, flows, active, onEdit }: { bot: { id: string }; flows: BotFlow[]; /** 正在看会话 */ active: boolean; onEdit?: () => void }) {
  const t = useTranslations('ChatRules');
  const r = useTranslations('ReplyRules');
  const extrasText = useExtrasText();
  const list = useWordList();
  const [replies, setReplies] = useState<AutoReply[] | null>(null);
  // 改完回到会话时要是新的
  useEffect(() => {
    if (!active) return;
    let stale = false;
    void getJson<{ replies: AutoReply[] }>(`/api/bots/${encodeURIComponent(bot.id)}/replies`, '')
      .then((data) => stale || setReplies(data.replies))
      .catch(() => null);
    return () => {
      stale = true;
    };
  }, [active, bot.id]);
  if (!replies) return null;

  const say = (reply: AutoReply) => (reply.kind === 'text' ? reply.texts[0] || extrasText(reply.extras) : reply.kind === 'ai' ? r('replyAi', { prompt: reply.prompt || r('noPrompt') }) : reply.name);
  const on = replies.filter((x) => x.enabled);
  // 不挑内容的流程会先处理所有消息，平时的回答轮不到
  const taking = flows.find((x) => x.enabled && takesAll(x.graph));
  const usual = on.find((x) => x.kind !== 'advanced' && x.words.length === 0 && x.where === 'all');
  const special = [
    ...flows
      .filter((x) => x.enabled && x !== taking)
      .map((x) => {
        const human = asHumanRule(x.graph) ?? asAskRule(x.graph);
        return { id: x.id, name: human?.start.words.length ? r('when', { words: list(human.start.words) }) : x.name, text: human?.texts[0] };
      }),
    ...on
      .filter((x) => x !== usual)
      .map((x) => (x.kind === 'advanced' ? { id: x.id, name: x.name, text: undefined } : { id: x.id, name: x.words.length ? r('when', { words: list(x.words) }) : r('whenAny'), text: say(x) })),
  ];
  return (
    <div className="space-y-5 p-4 text-sm">
      <div className="flex min-h-9 items-center justify-between gap-3">
        <h2 className="font-semibold">{t('title')}</h2>
        {onEdit ? (
          <Button type="button" variant="outline" size="sm" onClick={onEdit}>
            {t('edit')}
          </Button>
        ) : null}
      </div>
      <section className="space-y-1">
        <h3 className="text-[13px] text-muted-foreground">{t('usual')}</h3>
        <p className="line-clamp-6 whitespace-pre-wrap break-words">{taking ? taking.name : usual ? say(usual) : t('none')}</p>
      </section>
      {special.length > 0 ? (
        <section className="space-y-2">
          <h3 className="text-[13px] text-muted-foreground">{t('special')}</h3>
          <ul className="space-y-3">
            {special.map((x) => (
              <li key={x.id} className="space-y-0.5">
                <p className="break-words font-medium">{x.name}</p>
                {x.text ? <p className="line-clamp-3 break-words text-muted-foreground">{x.text}</p> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
