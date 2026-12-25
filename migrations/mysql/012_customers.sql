-- 主人记下的客户资料。summary 是 AI 整理的大概情况，mood 是着急或不满的原因
CREATE TABLE IF NOT EXISTS customer_profiles (
  bot_id VARCHAR(64) NOT NULL,
  peer_id VARCHAR(128) NOT NULL,
  remark VARCHAR(255) NOT NULL DEFAULT '',
  fields_json TEXT NOT NULL,
  ignored_json TEXT NOT NULL,
  note TEXT NOT NULL,
  summary TEXT NOT NULL,
  summary_at BIGINT NOT NULL DEFAULT 0,
  mood TEXT NOT NULL,
  mood_at BIGINT NOT NULL DEFAULT 0,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (bot_id, peer_id),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS customer_tags (
  bot_id VARCHAR(64) NOT NULL,
  peer_id VARCHAR(128) NOT NULL,
  tag VARCHAR(64) NOT NULL,
  PRIMARY KEY (bot_id, peer_id, tag),
  KEY idx_customer_tags_tag (bot_id, tag),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 人工回复时用的话术
CREATE TABLE IF NOT EXISTS quick_phrases (
  id VARCHAR(64) PRIMARY KEY,
  bot_id VARCHAR(64) NOT NULL,
  group_name VARCHAR(64) NOT NULL,
  title VARCHAR(128) NOT NULL,
  content TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  KEY idx_quick_phrases_bot (bot_id),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
