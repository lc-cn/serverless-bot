import { NextRequest, NextResponse } from 'next/server';
import { storage } from '@/lib/persistence';
import { FlowSchema } from '@/types';
import { apiRequireAuth, apiRequireWrite, userCanEditOwned } from '@/lib/auth/permissions';
import { writeAuditLog } from '@/lib/audit';

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * 获取 Flow 详情
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { error, session } = await apiRequireAuth();
    if (error) return error;

    const { id } = await params;
    const flow = await storage.getFlowForUser(id, session!.user.id);

    if (!flow) {
      return NextResponse.json({ error: 'Flow not found' }, { status: 404 });
    }

    return NextResponse.json({ flow });
  } catch (error) {
    console.error('Failed to get flow:', error);
    return NextResponse.json(
      { error: 'Failed to get flow' },
      { status: 500 }
    );
  }
}

/**
 * 更新 Flow
 */
export async function PUT(request: NextRequest, { params }: RouteParams) {
  try {
    const { error, session } = await apiRequireWrite('flows', 'update');
    if (error) return error;

    const { id } = await params;
    const body = await request.json();

    const existing = await storage.getFlowForUser(id, session!.user.id);
    if (!existing) {
      return NextResponse.json({ error: 'Flow not found' }, { status: 404 });
    }
    if (!userCanEditOwned(session!, existing.ownerId)) {
      return NextResponse.json({ error: '全局数据只能由管理员修改' }, { status: 403 });
    }

    const targetKind =
      body.targetKind === 'agent' || body.targetKind === 'job'
        ? body.targetKind
        : (existing.targetKind ?? 'job');

    let llmAgentId: string | null =
      body.llmAgentId !== undefined
        ? typeof body.llmAgentId === 'string' && body.llmAgentId.trim()
          ? body.llmAgentId.trim()
          : null
        : (existing.llmAgentId ?? null);

    let jobIds =
      body.jobIds !== undefined ? body.jobIds : (existing.jobIds ?? []);

    if (targetKind === 'agent') {
      jobIds = [];
    } else {
      llmAgentId = null;
    }

    const flowData = {
      ...existing,
      name: body.name ?? existing.name,
      description: body.description ?? existing.description,
      enabled: body.enabled ?? existing.enabled,
      eventType: body.eventType ?? existing.eventType,
      priority: body.priority ?? existing.priority,
      triggerIds: body.triggerIds ?? existing.triggerIds ?? [],
      targetKind,
      llmAgentId,
      jobIds,
      haltLowerPriorityAfterMatch:
        body.haltLowerPriorityAfterMatch !== undefined
          ? body.haltLowerPriorityAfterMatch === true
          : existing.haltLowerPriorityAfterMatch,
      ownerId: existing.ownerId,
      updatedAt: Date.now(),
    };

    // 验证数据
    const parseResult = FlowSchema.safeParse(flowData);
    if (!parseResult.success) {
      return NextResponse.json(
        { error: 'Invalid flow data', details: parseResult.error.issues },
        { status: 400 }
      );
    }

    const flow = parseResult.data;
    const rel = await storage.validateFlowRelationIds(
      flow.triggerIds,
      flow.jobIds,
      flow.ownerId ?? null,
    );
    // 旧数据里已有的引用可能已归别人，运行时不会执行；保留它们，否则连停用都保存不了
    rel.missingTriggerIds = rel.missingTriggerIds.filter((x) => !existing.triggerIds.includes(x));
    rel.missingJobIds = rel.missingJobIds.filter((x) => !existing.jobIds.includes(x));
    if (rel.missingTriggerIds.length > 0 || rel.missingJobIds.length > 0) {
      return NextResponse.json(
        {
          error: '部分触发器或步骤流水线在数据库中不存在，无法保存。',
          missingTriggerIds: rel.missingTriggerIds,
          missingJobIds: rel.missingJobIds,
        },
        { status: 400 },
      );
    }
    if (!(await storage.updateFlow(flow))) {
      return NextResponse.json({ error: 'Flow not found' }, { status: 404 });
    }

    await writeAuditLog({
      actorUserId: session!.user.id,
      action: 'flow.update',
      entityType: 'flow',
      entityId: id,
      payload: { name: flow.name, eventType: flow.eventType, enabled: flow.enabled },
      request,
    });

    return NextResponse.json({ success: true, flow });
  } catch (error) {
    console.error('Failed to update flow:', error);
    return NextResponse.json(
      { error: 'Failed to update flow' },
      { status: 500 }
    );
  }
}

/**
 * 删除 Flow
 */
export async function DELETE(request: NextRequest, { params }: RouteParams) {
  try {
    const { error, session } = await apiRequireWrite('flows', 'delete');
    if (error) return error;

    const { id } = await params;

    const existing = await storage.getFlowForUser(id, session!.user.id);
    if (!existing) {
      return NextResponse.json({ error: 'Flow not found' }, { status: 404 });
    }
    if (!userCanEditOwned(session!, existing.ownerId)) {
      return NextResponse.json({ error: '全局数据只能由管理员删除' }, { status: 403 });
    }
    await storage.deleteFlow(id, existing.ownerId);

    await writeAuditLog({
      actorUserId: session!.user.id,
      action: 'flow.delete',
      entityType: 'flow',
      entityId: id,
      request,
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Failed to delete flow:', error);
    return NextResponse.json(
      { error: 'Failed to delete flow' },
      { status: 500 }
    );
  }
}
