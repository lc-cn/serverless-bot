-- 网页聊天用的自己的域名。verified_at 为空表示解析还没指过来；几个机器人可以填同一个域名，解析指向谁就是谁的
CREATE TABLE IF NOT EXISTS web_chat_domains (
  bot_id VARCHAR(64) PRIMARY KEY,
  domain VARCHAR(64) NOT NULL,
  verified_at BIGINT,
  FOREIGN KEY (bot_id) REFERENCES bots(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE INDEX idx_web_chat_domains_domain ON web_chat_domains(domain);
