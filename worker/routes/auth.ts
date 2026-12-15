import { Hono } from 'hono';
import { setCookie, deleteCookie } from 'hono/cookie';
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
} from '../auth';
import { sendEmail, escapeHtml } from '../mailer';
import {
  getClientIp,
  getUserAgent,
  checkRateLimit,
  resetRateLimit,
  logSecurityEvent,
} from '../security';
import {
  type AppEnv,
  SESSION_COOKIE,
  SESSION_DAYS,
  MAX_OTP_ATTEMPTS,
  getEncryptionSecret,
} from '../types';
import { bad, body, guardUnique, idParam, str } from '../lib/http';

export const publicAuthRoutes = new Hono<AppEnv>();
export const privateAuthRoutes = new Hono<AppEnv>();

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
publicAuthRoutes.post('/auth/signup/request', async (c) => {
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
publicAuthRoutes.post('/auth/signup/confirm', async (c) => {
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
publicAuthRoutes.post('/auth/password/request', async (c) => {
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
publicAuthRoutes.post('/auth/password/reset', async (c) => {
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
publicAuthRoutes.post('/auth/login', async (c) => {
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

privateAuthRoutes.get('/auth/me', async (c) => {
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

privateAuthRoutes.post('/user/pin', async (c) => {
  const uid = c.get('userId');
  const data = await body(c);
  const pin = str(data.pin_code, 'PIN', { max: 8 })!;
  if (!/^\d{4,8}$/.test(pin)) bad('O PIN deve conter de 4 a 8 dígitos numéricos');
  await c.env.DB.prepare('UPDATE users SET pin_code = ? WHERE id = ?').bind(pin, uid).run();
  return c.json({ ok: true, pin_code: pin });
});

privateAuthRoutes.post('/auth/logout', async (c) => {
  await c.env.DB.prepare('DELETE FROM sessions WHERE id = ? AND user_id = ?')
    .bind(c.get('sessionId'), c.get('userId'))
    .run();
  deleteCookie(c, SESSION_COOKIE, { path: '/', secure: true, httpOnly: true, sameSite: 'Lax' });
  return c.json({ ok: true });
});

// Desconectar todas as sessões ativas do usuário (em todos os aparelhos)
privateAuthRoutes.post('/auth/logout-all', async (c) => {
  const uid = c.get('userId');
  await c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(uid).run();
  await logSecurityEvent(c.env.DB, c, 'LOGOUT_ALL_SESSIONS', 'Usuário encerrou todas as sessões ativas', uid);
  deleteCookie(c, SESSION_COOKIE, { path: '/', secure: true, httpOnly: true, sameSite: 'Lax' });
  return c.json({ ok: true });
});

// Alterar senha estando logado
privateAuthRoutes.post('/auth/password/change', async (c) => {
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
privateAuthRoutes.get('/admin/users', async (c) => {
  if (!c.get('isAdmin')) bad('Acesso negado: apenas o administrador pode acessar esta área', 403);
  const { results } = await c.env.DB.prepare(
    'SELECT id, username, email, is_active, is_admin, created_at FROM users ORDER BY id ASC',
  ).all();
  return c.json(results);
});

privateAuthRoutes.get('/admin/security-logs', async (c) => {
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

privateAuthRoutes.post('/admin/users/:id/toggle-status', async (c) => {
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

privateAuthRoutes.delete('/admin/users/:id', async (c) => {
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

