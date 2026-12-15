import { Hono } from 'hono';
import type { AppEnv } from '../types';
import { findInvestmentCategory, isDate } from '../domain/finance';
import {
  bad,
  body,
  buildNewMonthBalanceInsert,
  cents,
  ensureInvestmentTables,
  ensureUserHasInvestmentCategory,
  guardUnique,
  idParam,
  resolveUserAccountSlug,
  str,
  validHexColor,
} from '../lib/http';

export const investmentsRoutes = new Hono<AppEnv>();

// ---------- investimentos ----------
investmentsRoutes.get('/investments', async (c) => {
  const uid = c.get('userId');
  await ensureInvestmentTables(c.env.DB);

  const [accRes, snapRes, withdrawRes, catRes] = await c.env.DB.batch([
    c.env.DB.prepare(
      'SELECT id, name, color, sort_order FROM investment_accounts WHERE user_id = ? ORDER BY sort_order, id',
    ).bind(uid),
    c.env.DB.prepare(
      'SELECT account_id, month, balance_cents, delta_cents FROM investment_snapshots WHERE user_id = ? ORDER BY month ASC',
    ).bind(uid),
    c.env.DB.prepare(
      `SELECT w.id, w.account_id, a.name AS account_name, a.color AS account_color,
              w.destination_account_id, w.amount_cents, w.month, w.withdrawn_on, w.note, w.inflow_id, w.created_at
       FROM investment_withdrawals w
       JOIN investment_accounts a ON a.id = w.account_id AND a.user_id = w.user_id
       WHERE w.user_id = ?
       ORDER BY w.withdrawn_on DESC, w.id DESC`,
    ).bind(uid),
    c.env.DB.prepare(
      `SELECT id, name, budget_cents, COALESCE(is_fixed, 1) AS is_fixed, COALESCE(icon, '') AS icon, COALESCE(is_investment, 0) AS is_investment
       FROM categories WHERE user_id = ? ORDER BY is_fixed DESC, sort_order, id`,
    ).bind(uid),
  ]);

  const accounts = accRes.results as { id: number; name: string; color: string; sort_order: number }[];
  const rawSnapshots = snapRes.results as { account_id: number; month: string; balance_cents: number; delta_cents: number }[];
  const withdrawals = withdrawRes.results as {
    id: number;
    account_id: number;
    account_name: string;
    account_color: string;
    destination_account_id: string;
    amount_cents: number;
    month: string;
    withdrawn_on: string;
    note: string;
    inflow_id: number | null;
    created_at: string;
  }[];
  const allCats = catRes.results as {
    id: number;
    name: string;
    budget_cents: number;
    is_fixed: number;
    icon: string;
    is_investment: number;
  }[];

  const withdrawMap = new Map<string, number>();
  for (const w of withdrawals) {
    const key = `${w.account_id}_${w.month}`;
    withdrawMap.set(key, (withdrawMap.get(key) ?? 0) + Number(w.amount_cents || 0));
  }

  const snapshots = rawSnapshots.map((s) => {
    const withdrawnCents = withdrawMap.get(`${s.account_id}_${s.month}`) ?? 0;
    const yieldCents = Number(s.delta_cents || 0) + withdrawnCents;
    return {
      ...s,
      withdrawn_cents: withdrawnCents,
      yield_cents: yieldCents,
    };
  });

  const linkedCat = findInvestmentCategory(allCats) ?? null;

  return c.json({
    accounts,
    snapshots,
    withdrawals,
    linked_category: linkedCat,
    categories: allCats,
  });
});

investmentsRoutes.post('/investments/link-category', async (c) => {
  const uid = c.get('userId');
  const data = await body(c);
  await ensureInvestmentTables(c.env.DB);

  if (data.create_default === true) {
    await c.env.DB.prepare('UPDATE categories SET is_investment = 0 WHERE user_id = ?').bind(uid).run();
    const cat = await ensureUserHasInvestmentCategory(c.env.DB, uid);
    if (cat) {
      await c.env.DB.prepare('UPDATE categories SET is_investment = 1 WHERE id = ? AND user_id = ?').bind(cat.id, uid).run();
    }
    return c.json({ ok: true, category: cat });
  }

  if (data.category_id === null || data.category_id === 0 || data.category_id === 'none') {
    await c.env.DB.prepare('UPDATE categories SET is_investment = -1 WHERE user_id = ?').bind(uid).run();
    return c.json({ ok: true, category: null });
  }

  const categoryId = idParam(String(data.category_id));
  const owned = await c.env.DB.prepare('SELECT id, name FROM categories WHERE id = ? AND user_id = ?')
    .bind(categoryId, uid)
    .first<{ id: number; name: string }>();
  if (!owned) bad('Categoria não encontrada', 404);

  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE categories SET is_investment = 0 WHERE user_id = ?').bind(uid),
    c.env.DB.prepare('UPDATE categories SET is_investment = 1 WHERE id = ? AND user_id = ?').bind(categoryId, uid),
  ]);

  return c.json({ ok: true, category: owned });
});

