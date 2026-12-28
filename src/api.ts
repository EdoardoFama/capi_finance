export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const hasBody = opts.body !== undefined;
  const headers: Record<string, string> = {
    'X-Requested-With': 'XMLHttpRequest',
  };
  if (hasBody) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`/api${path}`, {
    method: opts.method ?? 'GET',
    headers,
    body: hasBody ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && path !== '/auth/login') window.dispatchEvent(new Event('capi:unauthorized'));
    throw new ApiError(res.status, data?.error ?? 'Erro inesperado. Tente novamente.');
  }
  return data as T;
}

export type User = {
  id: number;
  username: string;
  email?: string;
  is_admin: boolean;
  pin_code?: string;
  recent_failed_logins?: number;
  last_failed_login_at?: string | null;
  last_failed_login_ip?: string | null;
};

export type AdminUser = {
  id: number;
  username: string;
  email: string | null;
  is_active: number;
  is_admin: number;
  created_at: string;
};

export type SecurityAuditLog = {
  id: number;
  user_id: number | null;
  username: string | null;
  event_type: string;
  ip_address: string;
  user_agent: string;
  details: string;
  created_at: string;
};

export type AdminSecuritySummary = {
  active_sessions_count: number;
  active_blocks_count: number;
  logs: SecurityAuditLog[];
};

export type Income = {
  id: number;
  name: string;
  amount_cents: number;
  sort_order: number;
  current_month_amount_cents?: number | null;
};
export type Category = {
  id: number;
  name: string;
  budget_cents: number;
  note: string;
  sort_order: number;
  is_fixed?: number;
  icon?: string;
  current_month_budget_cents?: number | null;
};

/** Resolve automaticamente o ícone ideal para cada categoria caso não haja um personalizado (Item 28) */
export function getCategoryIcon(name: string, customIcon?: string): string {
  if (customIcon && customIcon.trim()) return customIcon.trim();
  const s = (name || '').toLowerCase();
  if (/condom[ií]nio|aluguel|casa|moradia/i.test(s)) return '🏢';
  if (/energia|luz|enel|el[eé]trica/i.test(s)) return '⚡';
  if (/internet|fibra|wifi|brisanet/i.test(s)) return '🌐';
  if (/dados\s*m[oó]veis|celular|claro|vivo|tim/i.test(s)) return '📱';
  if (/g[aá]s|botij[aã]o/i.test(s)) return '🔥';
  if (/feira|mercado|supermercado|alimenta[cç][aã]o/i.test(s)) return '🛒';
  if (/farm[aá]cia|rem[eé]dio|sa[uú]de|m[eé]dico/i.test(s)) return '💊';
  if (/gasolina|combust[ií]vel|posto/i.test(s)) return '⛽';
  if (/carro|uber|99|transporte|oficina/i.test(s)) return '🚗';
  if (/investimento|reserva|aporte|caixinha/i.test(s)) return '📈';
  if (/lidia|fam[ií]lia|ajuda|m[aã]e|pai/i.test(s)) return '💜';
  if (/lanche|restaurante|ifood|pizza|bar|comida/i.test(s)) return '🍔';
  if (/assinatura|streaming|netflix|spotify/i.test(s)) return '🎬';
  if (/cabelo|barbearia|sal[aã]o|est[eé]tica/i.test(s)) return '💈';
  if (/roupa|vestu[aá]rio|cal[cç]ado|shopping/i.test(s)) return '👕';
  if (/jogo|game|steam|lazer|divers[aã]o/i.test(s)) return '🎮';
  if (/educa[cç][aã]o|curso|livro|faculdade/i.test(s)) return '📚';
  if (/pet|cachorro|gato|racao/i.test(s)) return '🐾';
  if (/viagem|hotel|passagem/i.test(s)) return '✈️';
  return '🏷️';
}

export type AccountId = string;
export type PaymentMethod = 'debit' | 'pix' | 'credit' | 'voucher';

export type UserAccount = {
  id: number;
  slug: string;
  name: string;
  color: string;
  sort_order: number;
};

export type AccountInfo = {
  id: string;
  name: string;
  tag: string;
  color: string;
  badgeClass?: string;
  borderClass?: string;
};

