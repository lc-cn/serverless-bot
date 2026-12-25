-- 群发：一条内容发给选中的人和群。lease_until 之前由一个进程在发，中断后别的进程接着发
CREATE TABLE IF NOT EXISTS broadcasts (
  id VARCHAR(64) PRIMARY KEY,
  bot_id VARCHAR(64) NOT NULL,
  content TEXT NOT NULL,
  total INT NOT NULL,
  status VARCHAR(16) NOT NULL,
  reason VARCHAR(16),
  lease_until BIGINT NOT NULL,
  started_at BIGINT NOT NULL,
  created_at BIGINT NOT NULL,
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE INDEX idx_broadcasts_bot ON broadcasts(bot_id, created_at);
CREATE INDEX idx_broadcasts_status ON broadcasts(status, lease_until);

-- 每个收件人一行。发之前先改成 sending，进程中断也不会给同一个人发两次
CREATE TABLE IF NOT EXISTS broadcast_targets (
  broadcast_id VARCHAR(64) NOT NULL,
  position INT NOT NULL,
  peer_type VARCHAR(32) NOT NULL,
  peer_id VARCHAR(128) NOT NULL,
  name VARCHAR(255) NOT NULL,
  state VARCHAR(16) NOT NULL,
  error TEXT,
  PRIMARY KEY (broadcast_id, position),
  FOREIGN KEY (broadcast_id) REFERENCES broadcasts(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE INDEX idx_broadcast_targets_state ON broadcast_targets(broadcast_id, state, position);
CREATE INDEX idx_broadcast_targets_peer ON broadcast_targets(peer_id);

-- 不想再收到群发的人
CREATE TABLE IF NOT EXISTS broadcast_optouts (
  bot_id VARCHAR(64) NOT NULL,
  peer_id VARCHAR(128) NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (bot_id, peer_id),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
