import { assertCronTickAuthorized } from '@/lib/runtime/cron-tick-env';
import { verifiedDomains } from '@/lib/webchat/domain';

export const dynamic = 'force-dynamic';

/** 要签发证书的域名，每行一个，给服务器上的 deploy/web-chat-domains.sh 用。末行的 end 说明收全了 */
export async function GET(request: Request) {
  if (!assertCronTickAuthorized(request)) return new Response('Unauthorized\n', { status: 401 });
  return new Response([...(await verifiedDomains()), 'end', ''].join('\n'), { headers: { 'Content-Type': 'text/plain' } });
}
