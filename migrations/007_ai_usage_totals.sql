-- 内置 AI 每月的用量合计，请求前先占用、请求后按实际改正。subject 是用户、关联的登录账号（摘要）或全站（*）
CREATE TABLE IF NOT EXISTS ai_usage_totals (
  subject TEXT NOT NULL,
  month TEXT NOT NULL,
  tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd_micros INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (subject, month)
);

-- 用户解绑过的登录账号（摘要）。解绑后用量仍然记在原来的账号上
CREATE TABLE IF NOT EXISTS ai_usage_unlinked (
  user_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  PRIMARY KEY (user_id, subject)
);
