-- 个人 AI 助手。带 _enc 的都加密后存
CREATE TABLE IF NOT EXISTS assistant_people (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  owner_id TEXT NOT NULL, -- 机器人换了主人就停
  account TEXT NOT NULL, -- 平台上是哪个机器人账号，换了要重新连
  peer_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'owner', -- 现在只有 owner，给以后的家人留着
  name_enc TEXT,
  timezone TEXT NOT NULL,
  prefs_json TEXT NOT NULL DEFAULT '{}',
  agreed_at INTEGER, -- 什么时候同意的，空的还不能用
  state TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL,
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_assistant_people_peer ON assistant_people(bot_id, peer_id);

-- 要做的（todo）和记下的（note）
CREATE TABLE IF NOT EXISTS assistant_items (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  text_enc TEXT NOT NULL,
  source_enc TEXT, -- 转来的原文
  repeat_json TEXT, -- 怎么重复，不含内容
  anchor_day INTEGER, -- 每月几号，31 表示当月最后一天
  occurrence_at INTEGER, -- 这一次原定的时间
  remind_at INTEGER, -- 下一回叫的时间：首次、再叫、晚一小时都写这里
  next_at INTEGER, -- 下一次重复
  nag TEXT NOT NULL DEFAULT 'once', -- once 再叫一次，off 别催，on 一直催
  nag_count INTEGER NOT NULL DEFAULT 0,
  seq INTEGER NOT NULL DEFAULT 1, -- 每排一次、每改一次都加一
  batch TEXT, -- 最近一次是哪一条消息叫的。改过、做完就清空，那条就不再发它
  due_at INTEGER, -- 那条消息本来该什么时候发
  last_op TEXT, -- 最后一次改是哪件事做的，重来时认得出已经做过
  state TEXT NOT NULL DEFAULT 'open', -- open，queued 正在排，done
  done_at INTEGER,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (person_id) REFERENCES assistant_people(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_assistant_items_due ON assistant_items(state, remind_at);
CREATE INDEX IF NOT EXISTS idx_assistant_items_person ON assistant_items(person_id, kind, state);
CREATE INDEX IF NOT EXISTS idx_assistant_items_batch ON assistant_items(batch);

-- 最近说过的话，留 24 小时。也用来认出重发的消息，不做两遍
CREATE TABLE IF NOT EXISTS assistant_turns (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  role TEXT NOT NULL,
  text_enc TEXT,
  external INTEGER NOT NULL DEFAULT 0, -- 有别人写的内容，不带进后面的对话
  action_enc TEXT, -- 定下来要做的事，重来时照着做
  created_at INTEGER NOT NULL,
  FOREIGN KEY (person_id) REFERENCES assistant_people(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_assistant_turns_event ON assistant_turns(person_id, event_id, role);
CREATE INDEX IF NOT EXISTS idx_assistant_turns_created ON assistant_turns(created_at);

-- 等他点一下才做的事
CREATE TABLE IF NOT EXISTS assistant_asks (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL,
  action_enc TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  used_by TEXT, -- 哪条消息点的，同一条重来时还能用
  created_at INTEGER NOT NULL,
  FOREIGN KEY (person_id) REFERENCES assistant_people(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_assistant_asks_person ON assistant_asks(person_id, created_at);
CREATE INDEX IF NOT EXISTS idx_assistant_asks_expires ON assistant_asks(expires_at);

-- 连账号用的码，每个机器人同时只有一个
CREATE TABLE IF NOT EXISTS assistant_links (
  bot_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  peer_id TEXT, -- 谁发来了这个码，等主人在网页上确认
  peer_name_enc TEXT,
  confirmed_at INTEGER,
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
);
