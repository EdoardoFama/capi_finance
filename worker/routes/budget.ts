import { Hono } from 'hono';
import type { AppEnv } from '../types';
import { addMonthsYM } from '../domain/finance';
import {
  assertCategory,
  bad,
  body,
  cents,
  ensureMonthlyBudgetTables,
  guardUnique,
  idParam,
  str,
} from '../lib/http';

export const budgetRoutes = new Hono<AppEnv>();

// ---------- ganhos (incomes) ----------
budgetRoutes.get('/incomes', async (c) => {
  const uid = c.get('userId');
  const month = c.req.query('month');
  await ensureMonthlyBudgetTables(c.env.DB);

  if (month && /^\d{4}-\d{2}$/.test(month)) {
    const { results } = await c.env.DB.prepare(
      `SELECT
        i.id, i.name,
        COALESCE(
          (SELECT ima.amount_cents FROM income_monthly_amounts ima
           WHERE ima.user_id = i.user_id AND ima.income_id = i.id AND ima.month <= ?
           ORDER BY ima.month DESC LIMIT 1),
          i.amount_cents
        ) AS amount_cents,
        (SELECT ima.amount_cents FROM income_monthly_amounts ima
         WHERE ima.user_id = i.user_id AND ima.income_id = i.id AND ima.month = ?) AS current_month_amount_cents,
        i.sort_order
       FROM incomes i
       WHERE i.user_id = ?
       ORDER BY i.sort_order, i.id`,
    )
      .bind(month, month, uid)
      .all();
    return c.json(results);
  }

  const { results } = await c.env.DB.prepare(
    'SELECT id, name, amount_cents, sort_order FROM incomes WHERE user_id = ? ORDER BY sort_order, id',
  )
    .bind(uid)
    .all();
  return c.json(results);
});

budgetRoutes.post('/incomes', async (c) => {
  const data = await body(c);
  const name = str(data.name, 'nome')!;
  const amount = cents(data.amount_cents, 'valor')!;
  const month = typeof data.month === 'string' && /^\d{4}-\d{2}$/.test(data.month) ? data.month : null;
  const uid = c.get('userId');
  await ensureMonthlyBudgetTables(c.env.DB);

  const row = await guardUnique(() =>
    c.env.DB.prepare(
      `INSERT INTO incomes (user_id, name, amount_cents, sort_order)
       VALUES (?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM incomes WHERE user_id = ?))
       RETURNING id, name, amount_cents, sort_order`,
    )
      .bind(uid, name, amount, uid)
      .first<{ id: number; name: string; amount_cents: number; sort_order: number }>(),
  );

  if (row && month) {
    await c.env.DB.prepare(
      `INSERT INTO income_monthly_amounts (user_id, income_id, month, amount_cents, updated_at)
       VALUES (?, ?, ?, ?, datetime('now'))
       ON CONFLICT(user_id, income_id, month)
       DO UPDATE SET amount_cents = excluded.amount_cents, updated_at = datetime('now')`,
    ).bind(uid, row.id, month, amount).run();
  }

  return c.json(row, 201);
});

