import { Hono } from 'hono';
import type { AppEnv } from '../types';
import { randomToken, sha256 } from '../auth';
import { checkRateLimit, getClientIp, logSecurityEvent } from '../security';
import { cleanEstablishmentName, parseNubankNotification } from '../nubank-parser';
import { computeInstallmentEntry, getTodayBrasilia } from '../domain/finance';
import { bad, body, buildNewMonthBalanceInsert, idParam } from '../lib/http';

export const webhooksRoutes = new Hono<AppEnv>();

// ============================================================================
// INTEGRAÇÃO NUBANK / MACRODROID (WEBHOOK AUTOMÁTICO)
// ============================================================================

webhooksRoutes.get('/user/webhook-token', async (c) => {
  const uid = c.get('userId');
  const user = await c.env.DB.prepare('SELECT webhook_token FROM users WHERE id = ?')
    .bind(uid)
    .first<{ webhook_token: string | null }>();

  let token = user?.webhook_token;
  if (!token) {
    token = 'capi_live_' + randomToken() + randomToken().slice(0, 8);
    await c.env.DB.prepare('UPDATE users SET webhook_token = ? WHERE id = ?')
      .bind(token, uid)
      .run();
  }

  const url = new URL(c.req.url);
  const webhookUrl = `${url.origin}/api/integrations/nubank?token=${token}`;

  return c.json({ webhook_token: token, webhook_url: webhookUrl });
});

webhooksRoutes.post('/user/webhook-token/regenerate', async (c) => {
  const uid = c.get('userId');
  const token = 'capi_live_' + randomToken() + randomToken().slice(0, 8);
  await c.env.DB.prepare('UPDATE users SET webhook_token = ? WHERE id = ?')
    .bind(token, uid)
    .run();

  await logSecurityEvent(c.env.DB, c, 'WEBHOOK_TOKEN_REGENERATED', 'Token de webhook regenerado pelo usuário', uid);

  const url = new URL(c.req.url);
  const webhookUrl = `${url.origin}/api/integrations/nubank?token=${token}`;

  return c.json({ webhook_token: token, webhook_url: webhookUrl });
});

webhooksRoutes.get('/user/webhook-logs', async (c) => {
  const uid = c.get('userId');
  const { results } = await c.env.DB.prepare(
    `SELECT id, title, body, parsed_type, status, result_summary, expense_id, created_at
     FROM webhook_logs
     WHERE user_id = ?
     ORDER BY id DESC LIMIT 40`,
  )
    .bind(uid)
    .all();
  return c.json(results);
});

webhooksRoutes.post('/user/webhook-logs/:id/reprocess', async (c) => {
  const uid = c.get('userId');
  const logId = idParam(c.req.param('id'));
  const log = await c.env.DB.prepare(
    'SELECT id, title, body FROM webhook_logs WHERE id = ? AND user_id = ?',
  )
    .bind(logId, uid)
    .first<{ id: number; title: string; body: string }>();

  if (!log) bad('Log de webhook não encontrado', 404);

  const parsed = parseNubankNotification(log.title, log.body);
  if (parsed.title) parsed.title = cleanEstablishmentName(parsed.title);

  if (parsed.type === 'ignore' || parsed.amount_cents <= 0) {
    bad(`Não foi possível extrair valor válido deste log (${parsed.description || 'ignorado'})`);
  }

  const today = getTodayBrasilia();

  const learned = await c.env.DB.prepare(
    'SELECT category_id FROM expenses WHERE user_id = ? AND lower(title) = lower(?) ORDER BY id DESC LIMIT 1',
  )
    .bind(uid, parsed.title)
    .first<{ category_id: number }>();

  const categories = await c.env.DB.prepare('SELECT id, name FROM categories WHERE user_id = ?')
    .bind(uid)
    .all<{ id: number; name: string }>();

  let matchedCat = learned
    ? categories.results.find((cat) => cat.id === learned.category_id)
    : undefined;
  if (!matchedCat) {
    const targetCategoryHint = (parsed.category_hint || 'OUTROS').toUpperCase();
    matchedCat =
      categories.results.find((cat) => cat.name.toUpperCase() === targetCategoryHint) ||
      categories.results.find((cat) => cat.name.toUpperCase() === 'OUTROS') ||
      categories.results[0];
  }
  const categoryId = matchedCat?.id ?? 1;

  const { id: expId } = (await c.env.DB.prepare(
    `INSERT INTO expenses (user_id, category_id, amount_cents, title, description, spent_on, payment_method, account_id, installment_current, installment_total)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'nubank', 1, 1) RETURNING id`,
  )
    .bind(uid, categoryId, parsed.amount_cents, parsed.title, parsed.description, today, parsed.payment_method)
    .first<{ id: number }>())!;

  const summary = `Reprocessado: ${parsed.title} — R$ ${(parsed.amount_cents / 100).toFixed(2).replace('.', ',')} (${matchedCat?.name || 'Outros'})`;
  await c.env.DB.prepare(
    `UPDATE webhook_logs SET status = 'processed', result_summary = ?, expense_id = ? WHERE id = ?`,
  )
    .bind(summary, expId, log.id)
    .run();

  return c.json({ ok: true, expense_id: expId, summary });
});

