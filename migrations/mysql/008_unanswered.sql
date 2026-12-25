-- AI 在资料里找不到答案的问题，等主人补充；hidden = 1 表示主人选择忽略
CREATE TABLE IF NOT EXISTS bot_unanswered (
  bot_id VARCHAR(64) NOT NULL,
  id VARCHAR(64) NOT NULL,
  question VARCHAR(500) NOT NULL,
  times INTEGER NOT NULL DEFAULT 1,
  hidden TINYINT NOT NULL DEFAULT 0,
  last_at BIGINT NOT NULL,
  PRIMARY KEY (bot_id, id),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
