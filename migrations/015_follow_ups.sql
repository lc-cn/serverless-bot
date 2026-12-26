-- 约好晚点再做的事，每行一件，都是私聊。action：flow 接着走画布 canvas_id 里 node_id 后面的步骤；send 把 content 发给对方；remind 提醒主人
-- keeps 为 1 时对方中间说过话也照样做；fired 为 1 是提醒过了、主人还没处理，2 是处理完了
CREATE TABLE IF NOT EXISTS follow_ups (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  peer_id TEXT NOT NULL,
  action TEXT NOT NULL,
  canvas_id TEXT,
  node_id TEXT,
  content TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  keeps INTEGER NOT NULL,
  fired INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_follow_ups_due ON follow_ups(fired, due_at);
CREATE INDEX IF NOT EXISTS idx_follow_ups_peer ON follow_ups(bot_id, peer_id);