investmentsRoutes.post('/investments/snapshot', async (c) => {
  const data = await body(c);
  const uid = c.get('userId');
  const accountId = idParam(String(data.account_id));
  const month = str(data.month, 'mês')!;
  if (!/^\d{4}-\d{2}$/.test(month)) bad('Formato de mês inválido (use YYYY-MM)');

  await ensureUserHasInvestmentCategory(c.env.DB, uid);

  const ownedInvAccount = await c.env.DB.prepare(
    'SELECT id FROM investment_accounts WHERE id = ? AND user_id = ?',
  )
    .bind(accountId, uid)
    .first<{ id: number }>();

  if (!ownedInvAccount) {
    bad('Corretora de investimento não encontrada ou não pertence à sua conta', 403);
  }

  const balance = cents(data.balance_cents, 'saldo')!;

  const prevSnap = await c.env.DB.prepare(
    `SELECT balance_cents FROM investment_snapshots
     WHERE user_id = ? AND account_id = ? AND month < ?
     ORDER BY month DESC LIMIT 1`,
  )
    .bind(uid, accountId, month)
    .first<{ balance_cents: number }>();

  const withdrawRow = await c.env.DB.prepare(
    `SELECT COALESCE(SUM(amount_cents), 0) AS withdrawn_cents
     FROM investment_withdrawals
     WHERE user_id = ? AND account_id = ? AND month = ?`,
  )
    .bind(uid, accountId, month)
    .first<{ withdrawn_cents: number }>();
  const withdrawnInMonth = Number(withdrawRow?.withdrawn_cents ?? 0);

  let delta: number;
  if (data.is_initial === true) {
    delta = -withdrawnInMonth;
  } else if (prevSnap) {
    delta = balance - prevSnap.balance_cents;
  } else if (typeof data.delta_cents === 'number' && Number.isInteger(data.delta_cents) && Math.abs(data.delta_cents) <= 1_000_000_000) {
    delta = data.delta_cents;
  } else {
    delta = 0;
  }

  await c.env.DB.prepare(
    `INSERT INTO investment_snapshots (user_id, account_id, month, balance_cents, delta_cents)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id, account_id, month) DO UPDATE SET
       balance_cents = excluded.balance_cents,
       delta_cents = excluded.delta_cents`,
  )
    .bind(uid, accountId, month, balance, delta)
    .run();

  return c.json({
    ok: true,
    balance_cents: balance,
    delta_cents: delta,
    withdrawn_cents: withdrawnInMonth,
    yield_cents: delta + withdrawnInMonth,
  });
});

