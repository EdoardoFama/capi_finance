import { Hono } from 'hono';
import type { AppEnv } from '../types';
import { randomToken } from '../auth';
import {
  computeInstallmentEntry,
  getTodayBrasilia,
  isDate,
  monthRange,
  resolveRefMonth,
  splitInstallmentAmounts,
} from '../domain/finance';
import {
  deriveAutoRulePattern,
  matchWebhookRule,
  normalizeRulePattern,
} from '../domain/webhookRules';
import {
  EXPENSE_SELECT,
  assertCategory,
  bad,
  body,
  buildAccountBalanceDeltaStmt,
  buildNewMonthBalanceInsert,
  cents,
  ensureCreditCardTables,
  ensureInvestmentTables,
  ensureWebhookRulesTables,
  idParam,
  resolveUserAccountSlug,
  resolveUserCreditCard,
  str,
} from '../lib/http';

export const expensesRoutes = new Hono<AppEnv>();

// ---------- lançamentos (expenses) e contas ----------

expensesRoutes.get('/expenses', async (c) => {
  const monthParam = c.req.query('month');
  monthRange(monthParam); // valida YYYY-MM
  await Promise.all([ensureWebhookRulesTables(c.env.DB), ensureCreditCardTables(c.env.DB)]);
  const { results } = await c.env.DB.prepare(
    `${EXPENSE_SELECT} WHERE e.user_id = ? AND COALESCE(e.reference_month, substr(e.spent_on, 1, 7)) = ?
     ORDER BY e.spent_on DESC, e.id DESC`,
  )
    .bind(c.get('userId'), monthParam!)
    .all();
  return c.json(results);
});

// Fila de "Compras para Revisar" (lançamentos vindos do webhook aguardando confirmação/parcelamento)
expensesRoutes.get('/expenses/pending-review', async (c) => {
  const uid = c.get('userId');
  await Promise.all([ensureWebhookRulesTables(c.env.DB), ensureCreditCardTables(c.env.DB)]);
  const { results } = await c.env.DB.prepare(
    `${EXPENSE_SELECT} WHERE e.user_id = ? AND COALESCE(e.needs_review, 0) = 1
     ORDER BY e.spent_on DESC, e.id DESC
     LIMIT 50`,
  )
    .bind(uid)
    .all();
  return c.json(results);
});

expensesRoutes.post('/expenses/review-all', async (c) => {
  const uid = c.get('userId');
  await ensureWebhookRulesTables(c.env.DB);
  const res = await c.env.DB.prepare(
    'UPDATE expenses SET needs_review = 0 WHERE user_id = ? AND COALESCE(needs_review, 0) = 1',
  )
    .bind(uid)
    .run();
  return c.json({ ok: true, reviewed: res.meta.changes ?? 0 });
});

expensesRoutes.post('/expenses/:id/review', async (c) => {
  const uid = c.get('userId');
  const id = idParam(c.req.param('id'));
  await Promise.all([ensureWebhookRulesTables(c.env.DB), ensureCreditCardTables(c.env.DB)]);
  const data = await body(c).catch(() => ({} as Record<string, unknown>));

  const existing = await c.env.DB.prepare(
    `SELECT id, category_id, amount_cents, title, description, spent_on,
            COALESCE(reference_month, substr(spent_on, 1, 7)) AS reference_month,
            payment_method, COALESCE(account_id, 'nubank') AS account_id,
            credit_card_id,
            COALESCE(installment_total, 1) AS installment_total,
            COALESCE(raw_merchant, '') AS raw_merchant
     FROM expenses WHERE id = ? AND user_id = ?`,
  )
    .bind(id, uid)
    .first<{
      id: number;
      category_id: number;
      amount_cents: number;
      title: string;
      description: string;
      spent_on: string;
      reference_month: string;
      payment_method: string;
      account_id: string;
      credit_card_id: number | null;
      installment_total: number;
      raw_merchant: string;
    }>();

  if (!existing) bad('Lançamento não encontrado', 404);

  const newTitle =
    data.title !== undefined ? str(data.title, 'título', { max: 120 })! : existing.title;
  const newDesc =
    data.description !== undefined
      ? (str(data.description, 'observação', { required: false, max: 300 }) ?? '')
      : existing.description;
  const newCategoryId =
    data.category_id !== undefined
      ? idParam(String(data.category_id))
      : existing.category_id;
  if (newCategoryId !== existing.category_id) {
    await assertCategory(c, newCategoryId, uid);
  }
  const newRefMonth =
    data.reference_month !== undefined
      ? resolveRefMonth(data.reference_month, existing.spent_on)
      : existing.reference_month;

  const requestedInstallments =
    typeof data.installments === 'number' && Number.isInteger(data.installments)
      ? Math.max(1, Math.min(48, data.installments))
      : 1;

  const resolvedCard =
    existing.payment_method === 'credit'
      ? await resolveUserCreditCard(
          c.env.DB,
          uid,
          data.credit_card_id !== undefined ? data.credit_card_id : existing.credit_card_id,
          existing.account_id,
        )
      : null;

  const stmts: D1PreparedStatement[] = [];

  // Se o usuário transformou uma compra à vista no crédito em parcelada (2x..48x)
  if (
    requestedInstallments > 1 &&
    existing.installment_total <= 1 &&
    existing.payment_method === 'credit'
  ) {
    const groupId = randomToken();
    const base = Math.floor(existing.amount_cents / requestedInstallments);
    const rem = existing.amount_cents % requestedInstallments;
    const firstAmount = base + rem;
    const closingDay = resolvedCard?.closing_day ?? 21;
    const cardId = resolvedCard?.id ?? existing.credit_card_id;
    const cardAccountId = resolvedCard?.account_id ?? existing.account_id;

    stmts.push(
      c.env.DB.prepare(
        `UPDATE expenses
         SET category_id = ?, title = ?, description = ?, reference_month = ?,
             account_id = ?, credit_card_id = ?,
             amount_cents = ?, installment_current = 1, installment_total = ?,
             installment_group_id = ?, needs_review = 0
         WHERE id = ? AND user_id = ?`,
      ).bind(
        newCategoryId,
        newTitle,
        newDesc,
        newRefMonth,
        cardAccountId,
        cardId,
        firstAmount,
        requestedInstallments,
        groupId,
        id,
        uid,
      ),
    );

    for (let i = 2; i <= requestedInstallments; i++) {
      const { spent_on: instDate, reference_month: instRefMonth } = computeInstallmentEntry(
        existing.spent_on,
        i,
        newRefMonth,
        closingDay,
      );
      stmts.push(
        c.env.DB.prepare(
          `INSERT INTO expenses (user_id, category_id, amount_cents, title, description, spent_on, reference_month, payment_method, account_id, credit_card_id, installment_current, installment_total, installment_group_id, needs_review, raw_merchant)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'credit', ?, ?, ?, ?, ?, 0, ?)`,
        ).bind(
          uid,
          newCategoryId,
          base,
          newTitle,
          newDesc,
          instDate,
          instRefMonth,
          cardAccountId,
          cardId,
          i,
          requestedInstallments,
          groupId,
          existing.raw_merchant,
        ),
      );
    }
  } else {
    stmts.push(
      c.env.DB.prepare(
        `UPDATE expenses
         SET category_id = ?, title = ?, description = ?, reference_month = ?,
             account_id = ?, credit_card_id = ?, needs_review = 0
         WHERE id = ? AND user_id = ?`,
      ).bind(
        newCategoryId,
        newTitle,
        newDesc,
        newRefMonth,
        resolvedCard?.account_id ?? existing.account_id,
        resolvedCard?.id ?? existing.credit_card_id,
        id,
        uid,
      ),
    );
  }

  // Aprendizado automático de regra se solicitado
  let learnedPattern: string | null = null;
  if (data.learn_rule === true) {
    const rawPatternInput =
      typeof data.rule_pattern === 'string' && data.rule_pattern.trim()
        ? normalizeRulePattern(data.rule_pattern)
        : deriveAutoRulePattern(existing.raw_merchant || existing.title);

    if (rawPatternInput.length >= 2) {
      learnedPattern = rawPatternInput;
      stmts.push(
        c.env.DB.prepare(
          `INSERT INTO webhook_rules (user_id, pattern, target_title, category_id, default_description, is_auto, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, datetime('now'))
           ON CONFLICT(user_id, pattern) DO UPDATE SET
             target_title = excluded.target_title,
             category_id = excluded.category_id,
             default_description = excluded.default_description,
             updated_at = datetime('now')`,
        ).bind(uid, learnedPattern, newTitle, newCategoryId, newDesc),
      );
    }
  }

  await c.env.DB.batch(stmts);

  const updated = await c.env.DB.prepare(`${EXPENSE_SELECT} WHERE e.id = ? AND e.user_id = ?`)
    .bind(id, uid)
    .first();

  return c.json({
    ok: true,
    expense: updated,
    installments_created: requestedInstallments > 1 ? requestedInstallments : 1,
    learned_pattern: learnedPattern,
  });
});

