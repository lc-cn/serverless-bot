import { NextRequest, NextResponse } from 'next/server';
import { writeAuditLog } from '@/lib/audit';
import { apiRequireAnyPermission, BOT_ACCESS_PERM, listAccessibleBots } from '@/lib/auth/permissions';
import { exportCustomers, findCustomers } from '@/lib/customers/list';
import { csvResponse } from '@/lib/http/csv-response';
import { apiMessage } from '@/lib/i18n/api-message';
import { getServerApiLocale } from '@/lib/i18n/server-locale';
import { allowChatExport } from '@/lib/security/rate-limit';

export const maxDuration = 300;

/** 下载筛出来的客户，CSV 格式 */
export async function GET(request: NextRequest) {
  const { error, session } = await apiRequireAnyPermission(BOT_ACCESS_PERM.write);
  if (error) return error;
  if (!(await allowChatExport(session!.user.id))) return NextResponse.json({ error: await apiMessage('tooManyRequests') }, { status: 429 });
  const query = request.nextUrl.searchParams;
  const { people } = await findCustomers(await listAccessibleBots(), {
    q: query.get('q')?.slice(0, 100),
    bot: query.get('bot') ?? undefined,
    tag: query.get('tag') ?? undefined,
    detailsOnly: query.get('show') === 'details',
  });
  const response = await csvResponse(exportCustomers(people, query.get('timezone') || 'UTC', await getServerApiLocale()), 'customers.csv');
  await writeAuditLog({
    actorUserId: session!.user.id,
    action: 'customers.export',
    entityType: 'user',
    entityId: session!.user.id,
    payload: { count: people.length },
    request,
  });
  return response;
}