export const ACCOUNT_DEFINITIONS: AccountInfo[] = [
  {
    id: 'nubank',
    name: 'NUBANK',
    tag: 'Nubank',
    color: '#820ad1',
    badgeClass: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
    borderClass: 'border-purple-500/40 hover:border-purple-500/70',
  },
  {
    id: 'pluxe_alimentacao',
    name: 'PLUXE - ALIMENTAÇÃO',
    tag: 'Pluxe Alim.',
    color: '#10b981',
    badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    borderClass: 'border-emerald-500/40 hover:border-emerald-500/70',
  },
  {
    id: 'pluxe_refeicao',
    name: 'PLUXE - REFEIÇÃO',
    tag: 'Pluxe Ref.',
    color: '#06b6d4',
    badgeClass: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
    borderClass: 'border-cyan-500/40 hover:border-cyan-500/70',
  },
  {
    id: 'alelo',
    name: 'ALELO',
    tag: 'Alelo',
    color: '#f97316',
    badgeClass: 'bg-orange-500/15 text-orange-300 border-orange-500/30',
    borderClass: 'border-orange-500/40 hover:border-orange-500/70',
  },
];

export type AccountBalance = {
  id?: number;
  account_id: string;
  name: string;
  color?: string;
  initial_cents: number;
  spent_cents: number;
  current_cents: number;
};

export type CreditCardItem = {
  id: number;
  name: string;
  color: string;
  account_id: string;
  account_name?: string;
  closing_day: number;
  due_day: number;
  limit_cents: number;
  sort_order: number;
  month_total_cents?: number;
  month_paid_cents?: number;
  month_remaining_cents?: number;
  month_is_paid?: boolean;
  month_is_partial?: boolean;
  month_count?: number;
};

export type Expense = {
  id: number;
  category_id: number;
  category_name: string;
  amount_cents: number;
  title: string;
  description: string;
  spent_on: string;
  reference_month?: string;
  account_id: AccountId;
  credit_card_id?: number | null;
  credit_card_name?: string | null;
  credit_card_color?: string | null;
  payment_method: PaymentMethod;
  installment_current: number;
  installment_total: number;
  installment_group_id: string | null;
  tags?: string;
  created_at: string;
};

export type DashboardCategory = Category & {
  spent_cents: number;
  manual_spent_cents?: number;
  count: number;
  is_fixed: number;
  is_checked?: boolean;
  is_unlocked?: boolean;
  is_investment_category?: boolean;
  investment_yield_cents?: number;
  investment_withdrawn_cents?: number;
  investment_net_cents?: number;
  icon?: string;
};

export type SavingsGoal = {
  id: number;
  name: string;
  icon: string;
  target_cents: number;
  current_cents: number;
  color: string;
  created_at: string;
};

export type DashboardProjection = {
  bank_balance_cents: number;
  expected_income_cents: number;
  inflows_total_cents: number;
  expected_remaining_income_cents: number;
  invoice_remaining_cents: number;
  fixed_remaining_cents: number;
  predicted_surplus_cents: number;
};

export type Dashboard = {
  month: string;
  total_income_cents: number;
  total_budget_cents: number;
  total_spent_cents: number;
  fixed_budget_cents: number;
  fixed_spent_cents: number;
  variable_spent_cents: number;
  por_fora_budget_cents: number;
  por_fora_spent_cents: number;
  por_fora_remaining_cents: number;
  categories: DashboardCategory[];
  accounts: AccountBalance[];
  credit_cards?: CreditCardItem[];
  projection: DashboardProjection;
  top_expenses?: Expense[];
  daily_heatmap?: { date: string; total_cents: number; count: number }[];
  savings_goals?: SavingsGoal[];
  investment_summary?: {
    category_id: number | null;
    category_name: string | null;
    yield_cents: number;
    withdrawn_cents: number;
    net_cents: number;
  };
};

export type MonthlyAnalyticsItem = {
  month: string;
  month_label: string;
  expenses_cents: number;
  inflows_cents: number;
  credit_card_cents: number;
  debit_cents: number;
  investments_cents: number;
  net_cents: number;
};