expensesRoutes.get('/expenses/suggestions', async (c) => {
  const uid = c.get('userId');
  const [titlesRes, descriptionsRes, inflowDescRes] = await c.env.DB.batch<{ val: string }>([
    c.env.DB.prepare(
      `SELECT TRIM(title) AS val
       FROM expenses
       WHERE user_id = ? AND title IS NOT NULL AND TRIM(title) != ''
       GROUP BY LOWER(TRIM(title))
       ORDER BY MAX(created_at) DESC, COUNT(*) DESC
       LIMIT 150`,
    ).bind(uid),
    c.env.DB.prepare(
      `SELECT TRIM(description) AS val
       FROM expenses
       WHERE user_id = ? AND description IS NOT NULL AND TRIM(description) != ''
       GROUP BY LOWER(TRIM(description))
       ORDER BY MAX(created_at) DESC, COUNT(*) DESC
       LIMIT 150`,
    ).bind(uid),
    c.env.DB.prepare(
      `SELECT TRIM(description) AS val
       FROM inflows
       WHERE user_id = ? AND description IS NOT NULL AND TRIM(description) != ''
       GROUP BY LOWER(TRIM(description))
       ORDER BY MAX(created_at) DESC, COUNT(*) DESC
       LIMIT 80`,
    ).bind(uid),
  ]);

  return c.json({
    titles: (titlesRes.results || []).map((r) => String(r.val)).filter(Boolean),
    descriptions: (descriptionsRes.results || []).map((r) => String(r.val)).filter(Boolean),
    inflow_descriptions: (inflowDescRes.results || []).map((r) => String(r.val)).filter(Boolean),
  });
});

expensesRoutes.get('/expenses/range', async (c) => {
  const uid = c.get('userId');
  const startMonth = c.req.query('start') || '2020-01';
  const endMonth = c.req.query('end') || '2099-12';
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(startMonth) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(endMonth)) {
    bad('Período inválido (use YYYY-MM)');
  }
  await Promise.all([ensureWebhookRulesTables(c.env.DB), ensureCreditCardTables(c.env.DB)]);
  const { results } = await c.env.DB.prepare(
    `${EXPENSE_SELECT} WHERE e.user_id = ?
       AND COALESCE(e.reference_month, substr(e.spent_on, 1, 7)) >= ?
       AND COALESCE(e.reference_month, substr(e.spent_on, 1, 7)) <= ?
     ORDER BY e.spent_on DESC, e.id DESC`,
  )
    .bind(uid, startMonth, endMonth)
    .all();
  return c.json(results);
});

// Helpers assertCategory e resolveUserAccountSlug importados de ./lib/http

