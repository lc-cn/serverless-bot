-- 网页聊天用的自己的域名。verified_at 为空表示解析还没指过来；几个机器人可以填同一个域名，解析指向谁就是谁的
CREATE TABLE IF NOT EXISTS web_chat_domains (
  bot_id TEXT PRIMARY KEY,
  domain TEXT NOT NULL,
  verified_at INTEGER,
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_web_chat_domains_domain ON web_chat_domains(domain);
