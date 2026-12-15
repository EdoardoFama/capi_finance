import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import {
  randomToken,
  sha256,
  verifyPassword,
  hashPassword,
  DUMMY_PASSWORD_HASH,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  hashOtpCode,
  verifyOtpCode,
  encryptPayload,
  decryptPayload,
} from './auth';
import { sendEmail, escapeHtml } from './mailer';
import {
  getClientIp,
  getUserAgent,
  checkInMemoryBurst,
  checkRateLimit,
  resetRateLimit,
  logSecurityEvent,
  applySecurityHeaders,
  verifyCsrfAndOrigin,
} from './security';
import {
  type Env,
  type AppEnv,
  SESSION_COOKIE,
  SESSION_DAYS,
  MAX_PAYLOAD_BYTES,
  MAX_OTP_ATTEMPTS,
  getEncryptionSecret,
} from './types';
import {
  INVOICE_COND,
  addMonthsToDate,
  addMonthsYM,
  computeInstallmentEntry,
  computeInvestmentNetCategoryCents,
  findInvestmentCategory,
  invoiceBinds,
  isDate,
  monthRange,
  resolveRefMonth,
} from './domain/finance';
import {
  EXPENSE_SELECT,
  assertCategory,
  bad,
  body,
  buildAccountBalanceDeltaStmt,
  buildNewMonthBalanceInsert,
  cents,
  ensureInvestmentTables,
  ensureMonthlyBudgetTables,
  ensureUserHasInvestmentCategory,
  guardUnique,
  idParam,
  resolveUserAccountSlug,
  str,
  validHexColor,
} from './lib/http';
import { remindersRoutes } from './routes/reminders';
import { investmentsRoutes } from './routes/investments';
import { creditCardRoutes } from './routes/creditCard';
import { webhooksRoutes } from './routes/webhooks';
import { pushRoutes, processScheduledReminderPushes } from './routes/push';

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
  if (contentLength > MAX_PAYLOAD_BYTES) {
    bad('Payload excede o limite de segurança permitido (32 KB)', 413);
  }

  // 3. Proteção CSRF e verificação estrita de Origin / Referer
  verifyCsrfAndOrigin(c);

  await next();
});

// ---------- auth ----------
function generateOTP(): string {
  const arr = crypto.getRandomValues(new Uint32Array(1));
  return String(100000 + (arr[0] % 900000));
}

function validatePasswordStrength(password: string, fieldLabel = 'A senha') {
  if (password.length < MIN_PASSWORD_LENGTH) {
    bad(`${fieldLabel} deve ter no mínimo ${MIN_PASSWORD_LENGTH} caracteres`);
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    bad(`${fieldLabel} não pode exceder ${MAX_PASSWORD_LENGTH} caracteres`);
  }
}

// 1. Iniciar Cadastro: gera OTP e envia por e-mail
app.post('/auth/signup/request', async (c) => {
  const ip = getClientIp(c);
  const data = await body(c);
  const rawUsername = str(data.username, 'nome') || '';
  const username = rawUsername.trim().replace(/\s+/g, ' ');
  const email = (str(data.email, 'e-mail') || '').trim().toLowerCase();
  const password = typeof data.password === 'string' ? data.password : '';

  if (!username) {
    bad('Informe seu nome');
  }
  if (/\d/.test(username)) {
    bad('O nome não pode conter números');
  }
  if (!/^[A-Za-zÀ-ÖØ-öø-ÿ\s]{2,60}$/.test(username)) {
    bad('O nome deve conter apenas letras e espaços (sem números, hífens ou símbolos)');
  }
  if (!email.includes('@') || !/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(email)) {
    bad('E-mail inválido. Informe um e-mail real com @ e domínio válido (ex: gmail.com, hotmail.com, outlook.com)');
  }
  validatePasswordStrength(password, 'A senha');

  // Rate limiting: máximo 6 solicitações de cadastro por IP a cada 15 min, e máx 3 por e-mail
  await checkRateLimit(c.env.DB, {
    key: `signup_req_ip:${ip}`,
    maxPoints: 6,
    windowMs: 15 * 60_000,
    blockDurationMs: 15 * 60_000,
    errorMessage: 'Muitas solicitações de cadastro deste IP. Aguarde 15 minutos.',
  });
  await checkRateLimit(c.env.DB, {
    key: `signup_req_email:${email}`,
    maxPoints: 3,
    windowMs: 15 * 60_000,
    blockDurationMs: 15 * 60_000,
    errorMessage: 'Muitos códigos solicitados para este e-mail. Aguarde alguns minutos.',
  });

  // Verifica se username ou email já existem
  const existing = await c.env.DB.prepare(
    'SELECT username, email FROM users WHERE lower(username) = lower(?) OR lower(email) = lower(?)',
  )
    .bind(username, email)
    .first<{ username: string; email: string }>();

  if (existing) {
    if (existing.username.toLowerCase() === username.toLowerCase()) bad('Nome de usuário já cadastrado', 409);
    if (existing.email && existing.email.toLowerCase() === email.toLowerCase()) bad('E-mail já cadastrado', 409);
  }

  const code = generateOTP();
  const codeHash = await hashOtpCode(email, 'signup', code);
  const expiresAt = Date.now() + 15 * 60 * 1000; // 15 minutos
  const passwordHash = await hashPassword(password);
  const rawPayload = JSON.stringify({ username, password_hash: passwordHash });
  const encryptedPayload = await encryptPayload(rawPayload, getEncryptionSecret(c.env));

  // Salva no banco (código com hash SHA-256 e payload criptografado com AES-256-GCM)
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM verification_codes WHERE email = ? AND type = "signup"').bind(email),
    c.env.DB.prepare(
      'INSERT INTO verification_codes (email, code, type, payload, expires_at, attempts) VALUES (?, ?, "signup", ?, ?, 0)',
    ).bind(email, codeHash, encryptedPayload, expiresAt),
  ]);

  await logSecurityEvent(c.env.DB, c, 'SIGNUP_OTP_SENT', `Solicitação de cadastro para ${email} (${username})`);

  // Enviar e-mail
  if (c.env.SMTP_USER && c.env.SMTP_PASS) {
    try {
      const safeName = escapeHtml(username);
      await sendEmail({
        to: email,
        subject: `Seu código de confirmação: ${code}`,
        smtpUser: c.env.SMTP_USER,
        smtpPass: c.env.SMTP_PASS,
        html: `
          <div style="font-family: sans-serif; background-color: #000; color: #fff; padding: 30px; border-radius: 12px; max-width: 480px; margin: auto;">
            <h2 style="color: #34d399; margin-top: 0;">Bem-vindo ao Capi Finance, ${safeName}!</h2>
            <p>Seu código de verificação para ativar sua conta é:</p>
            <div style="background-color: #18181b; padding: 16px; border-radius: 8px; text-align: center; font-size: 32px; font-weight: bold; letter-spacing: 6px; color: #34d399; margin: 24px 0;">
              ${code}
            </div>
            <p style="color: #a1a1aa; font-size: 13px;">O código é válido por 15 minutos e possui proteção contra tentativas inválidas. Se você não solicitou este cadastro, desconsidere esta mensagem.</p>
          </div>
        `,
      });
    } catch (err: unknown) {
      console.error('Falha ao enviar e-mail:', err);
      const msg = err instanceof Error ? err.message : String(err);
      bad(`Não foi possível enviar o e-mail de confirmação: ${msg}`);
    }
  }

  return c.json({ ok: true, message: 'Código enviado para seu e-mail!' });
});