budgetRoutes.put('/incomes/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  const data = await body(c);
  const name = str(data.name, 'nome', { required: false });
  const amount = cents(data.amount_cents, 'valor', { required: false });
  const month = typeof data.month === 'string' && /^\d{4}-\d{2}$/.test(data.month) ? data.month : (c.req.query('month') || null);
  const uid = c.get('userId');
  await ensureMonthlyBudgetTables(c.env.DB);

  if (month && amount !== null && amount !== undefined) {
    await c.env.DB.prepare(
      `INSERT INTO income_monthly_amounts (user_id, income_id, month, amount_cents, updated_at)
       VALUES (?, ?, ?, ?, datetime('now'))
       ON CONFLICT(user_id, income_id, month)
       DO UPDATE SET amount_cents = excluded.amount_cents, updated_at = datetime('now')`,
    ).bind(uid, id, month, amount).run();
  }

  const row = await guardUnique(() =>
    c.env.DB.prepare(
      `UPDATE incomes SET name = COALESCE(?, name), amount_cents = COALESCE(?, amount_cents)
       WHERE id = ? AND user_id = ? RETURNING id, name, amount_cents, sort_order`,
    )
      .bind(name ?? null, month ? null : (amount ?? null), id, uid)
      .first(),
  );
  if (!row) bad('Ganho não encontrado', 404);

  if (month) {
    const effective = await c.env.DB.prepare(
      `SELECT
        i.id, i.name,
        COALESCE(
          (SELECT ima.amount_cents FROM income_monthly_amounts ima
           WHERE ima.user_id = i.user_id AND ima.income_id = i.id AND ima.month <= ?
           ORDER BY ima.month DESC LIMIT 1),
          i.amount_cents
        ) AS amount_cents,
        (SELECT ima.amount_cents FROM income_monthly_amounts ima
         WHERE ima.user_id = i.user_id AND ima.income_id = i.id AND ima.month = ?) AS current_month_amount_cents,
        i.sort_order
       FROM incomes i WHERE i.id = ? AND i.user_id = ?`,
    ).bind(month, month, id, uid).first();
    return c.json(effective ?? row);
  }

  return c.json(row);
});

budgetRoutes.delete('/incomes/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  await c.env.DB.prepare('DELETE FROM incomes WHERE id = ? AND user_id = ?').bind(id, c.get('userId')).run();
  return c.json({ ok: true });
});

// ---------- categorias / gastos previstos ----------
budgetRoutes.get('/categories', async (c) => {
  const uid = c.get('userId');
  const month = c.req.query('month');
  await ensureMonthlyBudgetTables(c.env.DB);

  if (month && /^\d{4}-\d{2}$/.test(month)) {
    const { results } = await c.env.DB.prepare(
      `SELECT
        c.id, c.name,
        COALESCE(
          (SELECT cmb.budget_cents FROM category_monthly_budgets cmb
           WHERE cmb.user_id = c.user_id AND cmb.category_id = c.id AND cmb.month <= ?
           ORDER BY cmb.month DESC LIMIT 1),
          c.budget_cents
        ) AS budget_cents,
        (SELECT cmb.budget_cents FROM category_monthly_budgets cmb
         WHERE cmb.user_id = c.user_id AND cmb.category_id = c.id AND cmb.month = ?) AS current_month_budget_cents,
        c.note, c.sort_order, COALESCE(c.is_fixed, 1) AS is_fixed, COALESCE(c.icon, '') AS icon
       FROM categories c
       WHERE c.user_id = ?
       ORDER BY c.is_fixed DESC, c.sort_order, c.id`,
    )
      .bind(month, month, uid)
      .all();
    return c.json(results);
  }

  const { results } = await c.env.DB.prepare(
    "SELECT id, name, budget_cents, note, sort_order, COALESCE(is_fixed, 1) AS is_fixed, COALESCE(icon, '') AS icon FROM categories WHERE user_id = ? ORDER BY is_fixed DESC, sort_order, id",
  )
    .bind(uid)
    .all();
  return c.json(results);
});

budgetRoutes.post('/categories', async (c) => {
  const data = await body(c);
  const name = str(data.name, 'nome')!;
  const budget = cents(data.budget_cents, 'valor')!;
  const note = str(data.note ?? '', 'observação', { required: false, max: 200 }) ?? '';
  const icon = str(data.icon ?? '', 'ícone', { required: false, max: 16 }) ?? '';
  const isFixed = data.is_fixed === 0 || data.is_fixed === false ? 0 : 1;
  const month = typeof data.month === 'string' && /^\d{4}-\d{2}$/.test(data.month) ? data.month : null;
  const uid = c.get('userId');
  await ensureMonthlyBudgetTables(c.env.DB);

  const row = await guardUnique(() =>
    c.env.DB.prepare(
      `INSERT INTO categories (user_id, name, budget_cents, note, sort_order, is_fixed, icon)
       VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM categories WHERE user_id = ?), ?, ?)
       RETURNING id, name, budget_cents, note, sort_order, is_fixed, icon`,
    )
      .bind(uid, name, budget, note, uid, isFixed, icon)
      .first<{ id: number; name: string; budget_cents: number; note: string; sort_order: number; is_fixed: number; icon: string }>(),
  );

  if (row && month) {
    await c.env.DB.prepare(
      `INSERT INTO category_monthly_budgets (user_id, category_id, month, budget_cents, updated_at)
       VALUES (?, ?, ?, ?, datetime('now'))
       ON CONFLICT(user_id, category_id, month)
       DO UPDATE SET budget_cents = excluded.budget_cents, updated_at = datetime('now')`,
    ).bind(uid, row.id, month, budget).run();
  }

  return c.json(row, 201);
});

