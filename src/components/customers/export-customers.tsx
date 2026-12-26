'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Download, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { downloadFile } from '@/lib/http/download-file';
import { localTimeZone } from '@/lib/shared/time-zone';

/** 导出的就是眼前筛出来的这些人 */
export function ExportCustomers({ query }: { query: Record<string, string> }) {
  const t = useTranslations('Customers');
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    const day = new Intl.DateTimeFormat('en-CA', { dateStyle: 'short' }).format(new Date());
    await downloadFile(`/api/customers/export?${new URLSearchParams({ ...query, timezone: localTimeZone() })}`, `${t('exportName')} ${day}.csv`, t('exportFailed'));
    setBusy(false);
  };
  return (
    <Button type="button" variant="outline" disabled={busy} onClick={() => void run()}>
      {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />}
      {t(busy ? 'exporting' : 'export')}
    </Button>
  );
}
