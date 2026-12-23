/**
 * 由托管平台写入、客户端改不了的来源 IP，用于限流。
 * 自建部署没有这样的请求头（X-Forwarded-For 可以伪造），返回 null。
 */
export function trustedClientIp(headers: Headers): string | null {
  const name =
    globalThis.navigator?.userAgent === 'Cloudflare-Workers'
      ? 'cf-connecting-ip'
      : process.env.VERCEL
        ? 'x-real-ip'
        : null;
  return (name && headers.get(name)?.trim()) || null;
}