budgetRoutes.post('/categories/reorder', async (c) => {
  const uid = c.get('userId');
  const data = await body(c);
  const orderedIds = Array.isArray(data.ordered_ids)
    ? data.ordered_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : [];
  if (orderedIds.length === 0) bad('Lista de categorias inválida');

  const stmts = orderedIds.map((catId, idx) =>
    c.env.DB.prepare('UPDATE categories SET sort_order = ? WHERE id = ? AND user_id = ?').bind(
      idx + 1,
      catId,
      uid,
    ),
  );
  await c.env.DB.batch(stmts);
  return c.json({ ok: true });
});

budgetRoutes.put('/categories/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  const data = await body(c);
  const name = str(data.name, 'nome', { required: false });
  const budget = cents(data.budget_cents, 'valor', { required: false });
  const note = str(data.note, 'observação', { required: false, max: 200 });
  const icon = str(data.icon, 'ícone', { required: false, max: 16 });
  const isFixed = data.is_fixed !== undefined ? (data.is_fixed ? 1 : 0) : null;
  const month = typeof data.month === 'string' && /^\d{4}-\d{2}$/.test(data.month) ? data.month : (c.req.query('month') || null);
  const uid = c.get('userId');
  await ensureMonthlyBudgetTables(c.env.DB);

  if (month && budget !== null && budget !== undefined) {
    await c.env.DB.prepare(
      `INSERT INTO category_monthly_budgets (user_id, category_id, month, budget_cents, updated_at)
       VALUES (?, ?, ?, ?, datetime('now'))
       ON CONFLICT(user_id, category_id, month)
       DO UPDATE SET budget_cents = excluded.budget_cents, updated_at = datetime('now')`,
    ).bind(uid, id, month, budget).run();
  }

  const row = await guardUnique(() =>
    c.env.DB.prepare(
      `UPDATE categories SET name = COALESCE(?, name), budget_cents = COALESCE(?, budget_cents),
       note = COALESCE(?, note), is_fixed = COALESCE(?, is_fixed), icon = COALESCE(?, icon)
       WHERE id = ? AND user_id = ?
       RETURNING id, name, budget_cents, note, sort_order, is_fixed, icon`,
    )
      .bind(name ?? null, month ? null : (budget ?? null), note ?? null, isFixed, icon ?? null, id, uid)
      .first(),
  );
  if (!row) bad('Categoria não encontrada', 404);

  if (month) {
    const effective = await c.env.DB.prepare(
      `SELECT
        c.id, c.name,
        COALESCE(
          (SELECT cmb.budget_cents FROM category_monthly_budgets cmb
           WHERE cmb.user_id = c.user_id AND cmb.category_id = c.id AND cmb.month <= ?
           ORDER BY cmb.month DESC LIMIT 1),
          c.budget_cents
        ) AS budget_cents,
        (SELECT cmb.budget_cents FROM category_monthly_budgets cmb
         WHERE cmb.user_id = c.user_id AND cmb.category_id = c.id AND cmb.month = ?) AS current_month_budget_cents,
        c.note, c.sort_order, COALESCE(c.is_fixed, 1) AS is_fixed, COALESCE(c.icon, '') AS icon
       FROM categories c WHERE c.id = ? AND c.user_id = ?`,
    ).bind(month, month, id, uid).first();
    return c.json(effective ?? row);
  }

  return c.json(row);
});

