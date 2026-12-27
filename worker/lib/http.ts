import { HTTPException } from 'hono/http-exception';
import { MAX_PAYLOAD_BYTES, type Env } from '../types';
import { computeCarryForwardBase, findInvestmentCategory } from '../domain/finance';

export function bad(
  message: string,
  status: 400 | 401 | 403 | 404 | 409 | 413 | 429 = 400,
): never {
  throw new HTTPException(status, { message });
}

export async function body(c: { req: { text: () => Promise<string> } }, maxBytes = MAX_PAYLOAD_BYTES) {
  const raw = await c.req.text().catch(() => '');
  if (!raw) bad('Corpo da requisição vazio');
  if (raw.length > maxBytes) bad(`Payload excede o limite permitido (${Math.round(maxBytes / 1024)} KB)`, 413);
  let data: unknown = null;
  try {
    data = JSON.parse(raw);
  } catch {
    bad('JSON inválido');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) bad('JSON inválido');
  return data as Record<string, unknown>;
}

export const str = (v: unknown, field: string, { required = true, max = 120 } = {}) => {
  if (v === undefined && !required) return undefined;
  if (typeof v !== 'string') return bad(`Campo "${field}" inválido`);
  // Remove caracteres de controle ASCII (prevenção de injeção de caracteres nulos/controle)
  const s = v.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim();
  if (required && !s) bad(`Campo "${field}" é obrigatório`);
  if (s.length > max) bad(`Campo "${field}" muito longo (máx ${max} caracteres)`);
  return s;
};

export const validHexColor = (v: unknown, fallback = '#10b981'): string => {
  if (typeof v !== 'string') return fallback;
  const trimmed = v.trim();
  return /^#[0-9a-fA-F]{3,8}$/.test(trimmed) ? trimmed : fallback;
};

export const cents = (v: unknown, field: string, { required = true, min = 0 } = {}) => {
  if ((v === undefined || v === null || v === '') && !required) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > 1_000_000_000) {
    return bad(`Valor de "${field}" inválido`);
  }
  return v;
};

export const idParam = (v: string) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) bad('ID inválido');
  return n;
};

export async function guardUnique<T>(fn: () => Promise<T>) {
  try {
    return await fn();
  } catch (e) {
    if (String(e).includes('UNIQUE')) bad('Já existe um item com esse nome', 409);
    throw e;
  }
}

export const EXPENSE_SELECT = `SELECT e.id, e.category_id, c.name AS category_name, e.amount_cents,
  e.title, e.description, e.spent_on, COALESCE(e.reference_month, substr(e.spent_on, 1, 7)) AS reference_month,
  e.invoice_month,
  e.payment_method, COALESCE(e.account_id, 'nubank') AS account_id,
  e.credit_card_id, cc.name AS credit_card_name, cc.color AS credit_card_color,
  e.installment_current, e.installment_total,
  e.installment_group_id, COALESCE(e.tags, '') AS tags,
  COALESCE(e.needs_review, 0) AS needs_review, COALESCE(e.raw_merchant, '') AS raw_merchant,
  e.created_at FROM expenses e
  JOIN categories c ON c.id = e.category_id AND c.user_id = e.user_id
  LEFT JOIN credit_cards cc ON cc.id = e.credit_card_id AND cc.user_id = e.user_id`;

export const REMINDER_SELECT = `SELECT r.id, r.user_id, r.title, r.date, r.time, r.amount_cents,
  r.category_id, c.name AS category_name, r.is_completed, r.notify, r.recurrence, r.created_at
  FROM reminders r LEFT JOIN categories c ON c.id = r.category_id AND c.user_id = r.user_id`;

let investmentTablesEnsured = false;

// Helper para assegurar tabelas de saques de investimentos e vínculo de categoria (executado 1x por instância)
export async function ensureInvestmentTables(db: D1Database) {
  if (investmentTablesEnsured) return;
  try {
    await db.batch([
      db.prepare(`CREATE TABLE IF NOT EXISTS investment_withdrawals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        account_id INTEGER NOT NULL REFERENCES investment_accounts(id) ON DELETE CASCADE,
        destination_account_id TEXT NOT NULL DEFAULT 'nubank',
        amount_cents INTEGER NOT NULL,
        month TEXT NOT NULL,
        withdrawn_on TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        inflow_id INTEGER,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`),
      db.prepare(`CREATE INDEX IF NOT EXISTS idx_inv_withdrawals_user_month ON investment_withdrawals(user_id, month)`),
      db.prepare(`CREATE INDEX IF NOT EXISTS idx_inv_withdrawals_account ON investment_withdrawals(account_id, month)`),
    ]);
  } catch {
    // Tabela já existe
  }
  try {
    await db.prepare(`ALTER TABLE categories ADD COLUMN is_investment INTEGER NOT NULL DEFAULT 0`).run();
  } catch {
    // Coluna já existe
  }
  investmentTablesEnsured = true;
}

