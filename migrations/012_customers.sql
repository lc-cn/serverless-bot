-- 主人记下的客户资料。summary 是 AI 整理的大概情况，mood 是着急或不满的原因
CREATE TABLE IF NOT EXISTS customer_profiles (
  bot_id TEXT NOT NULL,
  peer_id TEXT NOT NULL,
  remark TEXT NOT NULL DEFAULT '',
  fields_json TEXT NOT NULL,
  ignored_json TEXT NOT NULL,
  note TEXT NOT NULL,
  summary TEXT NOT NULL,
  summary_at INTEGER NOT NULL DEFAULT 0,
  mood TEXT NOT NULL,
  mood_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (bot_id, peer_id),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS customer_tags (
  bot_id TEXT NOT NULL,
  peer_id TEXT NOT NULL,
  tag TEXT NOT NULL,
  PRIMARY KEY (bot_id, peer_id, tag),
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_customer_tags_tag ON customer_tags(bot_id, tag);

-- 人工回复时用的话术
CREATE TABLE IF NOT EXISTS quick_phrases (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  group_name TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_quick_phrases_bot ON quick_phrases(bot_id);