expensesRoutes.post('/expenses', async (c) => {
  await Promise.all([ensureWebhookRulesTables(c.env.DB), ensureCreditCardTables(c.env.DB)]);
  const data = await body(c);
  const uid = c.get('userId');
  const categoryId = cents(data.category_id, 'categoria', { min: 1 })!;
  const amount = cents(data.amount_cents, 'valor', { min: 1 })!;
  const title = str(data.title, 'título', { required: true, max: 120 })!;
  const description = str(data.description ?? '', 'descrição', { required: false, max: 200 }) ?? '';
  const tags = str(data.tags ?? '', 'tags', { required: false, max: 120 }) ?? '';
  const spentOn = str(data.spent_on, 'data')!;
  if (!isDate(spentOn)) bad('Data inválida');
  const refMonth = resolveRefMonth(data.reference_month, spentOn);
  await assertCategory(c, categoryId, uid);

  // Conta de pagamento validada contra as contas do próprio usuário
  let accountId = await resolveUserAccountSlug(c, data.account_id, uid);

  const rawMethod = typeof data.payment_method === 'string' ? data.payment_method : 'debit';
  const paymentMethod = ['debit', 'pix', 'credit', 'voucher'].includes(rawMethod) ? rawMethod : 'debit';

  // Cartão de crédito (quando payment_method = 'credit')
  let creditCardId: number | null = null;
  let cardClosingDay = 21;
  if (paymentMethod === 'credit') {
    const card = await resolveUserCreditCard(c.env.DB, uid, data.credit_card_id, accountId);
    creditCardId = card.id;
    cardClosingDay = card.closing_day;
    // Se escolheu explicitamente um cartão, mantém account_id alinhado à conta vinculada ao cartão
    if (data.credit_card_id !== undefined && data.credit_card_id !== null && data.credit_card_id !== '') {
      accountId = card.account_id;
    }
  }

  // Parcelamento (apenas permitido quando credit)
  const installments = paymentMethod === 'credit' && typeof data.installments === 'number' && Number.isInteger(data.installments) && data.installments > 1
    ? Math.min(data.installments, 48)
    : 1;

  if (installments === 1) {
    const { id } = (await c.env.DB.prepare(
      `INSERT INTO expenses (user_id, category_id, amount_cents, title, description, spent_on, reference_month, payment_method, account_id, credit_card_id, installment_current, installment_total, tags)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?) RETURNING id`,
    )
      .bind(uid, categoryId, amount, title, description, spentOn, refMonth, paymentMethod, accountId, creditCardId, tags)
      .first<{ id: number }>())!;
    const row = await c.env.DB.prepare(`${EXPENSE_SELECT} WHERE e.id = ? AND e.user_id = ?`).bind(id, uid).first();
    return c.json(row, 201);
  }

  // Parcelado em N vezes (parcelas futuras alinhadas no dia de fechamento do cartão)
  const groupId = randomToken();
  const installmentAmounts = splitInstallmentAmounts(amount, installments);

  const statements: D1PreparedStatement[] = [];
  for (let i = 1; i <= installments; i++) {
    const installmentAmount = installmentAmounts[i - 1];
    const { spent_on: installmentDate, reference_month: instRefMonth } = computeInstallmentEntry(
      spentOn,
      i,
      refMonth,
      cardClosingDay,
    );
    statements.push(
      c.env.DB.prepare(
        `INSERT INTO expenses (user_id, category_id, amount_cents, title, description, spent_on, reference_month, payment_method, account_id, credit_card_id, installment_current, installment_total, installment_group_id, tags)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'credit', ?, ?, ?, ?, ?, ?)`,
      ).bind(
        uid,
        categoryId,
        installmentAmount,
        title,
        description,
        installmentDate,
        instRefMonth,
        accountId,
        creditCardId,
        i,
        installments,
        groupId,
        tags,
      ),
    );
  }

  await c.env.DB.batch(statements);

  const firstRow = await c.env.DB.prepare(
    `${EXPENSE_SELECT} WHERE e.installment_group_id = ? AND e.installment_current = 1 AND e.user_id = ?`,
  )
    .bind(groupId, uid)
    .first();
  return c.json(firstRow, 201);
});

expensesRoutes.post('/expenses/batch-category', async (c) => {
  const uid = c.get('userId');
  const data = await body(c);
  const ids = Array.isArray(data.ids)
    ? data.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : [];
  const categoryId = cents(data.category_id, 'categoria', { min: 1 })!;
  if (ids.length === 0 || ids.length > 200) bad('Selecione entre 1 e 200 lançamentos');
  await assertCategory(c, categoryId, uid);

  const stmts = ids.map((expId) =>
    c.env.DB.prepare('UPDATE expenses SET category_id = ? WHERE id = ? AND user_id = ?').bind(
      categoryId,
      expId,
      uid,
    ),
  );
  await c.env.DB.batch(stmts);
  return c.json({ ok: true, updated_count: ids.length });
});

expensesRoutes.post('/expenses/batch-delete', async (c) => {
  const uid = c.get('userId');
  const data = await body(c);
  const ids = Array.isArray(data.ids)
    ? data.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : [];
  if (ids.length === 0 || ids.length > 200) bad('Selecione entre 1 e 200 lançamentos');

  const stmts = ids.map((expId) =>
    c.env.DB.prepare('DELETE FROM expenses WHERE id = ? AND user_id = ?').bind(expId, uid),
  );
  await c.env.DB.batch(stmts);
  return c.json({ ok: true, deleted_count: ids.length });
});

