import { Hono, type Context } from 'hono';
import type { AppEnv } from '../types';
import { randomToken, sha256 } from '../auth';
import { checkRateLimit, getClientIp, logSecurityEvent } from '../security';
import { cleanEstablishmentName, parseNubankNotification } from '../nubank-parser';
import { computeInstallmentEntry, getTodayBrasilia } from '../domain/finance';
import { sendUserWebPush } from './push';
import type { PushPayload } from '../webpush';
import {
  deriveAutoRulePattern,
  matchWebhookRule,
  normalizeRulePattern,
} from '../domain/webhookRules';
import { parseWebhookPayload } from '../domain/webhookPayload';
import {
  matchAccountSlugByName,
  matchCreditCardByName,
  parseStructuredApplePayPayload,
} from '../domain/applePayWebhook';
import {
  assertCategory,
  bad,
  body,
  buildNewMonthBalanceInsert,
  ensureCreditCardTables,
  ensureUserCreditCards,
  ensureWebhookRulesTables,
  idParam,
  resolveUserCreditCard,
  str,
} from '../lib/http';

export const webhooksRoutes = new Hono<AppEnv>();

type StoredWebhookRule = {
  id: number;
  pattern: string;
  target_title: string;
  category_id: number | null;
  default_description: string;
  match_count: number;
  is_auto: number;
};

