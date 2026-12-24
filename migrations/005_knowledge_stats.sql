-- 机器人的资料，AI 回答时查找
CREATE TABLE IF NOT EXISTS bot_documents (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  name TEXT NOT NULL,
  content TEXT NOT NULL,
  chars INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_bot_documents_bot ON bot_documents(bot_id);

-- 每半小时的消息数；slot 是从 1970 年起的第几个半小时（UTC）
CREATE TABLE IF NOT EXISTS bot_message_stats (
  bot_id TEXT NOT NULL,
  slot INTEGER NOT NULL,
  received INTEGER NOT NULL DEFAULT 0,
  replied INTEGER NOT NULL DEFAULT 0,
  ai INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bot_id, slot),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
);

-- 给机器人发过消息的人，用来统计人数
CREATE TABLE IF NOT EXISTS bot_chatters (
  bot_id TEXT NOT NULL,
  chatter_id TEXT NOT NULL,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  PRIMARY KEY (bot_id, chatter_id),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
);
