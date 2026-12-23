/**
 * 客户端改不了的来源 IP，用于限流。Workers 和 Vercel 用平台写入的请求头。
 * 自建部署默认返回 null（X-Forwarded-For 可以伪造）；前面有自己的反向代理、并且由它覆盖某个请求头时，
 * 把头的名称写到 `TRUSTED_CLIENT_IP_HEADER`。
 */
export function trustedClientIp(headers: Headers): string | null {
  const name =
    globalThis.navigator?.userAgent === 'Cloudflare-Workers'
      ? 'cf-connecting-ip'
      : process.env.VERCEL
        ? 'x-real-ip'
        : process.env.TRUSTED_CLIENT_IP_HEADER?.trim();
  return (name && headers.get(name)?.trim()) || null;
}
