import {
  cleanEstablishmentName,
  resolveCategoryHint,
  type ParsedNubankEvent,
} from '../nubank-parser';

export interface StructuredApplePayEvent {
  parsed: ParsedNubankEvent;
  cardName: string;
  accountHint: string;
  spentOn: string | null;
  logTitle: string;
  logBody: string;
}

const PT_MONTHS: Record<string, string> = {
  jan: '01',
  janeiro: '01',
  fev: '02',
  fevereiro: '02',
  mar: '03',
  marco: '03',
  abr: '04',
  abril: '04',
  mai: '05',
  maio: '05',
  jun: '06',
  junho: '06',
  jul: '07',
  julho: '07',
  ago: '08',
  agosto: '08',
  set: '09',
  setembro: '09',
  out: '10',
  outubro: '10',
  nov: '11',
  novembro: '11',
  dez: '12',
  dezembro: '12',
};

function stripAccents(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Converte valores vindos do Apple Pay / Atalhos do iOS para centavos.
 * Aceita números (49.9), formato BR ("R$ 1.250,50", "49,90"), formato US ("1,250.50", "49.90")
 * e valores negativos ("-R$ 49,90").
 */
export function parseFlexibleAmountCents(raw: unknown): number {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw === 0) return 0;
    return Math.round(Math.abs(raw) * 100);
  }
  if (typeof raw !== 'string') return 0;

  const clean = raw.replace(/[^\d.,]/g, '');
  if (!clean) return 0;

  const lastComma = clean.lastIndexOf(',');
  const lastDot = clean.lastIndexOf('.');

  if (lastComma !== -1 && lastDot !== -1) {
    if (lastComma > lastDot) {
      // Formato brasileiro: 1.250,50
      const normalized = clean.replace(/\./g, '').replace(',', '.');
      const num = parseFloat(normalized);
      return Number.isFinite(num) ? Math.round(num * 100) : 0;
    }
    // Formato americano: 1,250.50
    const normalized = clean.replace(/,/g, '');
    const num = parseFloat(normalized);
    return Number.isFinite(num) ? Math.round(num * 100) : 0;
  }

  if (lastComma !== -1) {
    // Ex: "101,60" ou "1,250" (milhar com 3 dígitos exatos após vírgula)
    if (/^\d{1,3}(,\d{3})+$/.test(clean)) {
      return parseInt(clean.replace(/,/g, ''), 10) * 100;
    }
    const normalized = clean.replace(',', '.');
    const num = parseFloat(normalized);
    return Number.isFinite(num) ? Math.round(num * 100) : 0;
  }

  if (lastDot !== -1) {
    // Ex: "1.250" (milhar com 3 dígitos) vs "49.90" / "49.9"
    if (/^\d{1,3}(\.\d{3})+$/.test(clean)) {
      return parseInt(clean.replace(/\./g, ''), 10) * 100;
    }
    const num = parseFloat(clean);
    return Number.isFinite(num) ? Math.round(num * 100) : 0;
  }

  const intVal = parseInt(clean, 10);
  return Number.isFinite(intVal) ? intVal * 100 : 0;
}

/**
 * Converte datas enviadas pelo Atalhos do iOS em YYYY-MM-DD.
 * Suporta ISO ("2026-12-27" / "2026-12-27T21:38:00-03:00"),
 * BR ("27/12/2026" / "27/12/26") e extenso PT-BR ("27 de dez. de 2026 às 21:38").
 */
export function parseFlexibleDateIso(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;

  // ISO: YYYY-MM-DD...
  const isoMatch = s.match(/^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  }

  // BR: DD/MM/YYYY ou DD/MM/YY
  const brMatch = s.match(/\b(0?[1-9]|[12]\d|3[01])\/(0?[1-9]|1[0-2])\/(\d{2}|\d{4})\b/);
  if (brMatch) {
    const day = brMatch[1].padStart(2, '0');
    const month = brMatch[2].padStart(2, '0');
    const year = brMatch[3].length === 2 ? `20${brMatch[3]}` : brMatch[3];
    return `${year}-${month}-${day}`;
  }

  // Extenso PT-BR do iOS: "27 de dez. de 2026 às 21:38" ou "27 de dezembro de 2026"
  const norm = stripAccents(s);
  const ptMatch = norm.match(/\b(0?[1-9]|[12]\d|3[01])\s+de\s+([a-z]+)\.?\s+de\s+(\d{4})\b/);
  if (ptMatch) {
    const month = PT_MONTHS[ptMatch[2]];
    if (month) {
      return `${ptMatch[3]}-${month}-${ptMatch[1].padStart(2, '0')}`;
    }
  }

  return null;
}

