-- 画布上搭的流程；graph 是节点和连线的 JSON，event 和 last_run_at 供定时检查使用
CREATE TABLE IF NOT EXISTS bot_canvases (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  event TEXT NOT NULL,
  graph TEXT NOT NULL,
  last_run_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE,
  FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_bot_canvases_bot ON bot_canvases(bot_id);
CREATE INDEX IF NOT EXISTS idx_bot_canvases_owner ON bot_canvases(owner_id);
CREATE INDEX IF NOT EXISTS idx_bot_canvases_event ON bot_canvases(event, enabled);