function normalizeCategoryKey(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const CATEGORY_HINT_SYNONYMS: Record<string, string[]> = {
  'carro': ['carro', 'veiculo', 'transporte', 'mobilidade', 'uber'],
  'lanche/etc': ['lanche/etc', 'lanche', 'lanches', 'alimentacao', 'restaurante', 'delivery', 'comida', 'ifood'],
  'feira': ['feira', 'mercado', 'supermercado', 'hortifruti'],
  'gasolina': ['gasolina', 'combustivel', 'posto'],
  'farmacia': ['farmacia', 'drogaria', 'saude', 'remedios'],
  'roupas': ['roupas', 'roupa', 'vestuario', 'moda', 'acessorios'],
  'assinaturas': ['assinaturas', 'assinatura', 'streaming', 'servicos'],
  'cabelo-f': ['cabelo-f', 'cabelo', 'barbearia', 'salao', 'beleza'],
  'energia-f': ['energia-f', 'energia', 'luz', 'eletricidade'],
  'internet-f': ['internet-f', 'internet', 'fibra'],
  'dados moveis-f': ['dados moveis-f', 'dados moveis', 'celular', 'telefone', 'credito'],
  'condominio-f': ['condominio-f', 'condominio', 'aluguel', 'moradia'],
  'investimento': ['investimento', 'investimentos', 'reserva'],
  'jogos': ['jogos', 'games', 'lazer'],
  'outros': ['outros', 'outro', 'geral', 'diversos', 'variados'],
};

const GENERIC_FALLBACK_NAMES = ['outros', 'outro', 'geral', 'diversos', 'variados'];

export function findBestUserCategory(
  categories: { id: number; name: string }[],
  categoryHint?: string,
  rawMerchant = '',
): { id: number; name: string } | undefined {
  if (categories.length === 0) return undefined;

  const normalizedCats = categories.map((cat) => ({
    cat,
    norm: normalizeCategoryKey(cat.name),
  }));

  const normMerchant = normalizeCategoryKey(rawMerchant);

  // 1. Prioriza categoria "Uber" do próprio usuário quando a corrida é de app de transporte
  if (/\b(?:uber|99app|99\s*app|99taxis|99\s*pop)\b/i.test(normMerchant)) {
    const uberCat = normalizedCats.find((c) => c.norm === 'uber');
    if (uberCat) return uberCat.cat;
  }

  // 2. Verifica se o nome de alguma categoria específica do usuário aparece como palavra inteira no estabelecimento
  if (normMerchant) {
    const merchantTokens = new Set(normMerchant.split(/[^a-z0-9]+/).filter(Boolean));
    const directCat = normalizedCats.find(
      (c) =>
        c.norm.length >= 4 &&
        !GENERIC_FALLBACK_NAMES.includes(c.norm) &&
        c.norm !== 'credito' &&
        merchantTokens.has(c.norm),
    );
    if (directCat) return directCat.cat;
  }

  // 3. Tenta o categoryHint exato e seus sinônimos (ex.: LANCHE/ETC -> Lanche, ASSINATURAS -> Streaming)
  const normHint = normalizeCategoryKey(categoryHint || 'OUTROS');
  if (normHint && normHint !== 'outros' && normHint !== 'outro') {
    const candidates = [normHint, ...(CATEGORY_HINT_SYNONYMS[normHint] ?? [])];
    for (const candidate of candidates) {
      const found = normalizedCats.find((c) => c.norm === candidate);
      if (found) return found.cat;
    }
  }

  // 4. Fallback seguro para "Outros" / "Outro" (evita cair em "Academia" por ordem alfabética!)
  for (const fallbackName of GENERIC_FALLBACK_NAMES) {
    const found = normalizedCats.find((c) => c.norm === fallbackName);
    if (found) return found.cat;
  }
  const prefixOutro = normalizedCats.find((c) => c.norm.startsWith('outr'));
  if (prefixOutro) return prefixOutro.cat;

  return categories[0];
}

function scheduleWebhookPush(c: Context<AppEnv>, userId: number, payload: PushPayload) {
  const promise = sendUserWebPush(c.env, userId, payload);
  try {
    c.executionCtx.waitUntil(promise);
  } catch {
    // Em ambiente de testes sem ExecutionContext, ignora silenciosamente
  }
}

async function resolveSmartWebhookFields(
  db: D1Database,
  uid: number,
  rawMerchant: string,
  rawBody: string,
  defaultDescription: string,
  categoryHint?: string,
) {
  await ensureWebhookRulesTables(db);
  const [rulesRes, catsRes] = await db.batch([
    db
      .prepare(
        `SELECT id, pattern, target_title, category_id, default_description, match_count, is_auto
         FROM webhook_rules WHERE user_id = ? ORDER BY length(pattern) DESC, id DESC`,
      )
      .bind(uid),
    db.prepare('SELECT id, name FROM categories WHERE user_id = ? ORDER BY id ASC').bind(uid),
  ]);

  const rules = rulesRes.results as StoredWebhookRule[];
  const categories = catsRes.results as { id: number; name: string }[];

  const matchedRule = matchWebhookRule(rawMerchant, rawBody, rules);
  if (matchedRule) {
    await db
      .prepare("UPDATE webhook_rules SET match_count = match_count + 1, updated_at = datetime('now') WHERE id = ? AND user_id = ?")
      .bind(matchedRule.id, uid)
      .run();

    const ruleCat = matchedRule.category_id
      ? categories.find((cat) => cat.id === matchedRule.category_id)
      : undefined;
    const fallbackCat = ruleCat || findBestUserCategory(categories, categoryHint, rawMerchant);

    return {
      title: matchedRule.target_title || rawMerchant,
      description: matchedRule.default_description ? matchedRule.default_description : defaultDescription,
      categoryId: fallbackCat?.id ?? 1,
      categoryName: fallbackCat?.name ?? 'Outros',
      matchedRuleId: matchedRule.id,
      learnedFromHistory: false,
    };
  }

  // Fallback: auto-categorização inteligente baseada no histórico do usuário (título ou raw_merchant)
  const learned = await db
    .prepare(
      `SELECT category_id, title FROM expenses
       WHERE user_id = ?
         AND (lower(title) = lower(?) OR (raw_merchant != '' AND lower(raw_merchant) = lower(?)))
       ORDER BY id DESC LIMIT 1`,
    )
    .bind(uid, rawMerchant, rawMerchant)
    .first<{ category_id: number; title: string }>();

  let matchedCat = learned
    ? categories.find((cat) => cat.id === learned.category_id)
    : undefined;

  if (!matchedCat) {
    matchedCat = findBestUserCategory(categories, categoryHint, rawMerchant);
  }

  return {
    title: learned?.title || rawMerchant,
    description: defaultDescription,
    categoryId: matchedCat?.id ?? 1,
    categoryName: matchedCat?.name ?? 'Outros',
    matchedRuleId: null,
    learnedFromHistory: Boolean(learned),
  };
}

// ============================================================================
// REGRAS INTELIGENTES DE WEBHOOK (AUTO-NOME + AUTO-CATEGORIA)
// ============================================================================

webhooksRoutes.get('/webhook-rules', async (c) => {
  const uid = c.get('userId');
  await ensureWebhookRulesTables(c.env.DB);
  const { results } = await c.env.DB.prepare(
    `SELECT r.id, r.pattern, r.target_title, r.category_id, c.name AS category_name,
            r.default_description, r.match_count, r.is_auto, r.created_at, r.updated_at
     FROM webhook_rules r
     LEFT JOIN categories c ON c.id = r.category_id AND c.user_id = r.user_id
     WHERE r.user_id = ?
     ORDER BY r.match_count DESC, r.updated_at DESC, r.id DESC`,
  )
    .bind(uid)
    .all();
  return c.json(results);
});

webhooksRoutes.post('/webhook-rules', async (c) => {
  const uid = c.get('userId');
  await ensureWebhookRulesTables(c.env.DB);
  const data = await body(c);

  const rawPattern = str(data.pattern, 'padrão (contém)', { max: 80 })!;
  const pattern = normalizeRulePattern(rawPattern);
  if (pattern.length < 2) bad('O padrão da regra deve ter pelo menos 2 caracteres');

  const targetTitle = str(data.target_title, 'nome final', { max: 120 })!;
  const defaultDescription =
    str(data.default_description ?? '', 'observação padrão', { required: false, max: 200 }) ?? '';

  let categoryId: number | null = null;
  if (data.category_id !== undefined && data.category_id !== null && data.category_id !== '') {
    categoryId = idParam(String(data.category_id));
    await assertCategory(c, categoryId, uid);
  }

  const isAuto = data.is_auto === true || data.is_auto === 1 ? 1 : 0;

  const row = await c.env.DB.prepare(
    `INSERT INTO webhook_rules (user_id, pattern, target_title, category_id, default_description, is_auto, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(user_id, pattern) DO UPDATE SET
       target_title = excluded.target_title,
       category_id = excluded.category_id,
       default_description = excluded.default_description,
       updated_at = datetime('now')
     RETURNING id`,
  )
    .bind(uid, pattern, targetTitle, categoryId, defaultDescription, isAuto)
    .first<{ id: number }>();

  const created = await c.env.DB.prepare(
    `SELECT r.id, r.pattern, r.target_title, r.category_id, c.name AS category_name,
            r.default_description, r.match_count, r.is_auto, r.created_at, r.updated_at
     FROM webhook_rules r
     LEFT JOIN categories c ON c.id = r.category_id AND c.user_id = r.user_id
     WHERE r.id = ? AND r.user_id = ?`,
  )
    .bind(row!.id, uid)
    .first();

  return c.json(created, 201);
});

webhooksRoutes.put('/webhook-rules/:id', async (c) => {
  const uid = c.get('userId');
  const id = idParam(c.req.param('id'));
  await ensureWebhookRulesTables(c.env.DB);
  const data = await body(c);

  const existing = await c.env.DB.prepare('SELECT id FROM webhook_rules WHERE id = ? AND user_id = ?')
    .bind(id, uid)
    .first();
  if (!existing) bad('Regra não encontrada', 404);

  const rawPattern = str(data.pattern, 'padrão', { max: 80 })!;
  const pattern = normalizeRulePattern(rawPattern);
  if (pattern.length < 2) bad('O padrão da regra deve ter pelo menos 2 caracteres');

  const targetTitle = str(data.target_title, 'nome final', { max: 120 })!;
  const defaultDescription =
    str(data.default_description ?? '', 'observação padrão', { required: false, max: 200 }) ?? '';

  let categoryId: number | null = null;
  if (data.category_id !== undefined && data.category_id !== null && data.category_id !== '') {
    categoryId = idParam(String(data.category_id));
    await assertCategory(c, categoryId, uid);
  }

  await c.env.DB.prepare(
    `UPDATE webhook_rules
     SET pattern = ?, target_title = ?, category_id = ?, default_description = ?, is_auto = 0, updated_at = datetime('now')
     WHERE id = ? AND user_id = ?`,
  )
    .bind(pattern, targetTitle, categoryId, defaultDescription, id, uid)
    .run();

  const updated = await c.env.DB.prepare(
    `SELECT r.id, r.pattern, r.target_title, r.category_id, c.name AS category_name,
            r.default_description, r.match_count, r.is_auto, r.created_at, r.updated_at
     FROM webhook_rules r
     LEFT JOIN categories c ON c.id = r.category_id AND c.user_id = r.user_id
     WHERE r.id = ? AND r.user_id = ?`,
  )
    .bind(id, uid)
    .first();

  return c.json(updated);
});

webhooksRoutes.delete('/webhook-rules/:id', async (c) => {
  const uid = c.get('userId');
  const id = idParam(c.req.param('id'));
  await ensureWebhookRulesTables(c.env.DB);
  const res = await c.env.DB.prepare('DELETE FROM webhook_rules WHERE id = ? AND user_id = ?')
    .bind(id, uid)
    .run();
  if (res.meta.changes === 0) bad('Regra não encontrada', 404);
  return c.json({ ok: true });
});

// Helper exportado para derivar padrão sugerido caso necessário
export { deriveAutoRulePattern };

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
  const applePayWebhookUrl = `${url.origin}/api/integrations/apple-pay?token=${token}`;

  return c.json({
    webhook_token: token,
    webhook_url: webhookUrl,
    apple_pay_webhook_url: applePayWebhookUrl,
  });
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
  const applePayWebhookUrl = `${url.origin}/api/integrations/apple-pay?token=${token}`;

  return c.json({
    webhook_token: token,
    webhook_url: webhookUrl,
    apple_pay_webhook_url: applePayWebhookUrl,
  });
});

