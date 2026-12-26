export type InvoiceBankKey = 'nubank' | 'mercado_pago' | 'bradesco' | 'other';

export interface PdfTextToken {
  x: number;
  y: number;
  str: string;
}

export interface PdfLine {
  y: number;
  tokens: PdfTextToken[];
  text: string;
}

export interface PdfPageData {
  pageNumber: number;
  width: number;
  lines: PdfLine[];
}

export interface ParsedInvoiceItem {
  spent_on: string; // YYYY-MM-DD
  raw_title: string;
  title: string;
  amount_cents: number;
  installment_current: number;
  installment_total: number;
  category_hint: string;
  description: string;
}

export interface ParsedInvoicePdf {
  bank: InvoiceBankKey;
  bank_label: string;
  suggested_card_name: string;
  suggested_color: string;
  suggested_account_name: string;
  invoice_month: string; // YYYY-MM
  due_day: number;
  closing_day: number;
  limit_cents: number;
  declared_total_cents: number;
  items_total_cents: number;
  items: ParsedInvoiceItem[];
}

const PT_MONTHS: Record<string, number> = {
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

const PT_MONTH_FULL: Record<string, number> = {
  janeiro: 1,
  fevereiro: 2,
  marco: 3,
  março: 3,
  abril: 4,
  maio: 5,
  junho: 6,
  julho: 7,
  agosto: 8,
  setembro: 9,
  outubro: 10,
  novembro: 11,
  dezembro: 12,
};

/** Agrupa tokens extraídos do pdfjs em linhas ordenadas de cima para baixo, tolerando pequenos desalinhamentos em Y. */
export function groupTokensIntoLines(tokens: PdfTextToken[], yTolerance = 4.5): PdfLine[] {
  const valid = tokens.filter((t) => t.str && t.str.trim().length > 0);
  valid.sort((a, b) => b.y - a.y || a.x - b.x);

  const lines: PdfLine[] = [];
  for (const tok of valid) {
    let matched: PdfLine | undefined;
    for (let i = lines.length - 1; i >= 0; i--) {
      if (Math.abs(lines[i].y - tok.y) <= yTolerance) {
        matched = lines[i];
        break;
      }
      if (lines[i].y - tok.y > yTolerance * 2) break;
    }
    if (matched) {
      matched.tokens.push(tok);
    } else {
      lines.push({ y: tok.y, tokens: [tok], text: '' });
    }
  }

  for (const line of lines) {
    line.tokens.sort((a, b) => a.x - b.x);
    line.text = line.tokens
      .map((t) => t.str.trim())
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  return lines;
}

/** Converte valor monetário brasileiro ("1.234,56" ou "R$ 540,38") em centavos. */
export function parseBrlAmountToCents(raw: string): number {
  const m = raw.match(/(\d{1,3}(?:\.\d{3})*|\d+),(\d{2})/);
  if (!m) return 0;
  const intPart = m[1].replace(/\./g, '');
  const decPart = m[2];
  return Number(intPart) * 100 + Number(decPart);
}

/** Infere a data YYYY-MM-DD para uma compra (dia/mês) dentro de uma fatura de referência YYYY-MM. */
export function inferPurchaseDateISO(
  day: number,
  month: number,
  invoiceMonth: string,
  installmentCurrent = 1,
): string {
  const [invYear, invMonth] = invoiceMonth.split('-').map(Number);
  let year = invYear;

  // Se o mês da compra for maior que o mês da fatura, a compra foi no ano anterior
  // Ex.: compra em 27/10 ou 22/11 numa fatura de 01/2027 -> 2026
  // Ex.: compra em 31/12 (Parcela 12/12) numa fatura de 12/2026 -> 2025
  if (month > invMonth) {
    year = invYear - 1;
  } else if (month === invMonth && installmentCurrent >= 12) {
    year = invYear - Math.floor(installmentCurrent / 12);
  } else if (installmentCurrent > 12) {
    const monthsBack = installmentCurrent - 1;
    const estDate = new Date(Date.UTC(invYear, invMonth - 1 - monthsBack, 1));
    year = estDate.getUTCFullYear();
    if (month > estDate.getUTCMonth() + 2) {
      year -= 1;
    }
  }

  const maxDay = new Date(year, month, 0).getDate();
  const safeDay = Math.max(1, Math.min(maxDay, day));
  return `${year}-${String(month).padStart(2, '0')}-${String(safeDay).padStart(2, '0')}`;
}

function toTitleCasePt(str: string): string {
  const lowerWords = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'em', 'para', 'com']);
  return str
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((word, idx) => {
      if (idx > 0 && lowerWords.has(word)) return word;
      if (word.length <= 2 && /^[a-z]{2}$/.test(word) && !lowerWords.has(word)) {
        return word.toUpperCase();
      }
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ');
}

/** Limpa nomes brutos de maquininha/fatura para exibição mais legível no Capi Finance. */
export function cleanInvoiceMerchant(raw: string): string {
  let s = raw.trim().replace(/\s+/g, ' ');
  if (!s) return 'Compra no Cartão';

  // Atalhos conhecidos de assinaturas/lojas
  if (/hbomax/i.test(s)) return 'HBO Max';
  if (/melimais/i.test(s)) return 'Meli+ (Mercado Livre)';
  if (/netflix/i.test(s)) return 'Netflix';
  if (/spotify/i.test(s)) return 'Spotify';
  if (/amazon\s*prime/i.test(s)) return 'Amazon Prime';
  if (/youtube\s*prem/i.test(s)) return 'YouTube Premium';

  // Mercado Livre: "MERCADOLIVRE*KINGHOUSE" -> "Mercado Livre - Kinghouse"
  const mlMatch = s.match(/^mercadolivre\s*\*\s*(.+)$/i);
  if (mlMatch) {
    const sub = mlMatch[1].trim();
    if (/^mercadol(ivre|i)?$/i.test(sub)) return 'Mercado Livre';
    return `Mercado Livre - ${toTitleCasePt(sub)}`;
  }

  // Shopee: "SHOPEE *N7PARTS" -> "Shopee - N7Parts"
  const shopeeMatch = s.match(/^shopee\s*\*\s*(.+)$/i);
  if (shopeeMatch) {
    return `Shopee - ${shopeeMatch[1].trim()}`;
  }

  // Kiwify: "Kiwify*Planejamen" -> "Kiwify - Planejamen"
  const kiwifyMatch = s.match(/^kiwify\s*\*\s*(.+)$/i);
  if (kiwifyMatch) {
    return `Kiwify - ${kiwifyMatch[1].trim()}`;
  }

  // Prefixos comuns de gateway / adquirente
  s = s
    .replace(/^PARC=\d+/i, '')
    .replace(/^(?:EC\s*\*|MP\s*\*|PG\s*\*|PAG\s*\*|IFD\s*\*|INFPAY\s+)/i, '')
    .replace(/\s*\*\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Separa CamelCase colado (ex.: "PostoPadreZe" -> "Posto Padre Ze", "LucasDeAraujo" -> "Lucas De Araujo")
  if (!s.includes(' ') && /[a-z][A-Z]/.test(s)) {
    s = s.replace(/([a-z])([A-Z])/g, '$1 $2');
  }

  // Se estiver todo em MAIÚSCULAS, converte para Title Case amigável
  if (s === s.toUpperCase() && /[A-Z]/.test(s)) {
    s = toTitleCasePt(s);
  }

  return s.slice(0, 100) || raw.slice(0, 100);
}

/** Sugere uma dica de categoria com base no nome do estabelecimento. */
export function guessCategoryHint(merchant: string): string {
  const s = merchant.toLowerCase();
  if (/atacarejo|mercadinho|supermercad|assai|carrefour|extra|padaria|acougue|hortifruti|feira/.test(s)) {
    return 'Mercado';
  }
  if (/restaurante|lanchonete|pizza|burger|ifood|bar\b|cafe|sorvet|açaí|acai|food/.test(s)) {
    return 'Alimentação';
  }
  if (/farma|drogaria|droga|clinic|hospit|medic|odont|laborat|exame|saude/.test(s)) {
    return 'Saúde';
  }
  if (/academia|rexfit|smartfit|bluefit|crossfit|pilates|personal|manual\b/.test(s)) {
    return 'Saúde';
  }
  if (/posto|combustiv|shell|ipiranga|petrobras|uber|99app|estacion|pedagio|auto|oficina|hinova|protecao veicular/.test(s)) {
    return 'Transporte';
  }
  if (/hbomax|melimais|netflix|spotify|disney|prime|globoplay|youtube|icloud|apple\.com|google one|assin/.test(s)) {
    return 'Assinaturas';
  }
  if (/kiwify|hotmart|udemy|alura|curso|ingles|escola|faculdade|livraria|educa/.test(s)) {
    return 'Educação';
  }
  if (/assoc|torre de vigia|igreja|doacao|doação|caridade/.test(s)) {
    return 'Doações';
  }
  if (/mercadolivre|mercado livre|shopee|casas bahia|magalu|amazon|shein|aliexpress|loja|magazine|americanas/.test(s)) {
    return 'Compras';
  }
  return 'Outros';
}

function detectBank(fullText: string, fileName = ''): InvoiceBankKey {
  const combined = `${fileName}\n${fullText}`.toLowerCase();
  if (/nu pagamentos|nubank|fatura\s+\d{2}\s+(jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)\s+\d{4}/.test(combined)) {
    return 'nubank';
  }
  if (/mercado\s*pago|app mercado pago|fatura-cartao-mercado-pago/.test(combined)) {
    return 'mercado_pago';
  }
  if (/banco bradesco|bradesco cart[õo]es|bradesco_fatura|banco\.bradesco/.test(combined)) {
    return 'bradesco';
  }
  return 'other';
}

// ============================================================================
// PARSER NUBANK
// ============================================================================
function parseNubankPdf(pages: PdfPageData[], fullText: string): ParsedInvoicePdf {
  // Mês / Vencimento: "Data de vencimento: 03 DEZ 2026" ou "FATURA 03 DEZ 2026"
  let invoiceMonth = new Date().toISOString().slice(0, 7);
  let dueDay = 3;
  const dueMatch = fullText.match(/(?:Data de vencimento:\s*|FATURA\s+)(\d{1,2})\s+(JAN|FEV|MAR|ABR|MAI|JUN|JUL|AGO|SET|OUT|NOV|DEZ)\s+(\d{4})/i);
  if (dueMatch) {
    dueDay = Number(dueMatch[1]);
    const m = PT_MONTHS[dueMatch[2].toUpperCase()] || 1;
    invoiceMonth = `${dueMatch[3]}-${String(m).padStart(2, '0')}`;
  }

  // Fechamento: "Período vigente: 27 OUT a 26 NOV" ou "Fechamento da próxima fatura 27 DEZ 2026"
  let closingDay = 21;
  const periodMatch = fullText.match(/Per[ií]odo vigente:\s*(\d{1,2})\s+[A-Z]{3}\s+a\s+(\d{1,2})\s+[A-Z]{3}/i);
  const nextCloseMatch = fullText.match(/Fechamento da pr[oó]xima fatura\s+(\d{1,2})\s+[A-Z]{3}/i);
  if (nextCloseMatch) {
    closingDay = Number(nextCloseMatch[1]);
  } else if (periodMatch) {
    closingDay = Number(periodMatch[1]);
  }

  // Limite total
  let limitCents = 0;
  const limitMatch = fullText.match(/Limite total(?: do cart[ãa]o de cr[ée]dito)?:\s*R\$\s*([\d.,]+)/i);
  if (limitMatch) {
    limitCents = parseBrlAmountToCents(limitMatch[1]);
  }

  // Total declarado (prioriza capa e pagamento total para não confundir com tabela de parcelamento da fatura)
  let declaredTotalCents = 0;
  const totalMatch =
    fullText.match(/no valor de\s+R\$\s*([\d.,]+)/i) ||
    fullText.match(/Pagamento total da fatura\s+R\$\s*([\d.,]+)/i) ||
    fullText.match(/Total de compras de todos os cart[õo]es[^\n]*?R\$\s*([\d.,]+)/i);
  if (totalMatch) {
    declaredTotalCents = parseBrlAmountToCents(totalMatch[1]);
  }

  const items: ParsedInvoiceItem[] = [];
  let inTransactions = false;

  for (const page of pages) {
    for (const line of page.lines) {
      const txt = line.text;
      if (/^TRANSA[ÇC][ÕO]ES\b/i.test(txt)) {
        inTransactions = true;
        continue;
      }
      if (!inTransactions) continue;

      // Para ao chegar em Pagamentos ou rodapé regulatório
      if (/^Pagamentos\b/i.test(txt) || /^Em cumprimento [àa] regula/i.test(txt)) {
        inTransactions = false;
        continue;
      }

      // Ignora créditos/estornos negativos ou pagamentos
      if (/[−\-]\s*R\$\s*[\d.,]+/.test(txt) || /\bPagamento em\b/i.test(txt)) {
        continue;
      }

      // Padrão Nubank: "27 OUT •••• 0595 Kiwify*Planejamen - Parcela 9/12 R$ 10,03"
      // Também suporta variações sem os 4 pontinhos do cartão
      const txMatch = txt.match(
        /^(\d{1,2})\s+(JAN|FEV|MAR|ABR|MAI|JUN|JUL|AGO|SET|OUT|NOV|DEZ)\s+(?:[•·*.\s]*\d{4}\s+)?(.+?)\s+R\$\s*([\d.,]+)$/i,
      );
      if (!txMatch) continue;

      const day = Number(txMatch[1]);
      const month = PT_MONTHS[txMatch[2].toUpperCase()];
      let rawDesc = txMatch[3].trim();
      const amountCents = parseBrlAmountToCents(txMatch[4]);
      if (!month || amountCents <= 0) continue;

      // Remove eventual prefixo residual de últimos 4 dígitos
      rawDesc = rawDesc.replace(/^[•·*\s]*\d{4}\s+/, '').trim();

      let instCurrent = 1;
      let instTotal = 1;
      const parcMatch = rawDesc.match(/\s*[-–]\s*Parcela\s+(\d+)\s*\/\s*(\d+)$/i);
      if (parcMatch) {
        instCurrent = Number(parcMatch[1]);
        instTotal = Number(parcMatch[2]);
        rawDesc = rawDesc.slice(0, parcMatch.index).trim();
      }

      const spentOn = inferPurchaseDateISO(day, month, invoiceMonth, instCurrent);
      const title = cleanInvoiceMerchant(rawDesc);

      items.push({
        spent_on: spentOn,
        raw_title: rawDesc,
        title,
        amount_cents: amountCents,
        installment_current: instCurrent,
        installment_total: instTotal,
        category_hint: guessCategoryHint(`${rawDesc} ${title}`),
        description: `Fatura Nubank (${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')})`,
      });
    }
  }

  const itemsTotalCents = items.reduce((s, x) => s + x.amount_cents, 0);

  return {
    bank: 'nubank',
    bank_label: 'Nubank',
    suggested_card_name: 'Nubank',
    suggested_color: '#820ad1',
    suggested_account_name: 'NUBANK',
    invoice_month: invoiceMonth,
    due_day: dueDay,
    closing_day: closingDay,
    limit_cents: limitCents,
    declared_total_cents: declaredTotalCents || itemsTotalCents,
    items_total_cents: itemsTotalCents,
    items,
  };
}

// ============================================================================
// PARSER MERCADO PAGO
// ============================================================================
function parseMercadoPagoPdf(pages: PdfPageData[], fullText: string): ParsedInvoicePdf {
  let invoiceMonth = new Date().toISOString().slice(0, 7);
  let dueDay = 10;

  const dueMatch =
    fullText.match(/Vencimento:\s*(\d{2})\/(\d{2})\/(\d{4})/i) ||
    fullText.match(/Vence em\s+(\d{2})\/(\d{2})\/(\d{4})/i);
  if (dueMatch) {
    dueDay = Number(dueMatch[1]);
    invoiceMonth = `${dueMatch[3]}-${dueMatch[2]}`;
  } else {
    const mesMatch = fullText.match(/fatura de\s+([a-zç]+)/i);
    const emitMatch = fullText.match(/Emitida em:\s*\d{2}\/\d{2}\/(\d{4})/i);
    if (mesMatch && emitMatch) {
      const m = PT_MONTH_FULL[mesMatch[1].toLowerCase()];
      if (m) invoiceMonth = `${emitMatch[1]}-${String(m).padStart(2, '0')}`;
    }
  }

  // Fechamento / Melhor dia de compra ("Consumos de 06/11 a 05/12" -> melhor dia 06 -> closing_day = 6)
  let closingDay = 6;
  const melhorDiaMatch = fullText.match(/Melhor dia de compra\s+(\d{2})\/\d{2}\/\d{4}/i);
  const consumosMatch = fullText.match(/Consumos de\s+(\d{2})\/\d{2}\s+a\s+\d{2}\/\d{2}/i);
  if (melhorDiaMatch) {
    closingDay = Number(melhorDiaMatch[1]);
  } else if (consumosMatch) {
    closingDay = Number(consumosMatch[1]);
  }

  // Limite total (pode estar inline ou somado via utilizado + disponível na pág. 5)
  let limitCents = 0;
  const limitInline = fullText.match(/Limite total\s+R\$\s*([\d.,]+)/i);
  if (limitInline) {
    limitCents = parseBrlAmountToCents(limitInline[1]);
  } else {
    const usedMatch = fullText.match(/Limite utilizado\s+R\$\s*([\d.,]+)/i);
    const availMatch = fullText.match(/Limite dispon[ií]vel\s+R\$\s*([\d.,]+)/i);
    if (usedMatch && availMatch) {
      limitCents = parseBrlAmountToCents(usedMatch[1]) + parseBrlAmountToCents(availMatch[1]);
    }
  }

  // Total declarado
  let declaredTotalCents = 0;
  const totalMatch =
    fullText.match(/Total a pagar\s+R\$\s*([\d.,]+)/i) ||
    fullText.match(/\bTotal\s+R\$\s*([\d.,]+)/i);
  if (totalMatch) {
    declaredTotalCents = parseBrlAmountToCents(totalMatch[1]);
  }

  const items: ParsedInvoiceItem[] = [];
  let inCardSection = false;

  for (const page of pages) {
    for (const line of page.lines) {
      const txt = line.text;

      // A seção de compras começa em "Cartão Visa [****...]" ou "Cartão Mastercard ..."
      if (/^Cart[ãa]o\s+(?:Visa|Mastercard|Elo|Virtual|\*)/i.test(txt)) {
        inCardSection = true;
        continue;
      }

      if (/^Movimenta[çc][õo]es na fatura$/i.test(txt)) {
        inCardSection = false;
        continue;
      }

      if (!inCardSection) continue;

      if (/^Total\s+R\$/i.test(txt) || /^Parcele a fatura/i.test(txt)) {
        inCardSection = false;
        continue;
      }

      if (/^Data\s+Movimenta/i.test(txt) || /Pagamento da fatura/i.test(txt)) {
        continue;
      }

      // Padrão Mercado Pago: "04/09 MERCADOLIVRE*MERCADOLI Parcela 4 de 12 R$ 10,65"
      // ou à vista: "15/11 MERCADOLIVRE*MERCADOLIVRE R$ 119,98"
      const txMatch = txt.match(/^(\d{2})\/(\d{2})\s+(.+?)\s+R\$\s*([\d.,]+)$/);
      if (!txMatch) continue;

      const day = Number(txMatch[1]);
      const month = Number(txMatch[2]);
      let rawDesc = txMatch[3].trim();
      const amountCents = parseBrlAmountToCents(txMatch[4]);
      if (month < 1 || month > 12 || amountCents <= 0) continue;

      let instCurrent = 1;
      let instTotal = 1;
      const parcMatch = rawDesc.match(/\s+Parcela\s+(\d+)\s+de\s+(\d+)$/i);
      if (parcMatch) {
        instCurrent = Number(parcMatch[1]);
        instTotal = Number(parcMatch[2]);
        rawDesc = rawDesc.slice(0, parcMatch.index).trim();
      }

      const spentOn = inferPurchaseDateISO(day, month, invoiceMonth, instCurrent);
      const title = cleanInvoiceMerchant(rawDesc);

      items.push({
        spent_on: spentOn,
        raw_title: rawDesc,
        title,
        amount_cents: amountCents,
        installment_current: instCurrent,
        installment_total: instTotal,
        category_hint: guessCategoryHint(`${rawDesc} ${title}`),
        description: `Fatura Mercado Pago (${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')})`,
      });
    }
  }

  const itemsTotalCents = items.reduce((s, x) => s + x.amount_cents, 0);

  return {
    bank: 'mercado_pago',
    bank_label: 'Mercado Pago',
    suggested_card_name: 'Mercado Pago',
    suggested_color: '#009ee3',
    suggested_account_name: 'MERCADO PAGO',
    invoice_month: invoiceMonth,
    due_day: dueDay,
    closing_day: closingDay,
    limit_cents: limitCents,
    declared_total_cents: declaredTotalCents || itemsTotalCents,
    items_total_cents: itemsTotalCents,
    items,
  };
}

// ============================================================================
// PARSER BRADESCO (LAYOUT 2 COLUNAS COM MÚLTIPLOS CARTÕES NA MESMA FATURA)
// ============================================================================
function parseBradescoPdf(pages: PdfPageData[], fullText: string): ParsedInvoicePdf {
  let invoiceMonth = new Date().toISOString().slice(0, 7);
  let dueDay = 3;

  // Vencimento: pode aparecer "Vencimento" na linha acima e "R$ 2.566,04 03/01/2027" na seguinte, ou na mesma linha
  const dueDirect = fullText.match(/Vencimento[^\d]{0,40}(\d{2})\/(\d{2})\/(\d{4})/i);
  if (dueDirect) {
    dueDay = Number(dueDirect[1]);
    invoiceMonth = `${dueDirect[3]}-${dueDirect[2]}`;
  } else {
    // Fallback na linha de controle do Bradesco ou próxima data de fechamento
    const lineDate = fullText.match(/R\$\s*[\d.,]+\s+(\d{2})\/(\d{2})\/(\d{4})/);
    if (lineDate) {
      dueDay = Number(lineDate[1]);
      invoiceMonth = `${lineDate[3]}-${lineDate[2]}`;
    }
  }

  let closingDay = 22;
  const closeMatch = fullText.match(/Previs[ãa]o de fechamento da pr[oó]xima fatura:\s*(\d{2})\/\d{2}\/\d{4}/i);
  if (closeMatch) {
    closingDay = Number(closeMatch[1]);
  }

  let limitCents = 0;
  const limitMatch =
    fullText.match(/Limite de compras[\s\S]{0,60}?R\$\s*([\d.,]+)/i) ||
    fullText.match(/Compras\s+R\$\s*([\d.,]+)/i);
  if (limitMatch) {
    limitCents = parseBrlAmountToCents(limitMatch[1]);
  }

  let declaredTotalCents = 0;
  const totalMatch =
    fullText.match(/Total da fatura em real\s+([\d.,]+)/i) ||
    fullText.match(/Pagamento total[\s\S]{0,120}?R\$\s*([\d.,]+)/i) ||
    fullText.match(/\(\=\)Total\.+\s*R\$\s*([\d.,]+)/i);
  if (totalMatch) {
    declaredTotalCents = parseBrlAmountToCents(totalMatch[1]);
  }

  const items: ParsedInvoiceItem[] = [];

  for (const page of pages) {
    // Verifica se esta página contém a tabela de Lançamentos
    const headerLine = page.lines.find(
      (l) => /Hist[óo]rico de Lan[çc]amentos/i.test(l.text) || (/^Data\b/i.test(l.text) && /Cidade/i.test(l.text)),
    );
    if (!headerLine) continue;

    // Descobre limites de X das colunas na metade esquerda (Lançamentos)
    const cidadeTok = headerLine.tokens.find((t) => /Cidade/i.test(t.str));
    const rsTok = headerLine.tokens.find((t) => t.str.trim() === 'R$' && t.x < page.width * 0.65);
    const rightColTok = headerLine.tokens.find((t) => /Limites|Taxas/i.test(t.str) && t.x > page.width * 0.55);

    const leftColMaxX = rightColTok ? rightColTok.x - 6 : rsTok ? rsTok.x + 28 : page.width * 0.60;
    const cityMinX = cidadeTok ? cidadeTok.x - 8 : leftColMaxX * 0.56;
    const amountMinX = rsTok ? rsTok.x - 42 : leftColMaxX * 0.78;

    let started = false;
    let currentCardSuffix = '';

    for (const line of page.lines) {
      if (line === headerLine) {
        started = true;
        continue;
      }
      if (!started) continue;

      // Filtra apenas tokens da coluna esquerda (tabela de lançamentos)
      const leftTokens = line.tokens.filter((t) => t.x < leftColMaxX);
      if (leftTokens.length === 0) continue;

      const leftText = leftTokens
        .map((t) => t.str.trim())
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();

      if (/^Total da fatura em real/i.test(leftText) || /^Mensagem Importante/i.test(leftText)) {
        break;
      }

      // Cabeçalho de cartão (ex.: "LUIS PAULO LIMA DE BRITO Cartão 4066 XXXX XXXX 7100")
      const cardHdr = leftText.match(/Cart[ãa]o\s+[\dX\s]+?(\d{4})\b/i);
      if (cardHdr) {
        currentCardSuffix = cardHdr[1];
        continue;
      }

      if (/^Total para\b/i.test(leftText)) continue;

      // Precisa começar com data DD/MM na primeira coluna
      const firstTok = leftTokens[0];
      const dateMatch = firstTok.str.trim().match(/^(\d{2})\/(\d{2})$/);
      if (!dateMatch) continue;

      const day = Number(dateMatch[1]);
      const month = Number(dateMatch[2]);
      if (month < 1 || month > 12) continue;

      // O valor em R$ fica no último token da coluna esquerda (x >= amountMinX)
      const lastTok = leftTokens[leftTokens.length - 1];
      const rawVal = lastTok.str.trim();

      // Ignora pagamentos / estornos (no Bradesco vêm com "-" à direita, ex.: "3.332,59 -", ou PAGTO.)
      if (
        /-\s*$/.test(rawVal) ||
        /^-/.test(rawVal) ||
        /PAGTO\.|PAGAMENTO|CREDITO FATURA|ESTORNO/i.test(leftText)
      ) {
        continue;
      }

      const amountCents = parseBrlAmountToCents(rawVal);
      if (amountCents <= 0) continue;

      // Tokens de descrição = entre a data e a coluna de Cidade (x < cityMinX)
      const descTokens = leftTokens.slice(1, -1).filter((t) => t.x < cityMinX && t.x < amountMinX);
      let rawDesc = descTokens
        .map((t) => t.str.trim())
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();

      // Fallback se por algum layout não separou cidade por X
      if (!rawDesc) {
        rawDesc = leftTokens
          .slice(1, -1)
          .map((t) => t.str.trim())
          .join(' ')
          .trim();
      }

      // Extrai parcela (pode estar separada "ITA FARMA 02/02" ou colada "PARC=110ANA MARIA LO04/10" ou "JOS03/05")
      let instCurrent = 1;
      let instTotal = 1;
      const parcMatch = rawDesc.match(/(?:\s+|(?<=[A-Za-z]))(\d{2})\/(\d{2})$/);
      if (parcMatch) {
        const pCur = Number(parcMatch[1]);
        const pTot = Number(parcMatch[2]);
        if (pCur >= 1 && pTot >= 2 && pCur <= pTot && pTot <= 48) {
          instCurrent = pCur;
          instTotal = pTot;
          rawDesc = rawDesc.slice(0, rawDesc.length - parcMatch[0].length).trim();
        }
      }

      const spentOn = inferPurchaseDateISO(day, month, invoiceMonth, instCurrent);
      const title = cleanInvoiceMerchant(rawDesc);

      items.push({
        spent_on: spentOn,
        raw_title: rawDesc,
        title,
        amount_cents: amountCents,
        installment_current: instCurrent,
        installment_total: instTotal,
        category_hint: guessCategoryHint(`${rawDesc} ${title}`),
        description: `Fatura Bradesco${currentCardSuffix ? ` • final ${currentCardSuffix}` : ''} (${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')})`,
      });
    }
  }

  const itemsTotalCents = items.reduce((s, x) => s + x.amount_cents, 0);

  return {
    bank: 'bradesco',
    bank_label: 'Bradesco',
    suggested_card_name: 'Bradesco',
    suggested_color: '#cc092f',
    suggested_account_name: 'BRADESCO',
    invoice_month: invoiceMonth,
    due_day: dueDay,
    closing_day: closingDay,
    limit_cents: limitCents,
    declared_total_cents: declaredTotalCents || itemsTotalCents,
    items_total_cents: itemsTotalCents,
    items,
  };
}

// ============================================================================
// PARSER GENÉRICO (FALLBACK PARA OUTROS BANCOS BRASILEIROS)
// ============================================================================
function parseGenericPdf(pages: PdfPageData[], fullText: string): ParsedInvoicePdf {
  let invoiceMonth = new Date().toISOString().slice(0, 7);
  let dueDay = 10;

  const dueMatch = fullText.match(/Vencimento[^\d]{0,25}(\d{2})\/(\d{2})\/(\d{4})/i);
  if (dueMatch) {
    dueDay = Number(dueMatch[1]);
    invoiceMonth = `${dueMatch[3]}-${dueMatch[2]}`;
  }

  const items: ParsedInvoiceItem[] = [];
  for (const page of pages) {
    for (const line of page.lines) {
      const txt = line.text;
      if (/pagamento|pagto|total|saldo anterior|estorno|-\s*r\$|r\$.*-$/i.test(txt)) continue;

      const m = txt.match(/^(\d{2})\/(\d{2})(?:\/\d{2,4})?\s+(.+?)\s+(?:R\$\s*)?([\d.,]+)$/);
      if (!m) continue;

      const day = Number(m[1]);
      const month = Number(m[2]);
      let rawDesc = m[3].trim();
      const amountCents = parseBrlAmountToCents(m[4]);
      if (month < 1 || month > 12 || amountCents <= 0 || rawDesc.length < 2) continue;

      let instCurrent = 1;
      let instTotal = 1;
      const parcMatch = rawDesc.match(/(?:Parcela\s+)?(\d{1,2})\s*(?:\/|de)\s*(\d{1,2})\s*$/i);
      if (parcMatch) {
        const pCur = Number(parcMatch[1]);
        const pTot = Number(parcMatch[2]);
        if (pCur >= 1 && pTot >= 2 && pCur <= pTot && pTot <= 48) {
          instCurrent = pCur;
          instTotal = pTot;
          rawDesc = rawDesc.slice(0, parcMatch.index).trim();
        }
      }

      const spentOn = inferPurchaseDateISO(day, month, invoiceMonth, instCurrent);
      const title = cleanInvoiceMerchant(rawDesc);
      items.push({
        spent_on: spentOn,
        raw_title: rawDesc,
        title,
        amount_cents: amountCents,
        installment_current: instCurrent,
        installment_total: instTotal,
        category_hint: guessCategoryHint(`${rawDesc} ${title}`),
        description: `Fatura PDF (${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')})`,
      });
    }
  }

  const itemsTotalCents = items.reduce((s, x) => s + x.amount_cents, 0);
  return {
    bank: 'other',
    bank_label: 'Fatura PDF',
    suggested_card_name: 'Cartão de Crédito',
    suggested_color: '#10b981',
    suggested_account_name: 'CONTA PRINCIPAL',
    invoice_month: invoiceMonth,
    due_day: dueDay,
    closing_day: 21,
    limit_cents: 0,
    declared_total_cents: itemsTotalCents,
    items_total_cents: itemsTotalCents,
    items,
  };
}

/** Faz o parsing completo de uma fatura em PDF já extraída em páginas/linhas posicionadas. */
export function parseInvoicePages(pages: PdfPageData[], fileName = ''): ParsedInvoicePdf {
  const fullText = pages
    .map((p) => p.lines.map((l) => l.text).join('\n'))
    .join('\n');

  const bank = detectBank(fullText, fileName);
  if (bank === 'nubank') return parseNubankPdf(pages, fullText);
  if (bank === 'mercado_pago') return parseMercadoPagoPdf(pages, fullText);
  if (bank === 'bradesco') return parseBradescoPdf(pages, fullText);
  return parseGenericPdf(pages, fullText);
}

/** Carrega um arquivo PDF (no navegador via pdfjs-dist) e retorna o resultado estruturado da fatura. */
export async function parseInvoicePdfFile(file: File): Promise<ParsedInvoicePdf> {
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

  return parseInvoicePages(pages, file.name);
}
