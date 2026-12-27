import {
  cleanInvoiceMerchant,
  groupTokensIntoLines,
  parseBrlAmountToCents,
  type PdfPageData,
  type PdfTextToken,
} from './pdf-invoice-parser';

export type StatementItemKind = 'expense' | 'inflow';
export type StatementPaymentMethod = 'debit' | 'pix';

export interface ParsedStatementItem {
  date: string; // YYYY-MM-DD
  kind: StatementItemKind;
  payment_method: StatementPaymentMethod;
  operation_label: string;
  raw_counterparty: string;
  title: string;
  description: string;
  amount_cents: number;
  category_hint: string;
  external_id?: string;
  auto_skip_reason?: string;
}

export interface ParsedAccountStatement {
  source_format: 'pdf' | 'csv';
  bank_label: string;
  suggested_account_slug: string;
  suggested_account_name: string;
  account_holder: string;
  period_start: string; // YYYY-MM-DD
  period_end: string; // YYYY-MM-DD
  reference_month: string; // YYYY-MM
  initial_balance_cents: number | null;
  closing_balance_cents: number | null;
  declared_inflows_cents: number | null;
  declared_expenses_cents: number | null;
  parsed_inflows_cents: number;
  parsed_expenses_cents: number;
  items: ParsedStatementItem[];
}

const PT_MONTHS_SHORT: Record<string, number> = {
  JAN: 1,
  FEV: 2,
  MAR: 3,
  ABR: 4,
  MAI: 5,
  JUN: 6,
  JUL: 7,
  AGO: 8,
  SET: 9,
  OUT: 10,
  NOV: 11,
  DEZ: 12,
};

const PT_MONTHS_FULL: Record<string, number> = {
  JANEIRO: 1,
  FEVEREIRO: 2,
  MARCO: 3,
  MARÇO: 3,
  ABRIL: 4,
  MAIO: 5,
  JUNHO: 6,
  JULHO: 7,
  AGOSTO: 8,
  SETEMBRO: 9,
  OUTUBRO: 10,
  NOVEMBRO: 11,
  DEZEMBRO: 12,
};

function parseSignedBrlToCents(raw: string): number | null {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!/\d+,\d{2}/.test(cleaned)) return null;
  const isNegative = /[−\-]/.test(cleaned.split(/\d/)[0] || '');
  const abs = parseBrlAmountToCents(cleaned);
  return isNegative ? -abs : abs;
}

function toIsoDate(day: number, month: number, year: number): string {
  const maxDay = new Date(year, month, 0).getDate();
  const safeDay = Math.max(1, Math.min(maxDay, day));
  return `${year}-${String(month).padStart(2, '0')}-${String(safeDay).padStart(2, '0')}`;
}

/**
 * Extrai o nome limpo do estabelecimento/contraparte a partir da descrição bruta do extrato Nubank.
 * Ex.: "BARATAO COMBUSTIVEIS - 41.524.064/0001-79 - ITAÚ UNIBANCO..." -> "Baratao Combustiveis"
 * Ex.: "PAGUE MENOS@        09" -> "Pague Menos"
 * Ex.: "22844544MariaJose" -> "Maria Jose"
 */
export function cleanStatementCounterparty(
  rawCounterparty: string,
  operationLabel: string,
  kind: StatementItemKind,
): { title: string; raw_merchant: string; bank_detail: string } {
  const collapsed = rawCounterparty.replace(/\s+/g, ' ').trim();
  if (!collapsed) {
    const fallback =
      kind === 'inflow'
        ? operationLabel || 'Entrada na Conta'
        : operationLabel || 'Saída na Conta';
    return { title: fallback, raw_merchant: fallback, bank_detail: '' };
  }

  // Separa antes do CPF mascarado ("- •••.333.754-••") ou CNPJ ("- 41.524.064/0001-79")
  const docSplit = collapsed.split(
    /\s+-\s+(?:[•*.\s]{2,5}\.?\d{3}\.\d{3}[-•*.\d]+|\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})\s*(?:-\s*)?/i,
  );
  const head = (docSplit[0] || collapsed).trim();
  const tail = (docSplit[1] || '').trim();

  // Extrai nome curto do banco de origem/destino quando houver (útil p/ Pix de mesma titularidade)
  let bankDetail = '';
  if (tail) {
    const bankPart = tail.split(/\s*\(\d{3,4}\)|\s+Ag[êe]ncia:/i)[0]?.trim() || '';
    if (bankPart) {
      bankDetail = cleanInvoiceMerchant(bankPart);
    }
  }

  let merchant = head
    .replace(/@\s*\d+\s*$/, '') // "PAGUE MENOS@ 09" -> "PAGUE MENOS"
    .replace(/^\d{7,14}(?=[A-Za-zÀ-ÿ])/, '') // "22844544MariaJose" -> "MariaJose"
    .replace(
      /\s+(?:INSTITUICAO DE PAGAMENTO|IP)?\s*LTDA\.?$/i,
      '',
    )
    .trim();

  if (!merchant) merchant = head;

  const cleanedTitle = cleanInvoiceMerchant(merchant);
  return {
    title: cleanedTitle,
    raw_merchant: head.slice(0, 120),
    bank_detail: bankDetail,
  };
}

