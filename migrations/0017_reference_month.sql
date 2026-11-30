-- Adiciona mês de referência (YYYY-MM) em expenses e inflows para contabilização no orçamento/metas/extrato
-- independente da data real da compra ou do recebimento (ex: feira feita em 29/11 contabilizando em Dezembro,
-- ou parcelas alinhadas no dia 21 do mês anterior contabilizando no mês da fatura).
ALTER TABLE expenses ADD COLUMN reference_month TEXT;
ALTER TABLE inflows ADD COLUMN reference_month TEXT;

CREATE INDEX IF NOT EXISTS idx_expenses_user_ref_month ON expenses(user_id, reference_month);
CREATE INDEX IF NOT EXISTS idx_inflows_user_ref_month ON inflows(user_id, reference_month);
