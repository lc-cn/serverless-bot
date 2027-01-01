import CronExpressionParser from 'cron-parser';
import { readOnce, zonedTime } from '@/lib/shared/schedule-time';

/** 从某个时间往后，下一次该运行的时间；写法不对时返回 null */
export function nextRunAt(cronExpr: string, timezone: string, from: number): number | null {
  const once = readOnce(cronExpr);
  if (once) {
    const at = zonedTime(once[1], once[2], timezone?.trim());
    return at !== null && at > from ? at : null;
  }
  try {
    const opts: import('cron-parser').CronExpressionOptions = { currentDate: new Date(from) };
    const tz = timezone?.trim();
    if (tz && tz !== 'UTC') opts.tz = tz;
    return CronExpressionParser.parse(cronExpr.trim(), opts).next().getTime();
  } catch {
    return null;
  }
}

/**
 * 从 after（上次运行或创建的时间）到现在，最近一次该运行的时间；没有时返回 null。
 * 停机几个小时后，只看最近的这一次，更早的都不补。
 */
export function latestDueAt(cronExpr: string, timezone: string, after: number, now = Date.now()): number | null {
  // 大多数时候还没到点，先用便宜的办法看一眼
  const next = nextRunAt(cronExpr, timezone, after);
  if (next === null || next > now) return null;
  if (readOnce(cronExpr)) return next;
  try {
    const tz = timezone?.trim();
    // prev() 只找更早的，现在正好到点时也要算上
    const at = CronExpressionParser.parse(cronExpr.trim(), { currentDate: new Date(now + 1), ...(tz && tz !== 'UTC' ? { tz } : {}) }).prev().getTime();
    return Math.max(at, next);
  } catch {
    return next;
  }
}

/** 晚了这么久以内照发；再晚就不发，告诉主人，由他决定要不要补 */
export const LATE_MS = 30 * 60_000;

export function validateCronExpression(
  cronExpr: string,
  timezone: string,
): { ok: true } | { ok: false; error: string } {
  const once = readOnce(cronExpr);
  if (once) return zonedTime(once[1], once[2], timezone?.trim()) === null ? { ok: false, error: cronExpr } : { ok: true };
  try {
    const opts: import('cron-parser').CronExpressionOptions = {
      currentDate: new Date(),
    };
    const tz = timezone?.trim();
    if (tz && tz !== 'UTC') opts.tz = tz;
    CronExpressionParser.parse(cronExpr.trim(), opts);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
