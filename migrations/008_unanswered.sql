-- AI 在资料里找不到答案的问题，等主人补充；hidden = 1 表示主人选择忽略
CREATE TABLE IF NOT EXISTS bot_unanswered (
  bot_id TEXT NOT NULL,
  id TEXT NOT NULL,
  question TEXT NOT NULL,
  times INTEGER NOT NULL DEFAULT 1,
  hidden INTEGER NOT NULL DEFAULT 0,
  last_at INTEGER NOT NULL,
  PRIMARY KEY (bot_id, id),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
);