export type InvestmentAccount = {
  id: number;
  name: string;
  color: string;
  sort_order: number;
};

export type InvestmentSnapshot = {
  account_id: number;
  month: string;
  balance_cents: number;
  delta_cents: number;
  withdrawn_cents?: number;
  yield_cents?: number;
};

export type InvestmentWithdrawal = {
  id: number;
  account_id: number;
  account_name: string;
  account_color: string;
  destination_account_id: string;
  amount_cents: number;
  month: string;
  withdrawn_on: string;
  note: string;
  inflow_id: number | null;
  created_at: string;
};

export type LinkedInvestmentCategory = {
  id: number;
  name: string;
  budget_cents: number;
  is_fixed: number;
  icon: string;
  is_investment: number;
};

export type InvestmentsData = {
  accounts: InvestmentAccount[];
  snapshots: InvestmentSnapshot[];
  withdrawals?: InvestmentWithdrawal[];
  linked_category?: LinkedInvestmentCategory | null;
  categories?: LinkedInvestmentCategory[];
};

export type CreditCardInvoice = {
  month: string;
  card: CreditCardItem;
  cards: CreditCardItem[];
  accounts?: AccountBalance[];
  total_cents: number;
  count: number;
  is_paid: boolean;
  is_partial?: boolean;
  paid_at: string | null;
  paid_amount_cents: number;
  remaining_cents: number;
  linked_account_id: string;
  linked_account_name: string;
  linked_account_balance_cents: number;
  nubank_balance_cents: number;
  expenses: Expense[];
  by_category?: { category_id: number; category_name: string; total_cents: number; count: number }[];
  history?: { month: string; total_cents: number }[];
  cycle?: {
    closing_day: number;
    due_day: number;
    before_closing_cents: number;
    after_closing_cents: number;
    next_month: string;
    next_month_scheduled_cents: number;
  };
};

export type Inflow = {
  id: number;
  account_id: AccountId;
  amount_cents: number;
  description: string;
  note?: string;
  received_on: string;
  reference_month?: string;
  created_at: string;
};

export type InvoicePayment = {
  id: number;
  invoice_month: string;
  account_id: AccountId;
  credit_card_id?: number | null;
  card_name?: string;
  amount_cents: number;
  is_partial: number;
  paid_on: string;
  created_at: string;
};

export type RedeemResult = {
  ok: boolean;
  account_id: number;
  account_name: string;
  redeemed_cents: number;
  new_balance_cents: number;
  month: string;
};

export type WebhookTokenResponse = {
  webhook_token: string;
  webhook_url: string;
  apple_pay_webhook_url?: string;
};

export type WebhookLog = {
  id: number;
  title: string;
  body: string;
  parsed_type: string;
  status: 'processed' | 'ignored' | 'duplicate' | 'error';
  result_summary: string;
  expense_id: number | null;
  created_at: string;
};

export const getCreditCards = (month?: string) =>
  api<CreditCardItem[]>(month ? `/credit-cards?month=${encodeURIComponent(month)}` : '/credit-cards');

export const createCreditCard = (data: {
  name: string;
  color: string;
  account_id: string;
  closing_day: number;
  due_day: number;
  limit_cents?: number;
}) => api<CreditCardItem>('/credit-cards', { method: 'POST', body: data });

export const updateCreditCard = (
  id: number,
  data: Partial<{
    name: string;
    color: string;
    account_id: string;
    closing_day: number;
    due_day: number;
    limit_cents: number;
  }>,
) => api<CreditCardItem>(`/credit-cards/${id}`, { method: 'PUT', body: data });

export const deleteCreditCard = (id: number) =>
  api<{ ok: boolean; fallback_card_id: number }>(`/credit-cards/${id}`, { method: 'DELETE' });

export type ImportInvoiceItemPayload = {
  spent_on: string;
  title: string;
  raw_title?: string;
  amount_cents: number;
  installment_current?: number;
  installment_total?: number;
  category_id?: number | null;
  category_hint?: string;
  description?: string;
};