expensesRoutes.put('/expenses/:id', async (c) => {
  await Promise.all([ensureWebhookRulesTables(c.env.DB), ensureCreditCardTables(c.env.DB)]);
  const id = idParam(c.req.param('id'));
  const data = await body(c);
  const uid = c.get('userId');
  const allInstallments = c.req.query('all_installments') === 'true';
  const categoryId = cents(data.category_id, 'categoria', { required: false, min: 1 });
  const amount = cents(data.amount_cents, 'valor', { required: false, min: 1 });
  const title = str(data.title, 'título', { required: false, max: 120 });
  const description = str(data.description, 'descrição', { required: false, max: 200 });
  const tags = str(data.tags, 'tags', { required: false, max: 120 });
  const spentOn = str(data.spent_on, 'data', { required: false });
  if (spentOn !== undefined && !isDate(spentOn)) bad('Data inválida');
  if (categoryId !== undefined) await assertCategory(c, categoryId, uid);

  let rawAccount: string | null = null;
  if (typeof data.account_id === 'string' && data.account_id.trim()) {
    rawAccount = await resolveUserAccountSlug(c, data.account_id, uid);
  }
  const rawMethod = typeof data.payment_method === 'string' && ['debit', 'pix', 'credit', 'voucher'].includes(data.payment_method)
    ? data.payment_method
    : null;

  const current = await c.env.DB.prepare(
    `SELECT id, category_id, amount_cents, title, description, spent_on,
            COALESCE(reference_month, substr(spent_on, 1, 7)) AS reference_month,
            account_id, credit_card_id, payment_method, installment_current, installment_total,
            installment_group_id, tags
     FROM expenses WHERE id = ? AND user_id = ?`,
  )
    .bind(id, uid)
    .first<{
      id: number;
      category_id: number;
      amount_cents: number;
      title: string;
      description: string;
      spent_on: string;
      reference_month: string;
      account_id: string;
      credit_card_id: number | null;
      payment_method: string;
      installment_current: number | null;
      installment_total: number | null;
      installment_group_id: string | null;
      tags: string | null;
    }>();
  if (!current) bad('Lançamento não encontrado', 404);

  const refMonth = data.reference_month !== undefined
    ? resolveRefMonth(data.reference_month, spentOn ?? current.spent_on)
    : null;

  const effectiveMethod = rawMethod ?? current.payment_method;
  let effectiveCreditCardId: number | null = null;
  let effectiveClosingDay = 21;
  if (effectiveMethod === 'credit') {
    const requestedCardId =
      data.credit_card_id !== undefined ? data.credit_card_id : current.credit_card_id;
    const resolvedCard = await resolveUserCreditCard(
      c.env.DB,
      uid,
      requestedCardId,
      rawAccount ?? current.account_id,
    );
    effectiveCreditCardId = resolvedCard.id;
    effectiveClosingDay = resolvedCard.closing_day;
    if (data.credit_card_id !== undefined && data.credit_card_id !== null && data.credit_card_id !== '') {
      rawAccount = resolvedCard.account_id;
    }
  }

  const currentTotal = Math.max(1, Number(current.installment_total || 1));
  const rawInstallments =
    typeof data.installments === 'number' && Number.isInteger(data.installments) && data.installments >= 1
      ? Math.min(data.installments, 48)
      : undefined;
  const targetInstallments =
    rawInstallments !== undefined
      ? (effectiveMethod === 'credit' ? rawInstallments : 1)
      : currentTotal;

  if (rawInstallments !== undefined && targetInstallments !== currentTotal) {
    const effectiveCategory = categoryId ?? current.category_id;
    const effectiveTitle = title ?? current.title;
    const effectiveDescription = description ?? current.description ?? '';
    const effectiveAccount = rawAccount ?? current.account_id;
    const effectiveTags = tags ?? current.tags ?? '';
    const effectiveSpentOn = spentOn ?? current.spent_on;
    const effectiveRefMonth = refMonth ?? current.reference_month;

    let anchorId = current.id;
    let baseSpentOn = effectiveSpentOn;
    let baseRefMonth = effectiveRefMonth;
    let totalCents = amount ?? current.amount_cents;
    let groupRows: {
      id: number;
      amount_cents: number;
      spent_on: string;
      reference_month: string;
      installment_current: number | null;
    }[] = [];

    if (currentTotal > 1 && current.installment_group_id) {
      const { results } = await c.env.DB.prepare(
        `SELECT id, amount_cents, spent_on,
                COALESCE(reference_month, substr(spent_on, 1, 7)) AS reference_month,
                installment_current
         FROM expenses
         WHERE installment_group_id = ? AND user_id = ?
         ORDER BY installment_current ASC, id ASC`,
      )
        .bind(current.installment_group_id, uid)
        .all<{
          id: number;
          amount_cents: number;
          spent_on: string;
          reference_month: string;
          installment_current: number | null;
        }>();
      groupRows = results || [];
      if (groupRows.length > 0) {
        const firstRow = groupRows[0];
        anchorId = firstRow.id;
        if (Number(current.installment_current || 1) !== 1) {
          baseSpentOn = firstRow.spent_on;
          baseRefMonth = firstRow.reference_month;
        }
        const groupSum = groupRows.reduce((acc, r) => acc + Number(r.amount_cents || 0), 0);
        if (amount === undefined || amount === current.amount_cents) {
          totalCents = groupSum;
        }
      }
    }

    const stmts: D1PreparedStatement[] = [];
    for (const r of groupRows) {
      if (r.id !== anchorId) {
        stmts.push(
          c.env.DB.prepare('DELETE FROM expenses WHERE id = ? AND user_id = ?').bind(r.id, uid),
        );
      }
    }

    if (targetInstallments === 1) {
      stmts.push(
        c.env.DB.prepare(
          `UPDATE expenses
           SET category_id = ?, amount_cents = ?, title = ?, description = ?,
               spent_on = ?, reference_month = ?, account_id = ?, credit_card_id = ?, payment_method = ?,
               installment_current = 1, installment_total = 1, installment_group_id = NULL, tags = ?
           WHERE id = ? AND user_id = ?`,
        ).bind(
          effectiveCategory,
          totalCents,
          effectiveTitle,
          effectiveDescription,
          baseSpentOn,
          baseRefMonth,
          effectiveAccount,
          effectiveCreditCardId,
          effectiveMethod,
          effectiveTags,
          anchorId,
          uid,
        ),
      );
    } else {
      const groupId = current.installment_group_id || randomToken();
      const installmentAmounts = splitInstallmentAmounts(totalCents, targetInstallments);
      const firstEntry = computeInstallmentEntry(baseSpentOn, 1, baseRefMonth, effectiveClosingDay);

      stmts.push(
        c.env.DB.prepare(
          `UPDATE expenses
           SET category_id = ?, amount_cents = ?, title = ?, description = ?,
               spent_on = ?, reference_month = ?, account_id = ?, credit_card_id = ?, payment_method = 'credit',
               installment_current = 1, installment_total = ?, installment_group_id = ?, tags = ?
           WHERE id = ? AND user_id = ?`,
        ).bind(
          effectiveCategory,
          installmentAmounts[0],
          effectiveTitle,
          effectiveDescription,
          firstEntry.spent_on,
          firstEntry.reference_month,
          effectiveAccount,
          effectiveCreditCardId,
          targetInstallments,
          groupId,
          effectiveTags,
          anchorId,
          uid,
        ),
      );

      for (let i = 2; i <= targetInstallments; i++) {
        const entry = computeInstallmentEntry(baseSpentOn, i, baseRefMonth, effectiveClosingDay);
        stmts.push(
          c.env.DB.prepare(
            `INSERT INTO expenses (user_id, category_id, amount_cents, title, description, spent_on, reference_month, payment_method, account_id, credit_card_id, installment_current, installment_total, installment_group_id, tags)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'credit', ?, ?, ?, ?, ?, ?)`,
          ).bind(
            uid,
            effectiveCategory,
            installmentAmounts[i - 1],
            effectiveTitle,
            effectiveDescription,
            entry.spent_on,
            entry.reference_month,
            effectiveAccount,
            effectiveCreditCardId,
            i,
            targetInstallments,
            groupId,
            effectiveTags,
          ),
        );
      }
    }

    await c.env.DB.batch(stmts);
    const row = await c.env.DB.prepare(`${EXPENSE_SELECT} WHERE e.id = ? AND e.user_id = ?`).bind(anchorId, uid).first();
    return c.json(row);
  }

  if (allInstallments && current.installment_group_id) {
    await c.env.DB.prepare(
      `UPDATE expenses SET category_id = COALESCE(?, category_id),
       title = COALESCE(?, title),
       account_id = COALESCE(?, account_id),
       credit_card_id = ?,
       payment_method = COALESCE(?, payment_method),
       tags = COALESCE(?, tags)
       WHERE installment_group_id = ? AND user_id = ?`,
    )
      .bind(
        categoryId ?? null,
        title ?? null,
        rawAccount,
        effectiveCreditCardId,
        rawMethod,
        tags ?? null,
        current.installment_group_id,
        uid,
      )
      .run();
  }

  const updated = await c.env.DB.prepare(
    `UPDATE expenses SET category_id = COALESCE(?, category_id), amount_cents = COALESCE(?, amount_cents),
     title = COALESCE(?, title), description = COALESCE(?, description), spent_on = COALESCE(?, spent_on),
     reference_month = COALESCE(?, reference_month),
     account_id = COALESCE(?, account_id), credit_card_id = ?, payment_method = COALESCE(?, payment_method),
     tags = COALESCE(?, tags)
     WHERE id = ? AND user_id = ? RETURNING id`,
  )
    .bind(
      categoryId ?? null,
      amount ?? null,
      title ?? null,
      description ?? null,
      spentOn ?? null,
      refMonth,
      rawAccount,
      effectiveCreditCardId,
      rawMethod,
      tags ?? null,
      id,
      uid,
    )
    .first();
  if (!updated) bad('Lançamento não encontrado', 404);
  const row = await c.env.DB.prepare(`${EXPENSE_SELECT} WHERE e.id = ? AND e.user_id = ?`).bind(id, uid).first();
  return c.json(row);
});