// 2. Confirmar Cadastro com o código OTP
app.post('/auth/signup/confirm', async (c) => {
  const ip = getClientIp(c);
  const data = await body(c);
  const email = str(data.email, 'e-mail')!.toLowerCase();
  const code = str(data.code, 'código', { max: 20 })!.trim();

  await checkRateLimit(c.env.DB, {
    key: `signup_confirm_ip:${ip}`,
    maxPoints: 10,
    windowMs: 15 * 60_000,
    blockDurationMs: 15 * 60_000,
  });

  const record = await c.env.DB.prepare(
    'SELECT id, code, payload, COALESCE(attempts, 0) AS attempts FROM verification_codes WHERE email = ? AND type = "signup" AND expires_at > ?',
  )
    .bind(email, Date.now())
    .first<{ id: number; code: string; payload: string; attempts: number }>();

  if (!record) {
    bad('Código inválido ou expirado', 400);
  }

  if (record.attempts >= MAX_OTP_ATTEMPTS) {
    await c.env.DB.prepare('DELETE FROM verification_codes WHERE id = ?').bind(record.id).run();
    await logSecurityEvent(c.env.DB, c, 'OTP_DESTROYED_BRUTEFORCE', `Código de signup destruído após ${MAX_OTP_ATTEMPTS} falhas (${email})`);
    bad('Código invalidado por excesso de tentativas incorretas. Solicite um novo código.', 400);
  }

  const isCodeValid = await verifyOtpCode(email, 'signup', code, record.code);
  if (!isCodeValid) {
    const nextAttempts = record.attempts + 1;
    if (nextAttempts >= MAX_OTP_ATTEMPTS) {
      await c.env.DB.prepare('DELETE FROM verification_codes WHERE id = ?').bind(record.id).run();
      await logSecurityEvent(c.env.DB, c, 'OTP_DESTROYED_BRUTEFORCE', `Código de signup destruído após ${MAX_OTP_ATTEMPTS} falhas (${email})`);
      bad('Código invalidado por excesso de tentativas incorretas. Solicite um novo código.', 400);
    } else {
      await c.env.DB.prepare('UPDATE verification_codes SET attempts = ? WHERE id = ?')
        .bind(nextAttempts, record.id)
        .run();
      await logSecurityEvent(c.env.DB, c, 'OTP_FAILED', `Tentativa incorreta ${nextAttempts}/${MAX_OTP_ATTEMPTS} no signup (${email})`);
      bad(`Código incorreto (${MAX_OTP_ATTEMPTS - nextAttempts} tentativa(s) restante(s))`, 400);
    }
  }

  const decryptedJson = await decryptPayload(record.payload, getEncryptionSecret(c.env));
  const { username, password_hash } = JSON.parse(decryptedJson) as { username: string; password_hash: string };

  // Insere o novo usuário ativo
  const { id: newUserId } = (await guardUnique(() =>
    c.env.DB.prepare(
      'INSERT INTO users (username, email, password_hash, is_active, is_admin) VALUES (?, ?, ?, 1, 0) RETURNING id',
    )
      .bind(username, email, password_hash)
      .first<{ id: number }>(),
  ))!;

  // Cria conta padrão inicial para o novo usuário e remove o código usado
  const token = randomToken();
  const expires = Date.now() + SESSION_DAYS * 86_400_000;
  const ua = getUserAgent(c);

  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM verification_codes WHERE email = ?').bind(email),
    c.env.DB.prepare(
      `INSERT OR IGNORE INTO user_accounts (user_id, slug, name, color, sort_order)
       VALUES (?, 'nubank', 'NUBANK', '#820ad1', 1)`,
    ).bind(newUserId),
    c.env.DB.prepare(
      `INSERT INTO sessions (id, user_id, expires_at, ip_address, user_agent, created_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'))`,
    ).bind(await sha256(token), newUserId, expires, ip, ua),
  ]);

  await logSecurityEvent(c.env.DB, c, 'SIGNUP_SUCCESS', `Conta criada com sucesso: ${username} (${email})`, newUserId);

  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_DAYS * 86_400,
  });

  return c.json({ id: newUserId, username, email, is_admin: false });
});