investmentsRoutes.post('/investments/redeem', async (c) => {
  const data = await body(c);
  const uid = c.get('userId');
  const accountId = idParam(String(data.account_id));
  const amount = cents(data.amount_cents, 'valor de resgate', { min: 1 })!;
  const note = str(data.note ?? '', 'observação', { required: false, max: 140 }) ?? '';

  const dateParam = typeof data.date === 'string' && isDate(data.date)
    ? data.date
    : new Date().toISOString().slice(0, 10);

  await ensureUserHasInvestmentCategory(c.env.DB, uid);

  const invAccount = await c.env.DB.prepare(
    'SELECT id, name FROM investment_accounts WHERE id = ? AND user_id = ?',
  )
    .bind(accountId, uid)
    .first<{ id: number; name: string }>();

  if (!invAccount) bad('Corretora de investimento não encontrada', 404);

  const targetMonth =
    typeof data.month === 'string' && /^\d{4}-\d{2}$/.test(data.month)
      ? data.month
      : dateParam.slice(0, 7);

  const currentMonthSnap = await c.env.DB.prepare(
    `SELECT month, balance_cents, delta_cents FROM investment_snapshots
     WHERE user_id = ? AND account_id = ? AND month = ?`,
  )
    .bind(uid, accountId, targetMonth)
    .first<{ month: string; balance_cents: number; delta_cents: number }>();

  let baseBalance = 0;
  let baseDelta = 0;

  if (currentMonthSnap) {
    baseBalance = currentMonthSnap.balance_cents;
    baseDelta = currentMonthSnap.delta_cents;
  } else {
    const prevSnap = await c.env.DB.prepare(
      `SELECT month, balance_cents FROM investment_snapshots
       WHERE user_id = ? AND account_id = ? AND month < ?
       ORDER BY month DESC LIMIT 1`,
    )
      .bind(uid, accountId, targetMonth)
      .first<{ month: string; balance_cents: number }>();

    if (prevSnap) {
      baseBalance = prevSnap.balance_cents;
      baseDelta = 0;
    } else {
      const latestAny = await c.env.DB.prepare(
        `SELECT month, balance_cents FROM investment_snapshots
         WHERE user_id = ? AND account_id = ?
         ORDER BY month DESC LIMIT 1`,
      )
        .bind(uid, accountId)
        .first<{ month: string; balance_cents: number }>();
      baseBalance = latestAny?.balance_cents ?? 0;
      baseDelta = 0;
    }
  }

  if (baseBalance <= 0) {
    bad(`A corretora ${invAccount.name} não possui saldo disponível para saque`, 400);
  }

  if (amount > baseBalance) {
    bad(
      `O valor a sacar (R$ ${(amount / 100).toFixed(2).replace('.', ',')}) é maior que o valor íntegro disponível na corretora ${invAccount.name} (R$ ${(baseBalance / 100).toFixed(2).replace('.', ',')})`,
      400,
    );
  }

  const newBalance = baseBalance - amount;
  const newDelta = baseDelta - amount;

  const destAccountId = await resolveUserAccountSlug(c, data.destination_account_id ?? 'nubank', uid);
  const destMonth = dateParam.slice(0, 7);

  const destBal = await c.env.DB.prepare(
    `SELECT id, initial_cents FROM account_balances
     WHERE user_id = ? AND account_id = ? AND month = ?`,
  )
    .bind(uid, destAccountId, destMonth)
    .first<{ id: number; initial_cents: number }>();

  let destBalanceStmt: D1PreparedStatement;
  if (destBal) {
    destBalanceStmt = c.env.DB.prepare(
      `UPDATE account_balances SET initial_cents = initial_cents + ? WHERE id = ? AND user_id = ?`,
    ).bind(amount, destBal.id, uid);
  } else {
    destBalanceStmt = await buildNewMonthBalanceInsert(c.env.DB, uid, destAccountId, destMonth, amount);
  }

  const inflowDesc = note
    ? `Saque Investimento (${invAccount.name}) - ${note}`
    : `Saque Investimento - ${invAccount.name}`;

  const createdInflow = await c.env.DB.prepare(
    `INSERT INTO inflows (user_id, account_id, amount_cents, description, received_on)
     VALUES (?, ?, ?, ?, ?)
     RETURNING id`,
  )
    .bind(uid, destAccountId, amount, inflowDesc, dateParam)
    .first<{ id: number }>();

  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO investment_snapshots (user_id, account_id, month, balance_cents, delta_cents)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id, account_id, month) DO UPDATE SET
         balance_cents = excluded.balance_cents,
         delta_cents = excluded.delta_cents`,
    ).bind(uid, accountId, targetMonth, newBalance, newDelta),
    c.env.DB.prepare(
      `UPDATE investment_snapshots
       SET balance_cents = MAX(0, balance_cents - ?)
       WHERE user_id = ? AND account_id = ? AND month > ?`,
    ).bind(amount, uid, accountId, targetMonth),
    destBalanceStmt,
    c.env.DB.prepare(
      `INSERT INTO investment_withdrawals (user_id, account_id, destination_account_id, amount_cents, month, withdrawn_on, note, inflow_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(uid, accountId, destAccountId, amount, targetMonth, dateParam, note, createdInflow?.id ?? null),
  ]);

  return c.json({
    ok: true,
    account_id: accountId,
    account_name: invAccount.name,
    destination_account: destAccountId,
    redeemed_cents: amount,
    new_balance_cents: newBalance,
    month: targetMonth,
  });
});

