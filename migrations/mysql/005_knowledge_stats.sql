-- 机器人的资料，AI 回答时查找
CREATE TABLE IF NOT EXISTS bot_documents (
  id VARCHAR(64) PRIMARY KEY,
  bot_id VARCHAR(64) NOT NULL,
  name VARCHAR(255) NOT NULL,
  content MEDIUMTEXT NOT NULL,
  chars INTEGER NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  KEY idx_bot_documents_bot (bot_id),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 每半小时的消息数；slot 是从 1970 年起的第几个半小时（UTC）
CREATE TABLE IF NOT EXISTS bot_message_stats (
  bot_id VARCHAR(64) NOT NULL,
  slot INTEGER NOT NULL,
  received INTEGER NOT NULL DEFAULT 0,
  replied INTEGER NOT NULL DEFAULT 0,
  ai INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bot_id, slot),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 给机器人发过消息的人，用来统计人数
CREATE TABLE IF NOT EXISTS bot_chatters (
  bot_id VARCHAR(64) NOT NULL,
  chatter_id VARCHAR(128) NOT NULL,
  first_at BIGINT NOT NULL,
  last_at BIGINT NOT NULL,
  PRIMARY KEY (bot_id, chatter_id),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
