import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { getCookie, deleteCookie } from 'hono/cookie';
import { sha256 } from './auth';
import {
  getClientIp,
  checkInMemoryBurst,
  checkRateLimit,
  applySecurityHeaders,
  verifyCsrfAndOrigin,
} from './security';
import {
  type Env,
  type AppEnv,
  SESSION_COOKIE,
  MAX_PAYLOAD_BYTES,
} from './types';
import { bad } from './lib/http';
import { publicAuthRoutes, privateAuthRoutes } from './routes/auth';
import { budgetRoutes } from './routes/budget';
import { expensesRoutes } from './routes/expenses';
import { remindersRoutes } from './routes/reminders';
import { dashboardRoutes } from './routes/dashboard';
import { investmentsRoutes } from './routes/investments';
import { creditCardRoutes } from './routes/creditCard';
import { webhooksRoutes } from './routes/webhooks';
import { pushRoutes, processScheduledReminderPushes } from './routes/push';
import { searchRoutes } from './routes/search';

const app = new Hono<AppEnv>().basePath('/api');

app.onError((err, c) => {
  applySecurityHeaders(c);
  if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
  console.error('[Internal Error]', err);
  return c.json({ error: 'Erro interno no servidor' }, 500);
});

app.notFound((c) => {
  applySecurityHeaders(c);
  return c.json({ error: 'Rota não encontrada' }, 404);
});

// ============================================================================
// MIDDLEWARE GLOBAL DE SEGURANÇA (Headers, Anti-DDoS Burst, Payload Size, CSRF)
// ============================================================================
app.use('*', async (c, next) => {
  applySecurityHeaders(c);

  const ip = getClientIp(c);
  const isAuthRoute = c.req.path.startsWith('/api/auth/');

  // 1. Proteção Anti-Flood / DDoS em memória (rejeita rajadas antes de tocar no banco)
  checkInMemoryBurst(ip, isAuthRoute);

  // 2. Validação do tamanho do payload pelo Content-Length
  const contentLength = Number(c.req.header('Content-Length') || 0);
  const maxBytes =
    c.req.path === '/api/expenses/import-statement'
      ? 262_144
      : c.req.path === '/api/credit-card/import-invoice'
        ? 131_072
        : MAX_PAYLOAD_BYTES;
  if (contentLength > maxBytes) {
    bad(`Payload excede o limite de segurança permitido (${Math.round(maxBytes / 1024)} KB)`, 413);
  }

  // 3. Proteção CSRF e verificação estrita de Origin / Referer
  verifyCsrfAndOrigin(c);

  await next();
});

// Rotas públicas de autenticação (signup, login, recuperação de senha)
app.route('/', publicAuthRoutes);

// ============================================================================
// MIDDLEWARE DE AUTENTICAÇÃO PARA TODAS AS ROTAS PRIVADAS
// ============================================================================
app.use('*', async (c, next) => {
  if (
    c.req.path === '/api/auth/login' ||
    c.req.path === '/api/auth/signup/request' ||
    c.req.path === '/api/auth/signup/confirm' ||
    c.req.path === '/api/auth/password/request' ||
    c.req.path === '/api/auth/password/reset' ||
    c.req.path.startsWith('/api/integrations/')
  ) {
    return next();
  }

  const token = getCookie(c, SESSION_COOKIE);
  if (!token || token.length < 20 || token.length > 128) {
    return c.json({ error: 'Não autenticado' }, 401);
  }
  const sessionId = await sha256(token);
  const row = await c.env.DB.prepare(
    `SELECT u.id, u.username, u.is_active, u.is_admin FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.id = ? AND s.expires_at > ?`,
  )
    .bind(sessionId, Date.now())
    .first<{ id: number; username: string; is_active: number; is_admin: number }>();

  if (!row || row.is_active === 0) {
    deleteCookie(c, SESSION_COOKIE, { path: '/', secure: true, httpOnly: true, sameSite: 'Lax' });
    return c.json({ error: 'Sessão inválida ou conta bloqueada' }, 401);
  }

  // Rate limit de escrita por usuário autenticado (evita abuso/automação de mutações)
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
    await checkRateLimit(c.env.DB, {
      key: `user_write:${row.id}`,
      maxPoints: 90,
      windowMs: 60_000,
      blockDurationMs: 60_000,
      errorMessage: 'Você enviou muitas alterações em menos de 1 minuto. Aguarde alguns instantes.',
    });
  }

  c.set('userId', row.id);
  c.set('username', row.username);
  c.set('sessionId', sessionId);
  c.set('isAdmin', row.is_admin === 1);
  await next();
});

// Rotas privadas por domínio
app.route('/', privateAuthRoutes);
app.route('/', budgetRoutes);
app.route('/', expensesRoutes);
app.route('/', remindersRoutes);
app.route('/', dashboardRoutes);
app.route('/', investmentsRoutes);
app.route('/', creditCardRoutes);
app.route('/', webhooksRoutes);
app.route('/', pushRoutes);
app.route('/', searchRoutes);

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(processScheduledReminderPushes(env));
  },
};