export async function ensureUserHasInvestmentCategory(db: D1Database, uid: number) {
  await ensureInvestmentTables(db);
  const { results: cats } = await db
    .prepare('SELECT id, name, COALESCE(is_investment, 0) AS is_investment FROM categories WHERE user_id = ? ORDER BY sort_order, id')
    .bind(uid)
    .all<{ id: number; name: string; is_investment: number }>();

  const existing = findInvestmentCategory(cats);
  if (existing) return existing;
  if (cats.some((c) => Number(c.is_investment) === -1)) return null;

  const created = await db
    .prepare(
      `INSERT INTO categories (user_id, name, budget_cents, note, sort_order, is_fixed, icon, is_investment)
       VALUES (?, 'INVESTIMENTOS', 0, 'Valorização líquida da carteira de investimentos', (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM categories WHERE user_id = ?), 1, '📈', 1)
       RETURNING id, name, is_investment`,
    )
    .bind(uid, uid)
    .first<{ id: number; name: string; is_investment: number }>();

  return created ?? null;
}

let monthlyBudgetTablesEnsured = false;

// Helper para assegurar tabelas de orçamento e ganhos mensais (executado 1x por instância)
export async function ensureMonthlyBudgetTables(db: D1Database) {
  if (monthlyBudgetTablesEnsured) return;
  try {
    await db.batch([
      db.prepare(`CREATE TABLE IF NOT EXISTS category_monthly_budgets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
        month TEXT NOT NULL,
        budget_cents INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (user_id, category_id, month)
      )`),
      db.prepare(`CREATE INDEX IF NOT EXISTS idx_cat_monthly_budgets_user_month ON category_monthly_budgets(user_id, month)`),
      db.prepare(`CREATE TABLE IF NOT EXISTS income_monthly_amounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        income_id INTEGER NOT NULL REFERENCES incomes(id) ON DELETE CASCADE,
        month TEXT NOT NULL,
        amount_cents INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (user_id, income_id, month)
      )`),
      db.prepare(`CREATE INDEX IF NOT EXISTS idx_income_monthly_amounts_user_month ON income_monthly_amounts(user_id, month)`),
    ]);
  } catch {
    // Continua se já existem
  }
  monthlyBudgetTablesEnsured = true;
}

function isSchemaAlreadyAppliedError(err: unknown): boolean {
  const msg = String(err ?? '').toLowerCase();
  return msg.includes('duplicate column') || msg.includes('already exists');
}

async function runSchemaStep(
  fn: () => Promise<unknown>,
  label: string,
): Promise<boolean> {
  try {
    await fn();
    return true;
  } catch (err) {
    if (isSchemaAlreadyAppliedError(err)) return true;
    console.error(`[Schema Ensure Failed: ${label}]`, err);
    return false;
  }
}

let webhookRulesTablesEnsured = false;

// Helper para assegurar tabela de regras de webhook, logs e colunas de revisão em expenses (1x por instância)
export async function ensureWebhookRulesTables(db: D1Database) {
  if (webhookRulesTablesEnsured) return;
  let allOk = true;
  allOk =
    (await runSchemaStep(
      () =>
        db.batch([
          db.prepare(`CREATE TABLE IF NOT EXISTS webhook_logs (
            id             INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            title          TEXT NOT NULL DEFAULT '',
            body           TEXT NOT NULL DEFAULT '',
            dedup_hash     TEXT NOT NULL DEFAULT '',
            parsed_type    TEXT NOT NULL DEFAULT '',
            status         TEXT NOT NULL DEFAULT 'processed',
            result_summary TEXT NOT NULL DEFAULT '',
            expense_id     INTEGER,
            created_at     TEXT NOT NULL DEFAULT (datetime('now'))
          )`),
          db.prepare(`CREATE INDEX IF NOT EXISTS idx_webhook_logs_user ON webhook_logs(user_id, created_at DESC)`),
          db.prepare(`CREATE INDEX IF NOT EXISTS idx_webhook_logs_dedup ON webhook_logs(user_id, dedup_hash, created_at)`),
          db.prepare(`CREATE TABLE IF NOT EXISTS webhook_rules (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            pattern TEXT NOT NULL,
            target_title TEXT NOT NULL,
            category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
            default_description TEXT NOT NULL DEFAULT '',
            match_count INTEGER NOT NULL DEFAULT 0,
            is_auto INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE (user_id, pattern)
          )`),
          db.prepare(`CREATE INDEX IF NOT EXISTS idx_webhook_rules_user ON webhook_rules(user_id)`),
        ]),
      'webhook_tables',
    )) && allOk;

  allOk =
    (await runSchemaStep(
      () => db.prepare(`ALTER TABLE expenses ADD COLUMN needs_review INTEGER NOT NULL DEFAULT 0`).run(),
      'expenses.needs_review',
    )) && allOk;

  allOk =
    (await runSchemaStep(
      () => db.prepare(`ALTER TABLE expenses ADD COLUMN raw_merchant TEXT NOT NULL DEFAULT ''`).run(),
      'expenses.raw_merchant',
    )) && allOk;

  allOk =
    (await runSchemaStep(
      () => db.prepare(`CREATE INDEX IF NOT EXISTS idx_expenses_review ON expenses(user_id, needs_review)`).run(),
      'idx_expenses_review',
    )) && allOk;

  if (allOk) webhookRulesTablesEnsured = true;
}