expensesRoutes.delete('/expenses/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  const deleteAllGroup = c.req.query('all_installments') === 'true';
  const uid = c.get('userId');

  const exp = await c.env.DB.prepare('SELECT installment_group_id FROM expenses WHERE id = ? AND user_id = ?')
    .bind(id, uid)
    .first<{ installment_group_id: string | null }>();

  if (!exp) return c.json({ ok: true });

  if (deleteAllGroup && exp.installment_group_id) {
    await c.env.DB.prepare('DELETE FROM expenses WHERE installment_group_id = ? AND user_id = ?')
      .bind(exp.installment_group_id, uid)
      .run();
  } else {
    await c.env.DB.prepare('DELETE FROM expenses WHERE id = ? AND user_id = ?').bind(id, uid).run();
  }
  return c.json({ ok: true });
});

// ---------- entradas (inflows) ----------
expensesRoutes.get('/inflows', async (c) => {
  const monthParam = c.req.query('month');
  monthRange(monthParam); // valida YYYY-MM
  const { results } = await c.env.DB.prepare(
    `SELECT id, account_id, amount_cents, description, COALESCE(note, '') AS note, received_on,
            COALESCE(reference_month, substr(received_on, 1, 7)) AS reference_month, created_at
     FROM inflows
     WHERE user_id = ? AND COALESCE(reference_month, substr(received_on, 1, 7)) = ?
     ORDER BY received_on DESC, id DESC`,
  )
    .bind(c.get('userId'), monthParam!)
    .all();
  return c.json(results);
});

// Helpers carryForwardAccountBase, buildNewMonthBalanceInsert e buildAccountBalanceDeltaStmt importados de ./lib/http

