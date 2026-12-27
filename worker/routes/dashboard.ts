import { Hono } from 'hono';
import type { AppEnv } from '../types';
import {
  CARD_INVOICE_COND,
  cardInvoiceBinds,
  computeInvestmentNetCategoryCents,
  findInvestmentCategory,
  monthRange,
} from '../domain/finance';
import {
  EXPENSE_SELECT,
  bad,
  body,
  cents,
  ensureInvestmentTables,
  ensureMonthlyBudgetTables,
  ensureUserCreditCards,
  ensureUserHasInvestmentCategory,
  ensureWebhookRulesTables,
  idParam,
  str,
  validHexColor,
} from '../lib/http';

export const dashboardRoutes = new Hono<AppEnv>();

// ---------- dashboard ----------
dashboardRoutes.get('/dashboard', async (c) => {
  const month = c.req.query('month') || new Date().toISOString().slice(0, 7);
  const [start, end] = monthRange(month);
  const uid = c.get('userId');

  const [, , , creditCards] = await Promise.all([
    ensureMonthlyBudgetTables(c.env.DB),
    ensureInvestmentTables(c.env.DB),
    ensureWebhookRulesTables(c.env.DB),
    ensureUserCreditCards(c.env.DB, uid),
  ]);

  const [cats, inc, invSnapAgg, invWithdrawAgg] = await c.env.DB.batch<Record<string, number | string>>([
    c.env.DB.prepare(
      `SELECT c.id, c.name,
              COALESCE(
                (SELECT cmb.budget_cents FROM category_monthly_budgets cmb
                 WHERE cmb.user_id = c.user_id AND cmb.category_id = c.id AND cmb.month <= ?
                 ORDER BY cmb.month DESC LIMIT 1),
                c.budget_cents
              ) AS budget_cents,
              c.note, c.sort_order, COALESCE(c.is_fixed, 1) AS is_fixed,
              COALESCE(c.icon, '') AS icon,
              COALESCE(c.is_investment, 0) AS is_investment,
              COALESCE(SUM(e.amount_cents), 0) AS spent_cents, COUNT(e.id) AS count
       FROM categories c
       LEFT JOIN expenses e ON e.category_id = c.id AND e.user_id = c.user_id AND COALESCE(e.reference_month, substr(e.spent_on, 1, 7)) = ?
       WHERE c.user_id = ?
       GROUP BY c.id ORDER BY c.is_fixed DESC, c.sort_order, c.id`,
    ).bind(month, month, uid),
    c.env.DB.prepare(
      `SELECT COALESCE(SUM(
         COALESCE(
           (SELECT ima.amount_cents FROM income_monthly_amounts ima
            WHERE ima.user_id = i.user_id AND ima.income_id = i.id AND ima.month <= ?
            ORDER BY ima.month DESC LIMIT 1),
           i.amount_cents
         )
       ), 0) AS total FROM incomes i WHERE i.user_id = ?`,
    ).bind(month, uid),
    c.env.DB.prepare(
      `SELECT COALESCE(SUM(delta_cents), 0) AS net_delta_cents
       FROM investment_snapshots
       WHERE user_id = ? AND month = ?`,
    ).bind(uid, month),
    c.env.DB.prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS withdrawn_cents
       FROM investment_withdrawals
       WHERE user_id = ? AND month = ?`,
    ).bind(uid, month),
  ]);

  // Cálculo da valorização bruta vs saques de investimentos no mês
  const invNetDeltaRaw = Number(invSnapAgg.results[0]?.net_delta_cents ?? 0);
  const invWithdrawnCents = Number(invWithdrawAgg.results[0]?.withdrawn_cents ?? 0);
  const invYieldCents = Math.max(0, invNetDeltaRaw + invWithdrawnCents);
  const invNetCategoryCents = computeInvestmentNetCategoryCents(invYieldCents, invWithdrawnCents);

  // Busca marcações de categorias quitadas e desbloqueadas no mês
  const { results: checkRows } = await c.env.DB.prepare(
    'SELECT category_id, is_checked, COALESCE(is_unlocked, 0) AS is_unlocked FROM category_month_checks WHERE user_id = ? AND month = ?',
  )
    .bind(uid, month)
    .all<{ category_id: number; is_checked: number; is_unlocked: number }>();
  const checkedSet = new Set(checkRows.filter((r) => r.is_checked === 1).map((r) => r.category_id));
  const unlockedSet = new Set(checkRows.filter((r) => r.is_unlocked === 1).map((r) => r.category_id));

  type RawDashCat = {
    id: number;
    name: string;
    budget_cents: number;
    note: string;
    sort_order: number;
    is_fixed: number;
    icon: string;
    is_investment: number;
    spent_cents: number;
    count: number;
  };
  const rawCats = [...(cats.results as unknown as RawDashCat[])];

  // Se houve movimentação de investimentos e o usuário ainda não tem categoria de investimentos (nem desvinculou), cria automaticamente
  let invTargetCat = findInvestmentCategory(rawCats);
  if (!invTargetCat && (invYieldCents > 0 || invWithdrawnCents > 0) && !rawCats.some((rc) => Number(rc.is_investment) === -1)) {
    const autoCreated = await ensureUserHasInvestmentCategory(c.env.DB, uid);
    if (autoCreated) {
      const newRaw: RawDashCat = {
        id: autoCreated.id,
        name: autoCreated.name,
        budget_cents: 0,
        note: 'Valorização líquida da carteira de investimentos',
        sort_order: rawCats.length + 1,
        is_fixed: 1,
        icon: '📈',
        is_investment: 1,
        spent_cents: 0,
        count: 0,
      };
      rawCats.push(newRaw);
      invTargetCat = newRaw;
    }
  }

  const categories = rawCats.map((cat) => {
    const isInv = invTargetCat ? cat.id === invTargetCat.id : false;
    const manualSpent = Number(cat.spent_cents || 0);
    return {
      ...cat,
      manual_spent_cents: manualSpent,
      spent_cents: isInv ? manualSpent + invNetCategoryCents : manualSpent,
      is_investment_category: isInv,
      investment_yield_cents: isInv ? invYieldCents : 0,
      investment_withdrawn_cents: isInv ? invWithdrawnCents : 0,
      investment_net_cents: isInv ? invNetCategoryCents : 0,
      is_checked: checkedSet.has(cat.id),
      is_unlocked: unlockedSet.has(cat.id),
    };
  });

  // 1 & 2. Balances encadeados + contas configuradas pelo usuário em 1 único roundtrip
  const [balanceRes, userAccRows] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT account_id, month, initial_cents, updated_at
       FROM account_balances
       WHERE user_id = ? AND month <= ?
       ORDER BY month DESC, updated_at DESC`,
    ).bind(uid, month),
    c.env.DB.prepare(
      'SELECT id, slug, name, color FROM user_accounts WHERE user_id = ? ORDER BY sort_order, id',
    ).bind(uid),
  ]);

  const balanceRows = balanceRes.results as {
    account_id: string;
    month: string;
    initial_cents: number;
    updated_at: string;
  }[];
  const userAccountsList = userAccRows.results as {
    id: number;
    slug: string;
    name: string;
    color: string;
  }[];

  const balancesMap: Record<string, { initial_cents: number; updated_at: string; month: string }> = {};
  for (const b of balanceRows) {
    if (!balancesMap[b.account_id]) {
      balancesMap[b.account_id] = { initial_cents: b.initial_cents, updated_at: b.updated_at, month: b.month };
    }
  }

  // Gastos criados APÓS a data/hora em que o saldo foi definido, em 1 único DB.batch() (sem N+1)
  const spentTargets: { slug: string; stmt: D1PreparedStatement }[] = [];
  for (const uAcc of userAccountsList) {
    const b = balancesMap[uAcc.slug];
    if (b && b.initial_cents > 0 && b.updated_at) {
      spentTargets.push({
        slug: uAcc.slug,
        stmt: c.env.DB.prepare(
          `SELECT COALESCE(SUM(amount_cents), 0) AS total
           FROM expenses
           WHERE user_id = ?
             AND account_id = ?
             AND payment_method != 'credit'
             AND spent_on >= ?
             AND spent_on < ?
             AND created_at >= ?`,
        ).bind(uid, uAcc.slug, `${b.month}-01`, end, b.updated_at),
      });
    }
  }

  const spentBySlug = new Map<string, number>();
  if (spentTargets.length > 0) {
    const spentResults = await c.env.DB.batch(spentTargets.map((t) => t.stmt));
    spentTargets.forEach((t, idx) => {
      const row = spentResults[idx]?.results?.[0] as { total?: number } | undefined;
      spentBySlug.set(t.slug, Number(row?.total ?? 0));
    });
  }

  const accounts = userAccountsList.map((uAcc) => {
    const initial_cents = balancesMap[uAcc.slug]?.initial_cents ?? 0;
    const spent_cents = spentBySlug.get(uAcc.slug) ?? 0;
    return {
      id: uAcc.id,
      account_id: uAcc.slug,
      name: uAcc.name,
      color: uAcc.color,
      initial_cents,
      spent_cents,
      current_cents: initial_cents - spent_cents,
    };
  });

  const totalIncomeCents = Number(inc.results[0]?.total ?? 0);
  const fixedCats = categories.filter((c) => c.is_fixed === 1);
  const variableCats = categories.filter((c) => c.is_fixed === 0);

  const fixedBudgetCents = fixedCats.reduce((s, x) => s + x.budget_cents, 0);
  // Para a categoria de investimento, contribui no totalizador de fixos até o teto planejado (se houver teto > 0) para não distorcer "Excedeu" quando a carteira valoriza acima da meta; no card da categoria o valor integral aparece normalmente
  const fixedSpentCents = fixedCats.reduce((s, x) => {
    if (x.is_investment_category) {
      if (x.budget_cents > 0) {
        return s + Math.min(x.spent_cents, x.budget_cents) + Math.max(0, x.manual_spent_cents - x.budget_cents);
      }
      return s + x.manual_spent_cents;
    }
    return s + x.spent_cents;
  }, 0);
  // Se a categoria de investimentos for variável, valorização da carteira não consome o saldo livre "Por Fora"
  const variableSpentCents = variableCats.reduce(
    (s, x) => s + (x.is_investment_category ? x.manual_spent_cents : x.spent_cents),
    0,
  );

  const porForaBudgetCents = totalIncomeCents - fixedBudgetCents;
  const porForaSpentCents = variableSpentCents;
  const porForaRemainingCents = porForaBudgetCents - porForaSpentCents;

  // Projeção de Fechamento do Mês ("Quanto vai me sobrar?")
  const inflowRow = await c.env.DB.prepare(
    'SELECT COALESCE(SUM(amount_cents), 0) AS total FROM inflows WHERE user_id = ? AND COALESCE(reference_month, substr(received_on, 1, 7)) = ?'
  )
    .bind(uid, month)
    .first<{ total: number }>();
  const inflowsTotalCents = inflowRow?.total ?? 0;

  const ccBatchStmts: D1PreparedStatement[] = [
    ...creditCards.map((card) =>
      c.env.DB.prepare(
        `SELECT COALESCE(SUM(amount_cents), 0) AS total
         FROM expenses
         WHERE user_id = ? AND payment_method = 'credit' AND credit_card_id = ? AND ${CARD_INVOICE_COND}`,
      ).bind(uid, card.id, ...cardInvoiceBinds(month, card.closing_day, card.due_day)),
    ),
    c.env.DB.prepare(
      `SELECT credit_card_id, paid_amount_cents FROM card_invoices WHERE user_id = ? AND month = ?`,
    ).bind(uid, month),
  ];

  const ccBatchRes = await c.env.DB.batch(ccBatchStmts);
  const cardInvoiceRows = (ccBatchRes[creditCards.length]?.results ?? []) as {
    credit_card_id: number;
    paid_amount_cents: number;
  }[];
  const cardInvoiceMap = new Map(cardInvoiceRows.map((r) => [r.credit_card_id, Number(r.paid_amount_cents || 0)]));

  let invoiceRemainingCents = 0;
  const enrichedCreditCards = creditCards.map((card, idx) => {
    const row = ccBatchRes[idx]?.results?.[0] as { total?: number } | undefined;
    const total = Number(row?.total ?? 0);
    const paid = cardInvoiceMap.get(card.id) ?? 0;
    const rem = Math.max(0, total - paid);
    invoiceRemainingCents += rem;
    return {
      ...card,
      month_total_cents: total,
      month_paid_cents: paid,
      month_remaining_cents: rem,
    };
  });

  const fixedRemainingCents = fixedCats.reduce(
    (sum, cat) => sum + (cat.is_checked ? 0 : Math.max(0, cat.budget_cents - cat.spent_cents)),
    0
  );

  const expectedRemainingIncomeCents = Math.max(0, totalIncomeCents - inflowsTotalCents);

  const linkedAccountIds = new Set(creditCards.map((cItem) => cItem.account_id));
  const linkedBankAccounts = accounts.filter((a) => linkedAccountIds.has(a.account_id));
  const bankBalanceCents =
    linkedBankAccounts.length > 0
      ? linkedBankAccounts.reduce((s, a) => s + a.current_cents, 0)
      : (accounts.find((a) => a.account_id === 'nubank')?.current_cents ?? accounts[0]?.current_cents ?? 0);

  const predictedSurplusCents =
    bankBalanceCents + expectedRemainingIncomeCents - invoiceRemainingCents - fixedRemainingCents;

  const projection = {
    bank_balance_cents: bankBalanceCents,
    expected_income_cents: totalIncomeCents,
    inflows_total_cents: inflowsTotalCents,
    expected_remaining_income_cents: expectedRemainingIncomeCents,
    invoice_remaining_cents: invoiceRemainingCents,
    fixed_remaining_cents: fixedRemainingCents,
    predicted_surplus_cents: predictedSurplusCents,
  };

  const [topExpRows, heatmapRows, goalsRows] = await c.env.DB.batch([
    c.env.DB.prepare(
      `${EXPENSE_SELECT} WHERE e.user_id = ? AND COALESCE(e.reference_month, substr(e.spent_on, 1, 7)) = ?
       ORDER BY e.amount_cents DESC, e.id DESC LIMIT 5`,
    ).bind(uid, month),
    c.env.DB.prepare(
      `SELECT spent_on AS date, COALESCE(SUM(amount_cents), 0) AS total_cents, COUNT(*) AS count
       FROM expenses
       WHERE user_id = ? AND spent_on >= ? AND spent_on < ?
       GROUP BY spent_on ORDER BY spent_on ASC`,
    ).bind(uid, start, end),
    c.env.DB.prepare(
      'SELECT id, name, icon, target_cents, current_cents, color, created_at FROM savings_goals WHERE user_id = ? ORDER BY id ASC',
    ).bind(uid),
  ]);

  return c.json({
    month,
    total_income_cents: totalIncomeCents,
    total_budget_cents: fixedBudgetCents,
    total_spent_cents: fixedSpentCents + variableSpentCents,
    fixed_budget_cents: fixedBudgetCents,
    fixed_spent_cents: fixedSpentCents,
    variable_spent_cents: variableSpentCents,
    por_fora_budget_cents: porForaBudgetCents,
    por_fora_spent_cents: porForaSpentCents,
    por_fora_remaining_cents: porForaRemainingCents,
    categories,
    accounts,
    credit_cards: enrichedCreditCards,
    projection,
    top_expenses: topExpRows.results,
    daily_heatmap: heatmapRows.results,
    savings_goals: goalsRows.results,
    investment_summary: {
      category_id: invTargetCat?.id ?? null,
      category_name: invTargetCat?.name ?? null,
      yield_cents: invYieldCents,
      withdrawn_cents: invWithdrawnCents,
      net_cents: invNetCategoryCents,
    },
  });
});