// ---------- replicação e cópia de orçamentos e ganhos ----------
budgetRoutes.post('/budget/replicate', async (c) => {
  const uid = c.get('userId');
  const data = await body(c);
  const fromMonth = str(data.from_month, 'mês de origem')!;
  const toMonths: string[] = [];

  if (Array.isArray(data.to_months)) {
    for (const m of data.to_months) {
      if (typeof m === 'string' && /^\d{4}-\d{2}$/.test(m)) toMonths.push(m);
    }
  } else {
    const count = Math.min(24, Math.max(1, Number(data.months_count || 1)));
    const [y, m] = fromMonth.split('-').map(Number);
    for (let i = 1; i <= count; i++) {
      const nextDate = new Date(y, m - 1 + i, 1);
      toMonths.push(`${nextDate.getFullYear()}-${String(nextDate.getMonth() + 1).padStart(2, '0')}`);
    }
  }

  if (toMonths.length === 0) bad('Nenhum mês de destino informado');

  await ensureMonthlyBudgetTables(c.env.DB);

  const { results: activeCats } = await c.env.DB.prepare(
    `SELECT c.id,
       COALESCE(
         (SELECT cmb.budget_cents FROM category_monthly_budgets cmb
          WHERE cmb.user_id = c.user_id AND cmb.category_id = c.id AND cmb.month <= ?
          ORDER BY cmb.month DESC LIMIT 1),
         c.budget_cents
       ) AS budget_cents
     FROM categories c WHERE c.user_id = ?`,
  ).bind(fromMonth, uid).all<{ id: number; budget_cents: number }>();

  const { results: activeIncomes } = await c.env.DB.prepare(
    `SELECT i.id,
       COALESCE(
         (SELECT ima.amount_cents FROM income_monthly_amounts ima
          WHERE ima.user_id = i.user_id AND ima.income_id = i.id AND ima.month <= ?
          ORDER BY ima.month DESC LIMIT 1),
         i.amount_cents
       ) AS amount_cents
     FROM incomes i WHERE i.user_id = ?`,
  ).bind(fromMonth, uid).all<{ id: number; amount_cents: number }>();

  const stmts: D1PreparedStatement[] = [];
  for (const targetMonth of toMonths) {
    for (const cat of activeCats) {
      stmts.push(
        c.env.DB.prepare(
          `INSERT INTO category_monthly_budgets (user_id, category_id, month, budget_cents, updated_at)
           VALUES (?, ?, ?, ?, datetime('now'))
           ON CONFLICT(user_id, category_id, month)
           DO UPDATE SET budget_cents = excluded.budget_cents, updated_at = datetime('now')`,
        ).bind(uid, cat.id, targetMonth, cat.budget_cents),
      );
    }
    for (const inc of activeIncomes) {
      stmts.push(
        c.env.DB.prepare(
          `INSERT INTO income_monthly_amounts (user_id, income_id, month, amount_cents, updated_at)
           VALUES (?, ?, ?, ?, datetime('now'))
           ON CONFLICT(user_id, income_id, month)
           DO UPDATE SET amount_cents = excluded.amount_cents, updated_at = datetime('now')`,
        ).bind(uid, inc.id, targetMonth, inc.amount_cents),
      );
    }
  }

  for (let i = 0; i < stmts.length; i += 100) {
    await c.env.DB.batch(stmts.slice(i, i + 100));
  }

  return c.json({ ok: true, replicated_months: toMonths });
});