// 3. Esqueci Minha Senha: pede envio de código
app.post('/auth/password/request', async (c) => {
  const ip = getClientIp(c);
  const data = await body(c);
  const email = str(data.email, 'e-mail')!.toLowerCase();

  await checkRateLimit(c.env.DB, {
    key: `pwd_req_ip:${ip}`,
    maxPoints: 5,
    windowMs: 15 * 60_000,
    blockDurationMs: 15 * 60_000,
    errorMessage: 'Muitas solicitações de recuperação de senha. Aguarde 15 minutos.',
  });
  await checkRateLimit(c.env.DB, {
    key: `pwd_req_email:${email}`,
    maxPoints: 3,
    windowMs: 15 * 60_000,
    blockDurationMs: 15 * 60_000,
    errorMessage: 'Muitos códigos de recuperação solicitados para este e-mail. Aguarde alguns minutos.',
  });

  const user = await c.env.DB.prepare('SELECT id, username FROM users WHERE lower(email) = lower(?) AND is_active = 1')
    .bind(email)
    .first<{ id: number; username: string }>();

  const uniformMessage = 'Se o e-mail estiver cadastrado e ativo, enviamos o código de recuperação.';

  if (!user) {
    // Executa derivação dummy para mitigar enumeração por tempo de resposta
    await verifyPassword('dummy_timing_shield', DUMMY_PASSWORD_HASH);
    await logSecurityEvent(c.env.DB, c, 'PASSWORD_RESET_UNKNOWN_EMAIL', `Solicitação de reset para e-mail não encontrado: ${email}`);
    return c.json({ ok: true, message: uniformMessage });
  }

  const code = generateOTP();
  const codeHash = await hashOtpCode(email, 'reset_password', code);
  const expiresAt = Date.now() + 15 * 60 * 1000;
  const encryptedPayload = await encryptPayload(String(user.id), getEncryptionSecret(c.env));

  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM verification_codes WHERE email = ? AND type = "reset_password"').bind(email),
    c.env.DB.prepare(
      'INSERT INTO verification_codes (email, code, type, payload, expires_at, attempts) VALUES (?, ?, "reset_password", ?, ?, 0)',
    ).bind(email, codeHash, encryptedPayload, expiresAt),
  ]);

  await logSecurityEvent(c.env.DB, c, 'PASSWORD_RESET_OTP_SENT', `Código de recuperação enviado para ${email}`, user.id);

  if (c.env.SMTP_USER && c.env.SMTP_PASS) {
    try {
      const safeName = escapeHtml(user.username);
      await sendEmail({
        to: email,
        subject: `Recuperação de Senha - Capi Finance: ${code}`,
        smtpUser: c.env.SMTP_USER,
        smtpPass: c.env.SMTP_PASS,
        html: `
          <div style="font-family: sans-serif; background-color: #000; color: #fff; padding: 30px; border-radius: 12px; max-width: 480px; margin: auto;">
            <h2 style="color: #34d399; margin-top: 0;">Recuperação de Senha</h2>
            <p>Olá, <b>${safeName}</b>. Você solicitou a redefinição da sua senha.</p>
            <p>Use o código abaixo para cadastrar uma nova senha:</p>
            <div style="background-color: #18181b; padding: 16px; border-radius: 8px; text-align: center; font-size: 32px; font-weight: bold; letter-spacing: 6px; color: #34d399; margin: 24px 0;">
              ${code}
            </div>
            <p style="color: #a1a1aa; font-size: 13px;">O código é válido por 15 minutos e expira automaticamente se houver tentativas incorretas. Se não foi você, ignore.</p>
          </div>
        `,
      });
    } catch (err) {
      console.error('Falha ao enviar e-mail de reset:', err);
    }
  }

  return c.json({ ok: true, message: uniformMessage });
});

