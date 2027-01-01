import { NextRequest, NextResponse } from 'next/server';
import { storage } from '@/lib/persistence';
import { apiRequireAuth } from '@/lib/auth/permissions';
import { isMissingTable } from '@/lib/groups/missing-tables';
import { listTargets, type OutgoingTarget } from '@/lib/notices/outbox';

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * 某定时任务的最近执行记录（需任务属主）
 */
export async function GET(req: NextRequest, { params }: RouteParams) {
  try {
    const { error, session } = await apiRequireAuth();
    if (error) return error;
    const userId = session!.user.id;
    const { id: taskId } = await params;

    const task = await storage.getScheduledTaskForUser(taskId, userId);
    if (!task) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    const { searchParams } = new URL(req.url);
    const limit = Number(searchParams.get('limit') ?? '30');
    try {
      const runs = await storage.listScheduledTaskRunsForTask(taskId, userId, limit);
      // 每个收件人的结果只留 7 天，更早的只有总的结果
      const details = await listTargets(runs.map((r) => r.id)).catch(() => new Map<string, OutgoingTarget[]>());
      return NextResponse.json({
        runs: runs.map((run) => ({ ...run, targets: details.get(run.id)?.map(({ target, state, error }) => ({ name: target.name || target.id, state, error })) })),
        degraded: false,
      });
    } catch (listErr) {
      if (isMissingTable(listErr)) {
        return NextResponse.json(
          { runs: [], degraded: true, reason: 'scheduled_task_runs_missing' },
          { status: 200 },
        );
      }
      throw listErr;
    }
  } catch (e) {
    console.error('scheduled-tasks [id]/runs GET', e);
    return NextResponse.json({ error: 'Failed' }, { status: 500 });
  }
}
