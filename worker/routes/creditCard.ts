import { Hono } from 'hono';
import type { AppEnv } from '../types';
import { INVOICE_COND, getTodayBrasilia, invoiceBinds, monthRange } from '../domain/finance';
import { EXPENSE_SELECT, bad, body, cents, str } from '../lib/http';

export const creditCardRoutes = new Hono<AppEnv>();

// ---------- cartão de crédito & faturas ----------
creditCardRoutes.get('/credit-card/invoice', async (c) => {
  const uid = c.get('userId');
  const monthParam = c.req.query('month');
  const month = monthParam!;

  const { results: expenses } = await c.env.DB.prepare(
    `${EXPENSE_SELECT} WHERE e.user_id = ? AND e.payment_method = 'credit' AND ${INVOICE_COND}
     ORDER BY e.spent_on DESC, e.created_at DESC, e.id DESC`,
  )
    .bind(uid, ...invoiceBinds(month))
    .all();

  const totalCents = expenses.reduce((s, x) => s + Number(x.amount_cents || 0), 0);

  const invoice = await c.env.DB.prepare(
    `SELECT is_paid, paid_at, paid_amount_cents FROM credit_card_invoices WHERE user_id = ? AND month = ?`,
  )
    .bind(uid, month)
    .first<{ is_paid: number; paid_at: string | null; paid_amount_cents: number }>();

  const nubankRow = await c.env.DB.prepare(
    `SELECT initial_cents, updated_at, month AS base_month FROM account_balances WHERE user_id = ? AND account_id = 'nubank' AND month <= ? ORDER BY month DESC, updated_at DESC LIMIT 1`,
  )
    .bind(uid, month)
    .first<{ initial_cents: number; updated_at: string; base_month: string }>();

  let nubankBalanceCents = nubankRow?.initial_cents ?? 0;
  if (nubankRow && nubankBalanceCents > 0 && nubankRow.updated_at) {
    const [, monthEnd] = monthRange(month);
    const spentRow = await c.env.DB.prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total
       FROM expenses
       WHERE user_id = ?
         AND account_id = 'nubank'
         AND payment_method != 'credit'
         AND spent_on >= ?
         AND spent_on < ?
         AND created_at >= ?`,
    )
      .bind(uid, `${nubankRow.base_month}-01`, monthEnd, nubankRow.updated_at)
      .first<{ total: number }>();
    nubankBalanceCents = Math.max(0, nubankBalanceCents - (spentRow?.total ?? 0));
  }

  const paidAmountCents = invoice?.paid_amount_cents ?? 0;
  const remainingCents = Math.max(0, totalCents - paidAmountCents);
  const isPaid =
    (totalCents > 0 && paidAmountCents >= totalCents) ||
    Boolean(invoice?.is_paid && remainingCents === 0);

  const byCategoryMap = new Map<
    string,
    { category_id: number; category_name: string; total_cents: number; count: number }
  >();
  for (const exp of expenses as { category_id: number; category_name?: string; amount_cents?: number }[]) {
    const key = String(exp.category_id);
    const prev = byCategoryMap.get(key) || {
      category_id: Number(exp.category_id),
      category_name: String(exp.category_name || 'Outros'),
      total_cents: 0,
      count: 0,
    };
    prev.total_cents += Number(exp.amount_cents || 0);
    prev.count += 1;
    byCategoryMap.set(key, prev);
  }
  const byCategory = Array.from(byCategoryMap.values()).sort((a, b) => b.total_cents - a.total_cents);

  const [currY, currM] = month.split('-').map(Number);
  const histMonths: string[] = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(currY, currM - 1 - i, 1);
    histMonths.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }

  const nextMonthDate = new Date(currY, currM, 1);
  const nextMonthStr = `${nextMonthDate.getFullYear()}-${String(nextMonthDate.getMonth() + 1).padStart(2, '0')}`;

  // Histórico (6 meses) + projeção do próximo mês + gastos pós-fechamento em 1 único DB.batch()
  const batchStmts: D1PreparedStatement[] = [
    ...histMonths.map((m) =>
      c.env.DB.prepare(
        `SELECT COALESCE(SUM(amount_cents), 0) AS total_cents
         FROM expenses
         WHERE user_id = ? AND payment_method = 'credit' AND ${INVOICE_COND}`,
      ).bind(uid, ...invoiceBinds(m)),
    ),
    c.env.DB.prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total FROM expenses
       WHERE user_id = ? AND payment_method = 'credit' AND ${INVOICE_COND}`,
    ).bind(uid, ...invoiceBinds(nextMonthStr)),
    c.env.DB.prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total FROM expenses
       WHERE user_id = ? AND payment_method = 'credit' AND COALESCE(installment_total, 1) <= 1
         AND spent_on >= ? AND spent_on < ?`,
    ).bind(uid, `${month}-21`, `${nextMonthStr}-01`),
  ];

  const batchResults = await c.env.DB.batch(batchStmts);
  const history = histMonths.map((m, idx) => {
    const row = batchResults[idx]?.results?.[0] as { total_cents?: number } | undefined;
    return {
      month: m,
      total_cents: Number(row?.total_cents ?? 0),
    };
  });
  const nextProjRow = batchResults[histMonths.length]?.results?.[0] as { total?: number } | undefined;
  const postClosingRow = batchResults[histMonths.length + 1]?.results?.[0] as { total?: number } | undefined;
  const from21Cents = postClosingRow?.total ?? 0;

  return c.json({
    month,
    total_cents: totalCents,
    paid_amount_cents: paidAmountCents,
    remaining_cents: remainingCents,
    count: expenses.length,
    is_paid: isPaid,
    is_partial: paidAmountCents > 0 && remainingCents > 0,
    paid_at: invoice?.paid_at ?? null,
    nubank_balance_cents: nubankBalanceCents,
    expenses,
    by_category: byCategory,
    history,
    cycle: {
      closing_day: 21,
      due_day: 27,
      before_closing_cents: totalCents,
      after_closing_cents: from21Cents,
      next_month: nextMonthStr,
      next_month_scheduled_cents: nextProjRow?.total ?? 0,
    },
  });
});

creditCardRoutes.post('/credit-card/pay', async (c) => {
  const uid = c.get('userId');
  const data = await body(c);
  const month = str(data.month, 'mês')!;
  const totalRow = await c.env.DB.prepare(
    `SELECT COALESCE(SUM(amount_cents), 0) AS total FROM expenses
     WHERE user_id = ? AND payment_method = 'credit' AND ${INVOICE_COND}`,
  )
    .bind(uid, ...invoiceBinds(month))
    .first<{ total: number }>();

  const totalCents = totalRow?.total ?? 0;
  if (totalCents <= 0) bad('Não há despesas no cartão nesta fatura para pagar');

  const existing = await c.env.DB.prepare(
    `SELECT is_paid, paid_amount_cents FROM credit_card_invoices WHERE user_id = ? AND month = ?`,
  )
    .bind(uid, month)
    .first<{ is_paid: number; paid_amount_cents: number }>();

  const currentPaid = existing?.paid_amount_cents ?? 0;
  const remaining = Math.max(0, totalCents - currentPaid);
  if (remaining <= 0) bad('Esta fatura já está totalmente quitada');

  let payCents = remaining;
  if (data.amount_cents !== undefined && data.amount_cents !== null && data.amount_cents !== '') {
    payCents = cents(data.amount_cents, 'valor a pagar', { min: 1 })!;
    if (payCents > remaining) {
      bad(
        `O valor a pagar não pode exceder o restante da fatura (R$ ${(remaining / 100).toFixed(2).replace('.', ',')})`,
      );
    }
  }

  const newTotalPaid = currentPaid + payCents;
  const isPaid = newTotalPaid >= totalCents ? 1 : 0;
  const isPartialPayment = payCents < totalCents ? 1 : 0;
  const paidOn = getTodayBrasilia();

  const nubankBalance = await c.env.DB.prepare(
    `SELECT id, month, initial_cents FROM account_balances
     WHERE user_id = ? AND account_id = 'nubank' AND month <= ?
     ORDER BY month DESC, updated_at DESC LIMIT 1`,
  )
    .bind(uid, month)
    .first<{ id: number; month: string; initial_cents: number }>();

  const balanceStmt = nubankBalance
    ? c.env.DB.prepare(
        `UPDATE account_balances SET initial_cents = ? WHERE id = ? AND user_id = ?`,
      ).bind(Math.max(0, nubankBalance.initial_cents - payCents), nubankBalance.id, uid)
    : c.env.DB.prepare(
        `INSERT INTO account_balances (user_id, month, account_id, initial_cents, updated_at)
         VALUES (?, ?, 'nubank', 0, datetime('now'))`,
      ).bind(uid, month);

  await c.env.DB.batch([
    balanceStmt,
    c.env.DB.prepare(
      `INSERT INTO credit_card_invoices (user_id, month, is_paid, paid_at, paid_amount_cents)
       VALUES (?, ?, ?, datetime('now'), ?)
       ON CONFLICT(user_id, month)
       DO UPDATE SET is_paid = excluded.is_paid, paid_at = datetime('now'), paid_amount_cents = excluded.paid_amount_cents`,
    ).bind(uid, month, isPaid, newTotalPaid),
    c.env.DB.prepare(
      `INSERT INTO credit_card_payments (user_id, invoice_month, account_id, amount_cents, is_partial, paid_on)
       VALUES (?, ?, 'nubank', ?, ?, ?)`,
    ).bind(uid, month, payCents, isPartialPayment, paidOn),
  ]);

  return c.json({
    ok: true,
    month,
    paid_now_cents: payCents,
    total_paid_cents: newTotalPaid,
    remaining_cents: Math.max(0, totalCents - newTotalPaid),
    is_paid: isPaid === 1,
  });
});

creditCardRoutes.get('/credit-card/payments', async (c) => {
  const uid = c.get('userId');
  const [start, end] = monthRange(c.req.query('month'));

  const { results } = await c.env.DB.prepare(
    `SELECT id, invoice_month, account_id, amount_cents, is_partial, paid_on, created_at
     FROM credit_card_payments
     WHERE user_id = ? AND paid_on >= ? AND paid_on < ?
     ORDER BY paid_on DESC, id DESC`,
  )
    .bind(uid, start, end)
    .all();

  return c.json(results);
});

creditCardRoutes.post('/credit-card/reopen', async (c) => {
  const uid = c.get('userId');
  const data = await body(c);
  const month = str(data.month, 'mês')!;

  const existing = await c.env.DB.prepare(
    `SELECT is_paid, paid_amount_cents FROM credit_card_invoices WHERE user_id = ? AND month = ?`,
  )
    .bind(uid, month)
    .first<{ is_paid: number; paid_amount_cents: number }>();

  if (!existing || (existing.paid_amount_cents || 0) <= 0) {
    bad('Nenhum pagamento registrado nesta fatura para desfazer');
  }

  const paidAmount = existing.paid_amount_cents || 0;

  const nubankBalance = await c.env.DB.prepare(
    `SELECT id, initial_cents FROM account_balances
     WHERE user_id = ? AND account_id = 'nubank' AND month <= ?
     ORDER BY month DESC, updated_at DESC LIMIT 1`,
  )
    .bind(uid, month)
    .first<{ id: number; initial_cents: number }>();

  const stmts: D1PreparedStatement[] = [];
  if (nubankBalance) {
    const restored = nubankBalance.initial_cents + paidAmount;
    stmts.push(
      c.env.DB.prepare(
        `UPDATE account_balances SET initial_cents = ? WHERE id = ? AND user_id = ?`,
      ).bind(restored, nubankBalance.id, uid),
    );
  }

  stmts.push(
    c.env.DB.prepare(
      `UPDATE credit_card_invoices SET is_paid = 0, paid_at = NULL, paid_amount_cents = 0 WHERE user_id = ? AND month = ?`,
    ).bind(uid, month),
    c.env.DB.prepare(
      `DELETE FROM credit_card_payments WHERE user_id = ? AND invoice_month = ?`,
    ).bind(uid, month),
  );

  await c.env.DB.batch(stmts);

  return c.json({ ok: true, month, restored_cents: paidAmount });
});
