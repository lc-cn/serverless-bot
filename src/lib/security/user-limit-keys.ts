/** 按用户计算的上限，免费版和付费版各有一份。0 表示不限 */
export const USER_LIMIT_KEYS = [
  'maxBotsPerUser',
  'maxFlowsPerUser',
  'maxTriggersPerUser',
  'maxJobsPerUser',
  'maxScheduledTasksPerUser',
  'callApiPerMinutePerUser',
  'aiRequestsPerMinutePerUser',
  'botActionsPerMinutePerUser',
] as const;

export type UserLimitKey = (typeof USER_LIMIT_KEYS)[number];
export type UserLimits = Record<UserLimitKey, number>;
