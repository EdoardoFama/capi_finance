-- Coluna explícita invoice_month em expenses para lançamentos importados de fatura PDF
-- (permite manter a data original da compra, como parcelas de meses anteriores, vinculadas à fatura exata)
ALTER TABLE expenses ADD COLUMN invoice_month TEXT;
CREATE INDEX IF NOT EXISTS idx_expenses_invoice_month
  ON expenses(user_id, credit_card_id, invoice_month);
