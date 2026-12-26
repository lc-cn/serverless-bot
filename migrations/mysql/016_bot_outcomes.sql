-- 每半小时的结果。needed：要主人来回的消息；handed：其中机器人已经先回了一句的；filled：问齐了资料的
CREATE TABLE IF NOT EXISTS bot_outcomes (
  bot_id VARCHAR(64) NOT NULL,
  slot INTEGER NOT NULL,
  needed INTEGER NOT NULL DEFAULT 0,
  handed INTEGER NOT NULL DEFAULT 0,
  filled INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bot_id, slot),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