export function guessStatementCategoryHint(text: string): string {
  const s = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  if (/posto|combustiv|baratao|shell|ipiranga|petrobras|gasolina|etanol/.test(s)) {
    return 'Gasolina';
  }
  if (/condominio|edificio|santa cecilia/.test(s)) {
    return 'Condomínio';
  }
  if (/energisa|enel|celpe|neoenergia|cemig|copel|conta de luz|eletrica/.test(s)) {
    return 'Energia';
  }
  if (/brisanet|internet|fibra/.test(s)) {
    return 'Internet';
  }
  if (/telefonica|vivo|claro|tim\b|recarga/.test(s)) {
    return 'Dados Móveis';
  }
  if (/suhai|rally motos|\bmoto\b|honda|yamaha/.test(s)) {
    return 'Moto';
  }
  if (/pague menos|drogasil|drogaria|farma|nelfarma|farmacia|clinica|hospital|medic/.test(s)) {
    return 'Farmácia';
  }
  if (
    /carrefour|assai|super box|rede compras|redecompras|supermercad|atacad|mercadinho|hortifruti|feira/.test(
      s,
    )
  ) {
    return 'Feira';
  }
  if (
    /burger king|\bbk\b|subway|topsalgados|salgado|ifood|pizza|lanche|restaurante|bobs|kfc|padaria|acai|sorvet|cafe/.test(
      s,
    )
  ) {
    return 'Lanche';
  }
  if (/uber|99app|estacion|lubricenter|autope|oficina|detran/.test(s)) {
    return 'Carro';
  }
  if (/barbearia|barbeiro|cabelo|salao/.test(s)) {
    return 'Cabelo';
  }
  if (/netflix|spotify|hbomax|disney|xbox|gamepass|prime|youtube|icloud|assinatura/.test(s)) {
    return 'Assinaturas';
  }
  if (/lidia/.test(s)) {
    return 'Lidia';
  }
  if (/amazon|mercadolivre|mercado livre|shopee|aliexpress|magalu|shein/.test(s)) {
    return 'Compras';
  }
  return 'Outros';
}

function detectAutoSkipReason(operationLabel: string, rawCounterparty: string): string | undefined {
  const combined = `${operationLabel} ${rawCounterparty}`
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  if (/pagamento de fatura|fatura cartao/.test(combined)) {
    return 'Pagamento de fatura (já controlado em Cartão)';
  }
  if (/aplicacao rdb|resgate rdb|dinheiro guardado|dinheiro resgatado/.test(combined)) {
    return 'Movimentação interna RDB/Caixinha';
  }
  return undefined;
}

