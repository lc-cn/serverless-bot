import { receiveHook } from '@/lib/notices/hook/receive';

export const runtime = 'nodejs';
export const maxDuration = 300;

/** 自动消息的接收地址。地址里的 token 就是钥匙，不写进日志 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string; token: string }> }) {
  const { id, token } = await params;
  return receiveHook(request, id, token);
}