budgetRoutes.post('/budget/copy-previous', async (c) => {
  const uid = c.get('userId');
  const data = await body(c);
  const targetMonth = str(data.target_month, 'mês de destino')!;
  const [y, m] = targetMonth.split('-').map(Number);
  const prevDate = new Date(y, m - 2, 1);
  const prevMonth = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, '0')}`;

  await ensureMonthlyBudgetTables(c.env.DB);

  const { results: prevCats } = await c.env.DB.prepare(
    `SELECT c.id,
       COALESCE(
         (SELECT cmb.budget_cents FROM category_monthly_budgets cmb
          WHERE cmb.user_id = c.user_id AND cmb.category_id = c.id AND cmb.month <= ?
          ORDER BY cmb.month DESC LIMIT 1),
         c.budget_cents
       ) AS budget_cents
     FROM categories c WHERE c.user_id = ?`,
  ).bind(prevMonth, uid).all<{ id: number; budget_cents: number }>();

  const { results: prevIncomes } = await c.env.DB.prepare(
    `SELECT i.id,
       COALESCE(
         (SELECT ima.amount_cents FROM income_monthly_amounts ima
          WHERE ima.user_id = i.user_id AND ima.income_id = i.id AND ima.month <= ?
          ORDER BY ima.month DESC LIMIT 1),
         i.amount_cents
       ) AS amount_cents
     FROM incomes i WHERE i.user_id = ?`,
  ).bind(prevMonth, uid).all<{ id: number; amount_cents: number }>();

  const stmts: D1PreparedStatement[] = [];
  for (const cat of prevCats) {
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO category_monthly_budgets (user_id, category_id, month, budget_cents, updated_at)
         VALUES (?, ?, ?, ?, datetime('now'))
         ON CONFLICT(user_id, category_id, month)
         DO UPDATE SET budget_cents = excluded.budget_cents, updated_at = datetime('now')`,
      ).bind(uid, cat.id, targetMonth, cat.budget_cents),
    );
  }
  for (const inc of prevIncomes) {
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO income_monthly_amounts (user_id, income_id, month, amount_cents, updated_at)
         VALUES (?, ?, ?, ?, datetime('now'))
         ON CONFLICT(user_id, income_id, month)
         DO UPDATE SET amount_cents = excluded.amount_cents, updated_at = datetime('now')`,
      ).bind(uid, inc.id, targetMonth, inc.amount_cents),
    );
  }

  for (let i = 0; i < stmts.length; i += 100) {
    await c.env.DB.batch(stmts.slice(i, i + 100));
  }

  return c.json({ ok: true, target_month: targetMonth, from_month: prevMonth });
});

budgetRoutes.delete('/categories/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  const uid = c.get('userId');
  const used = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM expenses WHERE category_id = ? AND user_id = ?')
    .bind(id, uid)
    .first<{ n: number }>();
  if (used && used.n > 0) {
    bad(`Essa categoria tem ${used.n} lançamento(s). Exclua os lançamentos antes.`, 409);
  }
  await c.env.DB.prepare('DELETE FROM categories WHERE id = ? AND user_id = ?').bind(id, uid).run();
  return c.json({ ok: true });
});

budgetRoutes.post('/categories/:id/check', async (c) => {
  const catId = idParam(c.req.param('id'));
  const uid = c.get('userId');
  const data = await body(c);
  const month = str(data.month, 'mês')!;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) bad('Mês inválido (use YYYY-MM)');

  await assertCategory(c, catId, uid);

  const existing = await c.env.DB.prepare(
    'SELECT is_checked, COALESCE(is_unlocked, 0) AS is_unlocked FROM category_month_checks WHERE user_id = ? AND category_id = ? AND month = ?',
  )
    .bind(uid, catId, month)
    .first<{ is_checked: number; is_unlocked: number }>();

  const nextChecked =
    data.is_checked !== undefined
      ? data.is_checked === true || data.is_checked === 1
        ? 1
        : 0
      : existing?.is_checked ?? 0;

  const nextUnlocked =
    data.is_unlocked !== undefined
      ? data.is_unlocked === true || data.is_unlocked === 1
        ? 1
        : 0
      : existing?.is_unlocked ?? 0;

  await c.env.DB.prepare(
    `INSERT INTO category_month_checks (user_id, category_id, month, is_checked, is_unlocked, updated_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT (user_id, category_id, month) DO UPDATE SET
       is_checked = excluded.is_checked,
       is_unlocked = excluded.is_unlocked,
       updated_at = datetime('now')`,
  )
    .bind(uid, catId, month, nextChecked, nextUnlocked)
    .run();

  return c.json({
    ok: true,
    category_id: catId,
    month,
    is_checked: nextChecked === 1,
    is_unlocked: nextUnlocked === 1,
  });
});

