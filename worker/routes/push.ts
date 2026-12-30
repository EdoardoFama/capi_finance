import { Hono } from 'hono';
import type { AppEnv, Env } from '../types';
import { sendWebPush, type PushPayload, type VapidConfig } from '../webpush';
import { getNowBrasiliaDateTime } from '../domain/finance';
import { bad, body, str } from '../lib/http';

export const pushRoutes = new Hono<AppEnv>();

// ============================================================================
// WEB PUSH NOTIFICATIONS (VAPID + CRON TRIGGER PARA LEMBRETES)
// ============================================================================

export function getVapidConfig(env: Env): VapidConfig | null {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_JWK) return null;
  return {
    publicKey: env.VAPID_PUBLIC_KEY,
    privateJwk: env.VAPID_PRIVATE_JWK,
    subject: env.VAPID_SUBJECT || 'mailto:capi-finance@capi-finance.workers.dev',
  };
}

pushRoutes.get('/push/vapid-public-key', (c) => {
  return c.json({
    public_key: c.env.VAPID_PUBLIC_KEY ?? null,
    enabled: Boolean(getVapidConfig(c.env)),
  });
});

pushRoutes.get('/push/status', async (c) => {
  const uid = c.get('userId');
  const row = await c.env.DB.prepare(
    'SELECT COUNT(*) AS cnt FROM push_subscriptions WHERE user_id = ?',
  )
    .bind(uid)
    .first<{ cnt: number }>();
  const cnt = Number(row?.cnt ?? 0);
  return c.json({
    subscribed: cnt > 0,
    count: cnt,
    vapid_enabled: Boolean(getVapidConfig(c.env)),
  });
});

pushRoutes.post('/push/subscribe', async (c) => {
  const uid = c.get('userId');
  const data = await body(c);
  const endpoint = str(data.endpoint, 'endpoint', { max: 1000 })!;
  if (!endpoint.startsWith('https://')) bad('Endpoint Push inválido');

  const keys = data.keys as Record<string, unknown> | undefined;
  const p256dh = str(keys?.p256dh, 'p256dh', { max: 500 })!;
  const auth = str(keys?.auth, 'auth', { max: 500 })!;
  const ua = (c.req.header('user-agent') || '').slice(0, 250);

  await c.env.DB.prepare(
    `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent, updated_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(endpoint)
     DO UPDATE SET user_id = excluded.user_id,
                   p256dh = excluded.p256dh,
                   auth = excluded.auth,
                   user_agent = excluded.user_agent,
                   updated_at = datetime('now')`,
  )
    .bind(uid, endpoint, p256dh, auth, ua)
    .run();

  return c.json({ ok: true });
});

pushRoutes.post('/push/unsubscribe', async (c) => {
  const uid = c.get('userId');
  const data = await body(c).catch(() => ({} as Record<string, unknown>));
  const endpoint =
    typeof data.endpoint === 'string' && data.endpoint.trim() ? data.endpoint.trim() : null;

  if (endpoint) {
    await c.env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?')
      .bind(uid, endpoint)
      .run();
  } else {
    await c.env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').bind(uid).run();
  }
  return c.json({ ok: true });
});

pushRoutes.post('/push/test', async (c) => {
  const uid = c.get('userId');
  const vapid = getVapidConfig(c.env);
  if (!vapid) bad('Web Push não configurado no servidor (chaves VAPID ausentes)', 400);

  const { results: subs } = await c.env.DB.prepare(
    'SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?',
  )
    .bind(uid)
    .all<{ id: number; endpoint: string; p256dh: string; auth: string }>();

  if (subs.length === 0) bad('Nenhum dispositivo inscrito para receber notificações Push neste usuário', 400);

  let sent = 0;
  let failed = 0;
  let removed = 0;
  let lastError = '';

  for (const sub of subs) {
    const res = await sendWebPush(
      sub,
      {
        title: '🔔 Capi Finance',
        body: 'Notificações na barra ativadas! Seus lembretes da agenda chegarão aqui no horário.',
        url: '/calendario',
        tag: 'capi-test',
      },
      vapid,
    );
    if (res.ok) {
      sent++;
    } else if (res.gone) {
      await c.env.DB.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(sub.id).run();
      removed++;
    } else {
      failed++;
      lastError = res.error || `HTTP ${res.status}`;
    }
  }

  return c.json({ ok: sent > 0, sent, failed, removed, last_error: lastError || undefined });
});

export async function sendUserWebPush(
  env: Env,
  userId: number,
  payload: PushPayload,
): Promise<void> {
  try {
    const vapid = getVapidConfig(env);
    if (!vapid) return;

    const { results: subs } = await env.DB.prepare(
      'SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?',
    )
      .bind(userId)
      .all<{ id: number; endpoint: string; p256dh: string; auth: string }>();

    if (subs.length === 0) return;

    await Promise.all(
      subs.map(async (sub) => {
        const res = await sendWebPush(sub, payload, vapid);
        if (res.gone) {
          await env.DB.prepare('DELETE FROM push_subscriptions WHERE id = ?')
            .bind(sub.id)
            .run()
            .catch(() => {});
        }
      }),
    );
  } catch (err) {
    console.error('[Webhook Push Error]', err);
  }
}

export async function processScheduledReminderPushes(env: Env) {
  const vapid = getVapidConfig(env);
  if (!vapid) return;

  const { date: today, time: nowHHMM } = getNowBrasiliaDateTime();
  const { results: dueReminders } = await env.DB.prepare(
    `SELECT r.id, r.user_id, r.title, r.date, r.time, r.amount_cents, c.name AS category_name
     FROM reminders r
     LEFT JOIN categories c ON c.id = r.category_id AND c.user_id = r.user_id
     WHERE r.is_completed = 0
       AND r.notify = 1
       AND r.notified_at IS NULL
       AND r.date = ?
       AND COALESCE(NULLIF(r.time, ''), '09:00') <= ?
     LIMIT 50`,
  )
    .bind(today, nowHHMM)
    .all<{
      id: number;
      user_id: number;
      title: string;
      date: string;
      time: string | null;
      amount_cents: number | null;
      category_name: string | null;
    }>();

  if (dueReminders.length === 0) return;

  const subsCache = new Map<number, { id: number; endpoint: string; p256dh: string; auth: string }[]>();

  for (const r of dueReminders) {
    let subs = subsCache.get(r.user_id);
    if (!subs) {
      const q = await env.DB.prepare(
        'SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?',
      )
        .bind(r.user_id)
        .all<{ id: number; endpoint: string; p256dh: string; auth: string }>();
      subs = q.results;
      subsCache.set(r.user_id, subs);
    }
    if (subs.length === 0) continue;

    const amountPart =
      r.amount_cents && r.amount_cents > 0
        ? `R$ ${(r.amount_cents / 100).toFixed(2).replace('.', ',')} • `
        : '';
    const timePart = r.time || '09:00';
    const bodyText = `${amountPart}Horário: ${timePart}${r.category_name ? ` • ${r.category_name}` : ''} • Capi Finance`;

    let anySent = false;
    for (const sub of subs) {
      const res = await sendWebPush(
        sub,
        {
          title: `⏰ Lembrete: ${r.title}`,
          body: bodyText,
          url: '/calendario',
          tag: `reminder-${r.id}`,
        },
        vapid,
      );
      if (res.ok) {
        anySent = true;
      } else if (res.gone) {
        await env.DB.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(sub.id).run();
      }
    }

    if (anySent) {
      await env.DB.prepare("UPDATE reminders SET notified_at = datetime('now') WHERE id = ?")
        .bind(r.id)
        .run();
    }
  }
}