webhooksRoutes.get('/user/webhook-logs', async (c) => {
  const uid = c.get('userId');
  await ensureWebhookRulesTables(c.env.DB);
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

async function resolveWebhookCardAndAccount(
  db: D1Database,
  uid: number,
  paymentMethod: 'credit' | 'debit' | 'pix',
  rawCardId: unknown,
  cardNameHint: string,
  accountHint: string,
) {
  if (paymentMethod === 'credit') {
    if (rawCardId !== undefined && rawCardId !== null && rawCardId !== '') {
      const card = await resolveUserCreditCard(db, uid, rawCardId, 'nubank');
      return { card, accountId: card.account_id };
    }
    const creditLookupHint = cardNameHint || accountHint;
    if (creditLookupHint) {
      const cards = await ensureUserCreditCards(db, uid);
      const matched = matchCreditCardByName(cards, creditLookupHint);
      if (matched) return { card: matched, accountId: matched.account_id };
    }
    const fallbackCard = await resolveUserCreditCard(db, uid, undefined, 'nubank');
    return { card: fallbackCard, accountId: fallbackCard.account_id };
  }

  let accountId = 'nubank';
  const lookupHint = accountHint || cardNameHint;
  if (lookupHint) {
    const { results } = await db
      .prepare('SELECT slug, name FROM user_accounts WHERE user_id = ? ORDER BY sort_order, id')
      .bind(uid)
      .all<{ slug: string; name: string }>();
    const matchedSlug = matchAccountSlugByName(results, lookupHint);
    if (matchedSlug) {
      accountId = matchedSlug;
    } else if (results.length > 0 && !results.some((r) => r.slug === 'nubank')) {
      accountId = results[0].slug;
    }
  }
  return { card: null, accountId };
}

webhooksRoutes.post('/user/webhook-logs/:id/reprocess', async (c) => {
  const uid = c.get('userId');
  const logId = idParam(c.req.param('id'));
  await Promise.all([ensureWebhookRulesTables(c.env.DB), ensureCreditCardTables(c.env.DB)]);
  const [log, ownerRow] = await Promise.all([
    c.env.DB.prepare('SELECT id, title, body FROM webhook_logs WHERE id = ? AND user_id = ?')
      .bind(logId, uid)
      .first<{ id: number; title: string; body: string }>(),
    c.env.DB.prepare('SELECT username FROM users WHERE id = ?')
      .bind(uid)
      .first<{ username: string }>(),
  ]);

  if (!log) bad('Log de webhook não encontrado', 404);

  const parsed = parseNubankNotification(log.title, log.body, ownerRow?.username || '');
  if (parsed.title) parsed.title = cleanEstablishmentName(parsed.title);

  if (parsed.type === 'ignore' || parsed.amount_cents <= 0) {
    bad(`Não foi possível extrair valor válido deste log (${parsed.description || 'ignorado'})`);
  }

  const today = getTodayBrasilia();
  const rawMerchant = parsed.title || 'Compra Nubank';
  const resolved = await resolveSmartWebhookFields(
    c.env.DB,
    uid,
    rawMerchant,
    log.body,
    parsed.description,
    parsed.category_hint,
  );

  const applePayCardMatch = log.title.match(/^Apple Pay\s*•\s*(.+)$/i);
  const cardHint = applePayCardMatch ? applePayCardMatch[1].trim() : '';
  const { card: webhookCard, accountId } = await resolveWebhookCardAndAccount(
    c.env.DB,
    uid,
    parsed.payment_method,
    undefined,
    cardHint,
    cardHint,
  );

  const { id: expId } = (await c.env.DB.prepare(
    `INSERT INTO expenses (user_id, category_id, amount_cents, title, description, spent_on, payment_method, account_id, credit_card_id, installment_current, installment_total, needs_review, raw_merchant)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 1, ?) RETURNING id`,
  )
    .bind(
      uid,
      resolved.categoryId,
      parsed.amount_cents,
      resolved.title,
      resolved.description,
      today,
      parsed.payment_method,
      accountId,
      webhookCard?.id ?? null,
      rawMerchant.slice(0, 120),
    )
    .first<{ id: number }>())!;

  const summary = `Reprocessado: ${resolved.title} — R$ ${(parsed.amount_cents / 100).toFixed(2).replace('.', ',')} (${resolved.categoryName})`;
  await c.env.DB.prepare(
    `UPDATE webhook_logs SET status = 'processed', result_summary = ?, expense_id = ? WHERE id = ?`,
  )
    .bind(summary, expId, log.id)
    .run();

  return c.json({ ok: true, expense_id: expId, summary });
});

async function handleWebhookIntegration(c: Context<AppEnv>, channel: 'nubank' | 'apple_pay') {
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

  const rawText = await c.req.text().catch(() => '');
  const rawData: Record<string, unknown> = parseWebhookPayload(rawText, c.req.header('Content-Type') || '', {
    title: c.req.query('title'),
    notification_title: c.req.query('notification_title'),
    header: c.req.query('header'),
    text: c.req.query('text'),
    notification_text: c.req.query('notification_text'),
    message: c.req.query('message'),
    content: c.req.query('content'),
    merchant: c.req.query('merchant'),
    amount: c.req.query('amount'),
    card: c.req.query('card'),
    account: c.req.query('account'),
    account_id: c.req.query('account_id'),
    payment_method: c.req.query('payment_method'),
    date: c.req.query('date'),
    credit_card_id: c.req.query('credit_card_id'),
    token: c.req.query('token'),
    test: c.req.query('test'),
    ping: c.req.query('ping'),
  });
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

  // Garante tabelas e colunas usadas por todos os fluxos do webhook (débito, pix, crédito, estorno e logs)
  await Promise.all([
    ensureWebhookRulesTables(c.env.DB),
    ensureCreditCardTables(c.env.DB),
  ]);

  const today = getTodayBrasilia();
  const structuredApplePay = parseStructuredApplePayPayload(rawData, channel === 'apple_pay');

  const title = structuredApplePay
    ? structuredApplePay.logTitle
    : String(rawData.title || rawData.notification_title || rawData.header || '').trim();
  const text = structuredApplePay
    ? structuredApplePay.logBody
    : String(rawData.text || rawData.notification_text || rawData.message || rawData.content || '').trim();
  const spentOn = structuredApplePay?.spentOn || today;
  const cardNameHint =
    structuredApplePay?.cardName ||
    String(rawData.card || rawData.card_name || rawData.cartao || rawData.bank || rawData.app || '').trim();
  const explicitAccountHint =
    structuredApplePay?.accountHint ||
    String(rawData.account_id || rawData.account || rawData.bank || rawData.app || cardNameHint || '').trim();
  const textLowerForBank = `${title} ${text}`.toLowerCase();
  const accountHint =
    explicitAccountHint ||
    (textLowerForBank.includes('bradesco')
      ? 'bradesco'
      : textLowerForBank.includes('mercado pago')
      ? 'mercado-pago'
      : textLowerForBank.includes('nubank')
      ? 'nubank'
      : '');

  const dedupHash = await sha256(`${user.id}:${title}:${text}:${spentOn}`);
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

  const parsed = structuredApplePay
    ? structuredApplePay.parsed
    : parseNubankNotification(title, text, user.username);

  await logSecurityEvent(
    c.env.DB,
    c,
    'WEBHOOK_DEBUG',
    `Recebido (${channel}): title="${title}" | text="${text}" | parsed=${parsed.type} R$ ${(parsed.amount_cents / 100).toFixed(2)}`,
    user.id,
  );

  if (!structuredApplePay) {
    if (typeof rawData.amount_cents === 'number' && rawData.amount_cents > 0) {
      parsed.amount_cents = rawData.amount_cents;
    }
    if (
      typeof rawData.title === 'string' &&
      rawData.title.trim() &&
      (parsed.title === 'Compra Nubank' || parsed.title === 'Compra Cartão' || parsed.title === 'Compra NuPay')
    ) {
      parsed.title = cleanEstablishmentName(rawData.title.trim()) || parsed.title;
    }
    if (parsed.title) {
      parsed.title = cleanEstablishmentName(parsed.title);
    }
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

  try {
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

        scheduleWebhookPush(c, user.id, {
          title: '↩️ Estorno revertido',
          body: summary,
          url: '/extrato',
          tag: `webhook-refund-rev-${matchingExpense.id}`,
        });

        return c.json({
          ok: true,
          action: 'refund_reverted',
          notification_message: summary,
          message: summary,
          reverted_expense_id: matchingExpense.id,
        });
      } else {
        const { accountId: refundAccountId } = await resolveWebhookCardAndAccount(
          c.env.DB,
          user.id,
          'pix',
          undefined,
          cardNameHint,
          accountHint,
        );
        const { id: inflowId } = (await c.env.DB.prepare(
          `INSERT INTO inflows (user_id, account_id, amount_cents, description, received_on)
           VALUES (?, ?, ?, ?, ?) RETURNING id`,
        )
          .bind(user.id, refundAccountId, parsed.amount_cents, `Estorno/Reembolso: ${parsed.title}`, spentOn)
          .first<{ id: number }>())!;

        const summary = `Estorno creditado como entrada: R$ ${(parsed.amount_cents / 100).toFixed(2).replace('.', ',')}`;
        await c.env.DB.prepare(
          `INSERT INTO webhook_logs (user_id, title, body, dedup_hash, parsed_type, status, result_summary)
           VALUES (?, ?, ?, ?, 'refund', 'processed', ?)`,
        )
          .bind(user.id, title.slice(0, 150), text.slice(0, 300), dedupHash, summary)
          .run();

        scheduleWebhookPush(c, user.id, {
          title: '↩️ Estorno registrado',
          body: summary,
          url: '/extrato',
          tag: `webhook-refund-${inflowId}`,
        });

        return c.json({
          ok: true,
          action: 'refund_credited',
          notification_message: summary,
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
        await c.env.DB.prepare(
          `INSERT INTO webhook_logs (user_id, title, body, dedup_hash, parsed_type, status, result_summary, expense_id)
           VALUES (?, ?, ?, ?, 'duplicate', 'duplicate', 'Ignorado por anti-duplicação (mesmo lançamento nos últimos 2 min)', ?)`,
        )
          .bind(user.id, title.slice(0, 150), text.slice(0, 300), dedupHash, existing.id)
          .run();

        return c.json({
          ok: true,
          action: 'ignored_duplicate',
          message: 'Lançamento já registrado recentemente (anti-duplicação)',
          expense_id: existing.id,
        });
      }

      const rawMerchant = parsed.title || (structuredApplePay ? 'Compra Apple Pay' : 'Compra Nubank');
      const resolved = await resolveSmartWebhookFields(
        c.env.DB,
        user.id,
        rawMerchant,
        text,
        parsed.description,
        parsed.category_hint,
      );

      const categoryId = resolved.categoryId;
      const finalTitle = resolved.title;
      const finalDescription = resolved.description;
      const formattedAmount = `R$ ${(parsed.amount_cents / 100).toFixed(2).replace('.', ',')}`;

      const { card: webhookCard, accountId } = await resolveWebhookCardAndAccount(
        c.env.DB,
        user.id,
        parsed.payment_method,
        rawData.credit_card_id,
        cardNameHint,
        accountHint,
      );

      const cardBadge = webhookCard ? ` [${webhookCard.name}]` : '';
      const notificationMsg = `Compra de ${formattedAmount} em ${finalTitle}${cardBadge} lançada em ${resolved.categoryName}!`;

      if (parsed.installments <= 1) {
        const { id } = (await c.env.DB.prepare(
          `INSERT INTO expenses (user_id, category_id, amount_cents, title, description, spent_on, payment_method, account_id, credit_card_id, installment_current, installment_total, needs_review, raw_merchant)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 1, ?) RETURNING id`,
        )
          .bind(
            user.id,
            categoryId,
            parsed.amount_cents,
            finalTitle,
            finalDescription,
            spentOn,
            parsed.payment_method,
            accountId,
            webhookCard?.id ?? null,
            rawMerchant.slice(0, 120),
          )
          .first<{ id: number }>())!;

        await c.env.DB.prepare(
          `INSERT INTO webhook_logs (user_id, title, body, dedup_hash, parsed_type, status, result_summary, expense_id)
           VALUES (?, ?, ?, ?, 'expense', 'processed', ?, ?)`,
        )
          .bind(user.id, title.slice(0, 150), text.slice(0, 300), dedupHash, notificationMsg, id)
          .run();

        await logSecurityEvent(
          c.env.DB,
          c,
          structuredApplePay ? 'WEBHOOK_APPLE_PAY_EXPENSE' : 'WEBHOOK_NUBANK_EXPENSE',
          `Despesa automática: ${finalTitle}${cardBadge} (${formattedAmount})`,
          user.id,
        );

        scheduleWebhookPush(c, user.id, {
          title: '💸 Novo gasto registrado',
          body: notificationMsg,
          url: parsed.payment_method === 'credit' ? '/cartao' : '/extrato',
          tag: `webhook-exp-${id}`,
        });

        return c.json(
          {
            ok: true,
            action: 'expense_created',
            notification_message: notificationMsg,
            data: {
              id,
              title: finalTitle,
              raw_merchant: rawMerchant,
              amount_cents: parsed.amount_cents,
              amount_formatted: formattedAmount,
              category: resolved.categoryName,
              matched_rule_id: resolved.matchedRuleId,
              learned_from_history: resolved.learnedFromHistory,
              payment_method: parsed.payment_method,
              account_id: accountId,
              credit_card_id: webhookCard?.id ?? null,
              credit_card_name: webhookCard?.name ?? null,
              spent_on: spentOn,
              needs_review: true,
            },
          },
          201,
        );
      } else {
        const groupId = randomToken();
        const baseInstallment = Math.floor(parsed.amount_cents / parsed.installments);
        const remainder = parsed.amount_cents % parsed.installments;
        const instCard =
          webhookCard ??
          (await resolveWebhookCardAndAccount(c.env.DB, user.id, 'credit', rawData.credit_card_id, cardNameHint, accountHint)).card!;

        const statements: D1PreparedStatement[] = [];
        for (let i = 1; i <= parsed.installments; i++) {
          const instAmount = i === 1 ? baseInstallment + remainder : baseInstallment;
          const { spent_on: instDate, reference_month: instRefMonth } = computeInstallmentEntry(
            spentOn,
            i,
            spentOn.slice(0, 7),
            instCard.closing_day,
          );
          statements.push(
            c.env.DB.prepare(
              `INSERT INTO expenses (user_id, category_id, amount_cents, title, description, spent_on, reference_month, payment_method, account_id, credit_card_id, installment_current, installment_total, installment_group_id, needs_review, raw_merchant)
               VALUES (?, ?, ?, ?, ?, ?, ?, 'credit', ?, ?, ?, ?, ?, ?, ?)`,
            ).bind(
              user.id,
              categoryId,
              instAmount,
              finalTitle,
              finalDescription,
              instDate,
              instRefMonth,
              instCard.account_id,
              instCard.id,
              i,
              parsed.installments,
              groupId,
              i === 1 ? 1 : 0,
              rawMerchant.slice(0, 120),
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

        await logSecurityEvent(
          c.env.DB,
          c,
          structuredApplePay ? 'WEBHOOK_APPLE_PAY_EXPENSE_PARCELADO' : 'WEBHOOK_NUBANK_EXPENSE_PARCELADO',
          `Despesa parcelada (${parsed.installments}x): ${finalTitle}${cardBadge}`,
          user.id,
        );

        scheduleWebhookPush(c, user.id, {
          title: '💳 Compra parcelada registrada',
          body: `${notificationMsg} (${parsed.installments}x)`,
          url: '/cartao',
          tag: `webhook-inst-${groupId}`,
        });

        return c.json(
          {
            ok: true,
            action: 'expense_installment_created',
            notification_message: `${notificationMsg} (${parsed.installments}x)`,
            data: {
              title: finalTitle,
              installments: parsed.installments,
              total_amount_formatted: formattedAmount,
              first_installment_formatted: `R$ ${((baseInstallment + remainder) / 100).toFixed(2).replace('.', ',')}`,
              category: resolved.categoryName,
              account_id: instCard.account_id,
              credit_card_id: instCard.id,
              credit_card_name: instCard.name,
              spent_on: spentOn,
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
        await c.env.DB.prepare(
          `INSERT INTO webhook_logs (user_id, title, body, dedup_hash, parsed_type, status, result_summary)
           VALUES (?, ?, ?, ?, 'duplicate', 'duplicate', 'Ignorado por anti-duplicação (mesma entrada nos últimos 2 min)')`,
        )
          .bind(user.id, title.slice(0, 150), text.slice(0, 300), dedupHash)
          .run();

        return c.json({
          ok: true,
          action: 'ignored_duplicate',
          message: 'Entrada já registrada recentemente (anti-duplicação)',
          inflow_id: existingInflow.id,
        });
      }

      const inflowMonth = spentOn.slice(0, 7);
      const { accountId: inflowAccountId } = await resolveWebhookCardAndAccount(
        c.env.DB,
        user.id,
        'pix',
        undefined,
        cardNameHint,
        accountHint,
      );

      const existingBalance = await c.env.DB.prepare(
        `SELECT id, initial_cents FROM account_balances WHERE user_id = ? AND account_id = ? AND month = ?`,
      )
        .bind(user.id, inflowAccountId, inflowMonth)
        .first<{ id: number; initial_cents: number }>();

      let balanceStmt: D1PreparedStatement;
      if (existingBalance) {
        balanceStmt = c.env.DB.prepare(
          `UPDATE account_balances SET initial_cents = initial_cents + ? WHERE id = ? AND user_id = ?`,
        ).bind(parsed.amount_cents, existingBalance.id, user.id);
      } else {
        balanceStmt = await buildNewMonthBalanceInsert(
          c.env.DB,
          user.id,
          inflowAccountId,
          inflowMonth,
          parsed.amount_cents,
        );
      }

      const [insertRes] = await c.env.DB.batch([
        c.env.DB.prepare(
          `INSERT INTO inflows (user_id, account_id, amount_cents, description, received_on)
           VALUES (?, ?, ?, ?, ?) RETURNING id`,
        ).bind(user.id, inflowAccountId, parsed.amount_cents, parsed.description, spentOn),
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

      await logSecurityEvent(
        c.env.DB,
        c,
        'WEBHOOK_NUBANK_INFLOW',
        `Entrada automática (${inflowAccountId}): R$ ${(parsed.amount_cents / 100).toFixed(2)}`,
        user.id,
      );

      scheduleWebhookPush(c, user.id, {
        title: '💰 Entrada registrada',
        body: inflowSummary,
        url: '/extrato',
        tag: `webhook-inflow-${id}`,
      });

      return c.json(
        {
          ok: true,
          action: 'inflow_created',
          notification_message: inflowSummary,
          data: {
            id,
            amount_cents: parsed.amount_cents,
            amount_formatted: `R$ ${(parsed.amount_cents / 100).toFixed(2).replace('.', ',')}`,
            account_id: inflowAccountId,
            description: parsed.description,
            received_on: spentOn,
          },
        },
        201,
      );
    }

    return c.json({ ok: false, message: 'Tipo não processável' }, 400);
  } catch (err) {
    const errMsg = (err instanceof Error ? err.message : String(err)).slice(0, 220);
    console.error('[Webhook Processing Error]', err);
    await c.env.DB.prepare(
      `INSERT INTO webhook_logs (user_id, title, body, dedup_hash, parsed_type, status, result_summary)
       VALUES (?, ?, ?, ?, ?, 'error', ?)`,
    )
      .bind(
        user.id,
        title.slice(0, 150),
        text.slice(0, 300),
        dedupHash,
        parsed.type,
        `Erro ao processar: ${errMsg}`.slice(0, 240),
      )
      .run()
      .catch(() => {});

    await logSecurityEvent(
      c.env.DB,
      c,
      'WEBHOOK_ERROR',
      `Falha ao processar webhook (${title || 'sem título'}): ${errMsg}`,
      user.id,
    );

    return c.json({ ok: false, error: 'Erro interno ao processar notificação do webhook' }, 500);
  }
}

webhooksRoutes.post('/integrations/nubank', (c) => handleWebhookIntegration(c, 'nubank'));
webhooksRoutes.post('/integrations/apple-pay', (c) => handleWebhookIntegration(c, 'apple_pay'));
