'use client';

import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Overlay } from '@/components/ui/overlay';
import { AI_MESSAGE, OWNER_MESSAGE } from '@/lib/chat/owner-message';
import { sendJson } from '@/lib/http/send-json';
import { AnswerForm } from './answer-form';

/** fix：AI 答得不对，改正；keep：我回得好，让机器人也会 */
export type Lesson = { kind: 'fix' | 'keep'; question: string; answer: string };

type Said = { id: string; role: 'user' | 'bot' | 'system'; text: string; broadcast?: boolean };

/** 这一条能不能改正或记下来。写好的固定内容改资料没有用，不提供 */
export function lessonOf(messages: Said[], at: number): Lesson | null {
  const said = messages[at];
  const id = said.id.split(':').at(-1)!;
  const kind = id.startsWith(AI_MESSAGE) ? 'fix' : id.startsWith(OWNER_MESSAGE) ? 'keep' : null;
  if (said.role !== 'bot' || said.broadcast || !kind || !said.text.trim()) return null;
  // 往前找到对方说的那几句；中间隔着机器人或我说的别的话也算
  let end = at;
  while (end > 0 && messages[end - 1].role === 'bot') end--;
  let start = end;
  while (start > 0 && messages[start - 1].role === 'user') start--;
  if (start === end) return null;
  const question = messages.slice(start, end).map((m) => m.text.trim()).join(' ').replace(/\s+/g, ' ');
  // 说了很多时，要问的多半在最后
  return { kind, question: Array.from(question).slice(-300).join('').trim(), answer: said.text };
}

export function TeachDialog({ botId, lesson, onClose, onTell }: { botId: string; lesson: Lesson | null; onClose: () => void; /** 把改正后的话放进输入框 */ onTell: (text: string) => void }) {
  const t = useTranslations('Teach');
  return (
    <Overlay isOpen={lesson !== null} onClose={onClose} title={lesson ? t(`title.${lesson.kind}`) : ''}>
      {lesson ? (
        <AnswerForm
          question={lesson.question}
          answer={lesson.answer}
          hint={t(`hint.${lesson.kind}`)}
          onCancel={onClose}
          onSave={async (input) => {
            if (!(await sendJson(`/api/bots/${encodeURIComponent(botId)}/answers`, 'POST', input, t('failed')))) return;
            onClose();
            toast.success(t('saved'), lesson.kind === 'fix' ? { duration: 10_000, action: { label: t('tell'), onClick: () => onTell(input.answer) } } : undefined);
          }}
        />
      ) : null}
    </Overlay>
  );
}