// ---------- comparativo analítico mensal (últimos N meses) ----------
dashboardRoutes.get('/analytics/monthly', async (c) => {
  const uid = c.get('userId');
  const count = Math.min(12, Math.max(2, Number(c.req.query('months') || 6)));
  const currentMonthParam = c.req.query('month') || new Date().toISOString().slice(0, 7);

  // Gera lista ordenada dos últimos `count` meses até o mês solicitado
  const months: string[] = [];
  const [currY, currM] = currentMonthParam.split('-').map(Number);
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(currY, currM - 1 - i, 1));
    const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    months.push(ym);
  }

  const [earliestStart] = monthRange(months[0]);
  const [, latestEnd] = monthRange(months[months.length - 1]);

  // Busca saídas agrupadas por mês de referência
  const { results: expensesRows } = await c.env.DB.prepare(
    `SELECT COALESCE(reference_month, substr(spent_on, 1, 7)) as month,
            COALESCE(SUM(amount_cents), 0) as total_expenses,
            COALESCE(SUM(CASE WHEN payment_method = 'credit' THEN amount_cents ELSE 0 END), 0) as credit_card,
            COALESCE(SUM(CASE WHEN payment_method != 'credit' THEN amount_cents ELSE 0 END), 0) as debit
     FROM expenses
     WHERE user_id = ?
       AND COALESCE(reference_month, substr(spent_on, 1, 7)) >= ?
       AND COALESCE(reference_month, substr(spent_on, 1, 7)) <= ?
     GROUP BY COALESCE(reference_month, substr(spent_on, 1, 7))`
  )
    .bind(uid, months[0], months[months.length - 1])
    .all<{ month: string; total_expenses: number; credit_card: number; debit: number }>();

  // Busca entradas agrupadas por mês de referência
  const { results: inflowsRows } = await c.env.DB.prepare(
    `SELECT COALESCE(reference_month, substr(received_on, 1, 7)) as month,
            COALESCE(SUM(amount_cents), 0) as total_inflows
     FROM inflows
     WHERE user_id = ?
       AND COALESCE(reference_month, substr(received_on, 1, 7)) >= ?
       AND COALESCE(reference_month, substr(received_on, 1, 7)) <= ?
     GROUP BY COALESCE(reference_month, substr(received_on, 1, 7))`
  )
    .bind(uid, months[0], months[months.length - 1])
    .all<{ month: string; total_inflows: number }>();

  // Busca investimentos agrupados por mês
  const { results: investRows } = await c.env.DB.prepare(
    `SELECT month, COALESCE(SUM(balance_cents), 0) as total_investments
     FROM investment_snapshots
     WHERE user_id = ? AND month >= ? AND month <= ?
     GROUP BY month`
  )
    .bind(uid, months[0], months[months.length - 1])
    .all<{ month: string; total_investments: number }>();

  const expMap = new Map(expensesRows.map((r) => [r.month, r]));
  const infMap = new Map(inflowsRows.map((r) => [r.month, r.total_inflows]));
  const invMap = new Map(investRows.map((r) => [r.month, r.total_investments]));

  const SHORT_MONTHS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

  const results = months.map((m) => {
    const [, monthNum] = m.split('-').map(Number);
    const label = `${SHORT_MONTHS[(monthNum || 1) - 1]}/${m.slice(2, 4)}`;
    const exp = expMap.get(m);
    const expensesCents = exp?.total_expenses ?? 0;
    const inflowsCents = infMap.get(m) ?? 0;
    const ccCents = exp?.credit_card ?? 0;
    const debitCents = exp?.debit ?? 0;
    const investCents = invMap.get(m) ?? 0;

    return {
      month: m,
      month_label: label,
      expenses_cents: expensesCents,
      inflows_cents: inflowsCents,
      credit_card_cents: ccCents,
      debit_cents: debitCents,
      investments_cents: investCents,
      net_cents: inflowsCents - expensesCents,
    };
  });

  return c.json(results);
});

