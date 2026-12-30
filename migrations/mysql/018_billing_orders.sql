-- 本站的订单。权益仍写在 accesshub_purchases，到期时间由权益推算
CREATE TABLE IF NOT EXISTS billing_orders (
  id VARCHAR(64) PRIMARY KEY,
  -- 带到付款页的随机编号。同一个付款页可能付两次，所以不唯一
  reference VARCHAR(64) NOT NULL,
  -- 对不上买家或账号已删除时为空
  user_id VARCHAR(191),
  -- OneID 的用户编号
  subject VARCHAR(255),
  -- 套餐、规格和金额是下单时的内容，改价不影响旧订单
  plan_code VARCHAR(120) NOT NULL,
  sku_code VARCHAR(120) NOT NULL,
  months INT NOT NULL,
  amount_cents BIGINT NOT NULL,
  paid_cents BIGINT,
  currency VARCHAR(8) NOT NULL,
  channel VARCHAR(32) NOT NULL,
  -- 渠道的订单号
  trade_no VARCHAR(128),
  -- pending | paid | review | refunded | closed
  status VARCHAR(16) NOT NULL,
  created_at BIGINT NOT NULL,
  paid_at BIGINT,
  refunded_at BIGINT,
  refunded_cents BIGINT,
  affiliate_click_id VARCHAR(191),
  note TEXT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE UNIQUE INDEX idx_billing_orders_trade ON billing_orders(channel, trade_no);
CREATE INDEX idx_billing_orders_reference ON billing_orders(reference);
CREATE INDEX idx_billing_orders_user ON billing_orders(user_id, created_at);
CREATE INDEX idx_billing_orders_status ON billing_orders(status, created_at);

-- 只追加：谁在什么时候做了什么。编号固定，同一件事只记一次
CREATE TABLE IF NOT EXISTS billing_events (
  id VARCHAR(191) PRIMARY KEY,
  order_id VARCHAR(64) NOT NULL,
  type VARCHAR(64) NOT NULL,
  -- system 或管理员的用户编号
  actor VARCHAR(191) NOT NULL,
  payload TEXT NOT NULL,
  created_at BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE INDEX idx_billing_events_order ON billing_events(order_id, created_at);
CREATE INDEX idx_billing_events_type ON billing_events(type, created_at);

-- 等待发给推广和统计服务的记录
CREATE TABLE IF NOT EXISTS billing_deliveries (
  id VARCHAR(191) PRIMARY KEY,
  order_id VARCHAR(64) NOT NULL,
  target VARCHAR(32) NOT NULL,
  payload TEXT NOT NULL,
  -- pending | sending | done | attention
  status VARCHAR(16) NOT NULL,
  attempts INT NOT NULL DEFAULT 0,
  next_attempt_at BIGINT NOT NULL,
  result TEXT,
  created_at BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE INDEX idx_billing_deliveries_due ON billing_deliveries(status, next_attempt_at);

-- 付费版到期后，超出免费数量的机器人在这个时间被暂停；与用户自己的开关分开
ALTER TABLE bots ADD COLUMN plan_paused_at BIGINT;