function buildStatementItem(params: {
  date: string;
  kind: StatementItemKind;
  operationLabel: string;
  rawCounterparty: string;
  amountCents: number;
  externalId?: string;
}): ParsedStatementItem {
  const op = params.operationLabel.replace(/\s+/g, ' ').trim();
  const opNorm = op
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  const paymentMethod: StatementPaymentMethod = /pix|transferencia enviada/.test(opNorm)
    ? 'pix'
    : 'debit';

  const { title, raw_merchant, bank_detail } = cleanStatementCounterparty(
    params.rawCounterparty,
    op,
    params.kind,
  );

  let defaultDescription = '';
  if (params.kind === 'inflow') {
    defaultDescription = bank_detail ? `${op} (${bank_detail})` : op || 'Entrada via Nubank';
  } else if (/boleto/.test(opNorm)) {
    defaultDescription = 'Pagamento de boleto via Nubank';
  } else if (paymentMethod === 'pix') {
    defaultDescription = 'Pix enviado via Nubank';
  } else {
    defaultDescription = 'Compra no débito via Nubank';
  }

  const finalTitle =
    params.kind === 'inflow' && bank_detail && title
      ? `${title} (${bank_detail})`
      : title;

  return {
    date: params.date,
    kind: params.kind,
    payment_method: paymentMethod,
    operation_label: op,
    raw_counterparty: raw_merchant,
    title: finalTitle.slice(0, 120),
    description: defaultDescription.slice(0, 200),
    amount_cents: params.amountCents,
    category_hint:
      params.kind === 'expense'
        ? guessStatementCategoryHint(`${raw_merchant} ${title} ${op}`)
        : '',
    external_id: params.externalId,
    auto_skip_reason: detectAutoSkipReason(op, params.rawCounterparty),
  };
}

const FOOTER_LINE_RE =
  /^(?:Tem alguma d[úu]vida\?|metropolitanas\)|Caso a solu[çc][ãa]o fornecida|dispon[íi]veis em nubank|Extrato gerado dia|O saldo l[íi]quido corresponde|N[ãa]o nos responsabilizamos|Asseguramos a autenticidade|Nu Financeira S\.A\.|Investimento\b|CNPJ:\s*\d|\d+\s+de\s+\d+$)/i;

/**
 * Faz o parsing completo das páginas extraídas de um PDF de Extrato da Conta do Nubank.
 */
