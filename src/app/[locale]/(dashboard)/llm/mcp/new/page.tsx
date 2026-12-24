'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from '@/i18n/navigation';
import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { ArrowLeft } from 'lucide-react';
import { toast } from 'sonner';

export default function NewMcpPage() {
  const t = useTranslations('LlmAssetForms');
  const ui = useTranslations('Ui');
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    name: '',
    url: '',
    headersJson: '',
  });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const body: Record<string, unknown> = {
        name: form.name,
        url: form.url,
        transport: 'streamable_http',
      };
      if (form.headersJson.trim()) {
        body.headersJson = form.headersJson.trim();
      }
      const r = await fetch('/api/llm/mcp-servers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const d = await r.json();
      if (!r.ok) {
        toast.error(d.error || ui('createFailed'));
        return;
      }
      router.push(`/llm/mcp/${encodeURIComponent(d.server.id)}`);
    } finally {
      setSaving(false);
    }
  };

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
          <CardTitle>{t('newMcp')}</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="space-y-4">
            <div>
              <label className="text-sm font-medium">{t('name')}</label>
              <Input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                required
                placeholder={t('mcpNameExample')}
              />
            </div>
            <div>
              <label className="text-sm font-medium">MCP Streamable HTTP URL *</label>
              <Input
                value={form.url}
                onChange={(e) => setForm({ ...form, url: e.target.value })}
                required
                placeholder="https://your-mcp.example.com/mcp"
              />
              <p className="text-xs text-muted-foreground mt-1">
                {t('mcpUrlHint')}
              </p>
            </div>
            <div>
              <label className="text-sm font-medium">{t('headers')}</label>
              <Textarea
                value={form.headersJson}
                onChange={(e) => setForm({ ...form, headersJson: e.target.value })}
                rows={3}
                placeholder='{"Authorization":"Bearer xxx"}'
                className="font-mono text-sm"
              />
            </div>
            <div className="flex gap-2">
              <Button type="submit" disabled={saving}>
                {saving ? ui('saving') : ui('create')}
              </Button>
              <Link href="/llm/mcp">
                <Button type="button" variant="outline">
                  {ui('cancel')}
                </Button>
              </Link>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
