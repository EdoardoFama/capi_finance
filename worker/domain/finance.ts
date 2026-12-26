import { HTTPException } from 'hono/http-exception';

function badDomain(message: string): never {
  throw new HTTPException(400, { message });
}

export const isDate = (s: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

/** Retorna [início, fim) do mês no formato YYYY-MM-DD */
export function monthRange(month: string | undefined): readonly [string, string] {
  if (!month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    badDomain('Mês inválido (use YYYY-MM)');
  }
  const [y, m] = month.split('-').map(Number);
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  return [`${month}-01`, `${next}-01`] as const;
}

/** Soma ou subtrai meses de um YYYY-MM */
export function addMonthsYM(ym: string, delta: number): string {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Soma meses a uma data ISO (YYYY-MM-DD), limitando ao último dia do mês destino */
export function addMonthsToDate(isoDate: string, monthsToAdd: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const targetMonthIndex = m - 1 + monthsToAdd;
  const targetYear = y + Math.floor(targetMonthIndex / 12);
  const targetMonth = ((targetMonthIndex % 12) + 12) % 12 + 1;
  const daysInMonth = new Date(targetYear, targetMonth, 0).getDate();
  const targetDay = Math.min(d, daysInMonth);

  const pad = (n: number) => String(n).padStart(2, '0');
  return `${targetYear}-${pad(targetMonth)}-${pad(targetDay)}`;
}

/** Valida e resolve o mês de referência (YYYY-MM), caindo para o mês da data se omitido */
export function resolveRefMonth(raw: unknown, fallbackIsoDate: string): string {
  if (raw === undefined || raw === null || raw === '') return fallbackIsoDate.slice(0, 7);
  if (typeof raw !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(raw.trim())) {
    badDomain('Mês de referência inválido (use YYYY-MM)');
  }
  return raw.trim();
}

/**
 * Divide um valor total em centavos em N parcelas, colocando eventual resto de centavos na 1ª parcela.
 */
export function splitInstallmentAmounts(totalCents: number, installments: number): number[] {
  const count = Math.max(1, Math.floor(installments));
  if (count === 1) return [totalCents];
  const base = Math.floor(totalCents / count);
  const remainder = totalCents % count;
  return Array.from({ length: count }, (_, idx) => (idx === 0 ? base + remainder : base));
}

/** Formata YYYY-MM-DD garantindo que o dia não ultrapasse o último dia real do mês (ex.: fev 28/29). */
export function clampDayInMonth(ym: string, day: number): string {
  const [y, m] = ym.split('-').map(Number);
  const safeDay = Math.max(1, Math.min(31, Math.floor(day)));
  const maxDay = new Date(y, m, 0).getDate();
  const clamped = Math.min(safeDay, maxDay);
  return `${ym}-${String(clamped).padStart(2, '0')}`;
}

/**
 * Gera a data real (spent_on) e o mês de referência (reference_month) de cada parcela.
 * - Parcela 1: mantém a data real da compra e o mês de referência escolhido pelo usuário.
 * - Parcelas 2..N: alinhadas no dia de fechamento do mês anterior à fatura (virada),
 *   com reference_month apontando para o mês da fatura correspondente.
 */
export function computeInstallmentEntry(
  spentOn: string,
  installmentIndex: number,
  firstRefMonth: string,
  closingDay = 21,
): { spent_on: string; reference_month: string } {
  if (installmentIndex === 1) {
    return { spent_on: spentOn, reference_month: firstRefMonth };
  }
  const day = Number(spentOn.slice(8, 10));
  const spentYM = spentOn.slice(0, 7);
  const firstInvoiceMonth = day >= closingDay ? addMonthsYM(spentYM, 1) : spentYM;
  const targetInvoiceMonth = addMonthsYM(firstInvoiceMonth, installmentIndex - 1);
  const prevMonth = addMonthsYM(targetInvoiceMonth, -1);
  return {
    spent_on: clampDayInMonth(prevMonth, closingDay),
    reference_month: targetInvoiceMonth,
  };
}

/**
 * Condição SQL da fatura do cartão. Usa 2 binds (ver invoiceBinds).
 * Fatura do mês M = compras no crédito entre closingDay de (M-1) e (closingDay - 1) de M.
 */
export const INVOICE_COND = `(spent_on >= ? AND spent_on < ?)`;

export function invoiceBinds(month: string | undefined, closingDay = 21): [string, string] {
  if (!month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    badDomain('Mês inválido (use YYYY-MM)');
  }
  const prevKey = addMonthsYM(month, -1);
  return [clampDayInMonth(prevKey, closingDay), clampDayInMonth(month, closingDay)];
}

/**
 * Calcula a janela [início, fim) do ciclo da fatura de um cartão para o mês de vencimento M.
 * - Se closingDay <= dueDay (ex.: fecha 21, vence 27; ou fecha 6, vence 10): ciclo de (M-1) até M.
 * - Se closingDay > dueDay (ex.: fecha 27, vence 03 do mês seguinte): ciclo de (M-2) até (M-1).
 */
export function cardInvoicePeriod(
  month: string | undefined,
  closingDay = 21,
  dueDay = 27,
): [string, string] {
  if (!month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    badDomain('Mês inválido (use YYYY-MM)');
  }
  const endMonth = closingDay > dueDay ? addMonthsYM(month, -1) : month;
  const startMonth = addMonthsYM(endMonth, -1);
  return [clampDayInMonth(startMonth, closingDay), clampDayInMonth(endMonth, closingDay)];
}

/** Condição SQL que respeita invoice_month explícito (ex.: importação PDF) ou janela do ciclo do cartão. */
export const CARD_INVOICE_COND = `((invoice_month IS NOT NULL AND invoice_month = ?) OR (invoice_month IS NULL AND spent_on >= ? AND spent_on < ?))`;
export const CARD_INVOICE_COND_E = `((e.invoice_month IS NOT NULL AND e.invoice_month = ?) OR (e.invoice_month IS NULL AND e.spent_on >= ? AND e.spent_on < ?))`;

export function cardInvoiceBinds(
  month: string | undefined,
  closingDay = 21,
  dueDay = 27,
): [string, string, string] {
  const [start, end] = cardInvoicePeriod(month, closingDay, dueDay);
  return [month!, start, end];
}

/**
 * Consolida o saldo-base ao carregar uma conta de um mês anterior para um novo mês,
 * subtraindo os gastos anteriores que ainda eram abatidos dinamicamente.
 */
export function computeCarryForwardBase(
  prevInitialCents: number,
  spentBeforeMonthCents: number,
): number {
  if (prevInitialCents <= 0) return 0;
  return Math.max(0, prevInitialCents - Math.max(0, spentBeforeMonthCents));
}

/**
 * Calcula a valorização líquida refletida na categoria de investimentos do mês
 * (rendimento acumulado menos saques no mês, nunca negativo).
 */
export function computeInvestmentNetCategoryCents(
  yieldCents: number,
  withdrawnCents: number,
): number {
  return Math.max(0, yieldCents - withdrawnCents);
}

/** Identifica a categoria de investimentos vinculada (respeitando opt-out -1) */
export function findInvestmentCategory<
  T extends { id: number; name: string; is_investment?: number },
>(cats: T[]): T | undefined {
  const explicit = cats.find((c) => Number(c.is_investment) === 1);
  if (explicit) return explicit;
  if (cats.some((c) => Number(c.is_investment) === -1)) return undefined;
  return (
    cats.find((c) => /^(investimentos?|aportes?)$/i.test((c.name || '').trim())) ??
    cats.find((c) => /investiment|aporte/i.test(c.name || ''))
  );
}

export function getTodayBrasilia(now: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(now);
}

export function getNowBrasiliaDateTime(now: Date = new Date()): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const map = new Map(parts.map((p) => [p.type, p.value]));
  const hour = map.get('hour') === '24' ? '00' : map.get('hour') || '00';
  return {
    date: `${map.get('year')}-${map.get('month')}-${map.get('day')}`,
    time: `${hour}:${map.get('minute')}`,
  };
}
