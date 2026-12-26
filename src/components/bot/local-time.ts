const pad = (n: number) => String(n).padStart(2, '0');

/** 时间框要的写法，按浏览器的时区 */
export const toLocal = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** 几天后的早上 10 点 */
export const morning = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(10, 0, 0, 0);
  return toLocal(d);
};
