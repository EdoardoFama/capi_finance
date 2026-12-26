import { Hono } from 'hono';
import type { AppEnv } from '../types';
import {
  INVOICE_COND,
  addMonthsYM,
  clampDayInMonth,
  getTodayBrasilia,
  invoiceBinds,
  monthRange,
} from '../domain/finance';
import {
  EXPENSE_SELECT,
  bad,
  body,
  cents,
  ensureUserCreditCards,
  idParam,
  resolveUserAccountSlug,
  resolveUserCreditCard,
  str,
  validHexColor,
  type CreditCardRow,
} from '../lib/http';

export const creditCardRoutes = new Hono<AppEnv>();

function parseDay(raw: unknown, field: string, fallback: number, required = false): number {
  if ((raw === undefined || raw === null || raw === '') && !required) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 31) {
    bad(`Campo "${field}" deve ser um dia entre 1 e 31`);
  }
  return n;
}

async function computeAccountCurrentBalance(
  db: D1Database,
  uid: number,
  accountId: string,
  month: string,
): Promise<number> {
  const row = await db
    .prepare(
      `SELECT initial_cents, updated_at, month AS base_month
       FROM account_balances
       WHERE user_id = ? AND account_id = ? AND month <= ?
       ORDER BY month DESC, updated_at DESC LIMIT 1`,
    )
    .bind(uid, accountId, month)
    .first<{ initial_cents: number; updated_at: string; base_month: string }>();

  let balance = row?.initial_cents ?? 0;
  if (row && balance > 0 && row.updated_at) {
    const [, monthEnd] = monthRange(month);
    const spentRow = await db
      .prepare(
        `SELECT COALESCE(SUM(amount_cents), 0) AS total
         FROM expenses
         WHERE user_id = ?
           AND account_id = ?
           AND payment_method != 'credit'
           AND spent_on >= ?
           AND spent_on < ?
           AND created_at >= ?`,
      )
      .bind(uid, accountId, `${row.base_month}-01`, monthEnd, row.updated_at)
      .first<{ total: number }>();
    balance = Math.max(0, balance - (spentRow?.total ?? 0));
  }
  return balance;
}

async function buildCardsWithMonthSummary(
  db: D1Database,
  uid: number,
  cards: CreditCardRow[],
  month?: string,
) {
  const { results: accRows } = await db
    .prepare('SELECT slug, name, color FROM user_accounts WHERE user_id = ? ORDER BY sort_order, id')
    .bind(uid)
    .all<{ slug: string; name: string; color: string }>();
  const accMap = new Map(accRows.map((a) => [a.slug, a]));

  if (!month) {
    return cards.map((card) => ({
      ...card,
      account_name: accMap.get(card.account_id)?.name ?? card.account_id.toUpperCase(),
    }));
  }

  monthRange(month); // valida YYYY-MM

  const stmts: D1PreparedStatement[] = [];
  for (const card of cards) {
    stmts.push(
      db
        .prepare(
          `SELECT COALESCE(SUM(amount_cents), 0) AS total_cents, COUNT(*) AS count
           FROM expenses
           WHERE user_id = ? AND payment_method = 'credit' AND credit_card_id = ? AND ${INVOICE_COND}`,
        )
        .bind(uid, card.id, ...invoiceBinds(month, card.closing_day)),
    );
  }
  stmts.push(
    db
      .prepare(
        `SELECT credit_card_id, is_paid, paid_at, paid_amount_cents
         FROM card_invoices
         WHERE user_id = ? AND month = ?`,
      )
      .bind(uid, month),
  );

  const batchRes = await db.batch(stmts);
  const invRows = (batchRes[cards.length]?.results ?? []) as {
    credit_card_id: number;
    is_paid: number;
    paid_at: string | null;
    paid_amount_cents: number;
  }[];
  const invMap = new Map(invRows.map((r) => [r.credit_card_id, r]));

  return cards.map((card, idx) => {
    const agg = batchRes[idx]?.results?.[0] as { total_cents?: number; count?: number } | undefined;
    const totalCents = Number(agg?.total_cents ?? 0);
    const count = Number(agg?.count ?? 0);
    const inv = invMap.get(card.id);
    const paidCents = Number(inv?.paid_amount_cents ?? 0);
    const remainingCents = Math.max(0, totalCents - paidCents);
    const isPaid =
      (totalCents > 0 && paidCents >= totalCents) ||
      Boolean(inv?.is_paid && remainingCents === 0);

    return {
      ...card,
      account_name: accMap.get(card.account_id)?.name ?? card.account_id.toUpperCase(),
      month_total_cents: totalCents,
      month_paid_cents: paidCents,
      month_remaining_cents: remainingCents,
      month_is_paid: isPaid,
      month_is_partial: paidCents > 0 && remainingCents > 0,
      month_count: count,
    };
  });
}