// 4. Redefinir Senha com o código
app.post('/auth/password/reset', async (c) => {
  const ip = getClientIp(c);
  const data = await body(c);
  const email = str(data.email, 'e-mail')!.toLowerCase();
  const code = str(data.code, 'código', { max: 20 })!.trim();
  const newPassword = typeof data.new_password === 'string' ? data.new_password : '';

  validatePasswordStrength(newPassword, 'A nova senha');

  await checkRateLimit(c.env.DB, {
    key: `pwd_reset_ip:${ip}`,
    maxPoints: 10,
    windowMs: 15 * 60_000,
    blockDurationMs: 15 * 60_000,
  });

  const record = await c.env.DB.prepare(
    'SELECT id, code, payload, COALESCE(attempts, 0) AS attempts FROM verification_codes WHERE email = ? AND type = "reset_password" AND expires_at > ?',
  )
    .bind(email, Date.now())
    .first<{ id: number; code: string; payload: string; attempts: number }>();

  if (!record) {
    bad('Código de recuperação inválido ou expirado', 400);
  }

  if (record.attempts >= MAX_OTP_ATTEMPTS) {
    await c.env.DB.prepare('DELETE FROM verification_codes WHERE id = ?').bind(record.id).run();
    await logSecurityEvent(c.env.DB, c, 'OTP_DESTROYED_BRUTEFORCE', `Código de reset destruído após ${MAX_OTP_ATTEMPTS} falhas (${email})`);
    bad('Código invalidado por excesso de tentativas incorretas. Solicite um novo código.', 400);
  }

  const isCodeValid = await verifyOtpCode(email, 'reset_password', code, record.code);
  if (!isCodeValid) {
    const nextAttempts = record.attempts + 1;
    if (nextAttempts >= MAX_OTP_ATTEMPTS) {
      await c.env.DB.prepare('DELETE FROM verification_codes WHERE id = ?').bind(record.id).run();
      await logSecurityEvent(c.env.DB, c, 'OTP_DESTROYED_BRUTEFORCE', `Código de reset destruído após ${MAX_OTP_ATTEMPTS} falhas (${email})`);
      bad('Código invalidado por excesso de tentativas incorretas. Solicite um novo código.', 400);
    } else {
      await c.env.DB.prepare('UPDATE verification_codes SET attempts = ? WHERE id = ?')
        .bind(nextAttempts, record.id)
        .run();
      await logSecurityEvent(c.env.DB, c, 'OTP_FAILED', `Tentativa incorreta ${nextAttempts}/${MAX_OTP_ATTEMPTS} no reset (${email})`);
      bad(`Código incorreto (${MAX_OTP_ATTEMPTS - nextAttempts} tentativa(s) restante(s))`, 400);
    }
  }

  const decryptedUserId = await decryptPayload(record.payload, getEncryptionSecret(c.env));
  const userId = Number(decryptedUserId);
  if (!Number.isInteger(userId) || userId <= 0) {
    bad('Dados de recuperação inválidos', 400);
  }

  const newHash = await hashPassword(newPassword);

  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(newHash, userId),
    c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId), // desconecta todas as sessões ativas
    c.env.DB.prepare('DELETE FROM verification_codes WHERE email = ?').bind(email),
  ]);

  await resetRateLimit(c.env.DB, `login_acct:${email}`);
  await logSecurityEvent(c.env.DB, c, 'PASSWORD_RESET_SUCCESS', `Senha redefinida via OTP (${email})`, userId);

  return c.json({ ok: true, message: 'Senha atualizada com sucesso! Faça login.' });
});

// 5. Login com proteção Anti-Brute-Force e Anti-Timing Attack
app.post('/auth/login', async (c) => {
  const ip = getClientIp(c);
  const ua = getUserAgent(c);
  const data = await body(c);
  const loginInput = str(data.username, 'usuário ou e-mail')!.toLowerCase();
  const password = typeof data.password === 'string' ? data.password : '';

  // 1. Verifica bloqueio por IP (máx 12 tentativas em 15 min) e por Conta (máx 5 falhas em 15 min)
  await checkRateLimit(c.env.DB, {
    key: `login_ip:${ip}`,
    maxPoints: 12,
    windowMs: 15 * 60_000,
    blockDurationMs: 15 * 60_000,
    errorMessage: 'Muitas tentativas de login a partir deste IP. Aguarde 15 minutos.',
  });
  await checkRateLimit(c.env.DB, {
    key: `login_acct:${loginInput}`,
    maxPoints: 5,
    windowMs: 15 * 60_000,
    blockDurationMs: 15 * 60_000,
    errorMessage: 'Conta temporariamente protegida após 5 tentativas de senha incorretas. Aguarde 15 minutos ou redefina sua senha.',
  });

  const user = await c.env.DB.prepare(
    'SELECT id, username, email, password_hash, is_active, is_admin FROM users WHERE lower(username) = lower(?) OR lower(email) = lower(?)',
  )
    .bind(loginInput, loginInput)
    .first<{ id: number; username: string; email: string; password_hash: string; is_active: number; is_admin: number }>();

  // Sempre executa o PBKDF2 mesmo que o usuário não exista (evita enumeração por Timing Side-Channel)
  const targetHash = user ? user.password_hash : DUMMY_PASSWORD_HASH;
  const passwordOk = await verifyPassword(password, targetHash);

  if (!user || !passwordOk) {
    await logSecurityEvent(c.env.DB, c, 'LOGIN_FAILED', `Credenciais inválidas para "${loginInput}"`, user?.id ?? null);
    return c.json({ error: 'Usuário ou senha inválidos' }, 401);
  }

  if (user.is_active === 0) {
    await logSecurityEvent(c.env.DB, c, 'LOGIN_BLOCKED_USER', `Tentativa de login em conta bloqueada: ${user.username}`, user.id);
    return c.json({ error: 'Sua conta está bloqueada pelo administrador.' }, 403);
  }

  // Login bem-sucedido: limpa contador de falhas desta conta
  await resetRateLimit(c.env.DB, `login_acct:${loginInput}`);
  if (user.email) await resetRateLimit(c.env.DB, `login_acct:${user.email.toLowerCase()}`);
  await resetRateLimit(c.env.DB, `login_acct:${user.username.toLowerCase()}`);

  const token = randomToken();
  const sessionHash = await sha256(token);
  const expires = Date.now() + SESSION_DAYS * 86_400_000;

  await c.env.DB.batch([
    // Remove sessões expiradas e limita a no máximo 10 sessões simultâneas por usuário
    c.env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(Date.now()),
    c.env.DB.prepare(
      `DELETE FROM sessions WHERE user_id = ? AND id NOT IN (
         SELECT id FROM sessions WHERE user_id = ? ORDER BY expires_at DESC LIMIT 9
       )`,
    ).bind(user.id, user.id),
    c.env.DB.prepare(
      `INSERT INTO sessions (id, user_id, expires_at, ip_address, user_agent, created_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'))`,
    ).bind(sessionHash, user.id, expires, ip, ua),
  ]);

  await logSecurityEvent(c.env.DB, c, 'LOGIN_SUCCESS', `Login efetuado com sucesso (${user.username})`, user.id);

  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_DAYS * 86_400,
  });
  return c.json({ id: user.id, username: user.username, email: user.email, is_admin: user.is_admin === 1 });
});

