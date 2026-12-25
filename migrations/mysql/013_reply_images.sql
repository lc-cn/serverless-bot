-- 自动回复里带的图片，data 是 base64。聊天平台按编号取，编号猜不到
CREATE TABLE IF NOT EXISTS reply_images (
  id VARCHAR(64) PRIMARY KEY,
  bot_id VARCHAR(64) NOT NULL,
  data MEDIUMTEXT NOT NULL,
  created_at BIGINT NOT NULL,
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE INDEX idx_reply_images_bot ON reply_images(bot_id, created_at);