expensesRoutes.post('/inflows', async (c) => {
  const data = await body(c);
  const uid = c.get('userId');
  const amount = cents(data.amount_cents, 'valor', { min: 1 })!;
  const description = str(data.description ?? '', 'descrição', { required: false, max: 200 }) ?? '';
  const note = str(data.note ?? '', 'observação', { required: false, max: 300 }) ?? '';
  const receivedOn = str(data.received_on, 'data')!;
  if (!isDate(receivedOn)) bad('Data inválida');

  const accountId = await resolveUserAccountSlug(c, data.account_id, uid);
  const refMonth = resolveRefMonth(data.reference_month, receivedOn);
  const balanceStmt = await buildAccountBalanceDeltaStmt(c.env.DB, uid, accountId, refMonth, amount);

  const [inflowRes] = await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO inflows (user_id, account_id, amount_cents, description, note, received_on, reference_month)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       RETURNING id, account_id, amount_cents, description, COALESCE(note, '') AS note, received_on,
                 COALESCE(reference_month, substr(received_on, 1, 7)) AS reference_month, created_at`,
    ).bind(uid, accountId, amount, description, note, receivedOn, refMonth),
    balanceStmt,
  ]);

  return c.json(inflowRes.results[0], 201);
});

expensesRoutes.put('/inflows/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  const data = await body(c);
  const uid = c.get('userId');

  const current = await c.env.DB.prepare(
    `SELECT id, account_id, amount_cents, description, COALESCE(note, '') AS note, received_on,
            COALESCE(reference_month, substr(received_on, 1, 7)) AS ref_month
     FROM inflows WHERE id = ? AND user_id = ?`,
  )
    .bind(id, uid)
    .first<{ id: number; account_id: string; amount_cents: number; description: string; note: string; received_on: string; ref_month: string }>();
  if (!current) bad('Entrada não encontrada', 404);

  const newAmount = cents(data.amount_cents, 'valor', { required: false, min: 1 }) ?? current.amount_cents;
  const newDesc = data.description !== undefined
    ? (str(data.description, 'descrição', { required: false, max: 200 }) ?? '')
    : current.description;
  const newNote = data.note !== undefined
    ? (str(data.note, 'observação', { required: false, max: 300 }) ?? '')
    : current.note;
  const newDate = data.received_on !== undefined ? str(data.received_on, 'data')! : current.received_on;
  if (!isDate(newDate)) bad('Data inválida');

  const newAccount = typeof data.account_id === 'string' && data.account_id.trim()
    ? await resolveUserAccountSlug(c, data.account_id, uid)
    : current.account_id;
  const newRefMonth = data.reference_month !== undefined
    ? resolveRefMonth(data.reference_month, newDate)
    : current.ref_month;

  const stmts: D1PreparedStatement[] = [];
  if (newAmount !== current.amount_cents || newAccount !== current.account_id || newRefMonth !== current.ref_month) {
    if (newAccount === current.account_id && newRefMonth === current.ref_month) {
      stmts.push(await buildAccountBalanceDeltaStmt(c.env.DB, uid, newAccount, newRefMonth, newAmount - current.amount_cents));
    } else {
      stmts.push(await buildAccountBalanceDeltaStmt(c.env.DB, uid, current.account_id, current.ref_month, -current.amount_cents));
      stmts.push(await buildAccountBalanceDeltaStmt(c.env.DB, uid, newAccount, newRefMonth, newAmount));
    }
  }

  stmts.push(
    c.env.DB.prepare(
      `UPDATE inflows SET account_id = ?, amount_cents = ?, description = ?, note = ?, received_on = ?, reference_month = ?
       WHERE id = ? AND user_id = ?`,
    ).bind(newAccount, newAmount, newDesc, newNote, newDate, newRefMonth, id, uid),
  );

  await c.env.DB.batch(stmts);

  const row = await c.env.DB.prepare(
    `SELECT id, account_id, amount_cents, description, COALESCE(note, '') AS note, received_on,
            COALESCE(reference_month, substr(received_on, 1, 7)) AS reference_month, created_at
     FROM inflows WHERE id = ? AND user_id = ?`,
  )
    .bind(id, uid)
    .first();
  return c.json(row);
});

expensesRoutes.delete('/inflows/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  const uid = c.get('userId');
  await ensureInvestmentTables(c.env.DB);

  const inflow = await c.env.DB.prepare(
    `SELECT account_id, amount_cents, COALESCE(reference_month, substr(received_on, 1, 7)) AS ref_month
     FROM inflows WHERE id = ? AND user_id = ?`,
  )
    .bind(id, uid)
    .first<{ account_id: string; amount_cents: number; ref_month: string }>();

  if (inflow) {
    const linkedWithdrawal = await c.env.DB.prepare(
      'SELECT id, account_id, amount_cents, month FROM investment_withdrawals WHERE inflow_id = ? AND user_id = ?',
    )
      .bind(id, uid)
      .first<{ id: number; account_id: number; amount_cents: number; month: string }>();

    const stmts: D1PreparedStatement[] = [
      c.env.DB.prepare(
        `UPDATE account_balances SET initial_cents = MAX(0, initial_cents - ?)
         WHERE user_id = ? AND account_id = ? AND month = ?`,
      ).bind(inflow.amount_cents, uid, inflow.account_id, inflow.ref_month),
      c.env.DB.prepare('DELETE FROM inflows WHERE id = ? AND user_id = ?').bind(id, uid),
    ];

    if (linkedWithdrawal) {
      stmts.push(
        c.env.DB.prepare(
          `UPDATE investment_snapshots
           SET balance_cents = balance_cents + ?, delta_cents = delta_cents + ?
           WHERE user_id = ? AND account_id = ? AND month = ?`,
        ).bind(linkedWithdrawal.amount_cents, linkedWithdrawal.amount_cents, uid, linkedWithdrawal.account_id, linkedWithdrawal.month),
        c.env.DB.prepare(
          `UPDATE investment_snapshots
           SET balance_cents = balance_cents + ?
           WHERE user_id = ? AND account_id = ? AND month > ?`,
        ).bind(linkedWithdrawal.amount_cents, uid, linkedWithdrawal.account_id, linkedWithdrawal.month),
        c.env.DB.prepare('DELETE FROM investment_withdrawals WHERE id = ? AND user_id = ?').bind(linkedWithdrawal.id, uid),
      );
    }

    await c.env.DB.batch(stmts);
  }
  return c.json({ ok: true });
});

// ============================================================================
// IMPORTAÇÃO E RECONCILIAÇÃO DE EXTRATO DA CONTA (PDF / CSV NUBANK)
// ============================================================================

const STATEMENT_HINT_SYNONYMS: Record<string, RegExp> = {
  gasolina: /gasolina|combust|posto/i,
  condomínio: /condom[ií]nio|aluguel|casa|moradia/i,
  energia: /energia|luz|el[eé]trica|enel|energisa/i,
  internet: /internet|fibra|brisanet|wifi/i,
  'dados móveis': /dados\s*m[oó]veis|celular|telefone|vivo|claro|tim/i,
  moto: /\bmoto\b|suhai/i,
  farmácia: /farm[aá]cia|sa[uú]de|rem[eé]dio|m[eé]dic/i,
  feira: /feira|mercado|supermercad|atacarejo|alimenta/i,
  lanche: /lanche|restaurante|alimenta|comida|ifood|delivery/i,
  carro: /\bcarro\b|uber|transporte|ve[íi]cul|mobilidade/i,
  cabelo: /cabelo|barbearia|sal[aã]o|est[eé]tica/i,
  assinaturas: /assinatura|streaming|servi[çc]o/i,
  lidia: /lidia|esposa|fam[ií]lia/i,
  compras: /compra|loja|outros|pessoal/i,
};

function findStatementCategoryByHint(
  categories: { id: number; name: string }[],
  hint?: string,
): { id: number; name: string } | undefined {
  if (!hint) return undefined;
  const clean = hint.trim().toLowerCase();
  if (!clean) return undefined;
  const exact = categories.find((cat) => cat.name.trim().toLowerCase() === clean);
  if (exact) return exact;
  const rx = STATEMENT_HINT_SYNONYMS[clean];
  if (rx) {
    const syn = categories.find((cat) => rx.test(cat.name));
    if (syn) return syn;
  }
  return categories.find((cat) => cat.name.toLowerCase().includes(clean));
}

expensesRoutes.get('/expenses/statement-existing', async (c) => {
  const uid = c.get('userId');
  const start = str(c.req.query('start') ?? '', 'data inicial')!;
  const end = str(c.req.query('end') ?? '', 'data final')!;
  if (!isDate(start) || !isDate(end) || start > end) {
    bad('Período inválido para consulta de extrato');
  }

  const accountId = await resolveUserAccountSlug(c, c.req.query('account_id'), uid);
  await Promise.all([ensureWebhookRulesTables(c.env.DB), ensureInvestmentTables(c.env.DB)]);

  const [expRes, infRes, rulesRes, learnedRes] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT id, category_id, amount_cents, title, description, spent_on,
              COALESCE(reference_month, substr(spent_on, 1, 7)) AS reference_month,
              payment_method, COALESCE(tags, '') AS tags, COALESCE(raw_merchant, '') AS raw_merchant
       FROM expenses
       WHERE user_id = ? AND account_id = ? AND payment_method != 'credit'
         AND spent_on >= ? AND spent_on <= ?
       ORDER BY spent_on ASC, id ASC`,
    ).bind(uid, accountId, start, end),
    c.env.DB.prepare(
      `SELECT i.id, i.amount_cents, i.description, COALESCE(i.note, '') AS note, i.received_on,
              COALESCE(i.reference_month, substr(i.received_on, 1, 7)) AS reference_month,
              CASE WHEN iw.id IS NOT NULL THEN 1 ELSE 0 END AS is_investment_withdrawal
       FROM inflows i
       LEFT JOIN investment_withdrawals iw ON iw.inflow_id = i.id AND iw.user_id = i.user_id
       WHERE i.user_id = ? AND i.account_id = ?
         AND i.received_on >= ? AND i.received_on <= ?
       ORDER BY i.received_on ASC, i.id ASC`,
    ).bind(uid, accountId, start, end),
    c.env.DB.prepare(
      `SELECT id, pattern, target_title, category_id, default_description
       FROM webhook_rules WHERE user_id = ? ORDER BY length(pattern) DESC, id DESC`,
    ).bind(uid),
    c.env.DB.prepare(
      `SELECT LOWER(TRIM(COALESCE(NULLIF(raw_merchant, ''), title))) AS merchant_key,
              title, category_id
       FROM expenses
       WHERE user_id = ? AND TRIM(COALESCE(NULLIF(raw_merchant, ''), title)) != ''
       GROUP BY merchant_key
       ORDER BY MAX(id) DESC
       LIMIT 250`,
    ).bind(uid),
  ]);

  return c.json({
    account_id: accountId,
    period_start: start,
    period_end: end,
    expenses: expRes.results ?? [],
    inflows: infRes.results ?? [],
    rules: rulesRes.results ?? [],
    learned: learnedRes.results ?? [],
  });
});