export function parseNubankStatementPages(pages: PdfPageData[]): ParsedAccountStatement {
  const fullText = pages.map((p) => p.lines.map((l) => l.text).join('\n')).join('\n');

  // Se o usuário enviou por engano uma Fatura de Cartão de Crédito
  if (
    !/Movimenta[çc][õo]es/i.test(fullText) &&
    (/TRANSA[ÇC][ÕO]ES/i.test(fullText) || /Limite total do cart[ãa]o de cr[ée]dito/i.test(fullText))
  ) {
    throw new Error(
      'Este PDF parece ser uma Fatura de Cartão de Crédito. Para faturas de cartão, use o botão "Importar PDF" na aba Cartão.',
    );
  }

  let accountHolder = '';
  if (pages[0]?.lines.length) {
    const firstTop = pages[0].lines[0]?.text?.trim() || '';
    if (firstTop && !/CPF|Ag[êe]ncia|VALORES/i.test(firstTop)) {
      accountHolder = firstTop;
    }
  }

  // Período: "01 DE DEZEMBRO DE 2026 a 26 DE DEZEMBRO DE 2026"
  let periodStart = '';
  let periodEnd = '';
  const periodMatch = fullText.match(
    /(\d{1,2})\s+DE\s+([A-ZÇÃÕ]+)\s+DE\s+(\d{4})\s+a\s+(\d{1,2})\s+DE\s+([A-ZÇÃÕ]+)\s+DE\s+(\d{4})/i,
  );
  if (periodMatch) {
    const m1 = PT_MONTHS_FULL[periodMatch[2].toUpperCase()];
    const m2 = PT_MONTHS_FULL[periodMatch[5].toUpperCase()];
    if (m1 && m2) {
      periodStart = toIsoDate(Number(periodMatch[1]), m1, Number(periodMatch[3]));
      periodEnd = toIsoDate(Number(periodMatch[4]), m2, Number(periodMatch[6]));
    }
  }

  // Resumo da capa (Página 1, antes de "Movimentações")
  let initialBalanceCents: number | null = null;
  let closingBalanceCents: number | null = null;
  let declaredInflowsCents: number | null = null;
  let declaredExpensesCents: number | null = null;

  if (pages[0]) {
    for (const line of pages[0].lines) {
      const txt = line.text;
      if (/^Movimenta[çc][õo]es\b/i.test(txt)) break;

      if (/Saldo inicial/i.test(txt)) {
        const v = parseSignedBrlToCents(txt.replace(/.*Saldo inicial/i, ''));
        if (v !== null) initialBalanceCents = v;
      }
      if (/Total de entradas/i.test(txt)) {
        const v = parseSignedBrlToCents(txt.replace(/.*Total de entradas/i, ''));
        if (v !== null) declaredInflowsCents = Math.abs(v);
      }
      if (/Total de sa[íi]das/i.test(txt)) {
        const v = parseSignedBrlToCents(txt.replace(/.*Total de sa[íi]das/i, ''));
        if (v !== null) declaredExpensesCents = Math.abs(v);
      }
      if (/Saldo final do per[íi]odo/i.test(txt)) {
        const after = txt.replace(/.*Saldo final do per[íi]odo/i, '');
        const v = parseSignedBrlToCents(after);
        if (v !== null) closingBalanceCents = v;
      } else if (/^R\$\s*[−\-]?[\d.,]+$/i.test(txt) && closingBalanceCents === null) {
        const v = parseSignedBrlToCents(txt);
        if (v !== null) closingBalanceCents = v;
      }
    }
  }

  const items: ParsedStatementItem[] = [];
  let hasEnteredMovements = false;
  let currentDate = periodStart || new Date().toISOString().slice(0, 10);
  let currentSection: StatementItemKind = 'expense';

  interface PendingTx {
    date: string;
    kind: StatementItemKind;
    operationLabel: string;
    descParts: string[];
    amountCents: number;
  }
  let pending: PendingTx | null = null;

  const flushPending = () => {
    if (!pending) return;
    items.push(
      buildStatementItem({
        date: pending.date,
        kind: pending.kind,
        operationLabel: pending.operationLabel,
        rawCounterparty: pending.descParts.join(' '),
        amountCents: pending.amountCents,
      }),
    );
    pending = null;
  };

  for (const page of pages) {
    // Limites horizontais proporcionais (padrão Nubank width ~ 595.28pt)
    const scale = page.width > 0 ? page.width / 595.28 : 1;
    const dateMaxX = 108 * scale;
    const opMaxX = 246 * scale;
    const descMaxX = 468 * scale;

    let pageReady = hasEnteredMovements;
    if (page.pageNumber > 1 && hasEnteredMovements) {
      // Nas páginas seguintes, pula o cabeçalho repetido (CPF / período / VALORES EM R$)
      pageReady = false;
    }

    for (const line of page.lines) {
      const txt = line.text.trim();
      if (!txt) continue;

      if (/^Movimenta[çc][õo]es\b/i.test(txt)) {
        hasEnteredMovements = true;
        pageReady = true;
        continue;
      }

      if (!pageReady) {
        if (hasEnteredMovements && /VALORES EM R\$|\d{2}\s+DE\s+[A-ZÇÃÕ]+\s+DE\s+\d{4}\s+a\s+/i.test(txt)) {
          pageReady = true;
        }
        continue;
      }

      // Interrompe leitura da página ao atingir o rodapé institucional
      if (FOOTER_LINE_RE.test(txt)) {
        break;
      }

      const joinRange = (minX: number, maxX: number) =>
        line.tokens
          .filter((t) => t.x >= minX && t.x < maxX)
          .map((t) => t.str.trim())
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();

      const colDate = joinRange(0, dateMaxX);
      const colOp = joinRange(dateMaxX, opMaxX);
      const colDesc = joinRange(opMaxX, descMaxX);
      const colAmount = joinRange(descMaxX, Infinity);

      // 1. Data na primeira coluna (ex.: "04 DEZ 2026")
      if (colDate) {
        const dm = colDate.match(
          /^(\d{1,2})\s+(JAN|FEV|MAR|ABR|MAI|JUN|JUL|AGO|SET|OUT|NOV|DEZ)\s+(\d{4})$/i,
        );
        if (dm) {
          flushPending();
          const m = PT_MONTHS_SHORT[dm[2].toUpperCase()];
          if (m) {
            currentDate = toIsoDate(Number(dm[1]), m, Number(dm[3]));
          }
        }
      }

      // 2. Subcabeçalhos de seção do dia ("Total de entradas" / "Total de saídas")
      if (/^Total de entradas$/i.test(colOp)) {
        flushPending();
        currentSection = 'inflow';
        continue;
      }
      if (/^Total de sa[íi]das$/i.test(colOp)) {
        flushPending();
        currentSection = 'expense';
        continue;
      }

      // 3. Nova linha de transação (tem tipo de operação em colOp e valor em colAmount)
      if (colOp && colAmount) {
        const parsedAmount = parseSignedBrlToCents(colAmount);
        if (parsedAmount !== null && Math.abs(parsedAmount) > 0) {
          flushPending();
          pending = {
            date: currentDate,
            kind: currentSection,
            operationLabel: colOp,
            descParts: colDesc ? [colDesc] : [],
            amountCents: Math.abs(parsedAmount),
          };
          continue;
        }
      }

      // 4. Linha de continuação da contraparte/banco (apenas colDesc preenchida)
      if (pending && !colDate && !colOp && colDesc && !colAmount) {
        pending.descParts.push(colDesc);
      }
    }
  }

  flushPending();

  if (items.length > 0) {
    const dates = items.map((i) => i.date).sort();
    if (!periodStart) periodStart = dates[0];
    if (!periodEnd) periodEnd = dates[dates.length - 1];
  }

  const parsedInflowsCents = items
    .filter((i) => i.kind === 'inflow')
    .reduce((s, i) => s + i.amount_cents, 0);
  const parsedExpensesCents = items
    .filter((i) => i.kind === 'expense')
    .reduce((s, i) => s + i.amount_cents, 0);

  const referenceMonth = (periodEnd || periodStart || new Date().toISOString().slice(0, 10)).slice(0, 7);

  return {
    source_format: 'pdf',
    bank_label: 'Nubank',
    suggested_account_slug: 'nubank',
    suggested_account_name: 'NUBANK',
    account_holder: accountHolder,
    period_start: periodStart,
    period_end: periodEnd,
    reference_month: referenceMonth,
    initial_balance_cents: initialBalanceCents,
    closing_balance_cents: closingBalanceCents,
    declared_inflows_cents: declaredInflowsCents,
    declared_expenses_cents: declaredExpensesCents,
    parsed_inflows_cents: parsedInflowsCents,
    parsed_expenses_cents: parsedExpensesCents,
    items,
  };
}

