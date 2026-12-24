import { NextRequest, NextResponse } from 'next/server';
import { storage } from '@/lib/persistence';
import { createWithinLimit } from '@/lib/security/resource-limits';
import { apiRequireAuth, apiRequireWrite } from '@/lib/auth/permissions';
import { writeAuditLog } from '@/lib/audit';
import { generateId } from '@/lib/shared/utils';

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const type = searchParams.get('type');

  try {
    const { error, session } = await apiRequireAuth();
    if (error) return error;

    const triggers = await storage.listTriggersForUser(session!.user.id, type || null);
    return NextResponse.json({ triggers });
  } catch (error) {
    console.error('Failed to get triggers:', error);
    return NextResponse.json({ error: 'Failed to get triggers' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const { error, session } = await apiRequireWrite('flows', 'create');
    if (error) return error;

    const body = await req.json();
    const trigger = {
      id: `trigger_${generateId()}`,
      name: body.name || 'Untitled Trigger',
      description: body.description || '',
      enabled: body.enabled !== false,
      eventType: body.eventType || 'message',
      match: body.match || { type: 'always', pattern: '' },
      permission: body.permission || {
        allowRoles: ['normal', 'admin', 'owner'],
        allowEnvironments: ['private', 'group'],
      },
      ...(body.scope ? { scope: body.scope } : {}),
      ownerId: session!.user.id,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    const limited = await createWithinLimit({
      user: session!.user,
      resource: 'triggers',
      save: () => storage.saveTrigger(trigger),
      undo: () => storage.deleteTrigger(trigger.id, trigger.ownerId),
    });
    if (limited) return limited;
    await writeAuditLog({
      actorUserId: session!.user.id,
      action: 'trigger.create',
      entityType: 'trigger',
      entityId: trigger.id,
      payload: { name: trigger.name, eventType: trigger.eventType, enabled: trigger.enabled },
      request: req,
    });
    return NextResponse.json({ success: true, trigger });
  } catch (error) {
    console.error('Failed to create trigger:', error);
    return NextResponse.json({ error: 'Failed to create trigger' }, { status: 500 });
  }
}
