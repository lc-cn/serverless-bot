-- 用户在 AccessHub 购买的套餐。每行是一份权益，到期时间由全部有效权益推算，不单独保存。
CREATE TABLE IF NOT EXISTS accesshub_purchases (
  grant_id TEXT PRIMARY KEY,
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  product TEXT NOT NULL,
  months INTEGER NOT NULL,
  completed_at INTEGER,
  revoked_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_accesshub_purchases_subject ON accesshub_purchases(subject);