// ============================================================================
// CRUD DE CARTÕES DE CRÉDITO
// ============================================================================

creditCardRoutes.get('/credit-cards', async (c) => {
  const uid = c.get('userId');
  const monthParam = c.req.query('month');
  const cards = await ensureUserCreditCards(c.env.DB, uid);
  const enriched = await buildCardsWithMonthSummary(c.env.DB, uid, cards, monthParam || undefined);
  return c.json(enriched);
});

creditCardRoutes.post('/credit-cards', async (c) => {
  const uid = c.get('userId');
  await ensureUserCreditCards(c.env.DB, uid);
  const data = await body(c);

  const name = str(data.name, 'nome do cartão', { max: 60 })!;
  const color = validHexColor(data.color, '#820ad1');
  const accountId = await resolveUserAccountSlug(c, data.account_id, uid);
  const closingDay = parseDay(data.closing_day, 'dia de fechamento', 21);
  const dueDay = parseDay(data.due_day, 'dia de vencimento', 27);
  const limitCents = cents(data.limit_cents ?? 0, 'limite do cartão', { required: false, min: 0 }) ?? 0;

  const created = await c.env.DB.prepare(
    `INSERT INTO credit_cards (user_id, name, color, account_id, closing_day, due_day, limit_cents, sort_order)
     VALUES (?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM credit_cards WHERE user_id = ?))
     RETURNING id, user_id, name, color, account_id, closing_day, due_day, limit_cents, sort_order`,
  )
    .bind(uid, name, color, accountId, closingDay, dueDay, limitCents, uid)
    .first<CreditCardRow>();

  if (!created) bad('Não foi possível criar o cartão de crédito');
  return c.json(created, 201);
});

creditCardRoutes.put('/credit-cards/:id', async (c) => {
  const uid = c.get('userId');
  const id = idParam(c.req.param('id'));
  const cards = await ensureUserCreditCards(c.env.DB, uid);
  const existing = cards.find((card) => card.id === id);
  if (!existing) bad('Cartão de crédito não encontrado', 404);

  const data = await body(c);
  const name = data.name !== undefined ? str(data.name, 'nome do cartão', { max: 60 })! : existing.name;
  const color = data.color !== undefined ? validHexColor(data.color, existing.color) : existing.color;
  const accountId =
    data.account_id !== undefined
      ? await resolveUserAccountSlug(c, data.account_id, uid)
      : existing.account_id;
  const closingDay =
    data.closing_day !== undefined
      ? parseDay(data.closing_day, 'dia de fechamento', existing.closing_day, true)
      : existing.closing_day;
  const dueDay =
    data.due_day !== undefined
      ? parseDay(data.due_day, 'dia de vencimento', existing.due_day, true)
      : existing.due_day;
  const limitCents =
    data.limit_cents !== undefined
      ? (cents(data.limit_cents, 'limite do cartão', { required: false, min: 0 }) ?? 0)
      : existing.limit_cents;

  const updated = await c.env.DB.prepare(
    `UPDATE credit_cards
     SET name = ?, color = ?, account_id = ?, closing_day = ?, due_day = ?, limit_cents = ?
     WHERE id = ? AND user_id = ?
     RETURNING id, user_id, name, color, account_id, closing_day, due_day, limit_cents, sort_order`,
  )
    .bind(name, color, accountId, closingDay, dueDay, limitCents, id, uid)
    .first<CreditCardRow>();

  return c.json(updated);
});

