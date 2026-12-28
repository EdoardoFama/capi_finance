/**
 * Parser resiliente para payloads recebidos no webhook do Nubank / MacroDroid / iOS Atalhos.
 *
 * O MacroDroid substitui variáveis como `[not_title]` e `[notification]` literalmente dentro
 * do template JSON sem escapar quebras de linha, tabs ou aspas duplas presentes na notificação.
 * Este parser garante que notificações válidas nunca sejam descartadas silenciosamente.
 */

const KNOWN_STRING_KEYS = [
  'title',
  'notification_title',
  'header',
  'text',
  'notification_text',
  'message',
  'content',
  'token',
  'merchant',
  'estabelecimento',
  'loja',
  'name',
  'comerciante',
  'amount',
  'valor',
  'card',
  'card_name',
  'cartao',
  'wallet_card',
  'payment_method',
  'metodo',
  'date',
  'data',
  'spent_on',
  'transaction_date',
  'source',
  'account_id',
  'account',
] as const;

/**
 * Escapa caracteres de controle literais (\n, \r, \t, etc.) encontrados dentro de strings JSON.
 */
function escapeRawControlCharsInJsonStrings(input: string): string {
  let out = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        out += ch;
        escaped = true;
        continue;
      }
      if (ch === '"') {
        out += ch;
        inString = false;
        continue;
      }
      const code = ch.charCodeAt(0);
      if (ch === '\n') {
        out += '\\n';
      } else if (ch === '\r') {
        out += '\\r';
      } else if (ch === '\t') {
        out += '\\t';
      } else if (code < 0x20) {
        out += ' ';
      } else {
        out += ch;
      }
    } else {
      out += ch;
      if (ch === '"') {
        inString = true;
      }
    }
  }
  return out;
}

/**
 * Fallback para JSON malformado (ex: aspas duplas não escapadas dentro do texto da notificação).
 */
function extractLooseJsonFields(input: string): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  for (const key of KNOWN_STRING_KEYS) {
    const regex = new RegExp(
      `"${key}"\\s*:\\s*"([\\s\\S]*?)"(?=\\s*,\\s*"[a-zA-Z0-9_]+"\\s*:|\\s*\\}|\\s*$)`,
    );
    const match = input.match(regex);
    if (match) {
      result[key] = match[1].replace(/\\"/g, '"').replace(/\\n/g, ' ').trim();
    }
  }

  if (/"test"\s*:\s*true\b/i.test(input)) result.test = true;
  if (/"ping"\s*:\s*true\b/i.test(input)) result.ping = true;

  const amountMatch = input.match(/"amount_cents"\s*:\s*(\d+)/);
  if (amountMatch) result.amount_cents = Number(amountMatch[1]);

  const cardMatch = input.match(/"credit_card_id"\s*:\s*(\d+)/);
  if (cardMatch) result.credit_card_id = Number(cardMatch[1]);

  return result;
}

export function parseWebhookPayload(
  rawText: string,
  contentType = '',
  queryFallback?: Record<string, string | undefined>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};

  if (queryFallback) {
    for (const [k, v] of Object.entries(queryFallback)) {
      if (v !== undefined && v !== '') {
        if ((k === 'test' || k === 'ping') && (v === 'true' || v === '1')) {
          merged[k] = true;
        } else {
          merged[k] = v;
        }
      }
    }
  }

  const trimmed = (rawText || '').trim();
  if (!trimmed) return merged;

  const lowerCt = contentType.toLowerCase();
  let parsedObj: Record<string, unknown> | null = null;

  // 1. application/x-www-form-urlencoded
  if (
    lowerCt.includes('application/x-www-form-urlencoded') ||
    (!trimmed.startsWith('{') && !trimmed.startsWith('[') && trimmed.includes('='))
  ) {
    const params = new URLSearchParams(trimmed);
    const formObj: Record<string, unknown> = {};
    for (const [k, v] of params.entries()) {
      formObj[k] = v;
    }
    if (Object.keys(formObj).length > 0) {
      parsedObj = formObj;
    }
  }

  // 2. JSON estrito
  if (!parsedObj) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        parsedObj = parsed as Record<string, unknown>;
      }
    } catch {
      // Tenta saneamento abaixo
    }
  }

  // 3. JSON com caracteres de controle não escapados (comum no MacroDroid)
  if (!parsedObj) {
    try {
      const sanitized = escapeRawControlCharsInJsonStrings(trimmed);
      const parsed = JSON.parse(sanitized);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        parsedObj = parsed as Record<string, unknown>;
      }
    } catch {
      // Tenta extração tolerante abaixo
    }
  }

  // 4. Extração tolerante de chaves conhecidas (ex: aspas não escapadas no corpo)
  if (!parsedObj) {
    const loose = extractLooseJsonFields(trimmed);
    if (Object.keys(loose).length > 0) {
      parsedObj = loose;
    }
  }

  // 5. Texto puro: trata o corpo inteiro como `text` se nada mais casou
  if (!parsedObj) {
    merged.text = merged.text || trimmed;
    return merged;
  }

  for (const [k, v] of Object.entries(parsedObj)) {
    if (v !== undefined && v !== null && v !== '') {
      merged[k] = v;
    }
  }

  return merged;
}
