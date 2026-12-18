export interface WebhookRuleLike {
  id: number;
  pattern: string;
  target_title: string;
  category_id: number | null;
  default_description?: string;
}

/** Remove acentos e normaliza espaços/caixa para comparação robusta */
export function normalizeForMatch(s: string): string {
  return (s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Normaliza um padrão de regra (salvo em maiúsculas sem espaços duplicados).
 */
export function normalizeRulePattern(raw: string): string {
  return (raw || '').trim().replace(/\s+/g, ' ').toUpperCase().slice(0, 80);
}

/**
 * Extrai automaticamente um padrão limpo a partir do nome bruto vindo da notificação do Nubank.
 * Exemplos:
 *  - "PAGUE MENOS@ 09" -> "PAGUE MENOS"
 *  - "Assai Atacadista Lj305" -> "ASSAI ATACADISTA"
 *  - "AMAZONMKTPLC*VITALCORP" -> "AMAZONMKTPLC"
 *  - "MERCADOLIVRE*MERCADOLI" -> "MERCADOLIVRE"
 */
export function deriveAutoRulePattern(rawMerchant: string): string {
  let s = (rawMerchant || '').trim();
  if (!s) return '';

  // Remove sufixos após * ou @ ou # (ex: AMAZONMKTPLC*VITALCORP, PAGUE MENOS@ 09)
  s = s.replace(/[\*@#].*$/, '');
  // Remove sufixos de loja/filial (ex: LJ305, LOJA 12, FL05, FILIAL 2)
  s = s.replace(/\s+(?:lj|loja|fl|filial)\s*\d+.*$/i, '');
  // Remove números soltos no final (ex: "POSTO SHELL 04")
  s = s.replace(/\s+\d{1,5}$/, '');
  s = s.replace(/^[\s\.\-_:,]+|[\s\.\-_:,]+$/g, '');
  s = s.replace(/\s+/g, ' ').trim();

  if (s.length < 2) {
    s = rawMerchant.trim();
  }
  return normalizeRulePattern(s);
}

/**
 * Encontra a regra mais específica (padrão mais longo primeiro) cujo padrão
 * esteja contido no estabelecimento bruto ou no texto da notificação.
 */
export function matchWebhookRule<T extends WebhookRuleLike>(
  rawTitle: string,
  rawBody: string,
  rules: T[],
): T | null {
  if (!rules || rules.length === 0) return null;
  const normTitle = normalizeForMatch(rawTitle);
  const normBody = normalizeForMatch(rawBody);
  if (!normTitle && !normBody) return null;

  const sorted = [...rules].sort(
    (a, b) => normalizeForMatch(b.pattern).length - normalizeForMatch(a.pattern).length,
  );

  // Primeiro tenta bater no título do estabelecimento (mais preciso)
  for (const rule of sorted) {
    const p = normalizeForMatch(rule.pattern);
    if (p.length >= 2 && normTitle.includes(p)) {
      return rule;
    }
  }

  // Fallback: tenta bater no corpo completo da notificação
  for (const rule of sorted) {
    const p = normalizeForMatch(rule.pattern);
    if (p.length >= 2 && normBody.includes(p)) {
      return rule;
    }
  }

  return null;
}
