'use client';

import { useState, useEffect, type FormEvent } from 'react';
import { useRouter } from '@/i18n/navigation';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { ArrowLeft } from 'lucide-react';
import type { LlmTool, Step } from '@/types';
import { LlmToolStepsEditor } from '@/components/llm-tool-steps-editor';
import { toast } from 'sonner';

export default function EditToolPage() {
  const t = useTranslations('LlmAssetForms');
  const ui = useTranslations('Ui');
  const router = useRouter();
  const params = useParams();
  const id = decodeURIComponent(params.id as string);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [saving, setSaving] = useState(false);
  const [steps, setSteps] = useState<Step[]>([]);
  const [form, setForm] = useState({ name: '', description: '', definitionJson: '' });

  useEffect(() => {
    (async () => {
      const r = await fetch(`/api/llm/tools/${encodeURIComponent(id)}`);
      if (!r.ok) {
        setNotFound(true);
        setLoading(false);
        return;
      }
      const { tool } = (await r.json()) as { tool: LlmTool };
      setForm({
        name: tool.name,
        description: tool.description || '',
        definitionJson: tool.definitionJson,
      });
      setSteps(tool.steps || []);
      setLoading(false);
    })();
  }, [id]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const r = await fetch(`/api/llm/tools/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: form.name,
          description: form.description,
          definitionJson: form.definitionJson,
          steps,
        }),
      });
      const d = await r.json();
      if (!r.ok) {
        toast.error(d.error || ui('saveFailed'));
        return;
      }
      router.push('/llm/tools');
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <p className="text-muted-foreground">{ui('loading')}</p>;
  if (notFound) {
    return (
      <div>
        <p className="text-destructive mb-4">{t('notFound')}</p>
        <Link href="/llm/tools">
          <Button variant="outline">{ui('back')}</Button>
        </Link>
      </div>
    );
  }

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
            <CardTitle>{t('editTool')}</CardTitle>
            <p className="text-xs font-mono text-muted-foreground">{id}</p>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <label className="text-sm font-medium">{t('displayName')}</label>
              <Input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                required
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
            </div>
          </CardContent>
        </Card>

        <LlmToolStepsEditor steps={steps} onChange={setSteps} />

        <div className="flex gap-2">
          <Button type="submit" disabled={saving}>
            {saving ? ui('saving') : ui('save')}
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
