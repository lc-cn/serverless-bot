-- 群发：一条内容发给选中的人和群。lease_until 之前由一个进程在发，中断后别的进程接着发
CREATE TABLE IF NOT EXISTS broadcasts (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  content TEXT NOT NULL,
  total INTEGER NOT NULL,
  status TEXT NOT NULL,
  reason TEXT,
  lease_until INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_broadcasts_bot ON broadcasts(bot_id, created_at);
CREATE INDEX IF NOT EXISTS idx_broadcasts_status ON broadcasts(status, lease_until);

-- 每个收件人一行。发之前先改成 sending，进程中断也不会给同一个人发两次
CREATE TABLE IF NOT EXISTS broadcast_targets (
  broadcast_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  peer_type TEXT NOT NULL,
  peer_id TEXT NOT NULL,
  name TEXT NOT NULL,
  state TEXT NOT NULL,
  error TEXT,
  PRIMARY KEY (broadcast_id, position),
  FOREIGN KEY (broadcast_id) REFERENCES broadcasts(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_broadcast_targets_state ON broadcast_targets(broadcast_id, state, position);
CREATE INDEX IF NOT EXISTS idx_broadcast_targets_peer ON broadcast_targets(peer_id);

-- 不想再收到群发的人
CREATE TABLE IF NOT EXISTS broadcast_optouts (
  bot_id TEXT NOT NULL,
  peer_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (bot_id, peer_id),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
);
