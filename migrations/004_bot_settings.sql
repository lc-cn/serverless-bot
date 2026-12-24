-- 每个机器人的回复设置：欢迎语、出错时的回复、群聊规则、提醒
CREATE TABLE IF NOT EXISTS bot_settings (
  bot_id TEXT PRIMARY KEY,
  settings_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
);

-- 人工接手的会话：到 resume_at（毫秒）之前不自动回复
CREATE TABLE IF NOT EXISTS paused_chats (
  bot_id TEXT NOT NULL,
  peer_type TEXT NOT NULL,
  peer_id TEXT NOT NULL,
  resume_at INTEGER NOT NULL,
  PRIMARY KEY (bot_id, peer_type, peer_id),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
);
