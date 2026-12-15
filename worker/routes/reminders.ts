import { Hono } from 'hono';
import type { AppEnv } from '../types';
import { isDate, monthRange } from '../domain/finance';
import {
  REMINDER_SELECT,
  assertCategory,
  bad,
  body,
  cents,
  idParam,
  str,
  validHexColor,
} from '../lib/http';

export const remindersRoutes = new Hono<AppEnv>();

// ---------- lembretes (reminders) e calendário ----------
remindersRoutes.get('/reminders', async (c) => {
  const uid = c.get('userId');
  const month = c.req.query('month');
  const date = c.req.query('date');

  let query = `${REMINDER_SELECT} WHERE r.user_id = ?`;
  const params: (string | number)[] = [uid];

  if (month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    const [start, end] = monthRange(month);
    query += ' AND r.date >= ? AND r.date < ?';
    params.push(start, end);
  } else if (date && isDate(date)) {
    query += ' AND r.date = ?';
    params.push(date);
  }

  query += ' ORDER BY r.date ASC, (r.time IS NULL) ASC, r.time ASC, r.id ASC';

  const { results } = await c.env.DB.prepare(query).bind(...params).all();
  return c.json(results);
});

remindersRoutes.post('/reminders', async (c) => {
  const uid = c.get('userId');
  const data = await body(c);
  const title = str(data.title, 'título', { max: 120 })!;
  const date = str(data.date, 'data')!;
  if (!isDate(date)) bad('Data inválida (use YYYY-MM-DD)');

  let time: string | null = null;
  if (typeof data.time === 'string' && data.time.trim()) {
    const t = data.time.trim();
    if (!/^\d{2}:\d{2}$/.test(t)) bad('Horário inválido (use HH:MM)');
    time = t;
  }

  const amountCents = cents(data.amount_cents, 'valor', { required: false });
  const categoryId = typeof data.category_id === 'number' ? data.category_id : undefined;
  if (categoryId !== undefined) await assertCategory(c, categoryId, uid);

  const notify = data.notify === 0 || data.notify === false ? 0 : 1;
  const recurrence = data.recurrence === 'monthly' ? 'monthly' : 'none';

  // Replicação mensal para múltiplos meses selecionados
  let targetMonths: string[] = [];
  if (Array.isArray(data.months) && data.months.length > 0) {
    targetMonths = data.months.filter(
      (m: unknown): m is string => typeof m === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(m),
    );
  } else if (recurrence === 'monthly') {
    const [y, m] = date.split('-').map(Number);
    for (let i = 0; i < 12; i++) {
      const curDate = new Date(y, m - 1 + i, 1);
      const curY = curDate.getFullYear();
      const curM = String(curDate.getMonth() + 1).padStart(2, '0');
      targetMonths.push(`${curY}-${curM}`);
    }
  }

  if (targetMonths.length > 0) {
    const [, , dStr] = date.split('-');
    const dayNum = Number(dStr);
    let firstCreatedId: number | null = null;

    for (const ym of targetMonths) {
      const [y, m] = ym.split('-').map(Number);
      const lastDay = new Date(y, m, 0).getDate();
      const actualDay = Math.min(dayNum, lastDay);
      const rowDate = `${y}-${String(m).padStart(2, '0')}-${String(actualDay).padStart(2, '0')}`;

      const res = await c.env.DB.prepare(
        `INSERT INTO reminders (user_id, title, date, time, amount_cents, category_id, notify, recurrence)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      )
        .bind(uid, title, rowDate, time, amountCents ?? null, categoryId ?? null, notify, recurrence)
        .first<{ id: number }>();

      if (!firstCreatedId || rowDate === date) {
        firstCreatedId = res!.id;
      }
    }

    const created = await c.env.DB.prepare(`${REMINDER_SELECT} WHERE r.id = ? AND r.user_id = ?`)
      .bind(firstCreatedId!, uid)
      .first();

    return c.json(created, 201);
  }

  const res = await c.env.DB.prepare(
    `INSERT INTO reminders (user_id, title, date, time, amount_cents, category_id, notify, recurrence)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
  )
    .bind(uid, title, date, time, amountCents ?? null, categoryId ?? null, notify, recurrence)
    .first<{ id: number }>();

  const created = await c.env.DB.prepare(`${REMINDER_SELECT} WHERE r.id = ? AND r.user_id = ?`)
    .bind(res!.id, uid)
    .first();

  return c.json(created, 201);
});

remindersRoutes.put('/reminders/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  const uid = c.get('userId');
  const data = await body(c);

  const existing = await c.env.DB.prepare('SELECT id FROM reminders WHERE id = ? AND user_id = ?')
    .bind(id, uid)
    .first();
  if (!existing) bad('Lembrete não encontrado', 404);

  const updates: string[] = ["updated_at = datetime('now')"];
  const params: (string | number | null)[] = [];

  if (data.title !== undefined) {
    const title = str(data.title, 'título', { max: 120 })!;
    updates.push('title = ?');
    params.push(title);
  }
  if (data.date !== undefined) {
    const d = str(data.date, 'data')!;
    if (!isDate(d)) bad('Data inválida (use YYYY-MM-DD)');
    updates.push('date = ?');
    params.push(d);
  }
  if (data.time !== undefined) {
    if (data.time === null || data.time === '') {
      updates.push('time = NULL');
    } else {
      const t = str(data.time, 'horário')!;
      if (!/^\d{2}:\d{2}$/.test(t)) bad('Horário inválido (use HH:MM)');
      updates.push('time = ?');
      params.push(t);
    }
  }
  if (data.amount_cents !== undefined) {
    const val = data.amount_cents === null ? null : cents(data.amount_cents, 'valor', { required: false });
    updates.push('amount_cents = ?');
    params.push(val ?? null);
  }
  if (data.category_id !== undefined) {
    if (data.category_id === null) {
      updates.push('category_id = NULL');
    } else {
      const catId = typeof data.category_id === 'number' ? data.category_id : idParam(String(data.category_id));
      await assertCategory(c, catId, uid);
      updates.push('category_id = ?');
      params.push(catId);
    }
  }
  if (data.is_completed !== undefined) {
    updates.push('is_completed = ?');
    params.push(data.is_completed === 1 || data.is_completed === true ? 1 : 0);
  }
  if (data.notify !== undefined) {
    updates.push('notify = ?');
    params.push(data.notify === 0 || data.notify === false ? 0 : 1);
  }
  if (data.recurrence !== undefined) {
    updates.push('recurrence = ?');
    params.push(data.recurrence === 'monthly' ? 'monthly' : 'none');
  }
  if (
    data.date !== undefined ||
    data.time !== undefined ||
    data.notify === 1 ||
    data.notify === true ||
    data.is_completed === 0 ||
    data.is_completed === false
  ) {
    updates.push('notified_at = NULL');
  }

  params.push(id, uid);
  await c.env.DB.prepare(`UPDATE reminders SET ${updates.join(', ')} WHERE id = ? AND user_id = ?`)
    .bind(...params)
    .run();

  const updated = await c.env.DB.prepare(`${REMINDER_SELECT} WHERE r.id = ? AND r.user_id = ?`)
    .bind(id, uid)
    .first();

  return c.json(updated);
});

remindersRoutes.delete('/reminders/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  const uid = c.get('userId');
  const res = await c.env.DB.prepare('DELETE FROM reminders WHERE id = ? AND user_id = ?')
    .bind(id, uid)
    .run();
  if (res.meta.changes === 0) bad('Lembrete não encontrado', 404);
  return c.json({ ok: true });
});

