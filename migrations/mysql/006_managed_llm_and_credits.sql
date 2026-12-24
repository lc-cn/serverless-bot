-- 内置托管模型与自定义模型调用用量账本（按月汇总用户额度与平台 Ultra $200 预算池）
CREATE TABLE IF NOT EXISTS llm_usage_ledger (
  id VARCHAR(128) NOT NULL PRIMARY KEY,
  user_id VARCHAR(128) NOT NULL,
  agent_id VARCHAR(128) NULL,
  bot_id VARCHAR(128) NULL,
  source VARCHAR(32) NOT NULL,
  provider_id VARCHAR(128) NOT NULL,
  model_id VARCHAR(255) NOT NULL,
  protocol VARCHAR(64) NOT NULL,
  billing_month VARCHAR(16) NOT NULL,
  input_tokens INT NOT NULL DEFAULT 0,
  output_tokens INT NOT NULL DEFAULT 0,
  cache_read_tokens INT NOT NULL DEFAULT 0,
  cache_write_tokens INT NOT NULL DEFAULT 0,
  cost_usd_micros BIGINT NOT NULL DEFAULT 0,
  latency_ms INT NOT NULL DEFAULT 0,
  status VARCHAR(32) NOT NULL DEFAULT 'ok',
  error_message TEXT NULL,
  created_at BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE INDEX idx_llm_usage_user_month ON llm_usage_ledger(user_id, billing_month, source);
CREATE INDEX idx_llm_usage_provider_month ON llm_usage_ledger(provider_id, billing_month, source);
CREATE INDEX idx_llm_usage_user_created ON llm_usage_ledger(user_id, created_at);
