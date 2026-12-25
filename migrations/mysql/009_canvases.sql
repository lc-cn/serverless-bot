-- 画布上搭的流程；graph 是节点和连线的 JSON，event 和 last_run_at 供定时检查使用
CREATE TABLE IF NOT EXISTS bot_canvases (
  id VARCHAR(64) PRIMARY KEY,
  bot_id VARCHAR(64) NOT NULL,
  owner_id VARCHAR(64) NOT NULL,
  name VARCHAR(255) NOT NULL,
  enabled TINYINT NOT NULL DEFAULT 0,
  event VARCHAR(16) NOT NULL,
  graph MEDIUMTEXT NOT NULL,
  last_run_at BIGINT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  INDEX idx_bot_canvases_event (event, enabled),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE,
  FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
