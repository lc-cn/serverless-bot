/** 浏览器所在的时区。中文浏览器报 UTC 多半是系统没设置，按北京时间 */
export function localTimeZone(): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const chinese = typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('zh');
  return ['UTC', 'Etc/UTC', 'GMT'].includes(zone) && chinese ? 'Asia/Shanghai' : zone;
}