// ---------- gerenciamento de contas do usuário ----------
dashboardRoutes.get('/accounts', async (c) => {
  const uid = c.get('userId');
  const accounts = await c.env.DB.prepare(
    'SELECT id, slug, name, color, sort_order FROM user_accounts WHERE user_id = ? ORDER BY sort_order, id',
  )
    .bind(uid)
    .all();
  return c.json(accounts.results);
});

dashboardRoutes.post('/accounts', async (c) => {
  const uid = c.get('userId');
  const data = await body(c);
  const name = str(data.name, 'nome')!.toUpperCase();
  const color = validHexColor(data.color, '#10b981');

  let baseSlug = name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
  if (!baseSlug) baseSlug = 'conta';

  let slug = baseSlug;
  let counter = 1;
  while (true) {
    const existing = await c.env.DB.prepare(
      'SELECT id FROM user_accounts WHERE user_id = ? AND slug = ?',
    )
      .bind(uid, slug)
      .first();
    if (!existing) break;
    counter++;
    slug = `${baseSlug}_${counter}`;
  }

  const row = await c.env.DB.prepare(
    `INSERT INTO user_accounts (user_id, slug, name, color, sort_order)
     VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM user_accounts WHERE user_id = ?))
     RETURNING id, slug, name, color, sort_order`,
  )
    .bind(uid, slug, name, color, uid)
    .first<{ id: number; slug: string; name: string; color: string; sort_order: number }>();

  if (!row) bad('Erro ao criar conta');

  // Se passou initial_cents e month, já define o saldo inicial diretamente
  if (typeof data.initial_cents === 'number' && data.initial_cents > 0 && typeof data.month === 'string' && /^\d{4}-\d{2}$/.test(data.month)) {
    await c.env.DB.prepare(
      `INSERT INTO account_balances (user_id, month, account_id, initial_cents, updated_at)
       VALUES (?, ?, ?, ?, datetime('now'))
       ON CONFLICT(user_id, month, account_id)
       DO UPDATE SET initial_cents = excluded.initial_cents, updated_at = datetime('now')`,
    )
      .bind(uid, data.month, row.slug, cents(data.initial_cents, 'saldo inicial')!)
      .run();
  }

  return c.json(row, 201);
});

