-- 自动回复里带的图片，data 是 base64。聊天平台按编号取，编号猜不到
CREATE TABLE IF NOT EXISTS reply_images (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_reply_images_bot ON reply_images(bot_id, created_at);