// Middleware de autenticação para todas as rotas privadas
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

app.get('/auth/me', async (c) => {
  const uid = c.get('userId');
  const user = await c.env.DB.prepare(
    "SELECT id, username, email, is_admin, COALESCE(pin_code, '1201') AS pin_code FROM users WHERE id = ?",
  )
    .bind(uid)
    .first<{ id: number; username: string; email: string; is_admin: number; pin_code: string }>();

  const failedLogins = await c.env.DB.prepare(
    `SELECT COUNT(*) AS count, MAX(created_at) AS last_at, MAX(ip_address) AS last_ip
     FROM security_audit_logs
     WHERE user_id = ? AND event_type = 'LOGIN_FAILED' AND created_at > datetime('now', '-24 hours')`,
  )
    .bind(uid)
    .first<{ count: number; last_at: string | null; last_ip: string | null }>();

  return c.json({
    id: user?.id,
    username: user?.username,
    email: user?.email,
    is_admin: user?.is_admin === 1,
    pin_code: user?.pin_code || '1201',
    recent_failed_logins: failedLogins?.count ?? 0,
    last_failed_login_at: failedLogins?.last_at ?? null,
    last_failed_login_ip: failedLogins?.last_ip ?? null,
  });
});

app.post('/user/pin', async (c) => {
  const uid = c.get('userId');
  const data = await body(c);
  const pin = str(data.pin_code, 'PIN', { max: 8 })!;
  if (!/^\d{4,8}$/.test(pin)) bad('O PIN deve conter de 4 a 8 dígitos numéricos');
  await c.env.DB.prepare('UPDATE users SET pin_code = ? WHERE id = ?').bind(pin, uid).run();
  return c.json({ ok: true, pin_code: pin });
});

app.post('/auth/logout', async (c) => {
  await c.env.DB.prepare('DELETE FROM sessions WHERE id = ? AND user_id = ?')
    .bind(c.get('sessionId'), c.get('userId'))
    .run();
  deleteCookie(c, SESSION_COOKIE, { path: '/', secure: true, httpOnly: true, sameSite: 'Lax' });
  return c.json({ ok: true });
});

// Desconectar todas as sessões ativas do usuário (em todos os aparelhos)
app.post('/auth/logout-all', async (c) => {
  const uid = c.get('userId');
  await c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(uid).run();
  await logSecurityEvent(c.env.DB, c, 'LOGOUT_ALL_SESSIONS', 'Usuário encerrou todas as sessões ativas', uid);
  deleteCookie(c, SESSION_COOKIE, { path: '/', secure: true, httpOnly: true, sameSite: 'Lax' });
  return c.json({ ok: true });
});

// Alterar senha estando logado
app.post('/auth/password/change', async (c) => {
  const uid = c.get('userId');
  const data = await body(c);
  const currentPassword = typeof data.current_password === 'string' ? data.current_password : '';
  const newPassword = typeof data.new_password === 'string' ? data.new_password : '';

  validatePasswordStrength(newPassword, 'A nova senha');

  const user = await c.env.DB.prepare('SELECT password_hash FROM users WHERE id = ?')
    .bind(uid)
    .first<{ password_hash: string }>();

  if (!user || !(await verifyPassword(currentPassword, user.password_hash))) {
    await logSecurityEvent(c.env.DB, c, 'PASSWORD_CHANGE_FAILED', 'Senha atual incorreta ao tentar alterar senha', uid);
    bad('A senha atual informada está incorreta', 401);
  }

  const newHash = await hashPassword(newPassword);
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(newHash, uid),
    // Revoga todas as outras sessões exceto a atual
    c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').bind(uid, c.get('sessionId')),
  ]);

  await logSecurityEvent(c.env.DB, c, 'PASSWORD_CHANGED', 'Senha alterada pelo próprio usuário (outras sessões encerradas)', uid);
  return c.json({ ok: true, message: 'Senha atualizada com sucesso!' });
});