// ---------- saldos das contas (abertos para edição) ----------
// IMPORTANTE: Definido ANTES de /accounts/:id para evitar que "balance" seja interpretado como id!
dashboardRoutes.put('/accounts/balance', async (c) => {
  const uid = c.get('userId');
  const data = await body(c);
  const month = str(data.month, 'mês')!;
  if (!/^\d{4}-\d{2}$/.test(month)) bad('Mês inválido');
  const rawAccountId = str(data.account_id, 'conta', { max: 60 })!;
  const initialCents = cents(data.initial_cents, 'saldo em conta')!;

  // Verifica se a conta pertence ao usuário antes de permitir alteração de saldo
  const ownedAccount = await c.env.DB.prepare(
    'SELECT slug FROM user_accounts WHERE user_id = ? AND slug = ?',
  )
    .bind(uid, rawAccountId)
    .first<{ slug: string }>();

  if (!ownedAccount) {
    bad('Conta não encontrada ou não pertence ao seu usuário', 403);
  }

  await c.env.DB.prepare(
    `INSERT INTO account_balances (user_id, month, account_id, initial_cents, updated_at)
     VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(user_id, month, account_id)
     DO UPDATE SET initial_cents = excluded.initial_cents, updated_at = datetime('now')`,
  )
    .bind(uid, month, ownedAccount.slug, initialCents)
    .run();

  return c.json({ ok: true, account_id: ownedAccount.slug, month, initial_cents: initialCents });
});

