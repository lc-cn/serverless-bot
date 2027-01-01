-- 机器人在哪些群里。QQ、Telegram 是群，Discord 是服务器。由收到的事件写入
CREATE TABLE IF NOT EXISTS communities (
  bot_id TEXT NOT NULL,
  community_id TEXT NOT NULL,
  name TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  left_at INTEGER, -- 机器人什么时候离开的，过后删掉这个群的数据
  access_json TEXT, -- 上次检查到机器人在这个群里有哪些权限
  access_at INTEGER,
  trial_since INTEGER, -- 清理违规从什么时候开始试运行
  live_at INTEGER, -- 主人什么时候点了正式开始
  notified_at INTEGER, -- 什么时候告诉过主人可以正式开始了
  created_at INTEGER NOT NULL,
  PRIMARY KEY (bot_id, community_id),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_communities_left ON communities(left_at);

-- Discord 的频道属于哪个服务器
CREATE TABLE IF NOT EXISTS community_channels (
  bot_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  community_id TEXT NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY (bot_id, channel_id),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_community_channels_of ON community_channels(bot_id, community_id);

-- community_id 为空的是所有群共用的一套，其他行只存这个群单独改过的
CREATE TABLE IF NOT EXISTS community_settings (
  bot_id TEXT NOT NULL,
  community_id TEXT NOT NULL,
  json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (bot_id, community_id),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
);

-- 只在进群、违规、设为信任、退出总结时写，不是每条消息都写
CREATE TABLE IF NOT EXISTS community_members (
  bot_id TEXT NOT NULL,
  community_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  name TEXT,
  joined_at INTEGER,
  strikes INTEGER NOT NULL DEFAULT 0,
  last_strike_at INTEGER,
  trusted INTEGER NOT NULL DEFAULT 0,
  no_summary INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bot_id, community_id, user_id),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
);

-- 处理违规的记录。唯一索引同时用来占位，重复推送的同一条消息只处理一次
CREATE TABLE IF NOT EXISTS community_actions (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  community_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  rule TEXT NOT NULL,
  trial INTEGER NOT NULL DEFAULT 0,
  delete_result TEXT,
  mute_result TEXT,
  excerpt TEXT, -- 加密后存，到期清空
  counted INTEGER NOT NULL DEFAULT 0, -- 这条有没有给他加次数
  at INTEGER NOT NULL,
  undone_at INTEGER,
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_community_actions_message ON community_actions(bot_id, community_id, message_id);
CREATE INDEX IF NOT EXISTS idx_community_actions_at ON community_actions(bot_id, at);

-- 一天里分几段写的小结，内容加密后存
CREATE TABLE IF NOT EXISTS community_summaries (
  bot_id TEXT NOT NULL,
  community_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  day TEXT NOT NULL,
  part INTEGER NOT NULL,
  text TEXT NOT NULL,
  up_to INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (bot_id, channel_id, day, part),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_community_summaries_created ON community_summaries(created_at);