webhooksRoutes.post('/integrations/nubank', async (c) => {
  const ip = getClientIp(c);

  await checkRateLimit(c.env.DB, {
    key: `webhook_flood:${ip}`,
    maxPoints: 120,
    windowMs: 60_000,
    blockDurationMs: 60_000,
    errorMessage: 'Muitas requisições de webhook. Aguarde um instante.',
  });

  const authHeader = c.req.header('Authorization');
  let token: string | undefined =
    c.req.header('X-Api-Key') || (authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined);
  if (!token) token = c.req.query('token') || undefined;

  const rawData: Record<string, any> = (await body(c).catch(() => ({}))) as Record<string, any>;
  if (!token && typeof rawData.token === 'string') {
    token = rawData.token;
  }

  if (!token || typeof token !== 'string' || token.length < 16) {
    await logSecurityEvent(c.env.DB, c, 'WEBHOOK_UNAUTHORIZED', 'Tentativa de webhook sem token ou com token curto');
    return c.json({ error: 'Token de autenticação não fornecido ou inválido' }, 401);
  }

  const user = await c.env.DB.prepare(
    'SELECT id, username, is_active FROM users WHERE webhook_token = ?',
  )
    .bind(token)
    .first<{ id: number; username: string; is_active: number }>();

  if (!user || user.is_active === 0) {
    await logSecurityEvent(c.env.DB, c, 'WEBHOOK_TOKEN_INVALID', `Token inválido tentou webhook: ${token.slice(0, 10)}...`);
    return c.json({ error: 'Token de integração inválido ou conta inativa' }, 401);
  }

  if (rawData.test === true || rawData.ping === true) {
    return c.json({
      ok: true,
      status: 'pong',
      message: `Conexão bem-sucedida para o usuário ${user.username}! Capi Finance pronto para receber notificações.`,
    });
  }

  const title = String(rawData.title || rawData.notification_title || rawData.header || '').trim();
  const text = String(rawData.text || rawData.notification_text || rawData.message || rawData.content || '').trim();
  const today = getTodayBrasilia();

  const dedupHash = await sha256(`${user.id}:${title}:${text}:${today}`);
  const recentDupLog = await c.env.DB.prepare(
    `SELECT id, expense_id, result_summary FROM webhook_logs
     WHERE user_id = ? AND dedup_hash = ? AND status = 'processed' AND created_at > datetime('now', '-3 minutes')
     LIMIT 1`,
  )
    .bind(user.id, dedupHash)
    .first<{ id: number; expense_id: number | null; result_summary: string }>();

  if (recentDupLog) {
    await c.env.DB.prepare(
      `INSERT INTO webhook_logs (user_id, title, body, dedup_hash, parsed_type, status, result_summary, expense_id)
       VALUES (?, ?, ?, ?, 'duplicate', 'duplicate', 'Ignorado por chave de idempotência (envio duplicado)', ?)`,
    )
      .bind(user.id, title.slice(0, 150), text.slice(0, 300), dedupHash, recentDupLog.expense_id)
      .run();

    return c.json({
      ok: true,
      action: 'ignored_duplicate',
      message: 'Notificação idêntica já processada recentemente (Idempotência)',
      expense_id: recentDupLog.expense_id,
    });
  }

  const parsed = parseNubankNotification(title, text);

  await logSecurityEvent(
    c.env.DB,
    c,
    'WEBHOOK_DEBUG',
    `Recebido: title="${title}" | text="${text}" | parsed=${parsed.type} R$ ${(parsed.amount_cents / 100).toFixed(2)}`,
    user.id,
  );

  if (typeof rawData.amount_cents === 'number' && rawData.amount_cents > 0) {
    parsed.amount_cents = rawData.amount_cents;
  }
  if (typeof rawData.title === 'string' && rawData.title.trim() && parsed.title === 'Compra Nubank') {
    parsed.title = cleanEstablishmentName(rawData.title.trim()) || 'Compra Nubank';
  }
  if (parsed.title) {
    parsed.title = cleanEstablishmentName(parsed.title);
  }

  if (parsed.type === 'ignore' || parsed.amount_cents <= 0) {
    const reason = parsed.description || 'Notificação sem valor financeiro ou ignorada por regra';
    await c.env.DB.prepare(
      `INSERT INTO webhook_logs (user_id, title, body, dedup_hash, parsed_type, status, result_summary)
       VALUES (?, ?, ?, ?, 'ignore', 'ignored', ?)`,
    )
      .bind(user.id, title.slice(0, 150), text.slice(0, 300), dedupHash, reason.slice(0, 200))
      .run();

    return c.json({
      ok: true,
      action: 'ignored',
      reason,
      raw_text: parsed.raw_text,
    });
  }

  if (parsed.type === 'refund') {
    const matchingExpense = await c.env.DB.prepare(
      `SELECT id, title, amount_cents FROM expenses
       WHERE user_id = ? AND amount_cents = ?
       ORDER BY id DESC LIMIT 1`,
    )
      .bind(user.id, parsed.amount_cents)
      .first<{ id: number; title: string; amount_cents: number }>();

    if (matchingExpense) {
      await c.env.DB.prepare('DELETE FROM expenses WHERE id = ? AND user_id = ?')
        .bind(matchingExpense.id, user.id)
        .run();

      const summary = `Estorno automático: lançamento "${matchingExpense.title}" (R$ ${(parsed.amount_cents / 100).toFixed(2).replace('.', ',')}) revertido!`;
      await c.env.DB.prepare(
        `INSERT INTO webhook_logs (user_id, title, body, dedup_hash, parsed_type, status, result_summary, expense_id)
         VALUES (?, ?, ?, ?, 'refund', 'processed', ?, ?)`,
      )
        .bind(user.id, title.slice(0, 150), text.slice(0, 300), dedupHash, summary, matchingExpense.id)
        .run();

      return c.json({
        ok: true,
        action: 'refund_reverted',
        message: summary,
        reverted_expense_id: matchingExpense.id,
      });
    } else {
      const { id: inflowId } = (await c.env.DB.prepare(
        `INSERT INTO inflows (user_id, account_id, amount_cents, description, received_on)
         VALUES (?, 'nubank', ?, ?, ?) RETURNING id`,
      )
        .bind(user.id, parsed.amount_cents, `Estorno/Reembolso: ${parsed.title}`, today)
        .first<{ id: number }>())!;

      const summary = `Estorno creditado como entrada: R$ ${(parsed.amount_cents / 100).toFixed(2).replace('.', ',')}`;
      await c.env.DB.prepare(
        `INSERT INTO webhook_logs (user_id, title, body, dedup_hash, parsed_type, status, result_summary)
         VALUES (?, ?, ?, ?, 'refund', 'processed', ?)`,
      )
        .bind(user.id, title.slice(0, 150), text.slice(0, 300), dedupHash, summary)
        .run();

      return c.json({
        ok: true,
        action: 'refund_credited',
        inflow_id: inflowId,
        message: summary,
      });
    }
  }

  if (parsed.type === 'expense') {
    const existing = await c.env.DB.prepare(
      `SELECT id FROM expenses
       WHERE user_id = ? AND amount_cents = ? AND title = ? AND created_at > datetime('now', '-2 minutes')`,
    )
      .bind(user.id, parsed.amount_cents, parsed.title)
      .first<{ id: number }>();

    if (existing) {
      return c.json({
        ok: true,
        action: 'ignored_duplicate',
        message: 'Lançamento já registrado recentemente (anti-duplicação)',
        expense_id: existing.id,
      });
    }

    const learned = await c.env.DB.prepare(
      'SELECT category_id FROM expenses WHERE user_id = ? AND lower(title) = lower(?) ORDER BY id DESC LIMIT 1',
    )
      .bind(user.id, parsed.title)
      .first<{ category_id: number }>();

    const categories = await c.env.DB.prepare('SELECT id, name FROM categories WHERE user_id = ?')
      .bind(user.id)
      .all<{ id: number; name: string }>();

    let matchedCat = learned
      ? categories.results.find((cat) => cat.id === learned.category_id)
      : undefined;

    if (!matchedCat) {
      const targetCategoryHint = (parsed.category_hint || 'OUTROS').toUpperCase();
      matchedCat = categories.results.find((cat) => cat.name.toUpperCase() === targetCategoryHint);
      if (!matchedCat) {
        matchedCat = categories.results.find((cat) => cat.name.toUpperCase() === 'OUTROS') || categories.results[0];
      }
    }
    const categoryId = matchedCat?.id ?? 1;
    const formattedAmount = `R$ ${(parsed.amount_cents / 100).toFixed(2).replace('.', ',')}`;
    const notificationMsg = `Compra de ${formattedAmount} em ${parsed.title} lançada em ${matchedCat?.name || 'Outros'}!`;

    if (parsed.installments <= 1) {
      const { id } = (await c.env.DB.prepare(
        `INSERT INTO expenses (user_id, category_id, amount_cents, title, description, spent_on, payment_method, account_id, installment_current, installment_total)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'nubank', 1, 1) RETURNING id`,
      )
        .bind(
          user.id,
          categoryId,
          parsed.amount_cents,
          parsed.title,
          parsed.description,
          today,
          parsed.payment_method,
        )
        .first<{ id: number }>())!;

      await c.env.DB.prepare(
        `INSERT INTO webhook_logs (user_id, title, body, dedup_hash, parsed_type, status, result_summary, expense_id)
         VALUES (?, ?, ?, ?, 'expense', 'processed', ?, ?)`,
      )
        .bind(user.id, title.slice(0, 150), text.slice(0, 300), dedupHash, notificationMsg, id)
        .run();

      await logSecurityEvent(c.env.DB, c, 'WEBHOOK_NUBANK_EXPENSE', `Despesa automática: ${parsed.title} (${formattedAmount})`, user.id);

      return c.json(
        {
          ok: true,
          action: 'expense_created',
          notification_message: notificationMsg,
          data: {
            id,
            title: parsed.title,
            amount_cents: parsed.amount_cents,
            amount_formatted: formattedAmount,
            category: matchedCat?.name,
            learned_from_history: Boolean(learned),
            payment_method: parsed.payment_method,
            spent_on: today,
          },
        },
        201,
      );
    } else {
      const groupId = randomToken();
      const baseInstallment = Math.floor(parsed.amount_cents / parsed.installments);
      const remainder = parsed.amount_cents % parsed.installments;

      const statements: D1PreparedStatement[] = [];
      for (let i = 1; i <= parsed.installments; i++) {
        const instAmount = i === 1 ? baseInstallment + remainder : baseInstallment;
        const { spent_on: instDate, reference_month: instRefMonth } = computeInstallmentEntry(
          today,
          i,
          today.slice(0, 7),
        );
        statements.push(
          c.env.DB.prepare(
            `INSERT INTO expenses (user_id, category_id, amount_cents, title, description, spent_on, reference_month, payment_method, account_id, installment_current, installment_total, installment_group_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'credit', 'nubank', ?, ?, ?)`,
          ).bind(
            user.id,
            categoryId,
            instAmount,
            parsed.title,
            parsed.description,
            instDate,
            instRefMonth,
            i,
            parsed.installments,
            groupId,
          ),
        );
      }
      await c.env.DB.batch(statements);

      await c.env.DB.prepare(
        `INSERT INTO webhook_logs (user_id, title, body, dedup_hash, parsed_type, status, result_summary)
         VALUES (?, ?, ?, ?, 'expense_installments', 'processed', ?)`,
      )
        .bind(user.id, title.slice(0, 150), text.slice(0, 300), dedupHash, `${notificationMsg} (${parsed.installments}x)`)
        .run();

      await logSecurityEvent(c.env.DB, c, 'WEBHOOK_NUBANK_EXPENSE_PARCELADO', `Despesa parcelada (${parsed.installments}x): ${parsed.title}`, user.id);

      return c.json(
        {
          ok: true,
          action: 'expense_installment_created',
          notification_message: `${notificationMsg} (${parsed.installments}x)`,
          data: {
            title: parsed.title,
            installments: parsed.installments,
            total_amount_formatted: formattedAmount,
            first_installment_formatted: `R$ ${((baseInstallment + remainder) / 100).toFixed(2).replace('.', ',')}`,
            category: matchedCat?.name,
            spent_on: today,
          },
        },
        201,
      );
    }
  }

  if (parsed.type === 'inflow') {
    const existingInflow = await c.env.DB.prepare(
      `SELECT id FROM inflows
       WHERE user_id = ? AND amount_cents = ? AND description = ? AND created_at > datetime('now', '-2 minutes')`,
    )
      .bind(user.id, parsed.amount_cents, parsed.description)
      .first<{ id: number }>();

    if (existingInflow) {
      return c.json({
        ok: true,
        action: 'ignored_duplicate',
        message: 'Entrada já registrada recentemente (anti-duplicação)',
        inflow_id: existingInflow.id,
      });
    }

    const inflowMonth = today.slice(0, 7);

    const existingBalance = await c.env.DB.prepare(
      `SELECT id, initial_cents FROM account_balances WHERE user_id = ? AND account_id = 'nubank' AND month = ?`,
    )
      .bind(user.id, inflowMonth)
      .first<{ id: number; initial_cents: number }>();

    let balanceStmt: D1PreparedStatement;
    if (existingBalance) {
      balanceStmt = c.env.DB.prepare(
        `UPDATE account_balances SET initial_cents = initial_cents + ? WHERE id = ? AND user_id = ?`,
      ).bind(parsed.amount_cents, existingBalance.id, user.id);
    } else {
      balanceStmt = await buildNewMonthBalanceInsert(c.env.DB, user.id, 'nubank', inflowMonth, parsed.amount_cents);
    }

    const [insertRes] = await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO inflows (user_id, account_id, amount_cents, description, received_on)
         VALUES (?, 'nubank', ?, ?, ?) RETURNING id`,
      ).bind(user.id, parsed.amount_cents, parsed.description, today),
      balanceStmt,
    ]);

    const id = (insertRes.results[0] as { id: number }).id;

    const inflowSummary = `Entrada recebida: R$ ${(parsed.amount_cents / 100).toFixed(2).replace('.', ',')} (${parsed.title})`;
    await c.env.DB.prepare(
      `INSERT INTO webhook_logs (user_id, title, body, dedup_hash, parsed_type, status, result_summary)
       VALUES (?, ?, ?, ?, 'inflow', 'processed', ?)`,
    )
      .bind(user.id, title.slice(0, 150), text.slice(0, 300), dedupHash, inflowSummary)
      .run();

    await logSecurityEvent(c.env.DB, c, 'WEBHOOK_NUBANK_INFLOW', `Entrada automática: R$ ${(parsed.amount_cents / 100).toFixed(2)}`, user.id);

    return c.json(
      {
        ok: true,
        action: 'inflow_created',
        notification_message: inflowSummary,
        data: {
          id,
          amount_cents: parsed.amount_cents,
          amount_formatted: `R$ ${(parsed.amount_cents / 100).toFixed(2).replace('.', ',')}`,
          description: parsed.description,
          received_on: today,
        },
      },
      201,
    );
  }

  return c.json({ ok: false, message: 'Tipo não processável' }, 400);
});