creditCardRoutes.delete('/credit-cards/:id', async (c) => {
  const uid = c.get('userId');
  const id = idParam(c.req.param('id'));
  const cards = await ensureUserCreditCards(c.env.DB, uid);
  const existing = cards.find((card) => card.id === id);
  if (!existing) bad('Cartão de crédito não encontrado', 404);

  const others = cards.filter((card) => card.id !== id);
  if (others.length === 0) {
    const countRow = await c.env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM expenses WHERE user_id = ? AND payment_method = 'credit' AND credit_card_id = ?`,
    )
      .bind(uid, id)
      .first<{ cnt: number }>();
    if ((countRow?.cnt ?? 0) > 0) {
      bad('Mantenha pelo menos um cartão enquanto houver compras no crédito registradas');
    }
    bad('Você precisa manter pelo menos um cartão de crédito cadastrado');
  }

  const fallbackCard = others[0];
  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE expenses SET credit_card_id = ? WHERE user_id = ? AND credit_card_id = ?`,
    ).bind(fallbackCard.id, uid, id),
    c.env.DB.prepare(
      `DELETE FROM card_invoices WHERE user_id = ? AND credit_card_id = ?`,
    ).bind(uid, id),
    c.env.DB.prepare(
      `DELETE FROM credit_cards WHERE id = ? AND user_id = ?`,
    ).bind(id, uid),
  ]);

  return c.json({ ok: true, fallback_card_id: fallbackCard.id });
});

// ============================================================================
// FATURA POR CARTÃO & PAGAMENTOS
// ============================================================================

creditCardRoutes.get('/credit-card/invoice', async (c) => {
  const uid = c.get('userId');
  const monthParam = c.req.query('month');
  monthRange(monthParam);
  const month = monthParam!;

  const cards = await ensureUserCreditCards(c.env.DB, uid);
  const cardIdParam = c.req.query('card_id');
  const selectedCard = await resolveUserCreditCard(c.env.DB, uid, cardIdParam);

  const [cardsSummary, expensesRes, invoice, userAccsRes] = await Promise.all([
    buildCardsWithMonthSummary(c.env.DB, uid, cards, month),
    c.env.DB.prepare(
      `${EXPENSE_SELECT}
       WHERE e.user_id = ? AND e.payment_method = 'credit' AND e.credit_card_id = ? AND ${INVOICE_COND}
       ORDER BY e.spent_on DESC, e.created_at DESC, e.id DESC`,
    )
      .bind(uid, selectedCard.id, ...invoiceBinds(month, selectedCard.closing_day))
      .all(),
    c.env.DB.prepare(
      `SELECT is_paid, paid_at, paid_amount_cents
       FROM card_invoices
       WHERE user_id = ? AND credit_card_id = ? AND month = ?`,
    )
      .bind(uid, selectedCard.id, month)
      .first<{ is_paid: number; paid_at: string | null; paid_amount_cents: number }>(),
    c.env.DB.prepare(
      'SELECT id, slug, name, color FROM user_accounts WHERE user_id = ? ORDER BY sort_order, id',
    )
      .bind(uid)
      .all<{ id: number; slug: string; name: string; color: string }>(),
  ]);

  const expenses = expensesRes.results;
  const totalCents = expenses.reduce((s, x) => s + Number(x.amount_cents || 0), 0);

  // Calcula saldo atual de cada conta do usuário para exibir saldo da conta vinculada e permitir pagar de qualquer conta
  const userAccounts = userAccsRes.results;
  const accountsWithBalances = await Promise.all(
    userAccounts.map(async (acc) => ({
      id: acc.id,
      account_id: acc.slug,
      name: acc.name,
      color: acc.color,
      initial_cents: 0,
      spent_cents: 0,
      current_cents: await computeAccountCurrentBalance(c.env.DB, uid, acc.slug, month),
    })),
  );

  const linkedAccount = accountsWithBalances.find((a) => a.account_id === selectedCard.account_id);
  const linkedAccountBalanceCents = linkedAccount
    ? linkedAccount.current_cents
    : await computeAccountCurrentBalance(c.env.DB, uid, selectedCard.account_id, month);
  const linkedAccountName = linkedAccount?.name ?? selectedCard.account_id.toUpperCase();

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

  const histMonths: string[] = [];
  for (let i = 5; i >= 0; i--) {
    histMonths.push(addMonthsYM(month, -i));
  }

  const nextMonthStr = addMonthsYM(month, 1);
  const closingDateInMonth = clampDayInMonth(month, selectedCard.closing_day);

  // Histórico (6 meses) + projeção do próximo mês + gastos pós-fechamento em 1 único DB.batch()
  const batchStmts: D1PreparedStatement[] = [
    ...histMonths.map((m) =>
      c.env.DB.prepare(
        `SELECT COALESCE(SUM(amount_cents), 0) AS total_cents
         FROM expenses
         WHERE user_id = ? AND payment_method = 'credit' AND credit_card_id = ? AND ${INVOICE_COND}`,
      ).bind(uid, selectedCard.id, ...invoiceBinds(m, selectedCard.closing_day)),
    ),
    c.env.DB.prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total FROM expenses
       WHERE user_id = ? AND payment_method = 'credit' AND credit_card_id = ? AND ${INVOICE_COND}`,
    ).bind(uid, selectedCard.id, ...invoiceBinds(nextMonthStr, selectedCard.closing_day)),
    c.env.DB.prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total FROM expenses
       WHERE user_id = ? AND payment_method = 'credit' AND credit_card_id = ?
         AND COALESCE(installment_total, 1) <= 1
         AND spent_on >= ? AND spent_on < ?`,
    ).bind(uid, selectedCard.id, closingDateInMonth, `${nextMonthStr}-01`),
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
  const afterClosingCents = postClosingRow?.total ?? 0;

  const selectedCardSummary = cardsSummary.find((cItem) => cItem.id === selectedCard.id) ?? {
    ...selectedCard,
    account_name: linkedAccountName,
  };

  return c.json({
    month,
    card: selectedCardSummary,
    cards: cardsSummary,
    accounts: accountsWithBalances,
    total_cents: totalCents,
    paid_amount_cents: paidAmountCents,
    remaining_cents: remainingCents,
    count: expenses.length,
    is_paid: isPaid,
    is_partial: paidAmountCents > 0 && remainingCents > 0,
    paid_at: invoice?.paid_at ?? null,
    linked_account_id: selectedCard.account_id,
    linked_account_name: linkedAccountName,
    linked_account_balance_cents: linkedAccountBalanceCents,
    nubank_balance_cents: linkedAccountBalanceCents,
    expenses,
    by_category: byCategory,
    history,
    cycle: {
      closing_day: selectedCard.closing_day,
      due_day: selectedCard.due_day,
      before_closing_cents: totalCents,
      after_closing_cents: afterClosingCents,
      next_month: nextMonthStr,
      next_month_scheduled_cents: nextProjRow?.total ?? 0,
    },
  });
});