// ---------- cofres e metas de reserva (savings_goals) ----------
remindersRoutes.get('/savings-goals', async (c) => {
  const uid = c.get('userId');
  const { results } = await c.env.DB.prepare(
    'SELECT id, name, icon, target_cents, current_cents, color, created_at FROM savings_goals WHERE user_id = ? ORDER BY id ASC',
  )
    .bind(uid)
    .all();
  return c.json(results);
});

remindersRoutes.post('/savings-goals', async (c) => {
  const uid = c.get('userId');
  const data = await body(c);
  const name = str(data.name, 'nome da meta', { max: 80 })!;
  const icon = str(data.icon ?? '🎯', 'ícone', { required: false, max: 16 }) || '🎯';
  const targetCents = cents(data.target_cents ?? 0, 'meta', { min: 0 })!;
  const currentCents = cents(data.current_cents ?? 0, 'valor atual', { min: 0 })!;
  const color = validHexColor(data.color, '#10b981');

  const row = await c.env.DB.prepare(
    `INSERT INTO savings_goals (user_id, name, icon, target_cents, current_cents, color)
     VALUES (?, ?, ?, ?, ?, ?)
     RETURNING id, name, icon, target_cents, current_cents, color, created_at`,
  )
    .bind(uid, name, icon, targetCents, currentCents, color)
    .first();

  return c.json(row, 201);
});

remindersRoutes.put('/savings-goals/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  const uid = c.get('userId');
  const data = await body(c);

  const existing = await c.env.DB.prepare(
    'SELECT id, current_cents FROM savings_goals WHERE id = ? AND user_id = ?',
  )
    .bind(id, uid)
    .first<{ id: number; current_cents: number }>();
  if (!existing) bad('Meta/Cofre não encontrado', 404);

  const name = str(data.name, 'nome', { required: false, max: 80 });
  const icon = str(data.icon, 'ícone', { required: false, max: 16 });
  const targetCents = cents(data.target_cents, 'meta', { required: false, min: 0 });
  let currentCents = cents(data.current_cents, 'valor atual', { required: false, min: 0 });
  if (typeof data.add_cents === 'number' && Number.isInteger(data.add_cents)) {
    currentCents = Math.max(0, existing.current_cents + data.add_cents);
  }
  const color = data.color !== undefined ? validHexColor(data.color) : null;

  const updated = await c.env.DB.prepare(
    `UPDATE savings_goals SET
       name = COALESCE(?, name),
       icon = COALESCE(?, icon),
       target_cents = COALESCE(?, target_cents),
       current_cents = COALESCE(?, current_cents),
       color = COALESCE(?, color),
       updated_at = datetime('now')
     WHERE id = ? AND user_id = ?
     RETURNING id, name, icon, target_cents, current_cents, color, created_at`,
  )
    .bind(name ?? null, icon ?? null, targetCents ?? null, currentCents ?? null, color, id, uid)
    .first();

  return c.json(updated);
});

remindersRoutes.delete('/savings-goals/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  const uid = c.get('userId');
  await c.env.DB.prepare('DELETE FROM savings_goals WHERE id = ? AND user_id = ?')
    .bind(id, uid)
    .run();
  return c.json({ ok: true });
});