// ---------- PAINEL EXCLUSIVO DE ADMIN (apenas edoardofama / is_admin = 1) ----------
app.get('/admin/users', async (c) => {
  if (!c.get('isAdmin')) bad('Acesso negado: apenas o administrador pode acessar esta área', 403);
  const { results } = await c.env.DB.prepare(
    'SELECT id, username, email, is_active, is_admin, created_at FROM users ORDER BY id ASC',
  ).all();
  return c.json(results);
});

app.get('/admin/security-logs', async (c) => {
  if (!c.get('isAdmin')) bad('Acesso negado', 403);
  const [logs, activeSessions, activeBlocks] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT l.id, l.user_id, u.username, l.event_type, l.ip_address, l.user_agent, l.details, l.created_at
       FROM security_audit_logs l
       LEFT JOIN users u ON u.id = l.user_id
       ORDER BY l.id DESC LIMIT 80`,
    ),
    c.env.DB.prepare('SELECT COUNT(*) AS count FROM sessions WHERE expires_at > ?').bind(Date.now()),
    c.env.DB.prepare('SELECT COUNT(*) AS count FROM rate_limits WHERE blocked_until > ?').bind(Date.now()),
  ]);
  return c.json({
    active_sessions_count: Number((activeSessions.results[0] as { count: number })?.count ?? 0),
    active_blocks_count: Number((activeBlocks.results[0] as { count: number })?.count ?? 0),
    logs: logs.results,
  });
});

app.post('/admin/users/:id/toggle-status', async (c) => {
  if (!c.get('isAdmin')) bad('Acesso negado', 403);
  const targetId = idParam(c.req.param('id'));
  if (targetId === c.get('userId')) bad('Você não pode bloquear sua própria conta de admin', 400);

  const target = await c.env.DB.prepare('SELECT username, is_active FROM users WHERE id = ?')
    .bind(targetId)
    .first<{ username: string; is_active: number }>();
  if (!target) bad('Usuário não encontrado', 404);

  const newStatus = target.is_active === 1 ? 0 : 1;
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE users SET is_active = ? WHERE id = ?').bind(newStatus, targetId),
    ...(newStatus === 0 ? [c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(targetId)] : []),
  ]);

  await logSecurityEvent(
    c.env.DB,
    c,
    newStatus === 0 ? 'ADMIN_USER_BLOCKED' : 'ADMIN_USER_UNBLOCKED',
    `Admin alterou status do usuário "${target.username}" (#${targetId}) para ${newStatus === 1 ? 'Ativo' : 'Bloqueado'}`,
    c.get('userId'),
  );

  return c.json({ id: targetId, is_active: newStatus });
});

app.delete('/admin/users/:id', async (c) => {
  if (!c.get('isAdmin')) bad('Acesso negado', 403);
  const targetId = idParam(c.req.param('id'));
  if (targetId === c.get('userId')) bad('Você não pode excluir sua própria conta de admin', 400);

  const target = await c.env.DB.prepare('SELECT username, email FROM users WHERE id = ?')
    .bind(targetId)
    .first<{ username: string; email: string | null }>();
  if (!target) bad('Usuário não encontrado', 404);

  // Exclusão em cascata atômica de todos os registros pertencentes ao usuário
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(targetId),
    c.env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').bind(targetId),
    c.env.DB.prepare('DELETE FROM expenses WHERE user_id = ?').bind(targetId),
    c.env.DB.prepare('DELETE FROM inflows WHERE user_id = ?').bind(targetId),
    c.env.DB.prepare('DELETE FROM account_balances WHERE user_id = ?').bind(targetId),
    c.env.DB.prepare('DELETE FROM credit_card_payments WHERE user_id = ?').bind(targetId),
    c.env.DB.prepare('DELETE FROM credit_card_invoices WHERE user_id = ?').bind(targetId),
    c.env.DB.prepare('DELETE FROM investment_withdrawals WHERE user_id = ?').bind(targetId),
    c.env.DB.prepare('DELETE FROM investment_snapshots WHERE user_id = ?').bind(targetId),
    c.env.DB.prepare('DELETE FROM investment_accounts WHERE user_id = ?').bind(targetId),
    c.env.DB.prepare('DELETE FROM incomes WHERE user_id = ?').bind(targetId),
    c.env.DB.prepare('DELETE FROM categories WHERE user_id = ?').bind(targetId),
    c.env.DB.prepare('DELETE FROM user_accounts WHERE user_id = ?').bind(targetId),
    ...(target.email
      ? [c.env.DB.prepare('DELETE FROM verification_codes WHERE email = ?').bind(target.email.toLowerCase())]
      : []),
    c.env.DB.prepare('DELETE FROM users WHERE id = ?').bind(targetId),
  ]);

  await logSecurityEvent(
    c.env.DB,
    c,
    'ADMIN_USER_DELETED',
    `Admin excluiu permanentemente o usuário "${target.username}" (#${targetId})`,
    c.get('userId'),
  );

  return c.json({ ok: true });
});

// Helpers de tabelas de investimentos e orçamento importados de ./lib/http e ./domain/finance

