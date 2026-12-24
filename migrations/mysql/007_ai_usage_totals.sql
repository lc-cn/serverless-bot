-- 内置 AI 每月的用量合计，请求前先占用、请求后按实际改正。subject 是用户、关联的登录账号（摘要）或全站（*）
CREATE TABLE IF NOT EXISTS ai_usage_totals (
  subject VARCHAR(100) NOT NULL,
  month VARCHAR(7) NOT NULL,
  tokens BIGINT NOT NULL DEFAULT 0,
  cost_usd_micros BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (subject, month)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 用户解绑过的登录账号（摘要）。解绑后用量仍然记在原来的账号上
CREATE TABLE IF NOT EXISTS ai_usage_unlinked (
  user_id VARCHAR(191) NOT NULL,
  subject VARCHAR(100) NOT NULL,
  PRIMARY KEY (user_id, subject)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
