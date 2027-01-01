-- 机器人要主动发出去的消息：到点的定时消息，以后还有自动消息。先写进来再发，中途断了也接得上
CREATE TABLE IF NOT EXISTS outgoing (
  id VARCHAR(64) PRIMARY KEY,
  bot_id VARCHAR(64) NOT NULL,
  source_kind VARCHAR(16) NOT NULL, -- schedule 定时消息，canvas 定时的画布，notice 自动消息
  source_id VARCHAR(128) NOT NULL,
  dedupe_key VARCHAR(128) NOT NULL, -- 同一个来源的同一次只写一行
  body_enc MEDIUMTEXT, -- 内容和收件人，加密后存。还没定下来时为空
  total INTEGER NOT NULL DEFAULT 0, -- 一共几个收件人
  send_after BIGINT NOT NULL,
  expires_at BIGINT NOT NULL, -- 过了这个时间还没发的不再发
  status VARCHAR(16) NOT NULL, -- open 还在收内容，filling 正在写收件人，ready 可以发，done，late 晚了没发，cancelled
  reason VARCHAR(64),
  created_at BIGINT NOT NULL,
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE UNIQUE INDEX idx_outgoing_key ON outgoing(source_kind, source_id, dedupe_key);
CREATE INDEX idx_outgoing_status ON outgoing(status, send_after);
CREATE INDEX idx_outgoing_bot ON outgoing(bot_id, status);
CREATE INDEX idx_outgoing_created ON outgoing(created_at);

-- 每个收件人一行。发之前先改成 sending 并写上占用到什么时候，过期的当成不确定，不再发
CREATE TABLE IF NOT EXISTS outgoing_targets (
  outgoing_id VARCHAR(64) NOT NULL,
  position INTEGER NOT NULL,
  target_json TEXT NOT NULL,
  state VARCHAR(16) NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_at BIGINT NOT NULL,
  lease_until BIGINT,
  lease_token VARCHAR(64),
  error TEXT,
  sent_at BIGINT,
  PRIMARY KEY (outgoing_id, position),
  FOREIGN KEY (outgoing_id) REFERENCES outgoing(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE INDEX idx_outgoing_targets_state ON outgoing_targets(state, next_at);
