-- 和主人一起接待的同事：只能看会话、回客人，不能改机器人
CREATE TABLE IF NOT EXISTS bot_members (
  bot_id VARCHAR(64) NOT NULL,
  user_id VARCHAR(64) NOT NULL,
  joined_at BIGINT NOT NULL,
  PRIMARY KEY (bot_id, user_id),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE INDEX idx_bot_members_user ON bot_members(user_id);

-- 邀请链接，每个机器人同时只有一个。只存摘要，链接本身不留
CREATE TABLE IF NOT EXISTS bot_invites (
  bot_id VARCHAR(64) PRIMARY KEY,
  token_hash VARCHAR(64) NOT NULL,
  expires_at BIGINT NOT NULL,
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 哪个会话由谁在跟
CREATE TABLE IF NOT EXISTS chat_assignees (
  bot_id VARCHAR(64) NOT NULL,
  peer_type VARCHAR(32) NOT NULL,
  peer_id VARCHAR(128) NOT NULL,
  user_id VARCHAR(64) NOT NULL,
  assigned_at BIGINT NOT NULL,
  PRIMARY KEY (bot_id, peer_type, peer_id),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
