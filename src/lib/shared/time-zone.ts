/** 浏览器所在的时区。用中文界面、系统又报 UTC 的多半是没设置，按北京时间 */
export function localTimeZone(): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const chinese = typeof document !== 'undefined' && document.documentElement.lang.toLowerCase().startsWith('zh');
  return ['UTC', 'Etc/UTC', 'GMT'].includes(zone) && chinese ? 'Asia/Shanghai' : zone;
}