export type ImportInvoicePayload = {
  card_id?: number;
  create_card?: {
    name: string;
    color: string;
    account_id?: string;
    account_name?: string;
    closing_day: number;
    due_day: number;
    limit_cents?: number;
  };
  invoice_month: string;
  skip_duplicates?: boolean;
  project_future_installments?: boolean;
  items: ImportInvoiceItemPayload[];
};

export type ImportInvoiceResponse = {
  ok: boolean;
  card: CreditCardItem;
  invoice_month: string;
  imported_count: number;
  projected_count?: number;
  skipped_count: number;
  total_cents: number;
};

export const importCreditCardInvoice = (payload: ImportInvoicePayload) =>
  api<ImportInvoiceResponse>('/credit-card/import-invoice', { method: 'POST', body: payload });

export const getWebhookToken = () => api<WebhookTokenResponse>('/user/webhook-token');
export const regenerateWebhookToken = () => api<WebhookTokenResponse>('/user/webhook-token/regenerate', { method: 'POST' });
export const getWebhookLogs = () => api<WebhookLog[]>('/user/webhook-logs');
export const reprocessWebhookLog = (id: number) =>
  api<{ ok: boolean; expense_id: number; summary: string }>(`/user/webhook-logs/${id}/reprocess`, { method: 'POST' });

export const toggleCategoryCheck = (
  id: number,
  month: string,
  is_checked?: boolean,
  is_unlocked?: boolean,
) =>
  api<{ ok: boolean; category_id: number; month: string; is_checked: boolean; is_unlocked: boolean }>(
    `/categories/${id}/check`,
    {
      method: 'POST',
      body: { month, is_checked, is_unlocked },
    },
  );

export const reorderCategories = (ordered_ids: number[]) =>
  api<{ ok: boolean }>('/categories/reorder', {
    method: 'POST',
    body: { ordered_ids },
  });

export const getSavingsGoals = () => api<SavingsGoal[]>('/savings-goals');
export const createSavingsGoal = (data: {
  name: string;
  icon?: string;
  target_cents: number;
  current_cents?: number;
  color?: string;
}) => api<SavingsGoal>('/savings-goals', { method: 'POST', body: data });

export const updateSavingsGoal = (
  id: number,
  data: Partial<{
    name: string;
    icon: string;
    target_cents: number;
    current_cents: number;
    add_cents: number;
    color: string;
  }>,
) => api<SavingsGoal>(`/savings-goals/${id}`, { method: 'PUT', body: data });

export const deleteSavingsGoal = (id: number) =>
  api<{ ok: boolean }>(`/savings-goals/${id}`, { method: 'DELETE' });

export const replicateBudget = (fromMonth: string, countMonths = 1) =>
  api<{ ok: boolean; replicated_months: string[] }>('/budget/replicate', {
    method: 'POST',
    body: { from_month: fromMonth, months_count: countMonths },
  });

export const copyPreviousBudget = (targetMonth: string) =>
  api<{ ok: boolean; target_month: string; from_month: string }>('/budget/copy-previous', {
    method: 'POST',
    body: { target_month: targetMonth },
  });

export const deleteInvestmentWithdrawal = (id: number) =>
  api<{ ok: boolean }>(`/investments/withdrawals/${id}`, { method: 'DELETE' });

export const linkInvestmentCategory = (payload: { category_id?: number | null; create_default?: boolean }) =>
  api<{ ok: boolean; category: { id: number; name: string } | null }>('/investments/link-category', {
    method: 'POST',
    body: payload,
  });

export const batchUpdateCategory = (ids: number[], category_id: number) =>
  api<{ ok: boolean; updated_count: number }>('/expenses/batch-category', {
    method: 'POST',
    body: { ids, category_id },
  });

export const batchDeleteExpenses = (ids: number[]) =>
  api<{ ok: boolean; deleted_count: number }>('/expenses/batch-delete', {
    method: 'POST',
    body: { ids },
  });

export const getExpensesRange = (start: string, end: string) =>
  api<Expense[]>(`/expenses/range?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`);

export const updateUserPin = (pin_code: string) =>
  api<{ ok: boolean; pin_code: string }>('/user/pin', {
    method: 'POST',
    body: { pin_code },
  });

