-- 用户在 AccessHub 购买的套餐。每行是一份权益，到期时间由全部有效权益推算，不单独保存。
CREATE TABLE IF NOT EXISTS accesshub_purchases (
  grant_id VARCHAR(191) PRIMARY KEY,
  issuer VARCHAR(255) NOT NULL,
  subject VARCHAR(255) NOT NULL,
  product VARCHAR(191) NOT NULL,
  months INT NOT NULL,
  completed_at BIGINT NULL,
  revoked_at BIGINT NULL,
  KEY idx_accesshub_purchases_subject (subject)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