creditCardRoutes.post('/credit-card/pay', async (c) => {
  const uid = c.get('userId');
  const data = await body(c);
  const month = str(data.month, 'mês')!;
  monthRange(month);

  const card = await resolveUserCreditCard(c.env.DB, uid, data.card_id);
  const payAccountId =
    typeof data.account_id === 'string' && data.account_id.trim()
      ? await resolveUserAccountSlug(c, data.account_id, uid)
      : await resolveUserAccountSlug(c, card.account_id, uid);

  const totalRow = await c.env.DB.prepare(
    `SELECT COALESCE(SUM(amount_cents), 0) AS total FROM expenses
     WHERE user_id = ? AND payment_method = 'credit' AND credit_card_id = ? AND ${INVOICE_COND}`,
  )
    .bind(uid, card.id, ...invoiceBinds(month, card.closing_day))
    .first<{ total: number }>();

  const totalCents = totalRow?.total ?? 0;
  if (totalCents <= 0) bad('Não há despesas neste cartão nesta fatura para pagar');

  const existing = await c.env.DB.prepare(
    `SELECT is_paid, paid_amount_cents FROM card_invoices WHERE user_id = ? AND credit_card_id = ? AND month = ?`,
  )
    .bind(uid, card.id, month)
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

  const accBalance = await c.env.DB.prepare(
    `SELECT id, month, initial_cents FROM account_balances
     WHERE user_id = ? AND account_id = ? AND month <= ?
     ORDER BY month DESC, updated_at DESC LIMIT 1`,
  )
    .bind(uid, payAccountId, month)
    .first<{ id: number; month: string; initial_cents: number }>();

  const balanceStmt = accBalance
    ? c.env.DB.prepare(
        `UPDATE account_balances SET initial_cents = ? WHERE id = ? AND user_id = ?`,
      ).bind(Math.max(0, accBalance.initial_cents - payCents), accBalance.id, uid)
    : c.env.DB.prepare(
        `INSERT INTO account_balances (user_id, month, account_id, initial_cents, updated_at)
         VALUES (?, ?, ?, 0, datetime('now'))`,
      ).bind(uid, month, payAccountId);

  await c.env.DB.batch([
    balanceStmt,
    c.env.DB.prepare(
      `INSERT INTO card_invoices (user_id, credit_card_id, month, is_paid, paid_at, paid_amount_cents)
       VALUES (?, ?, ?, ?, datetime('now'), ?)
       ON CONFLICT(user_id, credit_card_id, month)
       DO UPDATE SET is_paid = excluded.is_paid, paid_at = datetime('now'), paid_amount_cents = excluded.paid_amount_cents`,
    ).bind(uid, card.id, month, isPaid, newTotalPaid),
    c.env.DB.prepare(
      `INSERT INTO credit_card_payments (user_id, credit_card_id, card_name, invoice_month, account_id, amount_cents, is_partial, paid_on)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(uid, card.id, card.name, month, payAccountId, payCents, isPartialPayment, paidOn),
  ]);

  return c.json({
    ok: true,
    month,
    card_id: card.id,
    account_id: payAccountId,
    paid_now_cents: payCents,
    total_paid_cents: newTotalPaid,
    remaining_cents: Math.max(0, totalCents - newTotalPaid),
    is_paid: isPaid === 1,
  });
});

creditCardRoutes.get('/credit-card/payments', async (c) => {
  const uid = c.get('userId');
  const [start, end] = monthRange(c.req.query('month'));
  await ensureUserCreditCards(c.env.DB, uid);

  const { results } = await c.env.DB.prepare(
    `SELECT p.id, p.invoice_month, p.account_id, p.credit_card_id,
            COALESCE(NULLIF(p.card_name, ''), cc.name, '') AS card_name,
            p.amount_cents, p.is_partial, p.paid_on, p.created_at
     FROM credit_card_payments p
     LEFT JOIN credit_cards cc ON cc.id = p.credit_card_id AND cc.user_id = p.user_id
     WHERE p.user_id = ? AND p.paid_on >= ? AND p.paid_on < ?
     ORDER BY p.paid_on DESC, p.id DESC`,
  )
    .bind(uid, start, end)
    .all();

  return c.json(results);
});

creditCardRoutes.post('/credit-card/reopen', async (c) => {
  const uid = c.get('userId');
  const data = await body(c);
  const month = str(data.month, 'mês')!;
  monthRange(month);

  const card = await resolveUserCreditCard(c.env.DB, uid, data.card_id);

  const existing = await c.env.DB.prepare(
    `SELECT is_paid, paid_amount_cents FROM card_invoices WHERE user_id = ? AND credit_card_id = ? AND month = ?`,
  )
    .bind(uid, card.id, month)
    .first<{ is_paid: number; paid_amount_cents: number }>();

  if (!existing || (existing.paid_amount_cents || 0) <= 0) {
    bad('Nenhum pagamento registrado nesta fatura para desfazer');
  }

  const paidAmount = existing.paid_amount_cents || 0;

  // Restaura cada pagamento exatamente na conta de onde saiu
  const { results: paymentRows } = await c.env.DB.prepare(
    `SELECT account_id, SUM(amount_cents) AS total
     FROM credit_card_payments
     WHERE user_id = ? AND credit_card_id = ? AND invoice_month = ?
     GROUP BY account_id`,
  )
    .bind(uid, card.id, month)
    .all<{ account_id: string; total: number }>();

  const refunds =
    paymentRows.length > 0
      ? paymentRows
      : [{ account_id: card.account_id, total: paidAmount }];

  const stmts: D1PreparedStatement[] = [];
  for (const ref of refunds) {
    const accBalance = await c.env.DB.prepare(
      `SELECT id, initial_cents FROM account_balances
       WHERE user_id = ? AND account_id = ? AND month <= ?
       ORDER BY month DESC, updated_at DESC LIMIT 1`,
    )
      .bind(uid, ref.account_id, month)
      .first<{ id: number; initial_cents: number }>();

    if (accBalance) {
      stmts.push(
        c.env.DB.prepare(
          `UPDATE account_balances SET initial_cents = ? WHERE id = ? AND user_id = ?`,
        ).bind(accBalance.initial_cents + Number(ref.total || 0), accBalance.id, uid),
      );
    }
  }

  stmts.push(
    c.env.DB.prepare(
      `UPDATE card_invoices SET is_paid = 0, paid_at = NULL, paid_amount_cents = 0
       WHERE user_id = ? AND credit_card_id = ? AND month = ?`,
    ).bind(uid, card.id, month),
    c.env.DB.prepare(
      `DELETE FROM credit_card_payments WHERE user_id = ? AND credit_card_id = ? AND invoice_month = ?`,
    ).bind(uid, card.id, month),
  );

  await c.env.DB.batch(stmts);

  return c.json({ ok: true, month, card_id: card.id, restored_cents: paidAmount });
});