dashboardRoutes.put('/accounts/:id', async (c) => {
  const uid = c.get('userId');
  const id = idParam(c.req.param('id'));
  const data = await body(c);
  const name = str(data.name, 'nome', { required: false })?.toUpperCase();
  const color = data.color !== undefined ? validHexColor(data.color) : null;

  const row = await c.env.DB.prepare(
    `UPDATE user_accounts SET name = COALESCE(?, name), color = COALESCE(?, color)
     WHERE id = ? AND user_id = ?
     RETURNING id, slug, name, color, sort_order`,
  )
    .bind(name ?? null, color, id, uid)
    .first();

  if (!row) bad('Conta não encontrada', 404);
  return c.json(row);
});

dashboardRoutes.delete('/accounts/:id', async (c) => {
  const uid = c.get('userId');
  const id = idParam(c.req.param('id'));

  const acc = await c.env.DB.prepare('SELECT id, slug FROM user_accounts WHERE id = ? AND user_id = ?')
    .bind(id, uid)
    .first<{ id: number; slug: string }>();

  if (!acc) bad('Conta não encontrada', 404);

  // Remove saldos e conta em lote atômico
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM account_balances WHERE user_id = ? AND account_id = ?').bind(uid, acc.slug),
    c.env.DB.prepare('DELETE FROM user_accounts WHERE id = ? AND user_id = ?').bind(id, uid),
  ]);

  return c.json({ ok: true });
});


