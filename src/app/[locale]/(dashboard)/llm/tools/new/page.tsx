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
import type { Step } from '@/types';
import { LlmToolStepsEditor } from '@/components/llm-tool-steps-editor';
import { toast } from 'sonner';

const DEFAULT_DEF = `{
  "type": "function",
  "function": {
    "name": "get_weather",
    "description": "根据城市查询天气",
    "parameters": {
      "type": "object",
      "properties": {
        "city": { "type": "string", "description": "城市名" }
      },
      "required": ["city"]
    }
  }
}`;

export default function NewToolPage() {
  const t = useTranslations('LlmAssetForms');
  const ui = useTranslations('Ui');
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [steps, setSteps] = useState<Step[]>([]);
  const [form, setForm] = useState({
    name: '',
    description: '',
    definitionJson: DEFAULT_DEF,
  });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const r = await fetch('/api/llm/tools', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: form.name,
          description: form.description || undefined,
          definitionJson: form.definitionJson,
          steps,
        }),
      });
      const d = await r.json();
      if (!r.ok) {
        toast.error(d.error || ui('createFailed'));
        return;
      }
      router.push(`/llm/tools/${encodeURIComponent(d.tool.id)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <Link
        href="/llm/tools"
        className="inline-flex items-center text-sm text-muted-foreground hover:text-foreground mb-4"
      >
        <ArrowLeft className="w-4 h-4 mr-1" />
        {ui('backToList')}
      </Link>
      <form onSubmit={submit} className="max-w-3xl space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>{t('newTool')}</CardTitle>
            <p className="text-sm text-muted-foreground font-normal mt-1">
              {t('toolHint')}
            </p>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <label className="text-sm font-medium">{t('displayName')}</label>
              <Input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                required
                placeholder={t('toolNameExample')}
                className="mt-1"
              />
            </div>
            <div>
              <label className="text-sm font-medium">{t('summary')}</label>
              <Input
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                className="mt-1"
              />
            </div>
            <div>
              <label className="text-sm font-medium">{t('definition')}</label>
              <Textarea
                value={form.definitionJson}
                onChange={(e) => setForm({ ...form, definitionJson: e.target.value })}
                required
                rows={14}
                className="font-mono text-xs mt-1"
              />
              <p className="text-xs text-muted-foreground mt-1">
                {t.rich('definitionHint', { code: (chunks) => <code className="font-mono">{chunks}</code> })}
              </p>
            </div>
          </CardContent>
        </Card>

        <LlmToolStepsEditor steps={steps} onChange={setSteps} />

        <div className="flex gap-2">
          <Button type="submit" disabled={saving}>
            {saving ? ui('saving') : ui('create')}
          </Button>
          <Link href="/llm/tools">
            <Button type="button" variant="outline">
              {ui('cancel')}
            </Button>
          </Link>
        </div>
      </form>
    </div>
  );
}