/** Item 73: Fila de sincronização Offline para lançamentos feitos sem internet */
const OFFLINE_QUEUE_KEY = 'capi:offline_expenses_queue';

export function getOfflineQueue(): Record<string, unknown>[] {
  try {
    const raw = localStorage.getItem(OFFLINE_QUEUE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function enqueueOfflineExpense(payload: Record<string, unknown>) {
  try {
    const queue = getOfflineQueue();
    queue.push({ ...payload, _queued_at: new Date().toISOString() });
    localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue));
  } catch {}
}

export async function syncOfflineExpenses(): Promise<number> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return 0;
  const queue = getOfflineQueue();
  if (queue.length === 0) return 0;

  let synced = 0;
  const remaining: Record<string, unknown>[] = [];
  for (const item of queue) {
    try {
      const { _queued_at, ...bodyData } = item;
      await api('/expenses', { method: 'POST', body: bodyData });
      synced++;
    } catch {
      remaining.push(item);
    }
  }
  try {
    localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(remaining));
  } catch {}
  return synced;
}

/** Item 95: Efeito Sonoro de Sucesso Sintetizado via Web Audio API */
export function playSuccessSound(type: 'coin' | 'check' | 'unlock' = 'coin') {
  try {
    if (localStorage.getItem('capi:sound_muted') === '1') return;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);

    const now = ctx.currentTime;
    if (type === 'coin') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(587.33, now); // D5
      osc.frequency.setValueAtTime(880, now + 0.07); // A5
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
      osc.start(now);
      osc.stop(now + 0.28);
    } else if (type === 'check') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(523.25, now); // C5
      osc.frequency.setValueAtTime(659.25, now + 0.06); // E5
      osc.frequency.setValueAtTime(783.99, now + 0.12); // G5
      gain.gain.setValueAtTime(0.07, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
      osc.start(now);
      osc.stop(now + 0.32);
    } else {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(440, now);
      osc.frequency.setValueAtTime(660, now + 0.08);
      gain.gain.setValueAtTime(0.06, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
      osc.start(now);
      osc.stop(now + 0.22);
    }
  } catch {}
}

export type Reminder = {
  id: number;
  user_id: number;
  title: string;
  date: string;
  time: string | null;
  amount_cents: number | null;
  category_id: number | null;
  category_name?: string | null;
  is_completed: number;
  notify: number;
  recurrence: 'none' | 'monthly';
  created_at: string;
};

export const getReminders = (month?: string, date?: string) => {
  const query = month ? `?month=${month}` : date ? `?date=${date}` : '';
  return api<Reminder[]>(`/reminders${query}`);
};

export const createReminder = (data: {
  title: string;
  date: string;
  time?: string | null;
  amount_cents?: number | null;
  category_id?: number | null;
  notify?: boolean | number;
  recurrence?: 'none' | 'monthly';
  months?: string[];
}) => api<Reminder>('/reminders', { method: 'POST', body: data });

export const updateReminder = (
  id: number,
  data: Partial<{
    title: string;
    date: string;
    time: string | null;
    amount_cents: number | null;
    category_id: number | null;
    is_completed: number | boolean;
    notify: number | boolean;
    recurrence: 'none' | 'monthly';
  }>,
) => api<Reminder>(`/reminders/${id}`, { method: 'PUT', body: data });

export const deleteReminder = (id: number) =>
  api<{ ok: boolean }>(`/reminders/${id}`, { method: 'DELETE' });

export type GlobalSearchResult = {
  query: string;
  expenses: {
    id: number;
    category_id: number;
    category_name: string;
    amount_cents: number;
    title: string;
    description: string;
    spent_on: string;
    reference_month: string;
    payment_method: string;
    account_id: string;
    installment_current: number;
    installment_total: number;
  }[];
  expenses_total_count: number;
  expenses_total_cents: number;
  inflows: {
    id: number;
    account_id: string;
    amount_cents: number;
    description: string;
    note: string;
    received_on: string;
    reference_month: string;
  }[];
  reminders: {
    id: number;
    title: string;
    date: string;
    time: string | null;
    amount_cents: number | null;
    is_completed: number;
    category_name: string | null;
  }[];
  categories: {
    id: number;
    name: string;
    budget_cents: number;
    is_fixed: number;
    icon: string;
    note: string;
  }[];
};

