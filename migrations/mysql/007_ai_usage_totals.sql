-- 内置 AI 每月的用量合计，请求前先占用、请求后按实际改正。subject 是用户、关联的登录账号（摘要）或全站（*）
CREATE TABLE IF NOT EXISTS ai_usage_totals (
  subject VARCHAR(100) NOT NULL,
  month VARCHAR(7) NOT NULL,
  tokens BIGINT NOT NULL DEFAULT 0,
  cost_usd_micros BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (subject, month)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
