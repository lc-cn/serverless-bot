-- 自动消息：网站有新内容（feed），GitHub、表单或其他软件发来消息（hook）。只在主人改的时候写
CREATE TABLE IF NOT EXISTS notices (
  id VARCHAR(64) PRIMARY KEY,
  bot_id VARCHAR(64) NOT NULL,
  owner_id VARCHAR(255) NOT NULL,
  name VARCHAR(200) NOT NULL,
  kind VARCHAR(16) NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  stopped INTEGER NOT NULL DEFAULT 0, -- 管理员停掉的，主人打不开
  config_json MEDIUMTEXT NOT NULL,
  targets_json MEDIUMTEXT NOT NULL,
  secret_enc TEXT, -- 接收地址里的钥匙，加密
  signing_enc TEXT, -- 对方软件签名用的密钥，加密
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE INDEX idx_notices_owner ON notices(owner_id);
CREATE INDEX idx_notices_bot ON notices(bot_id);

-- 运行时经常写的，单独放，不影响设置的缓存
CREATE TABLE IF NOT EXISTS notice_state (
  notice_id VARCHAR(64) PRIMARY KEY,
  generation VARCHAR(128) NOT NULL DEFAULT '', -- 换了网站就变，旧的那次查到的不算
  next_check_at BIGINT NOT NULL DEFAULT 0,
  etag TEXT,
  last_modified TEXT,
  seen_json MEDIUMTEXT, -- 网站上见过的，只存摘要。空的表示还没记过
  fail_count INTEGER NOT NULL DEFAULT 0,
  failing_since BIGINT,
  problem TEXT, -- 现在读不到的原因
  last_ok_at BIGINT,
  dropped INTEGER NOT NULL DEFAULT 0, -- 来得太多，没收下几条
  dropped_at BIGINT,
  FOREIGN KEY (notice_id) REFERENCES notices(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE INDEX idx_notice_state_next ON notice_state(next_check_at);

-- 收到的每一件事。先存下来，再合并成要发的消息
CREATE TABLE IF NOT EXISTS notice_events (
  id VARCHAR(64) PRIMARY KEY,
  notice_id VARCHAR(64) NOT NULL,
  event_key VARCHAR(128) NOT NULL,
  payload_enc MEDIUMTEXT NOT NULL,
  outgoing_id VARCHAR(64), -- 合并进了哪条消息。空的还没排，'-' 不发
  created_at BIGINT NOT NULL,
  FOREIGN KEY (notice_id) REFERENCES notices(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE UNIQUE INDEX idx_notice_events_key ON notice_events(notice_id, event_key);
CREATE INDEX idx_notice_events_outgoing ON notice_events(outgoing_id, created_at);
CREATE INDEX idx_notice_events_created ON notice_events(created_at);