// ---------- ganhos (incomes) ----------
app.get('/incomes', async (c) => {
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

app.post('/incomes', async (c) => {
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

app.put('/incomes/:id', async (c) => {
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

app.delete('/incomes/:id', async (c) => {
  const id = idParam(c.req.param('id'));
  await c.env.DB.prepare('DELETE FROM incomes WHERE id = ? AND user_id = ?').bind(id, c.get('userId')).run();
  return c.json({ ok: true });
});

// ---------- categorias / gastos previstos ----------
app.get('/categories', async (c) => {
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

app.post('/categories', async (c) => {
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

app.post('/categories/reorder', async (c) => {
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

app.put('/categories/:id', async (c) => {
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
app.post('/budget/replicate', async (c) => {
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

app.post('/budget/copy-previous', async (c) => {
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

app.delete('/categories/:id', async (c) => {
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

app.post('/categories/:id/check', async (c) => {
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

// ---------- lançamentos (expenses) e contas ----------

app.get('/expenses', async (c) => {
  const monthParam = c.req.query('month');
  monthRange(monthParam); // valida YYYY-MM
  const { results } = await c.env.DB.prepare(
    `${EXPENSE_SELECT} WHERE e.user_id = ? AND COALESCE(e.reference_month, substr(e.spent_on, 1, 7)) = ?
     ORDER BY e.spent_on DESC, e.id DESC`,
  )
    .bind(c.get('userId'), monthParam!)
    .all();
  return c.json(results);
});

app.get('/expenses/suggestions', async (c) => {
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

app.get('/expenses/range', async (c) => {
  const uid = c.get('userId');
  const startMonth = c.req.query('start') || '2020-01';
  const endMonth = c.req.query('end') || '2099-12';
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(startMonth) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(endMonth)) {
    bad('Período inválido (use YYYY-MM)');
  }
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

app.post('/expenses', async (c) => {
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
  const accountId = await resolveUserAccountSlug(c, data.account_id, uid);

  const rawMethod = typeof data.payment_method === 'string' ? data.payment_method : 'debit';
  const paymentMethod = ['debit', 'pix', 'credit', 'voucher'].includes(rawMethod) ? rawMethod : 'debit';

  // Parcelamento (apenas permitido quando credit)
  const installments = paymentMethod === 'credit' && typeof data.installments === 'number' && Number.isInteger(data.installments) && data.installments > 1
    ? Math.min(data.installments, 48)
    : 1;

  if (installments === 1) {
    const { id } = (await c.env.DB.prepare(
      `INSERT INTO expenses (user_id, category_id, amount_cents, title, description, spent_on, reference_month, payment_method, account_id, installment_current, installment_total, tags)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?) RETURNING id`,
    )
      .bind(uid, categoryId, amount, title, description, spentOn, refMonth, paymentMethod, accountId, tags)
      .first<{ id: number }>())!;
    const row = await c.env.DB.prepare(`${EXPENSE_SELECT} WHERE e.id = ? AND e.user_id = ?`).bind(id, uid).first();
    return c.json(row, 201);
  }

  // Parcelado em N vezes (parcelas futuras alinhadas no dia 21 do mês anterior ao fechamento)
  const groupId = randomToken();
  const baseInstallment = Math.floor(amount / installments);
  const remainder = amount % installments; // centavos sobressalentes adicionados na primeira parcela

  const statements: D1PreparedStatement[] = [];
  for (let i = 1; i <= installments; i++) {
    const installmentAmount = i === 1 ? baseInstallment + remainder : baseInstallment;
    const { spent_on: installmentDate, reference_month: instRefMonth } = computeInstallmentEntry(
      spentOn,
      i,
      refMonth,
    );
    statements.push(
      c.env.DB.prepare(
        `INSERT INTO expenses (user_id, category_id, amount_cents, title, description, spent_on, reference_month, payment_method, account_id, installment_current, installment_total, installment_group_id, tags)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'credit', ?, ?, ?, ?, ?)`,
      ).bind(
        uid,
        categoryId,
        installmentAmount,
        title,
        description,
        installmentDate,
        instRefMonth,
        accountId,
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

app.post('/expenses/batch-category', async (c) => {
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

app.post('/expenses/batch-delete', async (c) => {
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

app.put('/expenses/:id', async (c) => {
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

  const current = await c.env.DB.prepare('SELECT installment_group_id, spent_on FROM expenses WHERE id = ? AND user_id = ?')
    .bind(id, uid)
    .first<{ installment_group_id: string | null; spent_on: string }>();
  if (!current) bad('Lançamento não encontrado', 404);

  const refMonth = data.reference_month !== undefined
    ? resolveRefMonth(data.reference_month, spentOn ?? current.spent_on)
    : null;

  if (allInstallments && current.installment_group_id) {
    await c.env.DB.prepare(
      `UPDATE expenses SET category_id = COALESCE(?, category_id),
       title = COALESCE(?, title),
       account_id = COALESCE(?, account_id),
       payment_method = COALESCE(?, payment_method),
       tags = COALESCE(?, tags)
       WHERE installment_group_id = ? AND user_id = ?`,
    )
      .bind(categoryId ?? null, title ?? null, rawAccount, rawMethod, tags ?? null, current.installment_group_id, uid)
      .run();
  }

  const updated = await c.env.DB.prepare(
    `UPDATE expenses SET category_id = COALESCE(?, category_id), amount_cents = COALESCE(?, amount_cents),
     title = COALESCE(?, title), description = COALESCE(?, description), spent_on = COALESCE(?, spent_on),
     reference_month = COALESCE(?, reference_month),
     account_id = COALESCE(?, account_id), payment_method = COALESCE(?, payment_method),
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

app.delete('/expenses/:id', async (c) => {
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
app.get('/inflows', async (c) => {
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

app.post('/inflows', async (c) => {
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

app.put('/inflows/:id', async (c) => {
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

app.delete('/inflows/:id', async (c) => {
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

// ---------- lembretes (reminders), calendário e cofres (routes/reminders.ts) ----------
app.route('/', remindersRoutes);

// ---------- dashboard ----------
app.get('/dashboard', async (c) => {
  const month = c.req.query('month') || new Date().toISOString().slice(0, 7);
  const [start, end] = monthRange(month);
  const uid = c.get('userId');

  await Promise.all([ensureMonthlyBudgetTables(c.env.DB), ensureInvestmentTables(c.env.DB)]);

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

  // 1. Balances definidos pelo usuário: o saldo é "encadeado" entre meses.
  //    Para o mês consultado usa-se a linha mais recente com month <= mês consultado
  //    (assim o saldo do mês atual já vale para os meses seguintes até o usuário atualizar).
  const { results: balanceRows } = await c.env.DB.prepare(
    `SELECT account_id, month, initial_cents, updated_at
     FROM account_balances
     WHERE user_id = ? AND month <= ?
     ORDER BY month DESC, updated_at DESC`,
  ).bind(uid, month).all<{ account_id: string; month: string; initial_cents: number; updated_at: string }>();

  const balancesMap: Record<string, { initial_cents: number; updated_at: string; month: string }> = {};
  for (const b of balanceRows) {
    if (!balancesMap[b.account_id]) {
      balancesMap[b.account_id] = { initial_cents: b.initial_cents, updated_at: b.updated_at, month: b.month };
    }
  }

  // 2. Busca contas configuradas pelo usuário
  const userAccRows = await c.env.DB.prepare(
    'SELECT id, slug, name, color FROM user_accounts WHERE user_id = ? ORDER BY sort_order, id',
  )
    .bind(uid)
    .all<{ id: number; slug: string; name: string; color: string }>();

  // Gastos criados APÓS a data/hora em que o saldo foi definido, do mês-base até o fim do mês consultado
  const accounts = [];
  for (const uAcc of userAccRows.results) {
    const b = balancesMap[uAcc.slug];
    let spent_cents = 0;
    if (b && b.initial_cents > 0 && b.updated_at) {
      const row = await c.env.DB.prepare(
        `SELECT COALESCE(SUM(amount_cents), 0) AS total
         FROM expenses
         WHERE user_id = ?
           AND account_id = ?
           AND payment_method != 'credit'
           AND spent_on >= ?
           AND spent_on < ?
           AND created_at >= ?`,
      )
        .bind(uid, uAcc.slug, `${b.month}-01`, end, b.updated_at)
        .first<{ total: number }>();
      spent_cents = row?.total ?? 0;
    }
    const initial_cents = b?.initial_cents ?? 0;
    accounts.push({
      id: uAcc.id,
      account_id: uAcc.slug,
      name: uAcc.name,
      color: uAcc.color,
      initial_cents,
      spent_cents,
      current_cents: initial_cents - spent_cents,
    });
  }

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

  const ccRow = await c.env.DB.prepare(
    `SELECT COALESCE(SUM(amount_cents), 0) AS total FROM expenses WHERE user_id = ? AND payment_method = 'credit' AND ${INVOICE_COND}`
  )
    .bind(uid, ...invoiceBinds(month))
    .first<{ total: number }>();
  const ccTotalCents = ccRow?.total ?? 0;

  const invoiceRow = await c.env.DB.prepare(
    `SELECT paid_amount_cents FROM credit_card_invoices WHERE user_id = ? AND month = ?`
  )
    .bind(uid, month)
    .first<{ paid_amount_cents: number }>();
  const ccPaidCents = invoiceRow?.paid_amount_cents ?? 0;
  const invoiceRemainingCents = Math.max(0, ccTotalCents - ccPaidCents);

  const fixedRemainingCents = fixedCats.reduce(
    (sum, cat) => sum + (cat.is_checked ? 0 : Math.max(0, cat.budget_cents - cat.spent_cents)),
    0
  );

  const expectedRemainingIncomeCents = Math.max(0, totalIncomeCents - inflowsTotalCents);

  const nubankAcc = accounts.find((a) => a.account_id === 'nubank');
  const bankBalanceCents = nubankAcc ? nubankAcc.current_cents : 0;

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
app.get('/analytics/monthly', async (c) => {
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
app.get('/accounts', async (c) => {
  const uid = c.get('userId');
  const accounts = await c.env.DB.prepare(
    'SELECT id, slug, name, color, sort_order FROM user_accounts WHERE user_id = ? ORDER BY sort_order, id',
  )
    .bind(uid)
    .all();
  return c.json(accounts.results);
});

app.post('/accounts', async (c) => {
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
app.put('/accounts/balance', async (c) => {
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

app.put('/accounts/:id', async (c) => {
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

app.delete('/accounts/:id', async (c) => {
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

// ---------- investimentos (routes/investments.ts) ----------
app.route('/', investmentsRoutes);

// ---------- export (todos os dados do usuário) ----------
app.get('/export', async (c) => {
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

// ---------- cartão de crédito, webhooks e web push (routes/creditCard.ts, webhooks.ts, push.ts) ----------
app.route('/', creditCardRoutes);
app.route('/', webhooksRoutes);
app.route('/', pushRoutes);

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(processScheduledReminderPushes(env));
  },
};
