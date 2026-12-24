/**
 * 对外访问的根 URL（末尾无斜杠）。用于配置 Webhook、OAuth 回调说明等。
 * 未配置环境变量时返回空字符串，由调用方使用相对路径或自行提示。
 */
export function getPublicAppUrl(): string {
  const u = process.env.NEXTAUTH_URL?.trim();
  if (u) return u.replace(/\/$/, '');
  return '';
}
