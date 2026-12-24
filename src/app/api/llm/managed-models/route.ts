import { NextResponse } from 'next/server';
import { apiRequireAuth } from '@/lib/auth/permissions';
import { listManagedModels } from '@/lib/billing/managed-chat';

export async function GET() {
  const { error, session } = await apiRequireAuth();
  if (error) return error;
  const models = await listManagedModels(session!.user.id);
  return NextResponse.json({ enabled: models.length > 0, models });
}
