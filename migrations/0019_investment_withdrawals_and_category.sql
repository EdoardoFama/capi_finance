-- 0017_investment_withdrawals_and_category.sql
-- Histórico individual de saques por carteira de investimento e vínculo com categoria de investimento

CREATE TABLE IF NOT EXISTS investment_withdrawals (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id                INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_id             INTEGER NOT NULL REFERENCES investment_accounts(id) ON DELETE CASCADE,
  destination_account_id TEXT NOT NULL DEFAULT 'nubank',
  amount_cents           INTEGER NOT NULL,
  month                  TEXT NOT NULL,            -- 'YYYY-MM'
  withdrawn_on           TEXT NOT NULL,            -- 'YYYY-MM-DD'
  note                   TEXT NOT NULL DEFAULT '',
  inflow_id              INTEGER,
  created_at             TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_inv_withdrawals_user_month ON investment_withdrawals(user_id, month);
CREATE INDEX IF NOT EXISTS idx_inv_withdrawals_account ON investment_withdrawals(account_id, month);

-- Marca opcional explícita na categoria que recebe a valorização líquida de investimentos
ALTER TABLE categories ADD COLUMN is_investment INTEGER NOT NULL DEFAULT 0;
