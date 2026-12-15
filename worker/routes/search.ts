import { Hono } from 'hono';
import type { AppEnv } from '../types';

export const searchRoutes = new Hono<AppEnv>();

/** Extrai valor em centavos se o termo de busca parecer um número/moeda (ex: "150", "18,90", "R$ 95.87") */
export function parseSearchAmountCents(raw: string): number | null {
  const cleaned = raw.replace(/^r\$\s*/i, '').trim();
  if (!/^\d{1,3}(\.\d{3})*(,\d{1,2})?$|^\d+([.,]\d{1,2})?$/.test(cleaned)) {
    return null;
  }
  let normalized = cleaned;
  if (cleaned.includes(',')) {
    normalized = cleaned.replace(/\./g, '').replace(',', '.');
  }
  const num = Number(normalized);
  if (!Number.isFinite(num) || num <= 0 || num > 10_000_000) return null;
  return Math.round(num * 100);
}

searchRoutes.get('/search', async (c) => {
  const uid = c.get('userId');
  const rawQ = (c.req.query('q') || '').trim().slice(0, 80);

  if (rawQ.length < 1) {
    return c.json({
      query: '',
      expenses: [],
      expenses_total_count: 0,
      expenses_total_cents: 0,
      inflows: [],
      reminders: [],
      categories: [],
    });
  }

  const like = `%${rawQ.toLowerCase()}%`;
  const amountCents = parseSearchAmountCents(rawQ);
  const amountOrZero = amountCents ?? -1;

  const [expRes, expAggRes, infRes, remRes, catRes] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT e.id, e.category_id, c.name AS category_name, e.amount_cents,
              e.title, e.description, e.spent_on,
              COALESCE(e.reference_month, substr(e.spent_on, 1, 7)) AS reference_month,
              e.payment_method, COALESCE(e.account_id, 'nubank') AS account_id,
              e.installment_current, e.installment_total
       FROM expenses e
       JOIN categories c ON c.id = e.category_id AND c.user_id = e.user_id
       WHERE e.user_id = ?
         AND (
           LOWER(e.title) LIKE ?
           OR LOWER(COALESCE(e.description, '')) LIKE ?
           OR LOWER(COALESCE(e.tags, '')) LIKE ?
           OR LOWER(c.name) LIKE ?
           OR LOWER(COALESCE(e.account_id, '')) LIKE ?
           OR (? > 0 AND e.amount_cents = ?)
         )
       ORDER BY e.spent_on DESC, e.id DESC
       LIMIT 40`,
    ).bind(uid, like, like, like, like, like, amountOrZero, amountOrZero),
    c.env.DB.prepare(
      `SELECT COUNT(*) AS total_count, COALESCE(SUM(e.amount_cents), 0) AS total_cents
       FROM expenses e
       JOIN categories c ON c.id = e.category_id AND c.user_id = e.user_id
       WHERE e.user_id = ?
         AND (
           LOWER(e.title) LIKE ?
           OR LOWER(COALESCE(e.description, '')) LIKE ?
           OR LOWER(COALESCE(e.tags, '')) LIKE ?
           OR LOWER(c.name) LIKE ?
           OR LOWER(COALESCE(e.account_id, '')) LIKE ?
           OR (? > 0 AND e.amount_cents = ?)
         )`,
    ).bind(uid, like, like, like, like, like, amountOrZero, amountOrZero),
    c.env.DB.prepare(
      `SELECT id, account_id, amount_cents, description, COALESCE(note, '') AS note,
              received_on, COALESCE(reference_month, substr(received_on, 1, 7)) AS reference_month
       FROM inflows
       WHERE user_id = ?
         AND (
           LOWER(COALESCE(description, '')) LIKE ?
           OR LOWER(COALESCE(note, '')) LIKE ?
           OR LOWER(COALESCE(account_id, '')) LIKE ?
           OR (? > 0 AND amount_cents = ?)
         )
       ORDER BY received_on DESC, id DESC
       LIMIT 20`,
    ).bind(uid, like, like, like, amountOrZero, amountOrZero),
    c.env.DB.prepare(
      `SELECT r.id, r.title, r.date, r.time, r.amount_cents, r.is_completed,
              c.name AS category_name
       FROM reminders r
       LEFT JOIN categories c ON c.id = r.category_id AND c.user_id = r.user_id
       WHERE r.user_id = ?
         AND (
           LOWER(r.title) LIKE ?
           OR LOWER(COALESCE(c.name, '')) LIKE ?
           OR (? > 0 AND r.amount_cents = ?)
         )
       ORDER BY r.date DESC, r.id DESC
       LIMIT 20`,
    ).bind(uid, like, like, amountOrZero, amountOrZero),
    c.env.DB.prepare(
      `SELECT id, name, budget_cents, COALESCE(is_fixed, 1) AS is_fixed, COALESCE(icon, '') AS icon, note
       FROM categories
       WHERE user_id = ?
         AND (LOWER(name) LIKE ? OR LOWER(COALESCE(note, '')) LIKE ?)
       ORDER BY is_fixed DESC, sort_order, id
       LIMIT 10`,
    ).bind(uid, like, like),
  ]);

  const agg = (expAggRes.results[0] as { total_count: number; total_cents: number } | undefined) ?? {
    total_count: 0,
    total_cents: 0,
  };

  return c.json({
    query: rawQ,
    expenses: expRes.results,
    expenses_total_count: Number(agg.total_count ?? 0),
    expenses_total_cents: Number(agg.total_cents ?? 0),
    inflows: infRes.results,
    reminders: remRes.results,
    categories: catRes.results,
  });
});
