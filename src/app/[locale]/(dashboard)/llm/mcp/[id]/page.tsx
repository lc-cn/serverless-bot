'use client';

import { useState, useEffect, type FormEvent } from 'react';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { ArrowLeft } from 'lucide-react';
import type { LlmMcpServer } from '@/types';
import { toast } from 'sonner';

export default function EditMcpPage() {
  const t = useTranslations('LlmAssetForms');
  const ui = useTranslations('Ui');
  const params = useParams();
  const id = decodeURIComponent(params.id as string);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [form, setForm] = useState({ name: '', url: '', headersJson: '' });

  useEffect(() => {
    (async () => {
      const r = await fetch(`/api/llm/mcp-servers/${encodeURIComponent(id)}`);
      if (!r.ok) {
        setNotFound(true);
        setLoading(false);
        return;
      }
      const { server } = (await r.json()) as {
        server: LlmMcpServer & { headersJson?: string | null };
      };
      setForm({
        name: server.name,
        url: server.url,
        headersJson: server.headersJson?.trim() ? server.headersJson : '',
      });
      setLoading(false);
    })();
  }, [id]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const body: Record<string, unknown> = {
        name: form.name,
        url: form.url,
        headersJson: form.headersJson.trim() ? form.headersJson.trim() : null,
      };
      const r = await fetch(`/api/llm/mcp-servers/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const d = await r.json();
      if (!r.ok) {
        toast.error(d.error || ui('saveFailed'));
        return;
      }
      const reload = await fetch(`/api/llm/mcp-servers/${encodeURIComponent(id)}`);
      if (reload.ok) {
        const { server: s } = (await reload.json()) as {
          server: LlmMcpServer & { headersJson?: string | null };
        };
        setForm({
          name: s.name,
          url: s.url,
          headersJson: s.headersJson?.trim() ? s.headersJson : '',
        });
      }
      toast.success(ui('saved'));
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <p className="text-muted-foreground">{ui('loading')}</p>;
  if (notFound) {
    return (
      <div>
        <p className="text-destructive mb-4">{t('notFound')}</p>
        <Link href="/llm/mcp">
          <Button variant="outline">{ui('back')}</Button>
        </Link>
      </div>
    );
  }

  return (
    <div>
      <Link
        href="/llm/mcp"
        className="inline-flex items-center text-sm text-muted-foreground hover:text-foreground mb-4"
      >
        <ArrowLeft className="w-4 h-4 mr-1" />
        {ui('backToList')}
      </Link>
      <Card className="max-w-xl">
        <CardHeader>
          <CardTitle>{t('editMcp')}</CardTitle>
          <p className="text-xs font-mono text-muted-foreground break-all">{id}</p>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="space-y-4">
            <div>
              <label className="text-sm font-medium">{t('name')}</label>
              <Input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                required
              />
            </div>
            <div>
              <label className="text-sm font-medium">URL *</label>
              <Input
                value={form.url}
                onChange={(e) => setForm({ ...form, url: e.target.value })}
                required
                className="font-mono text-sm"
              />
            </div>
            <div>
              <label className="text-sm font-medium">{t('headers')}</label>
              <Textarea
                value={form.headersJson}
                onChange={(e) => setForm({ ...form, headersJson: e.target.value })}
                rows={3}
                placeholder={t('headersKeepHint', { example: '{"Authorization":"Bearer …"}' })}
                className="font-mono text-sm"
              />
            </div>
            <Button type="submit" disabled={saving}>
              {saving ? ui('saving') : ui('save')}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
