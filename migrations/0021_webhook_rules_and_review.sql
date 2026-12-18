-- 0021: Regras inteligentes do webhook Nubank (auto-nome + auto-categoria) e fila de revisão de compras

CREATE TABLE IF NOT EXISTS webhook_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pattern TEXT NOT NULL,
  target_title TEXT NOT NULL,
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  default_description TEXT NOT NULL DEFAULT '',
  match_count INTEGER NOT NULL DEFAULT 0,
  is_auto INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, pattern)
);

CREATE INDEX IF NOT EXISTS idx_webhook_rules_user ON webhook_rules(user_id);

ALTER TABLE expenses ADD COLUMN needs_review INTEGER NOT NULL DEFAULT 0;
ALTER TABLE expenses ADD COLUMN raw_merchant TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_expenses_review ON expenses(user_id, needs_review);
