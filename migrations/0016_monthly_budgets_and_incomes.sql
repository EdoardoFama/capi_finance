-- 0016_monthly_budgets_and_incomes.sql
-- Suporte a metas/orçamentos de categorias e ganhos definidos mês a mês com replicação

CREATE TABLE IF NOT EXISTS category_monthly_budgets (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category_id  INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  month        TEXT NOT NULL,            -- 'YYYY-MM'
  budget_cents INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, category_id, month)
);
CREATE INDEX IF NOT EXISTS idx_cat_monthly_budgets_user_month ON category_monthly_budgets(user_id, month);

CREATE TABLE IF NOT EXISTS income_monthly_amounts (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  income_id    INTEGER NOT NULL REFERENCES incomes(id) ON DELETE CASCADE,
  month        TEXT NOT NULL,            -- 'YYYY-MM'
  amount_cents INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, income_id, month)
);
CREATE INDEX IF NOT EXISTS idx_income_monthly_amounts_user_month ON income_monthly_amounts(user_id, month);