export type CreditCardRow = {
  id: number;
  user_id: number;
  name: string;
  color: string;
  account_id: string;
  closing_day: number;
  due_day: number;
  limit_cents: number;
  sort_order: number;
};

let creditCardTablesEnsured = false;

// Helper para assegurar tabelas/colunas de múltiplos cartões de crédito (executado 1x por instância)
export async function ensureCreditCardTables(db: D1Database) {
  if (creditCardTablesEnsured) return;
  let allOk = true;
  allOk =
    (await runSchemaStep(
      () =>
        db.batch([
          db.prepare(`CREATE TABLE IF NOT EXISTS credit_cards (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            color TEXT NOT NULL DEFAULT '#820ad1',
            account_id TEXT NOT NULL DEFAULT 'nubank',
            closing_day INTEGER NOT NULL DEFAULT 21,
            due_day INTEGER NOT NULL DEFAULT 27,
            limit_cents INTEGER NOT NULL DEFAULT 0,
            sort_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
          )`),
          db.prepare(`CREATE INDEX IF NOT EXISTS idx_credit_cards_user ON credit_cards(user_id)`),
          db.prepare(`CREATE TABLE IF NOT EXISTS card_invoices (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            credit_card_id INTEGER NOT NULL REFERENCES credit_cards(id) ON DELETE CASCADE,
            month TEXT NOT NULL,
            is_paid INTEGER NOT NULL DEFAULT 0,
            paid_at TEXT,
            paid_amount_cents INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE (user_id, credit_card_id, month)
          )`),
          db.prepare(`CREATE INDEX IF NOT EXISTS idx_card_invoices_user_card_month ON card_invoices(user_id, credit_card_id, month)`),
        ]),
      'credit_card_tables',
    )) && allOk;

  allOk =
    (await runSchemaStep(
      () => db.prepare(`ALTER TABLE expenses ADD COLUMN credit_card_id INTEGER REFERENCES credit_cards(id) ON DELETE SET NULL`).run(),
      'expenses.credit_card_id',
    )) && allOk;

  allOk =
    (await runSchemaStep(
      () => db.prepare(`CREATE INDEX IF NOT EXISTS idx_expenses_credit_card ON expenses(user_id, credit_card_id)`).run(),
      'idx_expenses_credit_card',
    )) && allOk;

  allOk =
    (await runSchemaStep(
      () => db.prepare(`ALTER TABLE credit_card_payments ADD COLUMN credit_card_id INTEGER REFERENCES credit_cards(id) ON DELETE SET NULL`).run(),
      'credit_card_payments.credit_card_id',
    )) && allOk;

  allOk =
    (await runSchemaStep(
      () => db.prepare(`ALTER TABLE credit_card_payments ADD COLUMN card_name TEXT NOT NULL DEFAULT ''`).run(),
      'credit_card_payments.card_name',
    )) && allOk;

  allOk =
    (await runSchemaStep(
      () => db.prepare(`CREATE INDEX IF NOT EXISTS idx_cc_payments_user_card_month ON credit_card_payments(user_id, credit_card_id, invoice_month)`).run(),
      'idx_cc_payments_user_card_month',
    )) && allOk;

  allOk =
    (await runSchemaStep(
      () => db.prepare(`ALTER TABLE expenses ADD COLUMN invoice_month TEXT`).run(),
      'expenses.invoice_month',
    )) && allOk;

  allOk =
    (await runSchemaStep(
      () => db.prepare(`CREATE INDEX IF NOT EXISTS idx_expenses_invoice_month ON expenses(user_id, credit_card_id, invoice_month)`).run(),
      'idx_expenses_invoice_month',
    )) && allOk;

  if (allOk) creditCardTablesEnsured = true;
}

