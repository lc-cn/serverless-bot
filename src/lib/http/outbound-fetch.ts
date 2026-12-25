import type { Dispatcher } from 'undici';

let agent: { proxy: string; dispatcher: Dispatcher } | undefined;

/**
 * 出站请求：设置了 HTTPS_PROXY / HTTP_PROXY 时经代理发送（自建 Node 部署），否则用运行时自带的 fetch。
 * undici 按需加载：Workers 不支持它的代理连接，也不会设置这两个变量。
 */
export async function outboundFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const proxy = process.env.HTTPS_PROXY || process.env.HTTP_PROXY;
  if (!proxy) return fetch(url, init);

  const { ProxyAgent, fetch: undiciFetch } = await import('undici');
  if (agent?.proxy !== proxy) agent = { proxy, dispatcher: new ProxyAgent(proxy) };
  return (await undiciFetch(url, {
    ...(init as Parameters<typeof undiciFetch>[1]),
    dispatcher: agent.dispatcher,
  })) as unknown as Response;
}
