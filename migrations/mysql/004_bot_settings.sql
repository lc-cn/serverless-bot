-- 每个机器人的回复设置：欢迎语、出错时的回复、群聊规则、提醒
CREATE TABLE IF NOT EXISTS bot_settings (
  bot_id VARCHAR(64) PRIMARY KEY,
  settings_json MEDIUMTEXT NOT NULL,
  updated_at BIGINT NOT NULL,
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 人工接手的会话：到 resume_at（毫秒）之前不自动回复
CREATE TABLE IF NOT EXISTS paused_chats (
  bot_id VARCHAR(64) NOT NULL,
  peer_type VARCHAR(32) NOT NULL,
  peer_id VARCHAR(128) NOT NULL,
  resume_at BIGINT NOT NULL,
  PRIMARY KEY (bot_id, peer_type, peer_id),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
