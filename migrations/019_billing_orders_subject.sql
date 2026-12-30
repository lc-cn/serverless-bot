CREATE INDEX IF NOT EXISTS idx_billing_orders_subject ON billing_orders(subject, paid_at);
