'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Check, Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';

export function CopyButton({ text, label }: { text: string; label?: string }) {
  const t = useTranslations('Common');
  const [copied, setCopied] = useState(false);
  const title = copied ? t('copied') : (label ?? t('copy'));

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // 浏览器不允许访问剪贴板时，地址就在旁边，可以手动选中
    }
  };

  return (
    <Button type="button" variant="outline" size="icon" className="shrink-0" onClick={copy} title={title} aria-label={title}>
      {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
    </Button>
  );
}
