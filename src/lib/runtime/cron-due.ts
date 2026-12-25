import CronExpressionParser from 'cron-parser';

/** 从某个时间往后，下一次该运行的时间；写法不对时返回 null */
export function nextRunAt(cronExpr: string, timezone: string, from: number): number | null {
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
 * 自上次运行（或创建）时间起，是否存在「应触发且已到期」的 Cron 火点。
 */
export function isScheduledTaskDue(
  cronExpr: string,
  timezone: string,
  lastRunAt: number | null,
  createdAt: number,
): boolean {
  const next = nextRunAt(cronExpr, timezone, lastRunAt ?? createdAt);
  return next !== null && next <= Date.now();
}

export function validateCronExpression(
  cronExpr: string,
  timezone: string,
): { ok: true } | { ok: false; error: string } {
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