export function normalizePaymentMethod(
  rawMethod: unknown,
  cardName = '',
): 'credit' | 'debit' | 'pix' {
  const m = stripAccents(String(rawMethod ?? ''));
  if (m === 'debit' || m === 'debito' || m.includes('debito') || m.includes('debit')) {
    return 'debit';
  }
  if (m === 'pix' || m.includes('pix')) {
    return 'pix';
  }
  if (m === 'credit' || m === 'credito' || m.includes('credito') || m.includes('credit')) {
    return 'credit';
  }
  const cardNorm = stripAccents(cardName);
  if (cardNorm.includes('debito') || cardNorm.includes('debit')) {
    return 'debit';
  }
  return 'credit';
}

/**
 * Detecta e interpreta payload estruturado vindo do Apple Pay / iOS Atalhos.
 * Retorna null quando o payload está no formato tradicional de texto livre (MacroDroid { title, text }).
 */
export function parseStructuredApplePayPayload(
  rawData: Record<string, unknown>,
  forceApplePay = false,
): StructuredApplePayEvent | null {
  const rawMerchant =
    rawData.merchant ??
    rawData.estabelecimento ??
    rawData.loja ??
    rawData.name ??
    rawData.comerciante;
  const rawAmount = rawData.amount ?? rawData.valor;
  const rawAmountCents = rawData.amount_cents;
  const rawCard = rawData.card ?? rawData.card_name ?? rawData.cartao ?? rawData.wallet_card;
  const rawMethod = rawData.payment_method ?? rawData.metodo;
  const rawDate = rawData.date ?? rawData.data ?? rawData.spent_on ?? rawData.transaction_date;
  const rawSource = stripAccents(String(rawData.source ?? ''));

  const hasStructuredKeys =
    rawMerchant !== undefined ||
    rawAmount !== undefined ||
    rawCard !== undefined ||
    rawSource === 'apple_pay' ||
    rawSource === 'apple-pay' ||
    rawSource === 'ios_shortcuts';

  if (!hasStructuredKeys && !forceApplePay) {
    return null;
  }

  // Se forçou apple-pay mas veio apenas { title, text } sem amount/merchant, deixa cair no parser textual
  if (!hasStructuredKeys && forceApplePay) {
    return null;
  }

  let amountCents = 0;
  if (typeof rawAmountCents === 'number' && Number.isFinite(rawAmountCents) && rawAmountCents > 0) {
    amountCents = Math.round(rawAmountCents);
  } else {
    amountCents = parseFlexibleAmountCents(rawAmount);
  }

  const merchantStr = String(rawMerchant ?? rawData.title ?? '').trim();
  const cleanedTitle = cleanEstablishmentName(merchantStr) || 'Compra Apple Pay';
  const cardName = String(rawCard ?? '').trim();
  const paymentMethod = normalizePaymentMethod(rawMethod, cardName);
  const spentOn = parseFlexibleDateIso(rawDate);

  const rawInst = Number(rawData.installments ?? rawData.parcelas ?? 1);
  const installments =
    Number.isInteger(rawInst) && rawInst >= 1 && rawInst <= 48 ? rawInst : 1;

  const formattedAmount = `R$ ${(amountCents / 100).toFixed(2).replace('.', ',')}`;
  const methodLabel =
    paymentMethod === 'credit'
      ? 'crédito'
      : paymentMethod === 'debit'
      ? 'débito'
      : 'Pix';

  const cardSuffix = cardName ? ` (${cardName})` : '';
  const logTitle = cardName ? `Apple Pay • ${cardName}` : 'Apple Pay';
  const logBody =
    amountCents > 0
      ? `Compra de ${formattedAmount} em ${cleanedTitle} no ${methodLabel}${cardSuffix}`
      : `Evento Apple Pay sem valor válido em ${cleanedTitle}${cardSuffix}`;

  const parsed: ParsedNubankEvent =
    amountCents > 0
      ? {
          type: 'expense',
          amount_cents: amountCents,
          title: cleanedTitle.slice(0, 120),
          description: `Apple Pay${cardSuffix} (${methodLabel})`.slice(0, 200),
          payment_method: paymentMethod,
          installments,
          category_hint: resolveCategoryHint(cleanedTitle),
          raw_text: `${logTitle} ${logBody}`,
        }
      : {
          type: 'ignore',
          amount_cents: 0,
          title: cleanedTitle.slice(0, 120),
          description: 'Payload Apple Pay sem valor financeiro válido (campo "amount" ausente ou zerado)',
          payment_method: paymentMethod,
          installments: 1,
          raw_text: `${logTitle} ${logBody}`,
        };

  return {
    parsed,
    cardName,
    accountHint: String(rawData.account_id ?? rawData.account ?? cardName).trim(),
    spentOn,
    logTitle,
    logBody,
  };
}