const backfilledCreditCardUsers = new Set<number>();

/**
 * Garante que o usuário possua pelo menos 1 cartão de crédito cadastrado e faz o backfill
 * de lançamentos/faturas/pagamentos legados sem credit_card_id para o cartão principal.
 */
export async function ensureUserCreditCards(db: D1Database, uid: number): Promise<CreditCardRow[]> {
  await ensureCreditCardTables(db);

  let { results: cards } = await db
    .prepare(
      `SELECT id, user_id, name, color, account_id, closing_day, due_day, limit_cents, sort_order
       FROM credit_cards WHERE user_id = ? ORDER BY sort_order ASC, id ASC`,
    )
    .bind(uid)
    .all<CreditCardRow>();

  if (cards.length === 0) {
    // Escolhe a conta Nubank se existir, senão a primeira conta do usuário
    const firstAcc = await db
      .prepare(
        `SELECT slug, name, color FROM user_accounts
         WHERE user_id = ?
         ORDER BY CASE WHEN slug = 'nubank' THEN 0 ELSE 1 END, sort_order ASC, id ASC
         LIMIT 1`,
      )
      .bind(uid)
      .first<{ slug: string; name: string; color: string }>();

    const defaultName = firstAcc
      ? firstAcc.slug === 'nubank'
        ? 'Nubank'
        : firstAcc.name
      : 'Nubank';
    const defaultColor = firstAcc?.color || '#820ad1';
    const defaultAccountId = firstAcc?.slug || 'nubank';

    const created = await db
      .prepare(
        `INSERT INTO credit_cards (user_id, name, color, account_id, closing_day, due_day, limit_cents, sort_order)
         VALUES (?, ?, ?, ?, 21, 27, 0, 1)
         RETURNING id, user_id, name, color, account_id, closing_day, due_day, limit_cents, sort_order`,
      )
      .bind(uid, defaultName, defaultColor, defaultAccountId)
      .first<CreditCardRow>();

    if (created) {
      cards = [created];
      backfilledCreditCardUsers.delete(uid);
    }
  }

  if (cards.length > 0 && !backfilledCreditCardUsers.has(uid)) {
    const defaultCard = cards[0];
    try {
      await db.batch([
        db
          .prepare(
            `UPDATE expenses SET credit_card_id = ?
             WHERE user_id = ? AND payment_method = 'credit' AND credit_card_id IS NULL`,
          )
          .bind(defaultCard.id, uid),
        db
          .prepare(
            `INSERT OR IGNORE INTO card_invoices (user_id, credit_card_id, month, is_paid, paid_at, paid_amount_cents, created_at)
             SELECT user_id, ?, month, is_paid, paid_at, paid_amount_cents, created_at
             FROM credit_card_invoices
             WHERE user_id = ?`,
          )
          .bind(defaultCard.id, uid),
        db
          .prepare(
            `UPDATE credit_card_payments
             SET credit_card_id = ?, card_name = CASE WHEN card_name = '' THEN ? ELSE card_name END
             WHERE user_id = ? AND credit_card_id IS NULL`,
          )
          .bind(defaultCard.id, defaultCard.name, uid),
      ]);
    } catch {
      // Caso a tabela legada não exista em algum ambiente novo, apenas garante o backfill de expenses
      await db
        .prepare(
          `UPDATE expenses SET credit_card_id = ?
           WHERE user_id = ? AND payment_method = 'credit' AND credit_card_id IS NULL`,
        )
        .bind(defaultCard.id, uid)
        .run()
        .catch(() => {});
    }
    backfilledCreditCardUsers.add(uid);
  }

  return cards;
}

/**
 * Valida e resolve qual cartão de crédito será usado para um lançamento ou consulta.
 * Se rawCardId for fornecido, valida se pertence ao usuário; caso contrário tenta o cartão
 * vinculado à conta (fallbackAccountId) e, por fim, o cartão principal.
 */
export async function resolveUserCreditCard(
  db: D1Database,
  uid: number,
  rawCardId: unknown,
  fallbackAccountId?: string,
): Promise<CreditCardRow> {
  const cards = await ensureUserCreditCards(db, uid);

  if (rawCardId !== undefined && rawCardId !== null && rawCardId !== '') {
    const parsedId = Number(rawCardId);
    if (Number.isInteger(parsedId) && parsedId > 0) {
      const owned = cards.find((card) => card.id === parsedId);
      if (owned) return owned;
      bad('Cartão de crédito inválido ou não pertence à sua conta', 403);
    }
  }

  if (fallbackAccountId) {
    const byAccount = cards.find((card) => card.account_id === fallbackAccountId);
    if (byAccount) return byAccount;
  }

  return cards[0];
}

