'use client';

import { useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

/** 一问一答，存进机器人的资料 */
export function AnswerForm({
  question,
  answer = '',
  hint,
  onSave,
  onCancel,
}: {
  question: string;
  answer?: string;
  /** 写在最上面的说明 */
  hint?: string;
  onSave: (input: { question: string; answer: string }) => Promise<void>;
  onCancel: () => void;
}) {
  const t = useTranslations('Knowledge');
  const [form, setForm] = useState({ question, answer });
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    await onSave(form);
    setBusy(false);
  };
  return (
    <form onSubmit={submit} className="space-y-4">
      {hint ? <p className="text-sm text-muted-foreground">{hint}</p> : null}
      <div className="space-y-2">
        <Label htmlFor="answer-question">{t('question')}</Label>
        <Input id="answer-question" required maxLength={500} value={form.question} onChange={(e) => setForm({ ...form, question: e.target.value })} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="answer-text">{t('answerLabel')}</Label>
        <Textarea id="answer-text" required autoFocus rows={5} maxLength={5000} value={form.answer} onChange={(e) => setForm({ ...form, answer: e.target.value })} />
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
          {t('cancel')}
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {t('save')}
        </Button>
      </div>
    </form>
  );
}