/**
 * Encontra o melhor cartão de crédito do usuário a partir do nome vindo do Apple Pay
 * (ex: "Bradesco Elo", "Bradesco", "Mercado Pago Visa", "Nubank Mastercard").
 */
export function matchCreditCardByName<T extends { id: number; name: string; account_id: string }>(
  cards: T[],
  cardName: string,
): T | undefined {
  const needle = stripAccents(cardName).replace(/[-_]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!needle || cards.length === 0) return undefined;

  // 1. Match exato por nome ou account_id
  const exact = cards.find(
    (card) =>
      stripAccents(card.name).replace(/[-_]/g, ' ') === needle ||
      stripAccents(card.account_id).replace(/[-_]/g, ' ') === needle,
  );
  if (exact) return exact;

  // 2. Substring bidirecional (ex: "bradesco visa infinite" contém "bradesco")
  const byContains = cards.find((card) => {
    const cName = stripAccents(card.name).replace(/[-_]/g, ' ');
    const cAcc = stripAccents(card.account_id).replace(/[-_]/g, ' ');
    return (
      (cName.length >= 2 && (needle.includes(cName) || cName.includes(needle))) ||
      (cAcc.length >= 2 && (needle.includes(cAcc) || cAcc.includes(needle)))
    );
  });
  if (byContains) return byContains;

  // 3. Match por palavra-chave significativa (ex: "mercado" -> "Mercado Pago")
  const tokens = needle.split(/[^a-z0-9]+/).filter((t) => t.length >= 3 && t !== 'cartao' && t !== 'credito' && t !== 'debito');
  for (const token of tokens) {
    const byToken = cards.find(
      (card) =>
        stripAccents(card.name).includes(token) || stripAccents(card.account_id).includes(token),
    );
    if (byToken) return byToken;
  }

  return undefined;
}

/**
 * Encontra o slug da conta do usuário pelo nome do cartão/banco (usado em compras no débito/Pix).
 */
export function matchAccountSlugByName(
  accounts: { slug: string; name: string }[],
  hint: string,
): string | undefined {
  const needle = stripAccents(hint).replace(/[-_]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!needle || accounts.length === 0) return undefined;

  const exact = accounts.find(
    (a) =>
      stripAccents(a.slug).replace(/[-_]/g, ' ') === needle ||
      stripAccents(a.name).replace(/[-_]/g, ' ') === needle,
  );
  if (exact) return exact.slug;

  const byContains = accounts.find((a) => {
    const aName = stripAccents(a.name).replace(/[-_]/g, ' ');
    const aSlug = stripAccents(a.slug).replace(/[-_]/g, ' ');
    return (
      (aName.length >= 2 && (needle.includes(aName) || aName.includes(needle))) ||
      (aSlug.length >= 2 && (needle.includes(aSlug) || aSlug.includes(needle)))
    );
  });
  return byContains?.slug;
}