export async function assertCategory(c: { env: Env }, categoryId: number, userId: number) {
  const cat = await c.env.DB.prepare('SELECT id FROM categories WHERE id = ? AND user_id = ?')
    .bind(categoryId, userId)
    .first();
  if (!cat) bad('Categoria inválida ou não pertence à sua conta', 403);
}

export async function resolveUserAccountSlug(
  c: { env: Env },
  rawSlug: unknown,
  userId: number,
): Promise<string> {
  if (typeof rawSlug === 'string' && rawSlug.trim()) {
    const clean = rawSlug.trim().slice(0, 60);
    const owned = await c.env.DB.prepare('SELECT slug FROM user_accounts WHERE user_id = ? AND slug = ?')
      .bind(userId, clean)
      .first<{ slug: string }>();
    if (owned) return owned.slug;
  }
  const firstAcc = await c.env.DB.prepare(
    'SELECT slug FROM user_accounts WHERE user_id = ? ORDER BY sort_order, id LIMIT 1',
  )
    .bind(userId)
    .first<{ slug: string }>();
  return firstAcc?.slug ?? 'nubank';
}

/**
 * Carrega o saldo-base do mês anterior mais recente para criar a linha de um novo mês
 * em account_balances. Consolida no initial_cents os gastos do(s) mês(es) anterior(es)
 * que ainda estavam sendo abatidos dinamicamente — caso contrário eles "somem" e o saldo sobe sozinho.
 */
export async function carryForwardAccountBase(
  db: D1Database,
  uid: number,
  accountId: string,
  month: string,
): Promise<{ initial_cents: number; updated_at: string | null }> {
  const prev = await db
    .prepare(
      `SELECT initial_cents, updated_at, month FROM account_balances
       WHERE user_id = ? AND account_id = ? AND month < ?
       ORDER BY month DESC, updated_at DESC LIMIT 1`,
    )
    .bind(uid, accountId, month)
    .first<{ initial_cents: number; updated_at: string; month: string }>();
  if (!prev) return { initial_cents: 0, updated_at: null };

  let spentBefore = 0;
  if (prev.initial_cents > 0 && prev.updated_at) {
    const row = await db
      .prepare(
        `SELECT COALESCE(SUM(amount_cents), 0) AS total
         FROM expenses
         WHERE user_id = ?
           AND account_id = ?
           AND payment_method != 'credit'
           AND spent_on >= ?
           AND spent_on < ?
           AND created_at >= ?`,
      )
      .bind(uid, accountId, `${prev.month}-01`, `${month}-01`, prev.updated_at)
      .first<{ total: number }>();
    spentBefore = row?.total ?? 0;
  }
  const base = computeCarryForwardBase(prev.initial_cents, spentBefore);
  return { initial_cents: base, updated_at: prev.updated_at };
}

/** Statement de INSERT de um novo mês de saldo, já consolidando o mês anterior + delta. */
export async function buildNewMonthBalanceInsert(
  db: D1Database,
  uid: number,
  accountId: string,
  month: string,
  deltaCents: number,
): Promise<D1PreparedStatement> {
  const prev = await carryForwardAccountBase(db, uid, accountId, month);
  const base = Math.max(0, prev.initial_cents + deltaCents);
  return db
    .prepare(
      `INSERT INTO account_balances (user_id, month, account_id, initial_cents, updated_at)
       VALUES (?, ?, ?, ?, COALESCE(?, datetime('now')))`,
    )
    .bind(uid, month, accountId, base, prev.updated_at);
}

export async function buildAccountBalanceDeltaStmt(
  db: D1Database,
  uid: number,
  accountId: string,
  month: string,
  deltaCents: number,
): Promise<D1PreparedStatement> {
  const existing = await db
    .prepare(`SELECT id, initial_cents FROM account_balances WHERE user_id = ? AND account_id = ? AND month = ?`)
    .bind(uid, accountId, month)
    .first<{ id: number; initial_cents: number }>();

  if (existing) {
    return db
      .prepare(`UPDATE account_balances SET initial_cents = MAX(0, initial_cents + ?) WHERE id = ? AND user_id = ?`)
      .bind(deltaCents, existing.id, uid);
  }
  return buildNewMonthBalanceInsert(db, uid, accountId, month, deltaCents);
}
