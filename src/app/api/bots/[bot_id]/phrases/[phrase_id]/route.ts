import { NextRequest, NextResponse } from 'next/server';
import { apiRequireBotAccess } from '@/lib/auth/permissions';
import { deletePhrase, listPhrases, PhraseSchema, updatePhrase } from '@/lib/customers/phrases';
import { apiMessage } from '@/lib/i18n/api-message';

type Route = { params: Promise<{ bot_id: string; phrase_id: string }> };

export async function PUT(request: NextRequest, { params }: Route) {
  const { bot_id, phrase_id } = await params;
  const { error, bot } = await apiRequireBotAccess(bot_id, 'write');
  if (error) return error;
  const parsed = PhraseSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: await apiMessage('phrase.invalid') }, { status: 400 });
  await updatePhrase(bot!.id, phrase_id, parsed.data);
  return NextResponse.json({ phrases: await listPhrases(bot!.id) });
}

export async function DELETE(_request: NextRequest, { params }: Route) {
  const { bot_id, phrase_id } = await params;
  const { error, bot } = await apiRequireBotAccess(bot_id, 'write');
  if (error) return error;
  await deletePhrase(bot!.id, phrase_id);
  return NextResponse.json({ phrases: await listPhrases(bot!.id) });
}
