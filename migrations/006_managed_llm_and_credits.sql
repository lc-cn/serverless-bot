-- 内置托管模型与自定义模型调用用量账本（按月汇总用户额度与平台 Ultra $200 预算池）
CREATE TABLE IF NOT EXISTS llm_usage_ledger (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  agent_id TEXT,
  bot_id TEXT,
  source TEXT NOT NULL, -- 'managed' | 'byok'
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  protocol TEXT NOT NULL, -- 'anthropic' | 'openai_compatible' | 'gemini'
  billing_month TEXT NOT NULL, -- UTC 'YYYY-MM'
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd_micros INTEGER NOT NULL DEFAULT 0, -- 1 USD = 1_000_000 micros
  latency_ms INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ok', -- 'ok' | 'error'
  error_message TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_llm_usage_user_month ON llm_usage_ledger(user_id, billing_month, source);
CREATE INDEX IF NOT EXISTS idx_llm_usage_provider_month ON llm_usage_ledger(provider_id, billing_month, source);
CREATE INDEX IF NOT EXISTS idx_llm_usage_user_created ON llm_usage_ledger(user_id, created_at DESC);