export const globalSearch = (q: string) =>
  api<GlobalSearchResult>(`/search?q=${encodeURIComponent(q)}`);

export type WebhookRule = {
  id: number;
  pattern: string;
  target_title: string;
  category_id: number | null;
  category_name: string | null;
  default_description: string;
  match_count: number;
  is_auto: number;
  created_at: string;
  updated_at: string;
};

export type PendingReviewExpense = Expense & {
  needs_review?: number;
  raw_merchant?: string;
};

export const getWebhookRules = () => api<WebhookRule[]>('/webhook-rules');

export const saveWebhookRule = (data: {
  pattern: string;
  target_title: string;
  category_id?: number | null;
  default_description?: string;
}) => api<WebhookRule>('/webhook-rules', { method: 'POST', body: data });

export const deleteWebhookRule = (id: number) =>
  api<{ ok: boolean }>(`/webhook-rules/${id}`, { method: 'DELETE' });

export const getPendingReviewExpenses = () =>
  api<PendingReviewExpense[]>('/expenses/pending-review');

export const reviewExpense = (
  id: number,
  data: {
    title?: string;
    description?: string;
    category_id?: number;
    installments?: number;
    reference_month?: string;
    learn_rule?: boolean;
    rule_pattern?: string;
  },
) =>
  api<{
    ok: boolean;
    expense: PendingReviewExpense;
    installments_created: number;
    learned_pattern: string | null;
  }>(`/expenses/${id}/review`, { method: 'POST', body: data });

export const reviewAllExpenses = () =>
  api<{ ok: boolean; reviewed: number }>('/expenses/review-all', { method: 'POST' });

export type StatementExistingSnapshot = {
  account_id: string;
  period_start: string;
  period_end: string;
  expenses: {
    id: number;
    category_id: number;
    amount_cents: number;
    title: string;
    description: string;
    spent_on: string;
    reference_month: string;
    payment_method: string;
    tags: string;
    raw_merchant: string;
  }[];
  inflows: {
    id: number;
    amount_cents: number;
    description: string;
    note: string;
    received_on: string;
    reference_month: string;
    is_investment_withdrawal: number;
  }[];
  rules: {
    id: number;
    pattern: string;
    target_title: string;
    category_id: number | null;
    default_description: string;
  }[];
  learned: {
    merchant_key: string;
    title: string;
    category_id: number;
  }[];
};

export const getStatementExistingSnapshot = (params: {
  account_id: string;
  start: string;
  end: string;
}) =>
  api<StatementExistingSnapshot>(
    `/expenses/statement-existing?account_id=${encodeURIComponent(params.account_id)}&start=${encodeURIComponent(params.start)}&end=${encodeURIComponent(params.end)}`,
  );

export type ImportStatementItemPayload = {
  date: string;
  kind: 'expense' | 'inflow';
  payment_method?: 'debit' | 'pix';
  title: string;
  raw_counterparty?: string;
  description?: string;
  note?: string;
  amount_cents: number;
  category_id?: number | null;
  category_hint?: string;
  reference_month?: string;
};

export type ImportStatementPayload = {
  account_id: string;
  period_start: string;
  period_end: string;
  replace_existing?: boolean;
  preserve_customizations?: boolean;
  update_balance?: boolean;
  closing_balance_cents?: number;
  balance_month?: string;
  balance_anchor?: 'now' | 'period_end';
  items: ImportStatementItemPayload[];
};

export type ImportStatementResponse = {
  ok: boolean;
  account_id: string;
  period_start: string;
  period_end: string;
  deleted_expenses: number;
  deleted_inflows: number;
  imported_expenses: number;
  imported_inflows: number;
  skipped_count: number;
  updated_balance_cents: number | null;
};

export const importAccountStatement = (payload: ImportStatementPayload) =>
  api<ImportStatementResponse>('/expenses/import-statement', {
    method: 'POST',
    body: payload,
  });