expensesRoutes.post('/expenses/import-statement', async (c) => {
  const uid = c.get('userId');
  await Promise.all([
    ensureWebhookRulesTables(c.env.DB),
    ensureCreditCardTables(c.env.DB),
    ensureInvestmentTables(c.env.DB),
  ]);

  const data = await body(c, 262_144);
  const accountId = await resolveUserAccountSlug(c, data.account_id, uid);
  const periodStart = str(data.period_start, 'início do período')!;
  const periodEnd = str(data.period_end, 'fim do período')!;
  if (!isDate(periodStart) || !isDate(periodEnd) || periodStart > periodEnd) {
    bad('Período do extrato inválido');
  }

  const rawItems = data.items;
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    bad('Selecione pelo menos uma movimentação para importar');
  }
  if (rawItems.length > 500) {
    bad('Limite máximo de 500 movimentações por importação');
  }

  const replaceExisting = data.replace_existing !== false;
  const preserveCustomizations = data.preserve_customizations !== false;
  const updateBalance = data.update_balance === true;
  const closingBalanceCents = updateBalance
    ? (cents(data.closing_balance_cents ?? 0, 'saldo final da conta', { required: false, min: 0 }) ?? 0)
    : null;
  const balanceAnchor = data.balance_anchor === 'period_end' ? 'period_end' : 'now';

  const [catsRes, rulesRes, existingExpRes, existingInfRes] = await c.env.DB.batch([
    c.env.DB.prepare('SELECT id, name FROM categories WHERE user_id = ? ORDER BY sort_order, id').bind(uid),
    c.env.DB.prepare(
      `SELECT id, pattern, target_title, category_id, default_description
       FROM webhook_rules WHERE user_id = ? ORDER BY length(pattern) DESC, id DESC`,
    ).bind(uid),
    c.env.DB.prepare(
      `SELECT id, category_id, amount_cents, title, description, spent_on,
              COALESCE(reference_month, substr(spent_on, 1, 7)) AS reference_month,
              COALESCE(tags, '') AS tags
       FROM expenses
       WHERE user_id = ? AND account_id = ? AND payment_method != 'credit'
         AND spent_on >= ? AND spent_on <= ?
       ORDER BY id ASC`,
    ).bind(uid, accountId, periodStart, periodEnd),
    c.env.DB.prepare(
      `SELECT i.id, i.amount_cents, i.description, COALESCE(i.note, '') AS note, i.received_on,
              COALESCE(i.reference_month, substr(i.received_on, 1, 7)) AS reference_month,
              CASE WHEN iw.id IS NOT NULL THEN 1 ELSE 0 END AS is_investment_withdrawal
       FROM inflows i
       LEFT JOIN investment_withdrawals iw ON iw.inflow_id = i.id AND iw.user_id = i.user_id
       WHERE i.user_id = ? AND i.account_id = ?
         AND i.received_on >= ? AND i.received_on <= ?
       ORDER BY i.id ASC`,
    ).bind(uid, accountId, periodStart, periodEnd),
  ]);

  const categories = (catsRes.results ?? []) as { id: number; name: string }[];
  if (categories.length === 0) {
    bad('Crie pelo menos uma categoria antes de importar o extrato');
  }
  const categoryIds = new Set(categories.map((cat) => cat.id));
  const fallbackCategory =
    categories.find((cat) => cat.name.trim().toUpperCase() === 'OUTROS') ?? categories[0];

  const rules = (rulesRes.results ?? []) as {
    id: number;
    pattern: string;
    target_title: string;
    category_id: number | null;
    default_description: string;
  }[];

  type ExistingExpRow = {
    id: number;
    category_id: number;
    amount_cents: number;
    title: string;
    description: string;
    spent_on: string;
    reference_month: string;
    tags: string;
  };
  type ExistingInfRow = {
    id: number;
    amount_cents: number;
    description: string;
    note: string;
    received_on: string;
    reference_month: string;
    is_investment_withdrawal: number;
  };

  const existingExpenses = (existingExpRes.results ?? []) as ExistingExpRow[];
  const existingInflows = (existingInfRes.results ?? []) as ExistingInfRow[];

  const expBuckets = new Map<string, ExistingExpRow[]>();
  for (const row of existingExpenses) {
    const key = `${row.spent_on}|${row.amount_cents}`;
    const list = expBuckets.get(key) ?? [];
    list.push(row);
    expBuckets.set(key, list);
  }

  const infBuckets = new Map<string, ExistingInfRow[]>();
  const protectedWithdrawalInflows = new Map<string, number>();
  for (const row of existingInflows) {
    const key = `${row.received_on}|${row.amount_cents}`;
    if (Number(row.is_investment_withdrawal) === 1) {
      protectedWithdrawalInflows.set(key, (protectedWithdrawalInflows.get(key) ?? 0) + 1);
    } else {
      const list = infBuckets.get(key) ?? [];
      list.push(row);
      infBuckets.set(key, list);
    }
  }

  const nowUtc = new Date();
  const nowUtcSql = nowUtc.toISOString().slice(0, 19).replace('T', ' ');
  const tenSecAgoSql = new Date(nowUtc.getTime() - 10_000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ');
  const todayUtcDate = nowUtc.toISOString().slice(0, 10);
  const todayBrasilia = getTodayBrasilia();

  const stmts: D1PreparedStatement[] = [];
  let deletedExpenses = 0;
  let deletedInflows = 0;

  if (replaceExisting) {
    deletedExpenses = existingExpenses.length;
    deletedInflows = existingInflows.filter((r) => Number(r.is_investment_withdrawal) !== 1).length;

    stmts.push(
      c.env.DB.prepare(
        `DELETE FROM expenses
         WHERE user_id = ? AND account_id = ? AND payment_method != 'credit'
           AND spent_on >= ? AND spent_on <= ?`,
      ).bind(uid, accountId, periodStart, periodEnd),
      c.env.DB.prepare(
        `DELETE FROM inflows
         WHERE user_id = ? AND account_id = ?
           AND received_on >= ? AND received_on <= ?
           AND id NOT IN (
             SELECT inflow_id FROM investment_withdrawals
             WHERE user_id = ? AND inflow_id IS NOT NULL
           )`,
      ).bind(uid, accountId, periodStart, periodEnd, uid),
    );
  }

  let importedExpenses = 0;
  let importedInflows = 0;
  let skippedCount = 0;

  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;

    const kind = item.kind === 'inflow' ? 'inflow' : 'expense';
    const itemDate = str(item.date, 'data da movimentação')!;
    if (!isDate(itemDate)) bad(`Data inválida na movimentação: ${itemDate}`);
    const amountCents = cents(item.amount_cents, 'valor da movimentação', { min: 1 })!;
    const key = `${itemDate}|${amountCents}`;
    const itemCreatedAt = itemDate < todayUtcDate ? `${itemDate} 12:00:00` : tenSecAgoSql;

    if (kind === 'inflow') {
      // Nunca duplica entradas já vinculadas a resgate de investimentos
      const protectedQty = protectedWithdrawalInflows.get(key) ?? 0;
      if (protectedQty > 0) {
        protectedWithdrawalInflows.set(key, protectedQty - 1);
        skippedCount += 1;
        continue;
      }

      const matchedPrev = infBuckets.get(key)?.shift();
      if (!replaceExisting && matchedPrev) {
        skippedCount += 1;
        continue;
      }

      const rawTitle =
        str(item.title ?? item.description ?? '', 'descrição da entrada', {
          required: false,
          max: 200,
        }) ?? '';
      const rawNote =
        str(item.note ?? '', 'observação da entrada', { required: false, max: 300 }) ?? '';

      const finalDesc =
        (preserveCustomizations && matchedPrev && item.preserve_matched === true
          ? matchedPrev.description
          : rawTitle) || 'Entrada via Extrato';
      const finalNote =
        preserveCustomizations && matchedPrev && !rawNote ? matchedPrev.note : rawNote;
      const refMonth = resolveRefMonth(
        item.reference_month ?? matchedPrev?.reference_month,
        itemDate,
      );

      stmts.push(
        c.env.DB.prepare(
          `INSERT INTO inflows (user_id, account_id, amount_cents, description, note, received_on, reference_month, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(uid, accountId, amountCents, finalDesc, finalNote, itemDate, refMonth, itemCreatedAt),
      );
      importedInflows += 1;
      continue;
    }

    // Saída (debit / pix)
    const matchedPrev = expBuckets.get(key)?.shift();
    if (!replaceExisting && matchedPrev) {
      skippedCount += 1;
      continue;
    }

    const paymentMethod = item.payment_method === 'pix' ? 'pix' : 'debit';
    const rawCounterparty =
      typeof item.raw_counterparty === 'string' && item.raw_counterparty.trim()
        ? item.raw_counterparty.trim().slice(0, 120)
        : '';

    let title = str(item.title, 'título da saída', { max: 120 })!;
    let description =
      str(item.description ?? '', 'observação', { required: false, max: 300 }) ?? '';
    const tags =
      preserveCustomizations && matchedPrev ? matchedPrev.tags : '';

    let categoryId: number | null = null;
    if (
      item.category_id !== undefined &&
      item.category_id !== null &&
      item.category_id !== '' &&
      categoryIds.has(Number(item.category_id))
    ) {
      categoryId = Number(item.category_id);
    }

    const matchedRule = matchWebhookRule(rawCounterparty || title, description, rules);
    if (matchedRule) {
      if (!matchedPrev && matchedRule.target_title) title = matchedRule.target_title;
      if (!description && matchedRule.default_description) {
        description = matchedRule.default_description;
      }
      if (!categoryId && matchedRule.category_id && categoryIds.has(matchedRule.category_id)) {
        categoryId = matchedRule.category_id;
      }
    }

    if (!categoryId && preserveCustomizations && matchedPrev && categoryIds.has(matchedPrev.category_id)) {
      categoryId = matchedPrev.category_id;
    }
    if (!categoryId && typeof item.category_hint === 'string') {
      categoryId = findStatementCategoryByHint(categories, item.category_hint)?.id ?? null;
    }
    if (!categoryId) {
      categoryId = fallbackCategory.id;
    }

    const refMonth = resolveRefMonth(
      item.reference_month ?? matchedPrev?.reference_month,
      itemDate,
    );

    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO expenses (
           user_id, category_id, amount_cents, title, description,
           spent_on, reference_month, payment_method, account_id,
           installment_current, installment_total, tags, needs_review, raw_merchant, created_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, 0, ?, ?)`,
      ).bind(
        uid,
        categoryId,
        amountCents,
        title,
        description,
        itemDate,
        refMonth,
        paymentMethod,
        accountId,
        tags,
        (rawCounterparty || title).slice(0, 120),
        itemCreatedAt,
      ),
    );
    importedExpenses += 1;
  }

  // Atualiza saldo da conta com âncora temporal exata para refletir o valor final
  let appliedBalanceCents: number | null = null;
  if (updateBalance && closingBalanceCents !== null) {
    const balanceMonth =
      typeof data.balance_month === 'string' && /^\d{4}-\d{2}$/.test(data.balance_month)
        ? data.balance_month
        : periodEnd.slice(0, 7);
    const anchorTimestamp =
      balanceAnchor === 'period_end' && periodEnd < todayBrasilia
        ? `${periodEnd} 23:59:59`
        : nowUtcSql;

    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO account_balances (user_id, month, account_id, initial_cents, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id, month, account_id)
         DO UPDATE SET initial_cents = excluded.initial_cents, updated_at = excluded.updated_at`,
      ).bind(uid, balanceMonth, accountId, closingBalanceCents, anchorTimestamp),
    );
    appliedBalanceCents = closingBalanceCents;
  }

  for (let i = 0; i < stmts.length; i += 50) {
    await c.env.DB.batch(stmts.slice(i, i + 50));
  }

  return c.json({
    ok: true,
    account_id: accountId,
    period_start: periodStart,
    period_end: periodEnd,
    deleted_expenses: deletedExpenses,
    deleted_inflows: deletedInflows,
    imported_expenses: importedExpenses,
    imported_inflows: importedInflows,
    skipped_count: skippedCount,
    updated_balance_cents: appliedBalanceCents,
  });
});