// ---------- export (todos os dados do usuário) ----------
dashboardRoutes.get('/export', async (c) => {
  const uid = c.get('userId');
  const db = c.env.DB;
  const [incomes, categories, expenses, inflows, accounts, snapshots] = await db.batch([
    db.prepare('SELECT name, amount_cents FROM incomes WHERE user_id = ? ORDER BY sort_order, id').bind(uid),
    db.prepare('SELECT name, budget_cents, note FROM categories WHERE user_id = ? ORDER BY sort_order, id').bind(uid),
    db.prepare(
      `SELECT e.spent_on, e.title, e.description, c.name AS category, e.amount_cents, e.payment_method,
              COALESCE(e.account_id, 'nubank') AS account_id,
              e.installment_current, e.installment_total
       FROM expenses e JOIN categories c ON c.id = e.category_id AND c.user_id = e.user_id
       WHERE e.user_id = ? ORDER BY e.spent_on, e.id`,
    ).bind(uid),
    db.prepare('SELECT account_id, amount_cents, description, received_on FROM inflows WHERE user_id = ? ORDER BY received_on, id').bind(uid),
    db.prepare('SELECT id, name FROM investment_accounts WHERE user_id = ? ORDER BY sort_order, id').bind(uid),
    db.prepare(
      'SELECT account_id, month, balance_cents, delta_cents FROM investment_snapshots WHERE user_id = ? ORDER BY month',
    ).bind(uid),
  ]);
  return c.json({
    generated_at: new Date().toISOString(),
    user: c.get('username'),
    incomes: incomes.results,
    categories: categories.results,
    expenses: expenses.results,
    inflows: inflows.results,
    investment_accounts: accounts.results,
    investment_snapshots: snapshots.results,
  });
});

