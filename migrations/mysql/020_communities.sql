-- 机器人在哪些群里。QQ、Telegram 是群，Discord 是服务器。由收到的事件写入
CREATE TABLE IF NOT EXISTS communities (
  bot_id VARCHAR(64) NOT NULL,
  community_id VARCHAR(128) NOT NULL,
  name VARCHAR(255) NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  left_at BIGINT, -- 机器人什么时候离开的，过后删掉这个群的数据
  access_json TEXT, -- 上次检查到机器人在这个群里有哪些权限
  access_at BIGINT,
  trial_since BIGINT, -- 清理违规从什么时候开始试运行
  live_at BIGINT, -- 主人什么时候点了正式开始
  notified_at BIGINT, -- 什么时候告诉过主人可以正式开始了
  created_at BIGINT NOT NULL,
  PRIMARY KEY (bot_id, community_id),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE INDEX idx_communities_left ON communities(left_at);

-- Discord 的频道属于哪个服务器
CREATE TABLE IF NOT EXISTS community_channels (
  bot_id VARCHAR(64) NOT NULL,
  channel_id VARCHAR(128) NOT NULL,
  community_id VARCHAR(128) NOT NULL,
  name VARCHAR(255) NOT NULL,
  PRIMARY KEY (bot_id, channel_id),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE INDEX idx_community_channels_of ON community_channels(bot_id, community_id);

-- community_id 为空的是所有群共用的一套，其他行只存这个群单独改过的
CREATE TABLE IF NOT EXISTS community_settings (
  bot_id VARCHAR(64) NOT NULL,
  community_id VARCHAR(128) NOT NULL,
  json MEDIUMTEXT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (bot_id, community_id),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 只在进群、违规、设为信任、退出总结时写，不是每条消息都写
CREATE TABLE IF NOT EXISTS community_members (
  bot_id VARCHAR(64) NOT NULL,
  community_id VARCHAR(128) NOT NULL,
  user_id VARCHAR(128) NOT NULL,
  name VARCHAR(255),
  joined_at BIGINT,
  strikes INTEGER NOT NULL DEFAULT 0,
  last_strike_at BIGINT,
  trusted INTEGER NOT NULL DEFAULT 0,
  no_summary INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bot_id, community_id, user_id),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 处理违规的记录。唯一索引同时用来占位，重复推送的同一条消息只处理一次
CREATE TABLE IF NOT EXISTS community_actions (
  id VARCHAR(64) PRIMARY KEY,
  bot_id VARCHAR(64) NOT NULL,
  community_id VARCHAR(128) NOT NULL,
  user_id VARCHAR(128) NOT NULL,
  message_id VARCHAR(128) NOT NULL,
  rule VARCHAR(64) NOT NULL,
  trial INTEGER NOT NULL DEFAULT 0,
  delete_result VARCHAR(64),
  mute_result VARCHAR(64),
  excerpt TEXT, -- 加密后存，到期清空
  counted INTEGER NOT NULL DEFAULT 0, -- 这条有没有给他加次数
  at BIGINT NOT NULL,
  undone_at BIGINT,
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE UNIQUE INDEX idx_community_actions_message ON community_actions(bot_id, community_id, message_id);
CREATE INDEX idx_community_actions_at ON community_actions(bot_id, at);

-- 一天里分几段写的小结，内容加密后存
CREATE TABLE IF NOT EXISTS community_summaries (
  bot_id VARCHAR(64) NOT NULL,
  community_id VARCHAR(128) NOT NULL,
  channel_id VARCHAR(128) NOT NULL,
  day VARCHAR(64) NOT NULL,
  part INTEGER NOT NULL,
  text MEDIUMTEXT NOT NULL,
  up_to BIGINT NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (bot_id, channel_id, day, part),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE INDEX idx_community_summaries_created ON community_summaries(created_at);
