/** 分转成带货币符号的金额，整元不显示小数 */
export function formatCents(cents: number, locale: string, currency = 'CNY'): string {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
  }).format(cents / 100);
}

/** 页面里填写的元转成分；不是有效金额时返回 null */
export function parseYuan(text: string): number | null {
  const value = text.trim();
  return /^\d{1,7}(\.\d{1,2})?$/.test(value) ? Math.round(Number(value) * 100) : null;
}