investmentsRoutes.delete('/investments/withdrawals/:id', async (c) => {
  const uid = c.get('userId');
  const id = idParam(c.req.param('id'));
  await ensureInvestmentTables(c.env.DB);

  const withdrawal = await c.env.DB.prepare(
    `SELECT id, account_id, destination_account_id, amount_cents, month, withdrawn_on, inflow_id
     FROM investment_withdrawals
     WHERE id = ? AND user_id = ?`,
  )
    .bind(id, uid)
    .first<{
      id: number;
      account_id: number;
      destination_account_id: string;
      amount_cents: number;
      month: string;
      withdrawn_on: string;
      inflow_id: number | null;
    }>();

  if (!withdrawal) bad('Registro de saque não encontrado', 404);

  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `UPDATE investment_snapshots
       SET balance_cents = balance_cents + ?, delta_cents = delta_cents + ?
       WHERE user_id = ? AND account_id = ? AND month = ?`,
    ).bind(withdrawal.amount_cents, withdrawal.amount_cents, uid, withdrawal.account_id, withdrawal.month),
    c.env.DB.prepare(
      `UPDATE investment_snapshots
       SET balance_cents = balance_cents + ?
       WHERE user_id = ? AND account_id = ? AND month > ?`,
    ).bind(withdrawal.amount_cents, uid, withdrawal.account_id, withdrawal.month),
    c.env.DB.prepare('DELETE FROM investment_withdrawals WHERE id = ? AND user_id = ?').bind(id, uid),
  ];

  if (withdrawal.inflow_id) {
    const existingInf = await c.env.DB.prepare(
      `SELECT id, account_id, COALESCE(reference_month, substr(received_on, 1, 7)) AS ref_month
       FROM inflows WHERE id = ? AND user_id = ?`,
    )
      .bind(withdrawal.inflow_id, uid)
      .first<{ id: number; account_id: string; ref_month: string }>();
    if (existingInf) {
      stmts.push(
        c.env.DB.prepare(
          `UPDATE account_balances SET initial_cents = MAX(0, initial_cents - ?)
           WHERE user_id = ? AND account_id = ? AND month = ?`,
        ).bind(withdrawal.amount_cents, uid, existingInf.account_id, existingInf.ref_month),
        c.env.DB.prepare('DELETE FROM inflows WHERE id = ? AND user_id = ?').bind(existingInf.id, uid),
      );
    }
  }

  await c.env.DB.batch(stmts);
  return c.json({ ok: true });
});

investmentsRoutes.post('/investments/accounts', async (c) => {
  const data = await body(c);
  const uid = c.get('userId');
  const name = str(data.name, 'nome')!.toUpperCase();
  const color = validHexColor(data.color, '#10b981');
  const initialBalance =
    data.initial_balance_cents !== undefined
      ? cents(data.initial_balance_cents, 'saldo inicial', { required: false })
      : null;

  const row = await guardUnique(() =>
    c.env.DB.prepare(
      `INSERT INTO investment_accounts (user_id, name, color, sort_order)
       VALUES (?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM investment_accounts WHERE user_id = ?))
       RETURNING id, name, color, sort_order`,
    )
      .bind(uid, name, color, uid)
      .first<{ id: number; name: string; color: string; sort_order: number }>(),
  );

  if (row && initialBalance && initialBalance > 0) {
    const now = new Date();
    const currY = now.getUTCFullYear();
    const currM = now.getUTCMonth() + 1;
    const currMonthStr = `${currY}-${String(currM).padStart(2, '0')}`;
    const prevDate = new Date(Date.UTC(currY, currM - 2, 1));
    const prevMonthStr = `${prevDate.getUTCFullYear()}-${String(prevDate.getUTCMonth() + 1).padStart(2, '0')}`;

    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT OR IGNORE INTO investment_snapshots (user_id, account_id, month, balance_cents, delta_cents)
         VALUES (?, ?, ?, ?, 0)`,
      ).bind(uid, row.id, prevMonthStr, initialBalance),
      c.env.DB.prepare(
        `INSERT OR IGNORE INTO investment_snapshots (user_id, account_id, month, balance_cents, delta_cents)
         VALUES (?, ?, ?, ?, 0)`,
      ).bind(uid, row.id, currMonthStr, initialBalance),
    ]);
  }

  return c.json(row, 201);
});

investmentsRoutes.put('/investments/accounts/:id', async (c) => {
  const uid = c.get('userId');
  const id = idParam(c.req.param('id'));
  const data = await body(c);
  const name = str(data.name, 'nome', { required: false })?.toUpperCase();
  const color = data.color !== undefined ? validHexColor(data.color) : null;

  const row = await c.env.DB.prepare(
    `UPDATE investment_accounts SET name = COALESCE(?, name), color = COALESCE(?, color)
     WHERE id = ? AND user_id = ?
     RETURNING id, name, color, sort_order`,
  )
    .bind(name ?? null, color, id, uid)
    .first();

  if (!row) bad('Corretora não encontrada', 404);
  return c.json(row);
});

investmentsRoutes.delete('/investments/accounts/:id', async (c) => {
  const uid = c.get('userId');
  const id = idParam(c.req.param('id'));

  const acc = await c.env.DB.prepare('SELECT id FROM investment_accounts WHERE id = ? AND user_id = ?')
    .bind(id, uid)
    .first();

  if (!acc) bad('Corretora não encontrada', 404);

  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM investment_withdrawals WHERE account_id = ? AND user_id = ?').bind(id, uid),
    c.env.DB.prepare('DELETE FROM investment_snapshots WHERE account_id = ? AND user_id = ?').bind(id, uid),
    c.env.DB.prepare('DELETE FROM investment_accounts WHERE id = ? AND user_id = ?').bind(id, uid),
  ]);

  return c.json({ ok: true });
});
