-- Suporte a múltiplos cartões de crédito e faturas independentes por usuário
CREATE TABLE IF NOT EXISTS credit_cards (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name              TEXT NOT NULL,
  color             TEXT NOT NULL DEFAULT '#820ad1',
  account_id        TEXT NOT NULL DEFAULT 'nubank',
  closing_day       INTEGER NOT NULL DEFAULT 21,
  due_day           INTEGER NOT NULL DEFAULT 27,
  limit_cents       INTEGER NOT NULL DEFAULT 0,
  sort_order        INTEGER NOT NULL DEFAULT 0,
  created_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_credit_cards_user ON credit_cards(user_id);

-- Faturas pagas separadas por cartão e mês
CREATE TABLE IF NOT EXISTS card_invoices (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credit_card_id    INTEGER NOT NULL REFERENCES credit_cards(id) ON DELETE CASCADE,
  month             TEXT NOT NULL,
  is_paid           INTEGER NOT NULL DEFAULT 0,
  paid_at           TEXT,
  paid_amount_cents INTEGER NOT NULL DEFAULT 0,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, credit_card_id, month)
);

CREATE INDEX IF NOT EXISTS idx_card_invoices_user_card_month
  ON card_invoices(user_id, credit_card_id, month);

-- Vínculo do gasto e do pagamento de fatura com o cartão específico
ALTER TABLE expenses ADD COLUMN credit_card_id INTEGER REFERENCES credit_cards(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_expenses_credit_card ON expenses(user_id, credit_card_id);

ALTER TABLE credit_card_payments ADD COLUMN credit_card_id INTEGER REFERENCES credit_cards(id) ON DELETE SET NULL;
ALTER TABLE credit_card_payments ADD COLUMN card_name TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_cc_payments_user_card_month
  ON credit_card_payments(user_id, credit_card_id, invoice_month);
