-- 需要主人处理的会话：对方要找真人、机器人没答上来或出错、暂停时没人回。reason 为 done 表示主人看过了
CREATE TABLE IF NOT EXISTS waiting_chats (
  bot_id TEXT NOT NULL,
  peer_type TEXT NOT NULL,
  peer_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  marked_at INTEGER NOT NULL,
  PRIMARY KEY (bot_id, peer_type, peer_id),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
);

-- 会话列表按会话取最近一条，只读索引就够
CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(bot_id, platform, peer_type, peer_id, created_at, role);