function splitCsvLine(line: string, delimiter: string): string[] {
  const cols: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cols.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cols.push(cur);
  return cols;
}

/**
 * Faz o parsing de um CSV de Extrato da Conta do Nubank ("Data,Valor,Identificador,Descrição").
 */
export function parseNubankAccountCsv(csvText: string): ParsedAccountStatement {
  const cleanText = csvText.replace(/^\uFEFF/, '').trim();
  const rawLines = cleanText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (rawLines.length < 2) {
    throw new Error('O arquivo CSV está vazio ou não contém movimentações.');
  }

  const header = rawLines[0];
  const delimiter = header.includes(';') && !header.includes(',') ? ';' : ',';
  const headerCols = splitCsvLine(header, delimiter).map((h) =>
    h
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, ''),
  );

  const dateIdx = headerCols.findIndex((h) => h === 'data' || h === 'date');
  const valIdx = headerCols.findIndex((h) => h.startsWith('valor') || h === 'amount');
  const idIdx = headerCols.findIndex((h) => h.startsWith('identificador') || h === 'id');
  const descIdx = headerCols.findIndex(
    (h) => h.startsWith('descri') || h === 'title' || h === 'historico',
  );

  if (dateIdx === -1 || valIdx === -1 || descIdx === -1) {
    throw new Error(
      'Formato de CSV não reconhecido. Envie o extrato CSV oficial da conta Nubank (Data, Valor, Identificador, Descrição).',
    );
  }

  // Detecta CSV de fatura de cartão Nubank (date,title,amount em YYYY-MM-DD onde compras são positivas)
  if (headerCols[0] === 'date' && headerCols[1] === 'title' && headerCols[2] === 'amount') {
    throw new Error(
      'Este CSV parece ser uma Fatura de Cartão de Crédito. Envie o extrato da Conta Nubank (PDF ou CSV).',
    );
  }

  const items: ParsedStatementItem[] = [];

  for (let i = 1; i < rawLines.length; i++) {
    const cols = splitCsvLine(rawLines[i], delimiter);
    if (cols.length <= Math.max(dateIdx, valIdx, descIdx)) continue;

    const rawDate = (cols[dateIdx] || '').trim();
    const rawVal = (cols[valIdx] || '').trim();
    const extId = idIdx >= 0 ? (cols[idIdx] || '').trim() : undefined;
    const fullDesc = (cols[descIdx] || '').trim();

    let isoDate = '';
    const dmy = rawDate.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    const ymd = rawDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (dmy) {
      isoDate = `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
    } else if (ymd) {
      isoDate = rawDate;
    } else {
      continue;
    }

    // Valor pode vir como "-92.98" ou "-92,98"
    const normalizedNum =
      rawVal.includes(',') && rawVal.includes('.')
        ? Number(rawVal.replace(/\./g, '').replace(',', '.'))
        : Number(rawVal.replace(',', '.'));
    if (!Number.isFinite(normalizedNum) || normalizedNum === 0) continue;

    const amountCents = Math.round(Math.abs(normalizedNum) * 100);
    if (amountCents <= 0) continue;

    const kind: StatementItemKind = normalizedNum > 0 ? 'inflow' : 'expense';

    // No CSV do Nubank, Descrição = "<Operação> - <Contraparte - CPF - Banco...>"
    let operationLabel = kind === 'inflow' ? 'Transferência Recebida' : 'Saída na Conta';
    let rawCounterparty = fullDesc;
    const dashPos = fullDesc.indexOf(' - ');
    if (dashPos > 0) {
      operationLabel = fullDesc.slice(0, dashPos).trim();
      rawCounterparty = fullDesc.slice(dashPos + 3).trim();
    }

    items.push(
      buildStatementItem({
        date: isoDate,
        kind,
        operationLabel,
        rawCounterparty,
        amountCents,
        externalId: extId || undefined,
      }),
    );
  }

  if (items.length === 0) {
    throw new Error('Nenhuma movimentação válida foi encontrada neste CSV.');
  }

  const dates = items.map((x) => x.date).sort();
  const periodStart = dates[0];
  const periodEnd = dates[dates.length - 1];
  const parsedInflowsCents = items
    .filter((i) => i.kind === 'inflow')
    .reduce((s, i) => s + i.amount_cents, 0);
  const parsedExpensesCents = items
    .filter((i) => i.kind === 'expense')
    .reduce((s, i) => s + i.amount_cents, 0);

  return {
    source_format: 'csv',
    bank_label: 'Nubank',
    suggested_account_slug: 'nubank',
    suggested_account_name: 'NUBANK',
    account_holder: '',
    period_start: periodStart,
    period_end: periodEnd,
    reference_month: periodEnd.slice(0, 7),
    initial_balance_cents: null,
    closing_balance_cents: null,
    declared_inflows_cents: parsedInflowsCents,
    declared_expenses_cents: parsedExpensesCents,
    parsed_inflows_cents: parsedInflowsCents,
    parsed_expenses_cents: parsedExpensesCents,
    items,
  };
}

/**
 * Lê um arquivo PDF ou CSV de Extrato da Conta Nubank direto no navegador.
 */
export async function parseAccountStatementFile(file: File): Promise<ParsedAccountStatement> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.csv') || file.type === 'text/csv') {
    const text = await file.text();
    return parseNubankAccountCsv(text);
  }

  if (!lower.endsWith('.pdf') && file.type !== 'application/pdf') {
    throw new Error('Selecione um arquivo PDF ou CSV de extrato da conta Nubank.');
  }

  const buffer = await file.arrayBuffer();
  const pdfjsLib = await import('pdfjs-dist');
  const workerModule = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjsLib.GlobalWorkerOptions.workerSrc = workerModule.default;

  const doc = await pdfjsLib.getDocument({ data: new Uint8Array(buffer) }).promise;
  const pages: PdfPageData[] = [];

  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const tokens: PdfTextToken[] = [];
    for (const item of tc.items) {
      if ('str' in item && item.str.trim()) {
        tokens.push({
          x: item.transform[4],
          y: item.transform[5],
          str: item.str,
        });
      }
    }
    pages.push({
      pageNumber: p,
      width: vp.width,
      lines: groupTokensIntoLines(tokens),
    });
  }

  const parsed = parseNubankStatementPages(pages);
  if (parsed.items.length === 0) {
    throw new Error(
      'Não encontramos movimentações de conta neste PDF. Verifique se é o Extrato da Conta Nubank.',
    );
  }
  return parsed;
}
