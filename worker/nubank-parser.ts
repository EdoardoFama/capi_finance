export interface ParsedNubankEvent {
  type: 'expense' | 'inflow' | 'refund' | 'ignore';
  amount_cents: number;
  title: string;
  description: string;
  payment_method: 'credit' | 'debit' | 'pix';
  installments: number;
  category_hint?: string;
  raw_text: string;
}

export function parseBrlCents(raw: string): number {
  if (!raw) return 0;
  // Ex: "R$ 1.234,56" -> 123456 | "120,00" -> 12000 | "45.50" -> 4550
  const clean = raw.replace(/[^\d,\.]/g, '');
  if (!clean) return 0;

  if (clean.includes(',')) {
    // Formato brasileiro: 1.250,50 ou 50,00
    const normalized = clean.replace(/\./g, '').replace(',', '.');
    return Math.round(parseFloat(normalized) * 100);
  } else if (clean.includes('.')) {
    // Formato com ponto: 1250.50
    return Math.round(parseFloat(clean) * 100);
  }
  // Apenas inteiros
  return parseInt(clean, 10) * 100;
}

export function cleanEstablishmentName(name: string): string {
  if (!name) return '';
  let s = name;
  // Remove sufixos de cartão, final, modalidade e mensagens do app
  s = s.replace(/\s+(?:para|no|com)\s+(?:o\s+)?(?:cart[aã]o\s+)?(?:virtual\s+)?(?:com\s+)?final\s+\d+.*$/i, '');
  s = s.replace(/\s+(?:com|no)\s+(?:o\s+)?cart[aã]o(?:\s+virtual)?(?:\s+final\s+\d+)?.*$/i, '');
  s = s.replace(/\s+(?:para\s+o\s+cart[aã]o).*$/i, '');
  s = s.replace(/\s+(?:com\s+final\s+\d+|final\s+\d+).*$/i, '');
  s = s.replace(/\s+no\s+(?:cr[eé]dito|d[eé]bito).*$/i, '');
  s = s.replace(/\s+(?:mas\s+voc[eê]\s+pode|pelo\s+app).*$/i, '');
  s = s.replace(/^[\s\.\-_:,]+|[\s\.\-_:,]+$/g, '');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

export function isMarketingOrPromo(text: string): boolean {
  const lower = text.toLowerCase();
  // Ofertas, descontos, promoções, cupons, cashback, resgate
  if (/\b(?:off|desconto|descontos|cupom|cupons|cashback|promoção|promocao|oferta|ofertas|resgate|resgatar)\b/i.test(lower)) {
    return true;
  }
  // Campanhas de marketing e parcerias
  if (/\b(?:só cliente|so cliente|cliente nubank|aproveite|experimente|saiba mais|conheça|conheca)\b/i.test(lower)) {
    return true;
  }
  // Empréstimos e simulações de crédito pessoal
  if (/\b(?:empréstimo|emprestimo|simule|simulação|simulacao|sujeito à análise|sujeito a analise)\b/i.test(lower)) {
    return true;
  }
  // Avisos de limite (aumento, oferta pré-aprovada, etc.)
  if (/\b(?:aumento de limite|aumentar seu limite|novo limite|limite pré-aprovado|limite pre-aprovado|ajuste seu limite)\b/i.test(lower)) {
    return true;
  }
  // Caixinhas, rendimentos e seguros
  if (/\b(?:guarde seu dinheiro|caixinha|rendeu|rendimento|seguro vida|seguro celular|seguro auto)\b/i.test(lower)) {
    return true;
  }
  // Produtos e serviços Nubank
  if (/\b(?:nucel|nu shopping|shopping nubank|shopping do nu|nucoins?|pontos rewards)\b/i.test(lower)) {
    return true;
  }
  // Programas de indicação, sorteios, etc.
  if (/\b(?:indique amigos|indique um amigo|sorteio|concorra|antecipe suas parcelas|antecipar parcelas)\b/i.test(lower)) {
    return true;
  }
  return false;
}

export function isInvoiceNotice(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    lower.includes('fatura') &&
    (lower.includes('fechou') ||
     lower.includes('fechada') ||
     lower.includes('fechamento') ||
     lower.includes('vencimento') ||
     lower.includes('aberta') ||
     lower.includes('paga') ||
     lower.includes('pagamento'))
  );
}

export function isDeniedOrCanceled(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    lower.includes('negada') ||
    lower.includes('negado') ||
    lower.includes('recusada') ||
    lower.includes('recusado') ||
    lower.includes('não autorizada') ||
    lower.includes('nao autorizada') ||
    lower.includes('não autorizado') ||
    lower.includes('nao autorizado') ||
    lower.includes('limite insuficiente') ||
    lower.includes('não aprovada') ||
    lower.includes('nao aprovada') ||
    lower.includes('bloqueada') ||
    lower.includes('bloqueado') ||
    lower.includes('cancelada') ||
    lower.includes('cancelado') ||
    lower.includes('não concluída') ||
    lower.includes('nao concluida') ||
    lower.includes('tentativa de compra')
  );
}

function stripAccentsLower(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function isOutgoingToOwner(fullText: string, ownerNameHint?: string): boolean {
  const normText = stripAccentsLower(fullText);
  const isOutgoing =
    normText.includes('transferiu') ||
    normText.includes('pix enviado') ||
    normText.includes('enviou um pix') ||
    normText.includes('fez um pix') ||
    normText.includes('transferencia enviada') ||
    normText.includes('transferencia realizada');

  if (!isOutgoing) return false;
  if (normText.includes('edoardo')) return true;

  if (!ownerNameHint) return false;
  const normOwner = stripAccentsLower(ownerNameHint);
  if (normOwner.length < 5) return false;

  // Verifica se o destinatário após "para"/"pra" corresponde ao próprio titular
  const recipMatch = normText.match(/\b(?:para|pra)\s+([a-z0-9\s.\-_]+?)(?:\s*(?:via|no valor|pelo|pela|da instituicao|,|\.|$))/i);
  const targetText = recipMatch?.[1]?.trim() || '';

  if (targetText && (targetText === normOwner || targetText.includes(normOwner) || normOwner.includes(targetText))) {
    // Garante pelo menos 2 sobrenomes/nomes significativos em comum para evitar falso positivo com parentes
    const stopWords = new Set(['de', 'da', 'do', 'das', 'dos', 'e']);
    const ownerTokens = normOwner.split(/[^a-z0-9]+/).filter((t) => t.length >= 3 && !stopWords.has(t));
    const targetTokens = new Set(targetText.split(/[^a-z0-9]+/).filter((t) => t.length >= 3 && !stopWords.has(t)));
    if (ownerTokens.length >= 2) {
      const matchedCount = ownerTokens.filter((t) => targetTokens.has(t)).length;
      if (matchedCount >= Math.min(ownerTokens.length, 3) || matchedCount === ownerTokens.length) {
        return true;
      }
    } else if (ownerTokens.length === 1 && targetText === normOwner) {
      return true;
    }
  }

  return false;
}

export function parseNubankNotification(
  titleInput = '',
  textInput = '',
  ownerNameHint = '',
): ParsedNubankEvent {
  const fullText = `${titleInput} ${textInput}`.replace(/\u00a0/g, ' ').trim();
  const lower = fullText.toLowerCase();

  // 1. Extração do Valor em R$
  const amountMatch =
    fullText.match(/R\$\s*([\d\.]+(?:,\d{1,2})?)/i) ||
    fullText.match(/(?:valor|total|de)\s*([\d\.]+,\d{2})/i) ||
    fullText.match(/R\$\s*(\d+)/i) ||
    fullText.match(/(\d+,\d{2})/i);
  const amount_cents = amountMatch ? parseBrlCents(amountMatch[1]) : 0;

  // 1.1 Filtrar e ignorar compras negadas, recusadas, canceladas ou bloqueadas
  if (isDeniedOrCanceled(fullText)) {
    return {
      type: 'ignore',
      amount_cents,
      title: 'Compra Negada/Recusada',
      description: 'Notificação de compra negada, não autorizada ou cancelada (ignorada)',
      payment_method: 'credit',
      installments: 1,
      raw_text: fullText,
    };
  }

  // 1.2 Filtrar e ignorar avisos de fatura (fechamento, vencimento ou pagamento para não duplicar despesas)
  if (isInvoiceNotice(fullText)) {
    return {
      type: 'ignore',
      amount_cents,
      title: 'Aviso de Fatura',
      description: 'Notificação de fatura Nubank (ignorada para evitar duplicidade ou falso lançamento)',
      payment_method: 'credit',
      installments: 1,
      raw_text: fullText,
    };
  }

  // 1.3 Filtrar e ignorar notificações promocionais, ofertas, marketing, empréstimos e produtos
  if (isMarketingOrPromo(fullText)) {
    return {
      type: 'ignore',
      amount_cents,
      title: 'Notificação Promocional/Marketing',
      description: 'Notificação de oferta, marketing ou produto Nubank (ignorada)',
      payment_method: 'debit',
      installments: 1,
      raw_text: fullText,
    };
  }

  // 1.4 Detectar Transferência entre Contas Próprias / Mesma Titularidade (Item 06)
  const isSelfTransfer =
    lower.includes('mesma titularidade') ||
    lower.includes('entre suas contas') ||
    lower.includes('conta própria') ||
    lower.includes('conta propria') ||
    isOutgoingToOwner(fullText, ownerNameHint);

  if (isSelfTransfer) {
    return {
      type: 'ignore',
      amount_cents,
      title: 'Transferência Entre Contas Próprias',
      description: 'Transferência interna entre contas da mesma titularidade (ignorada para não duplicar saldo)',
      payment_method: 'pix',
      installments: 1,
      raw_text: fullText,
    };
  }

  // 1.5 Detectar Estorno / Reembolso / Devolução (Item 02)
  const isRefund =
    lower.includes('estorno') ||
    lower.includes('estornada') ||
    lower.includes('estornado') ||
    lower.includes('reembolso') ||
    lower.includes('reembolsada') ||
    lower.includes('reembolsado') ||
    lower.includes('devolução') ||
    lower.includes('devolucao') ||
    lower.includes('pix devolvido') ||
    lower.includes('compra cancelada e estornada');

  if (isRefund && amount_cents > 0) {
    let estab = 'Estorno';
    const estabMatch =
      fullText.match(/\b(?:compra|pagamento)\s+(?:em|no|na)\s+([A-Za-zÀ-ÖØ-öø-ÿ0-9\s\.\*\-_'&]+?)(?:\s*(?:foi|no\s+valor|,|\.|$))/i) ||
      fullText.match(/\b(?:no\s+valor\s+de\s+R\$\s*[\d\.,]+\s+de)\s+([A-Za-zÀ-ÖØ-öø-ÿ0-9\s\.\*\-_'&]+?)(?:\s*(?:,\s*da\s+institui[cç][aã]o|foi|,|\.|$))/i) ||
      fullText.match(/\b(?:em|no|na|de)\s+([A-Za-zÀ-ÖØ-öø-ÿ0-9\s\.\*\-_'&]+?)(?:\s*(?:,\s*da\s+institui[cç][aã]o|foi|no\s+valor|,|\.|$))/i);
    if (estabMatch && estabMatch[1].trim() && !/^R\$\s*[\d\.,]+$/i.test(estabMatch[1].trim())) {
      const candidate = cleanEstablishmentName(estabMatch[1].trim()).replace(/^a\s+compra\s+(?:em|no|na)\s+/i, '');
      if (candidate && !/^valor$/i.test(candidate)) {
        estab = candidate;
      }
    }
    return {
      type: 'refund',
      amount_cents,
      title: estab.slice(0, 120),
      description: `Estorno/Reembolso automático (${estab})`,
      payment_method: lower.includes('pix') ? 'pix' : 'credit',
      installments: 1,
      raw_text: fullText,
    };
  }

  // 2. Se for recebimento (Inflow)
  const isInflow =
    lower.includes('recebeu') ||
    lower.includes('recebido') ||
    lower.includes('recebemos sua transferência') ||
    lower.includes('recebemos sua transferencia') ||
    lower.includes('te enviou') ||
    lower.includes('transferência recebida') ||
    lower.includes('transferencia recebida') ||
    lower.includes('pix recebido') ||
    lower.includes('crédito em conta') ||
    lower.includes('credito em conta') ||
    lower.includes('enviou um pix pra você') ||
    lower.includes('enviou um pix pra voce') ||
    (lower.includes('fez um pix') &&
      !lower.includes('você fez um pix') &&
      !lower.includes('voce fez um pix')) ||
    lower.includes('mandou um pix');

  if (isInflow && amount_cents > 0) {
    let sender = '';
    const senderMatch =
      fullText.match(/\b(?:transfer[êe]ncia|pix)\s+(?:de\s+R\$\s*[\d\.,]+\s+)?(?:de|por)\s+([A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ0-9\s\.\-_]+?)(?:\s*(?:via|no\s+valor|da\s+institui[cç][aã]o|,|\.|$))/i) ||
      fullText.match(/\b(?:de|por)\s+(?!R\$\b|\d)([A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ0-9\s\.\-_]+?)(?:\s*(?:via|no\s+valor|da\s+institui[cç][aã]o|,|\.|$))/i) ||
      fullText.match(/([A-Za-zÀ-ÖØ-öø-ÿ\s]+?)\s+(?:te enviou|fez um pix|enviou um pix|mandou um pix)/i);
    if (senderMatch && senderMatch[1].trim()) {
      const cleanedSender = senderMatch[1].trim().replace(/\.+$/, '');
      const withoutPrefix = cleanedSender.toLowerCase().startsWith('nubank ')
        ? cleanedSender.slice(7).trim()
        : cleanedSender;
      if (
        withoutPrefix &&
        !/^(?:r\$|sua\s+transfer[êe]ncia|transfer[êe]ncia|um\s+pix|pix)$/i.test(withoutPrefix)
      ) {
        sender = withoutPrefix;
      }
    }
    const inflowTitle = sender ? `Pix de ${sender}` : 'Pix Recebido';
    const inflowDesc = sender
      ? `Recebimento automático via Pix (${sender})`
      : 'Recebimento automático via Pix';
    return {
      type: 'inflow',
      amount_cents,
      title: inflowTitle.slice(0, 120),
      description: inflowDesc.slice(0, 200),
      payment_method: 'pix',
      installments: 1,
      raw_text: fullText,
    };
  }

  // 3. Pix enviado (Nubank, Bradesco, Mercado Pago e outros bancos)
  const isPixSent =
    lower.includes('você transferiu') ||
    lower.includes('voce transferiu') ||
    lower.includes('transferência enviada') ||
    lower.includes('transferencia enviada') ||
    lower.includes('pix enviado') ||
    lower.includes('você enviou um pix') ||
    lower.includes('voce enviou um pix') ||
    lower.includes('você fez um pix') ||
    lower.includes('voce fez um pix') ||
    lower.includes('pagamento pix') ||
    lower.includes('pagou um pix') ||
    lower.includes('pagou com pix') ||
    lower.includes('pix realizado') ||
    lower.includes('pix concluído') ||
    lower.includes('pix concluido') ||
    lower.includes('transferência realizada') ||
    lower.includes('transferencia realizada') ||
    ((lower.includes('você enviou') || lower.includes('voce enviou')) &&
      (lower.includes('pix') || lower.includes('transfer')));

  if (isPixSent && amount_cents > 0) {
    let recipient = 'Destinatário Pix';
    const recipMatch = fullText.match(
      /\b(?:para|pra)\s+([A-Za-zÀ-ÖØ-öø-ÿ0-9\s\.\-_'&]+?)(?:\s*(?:via|no\s+valor|pelo|pela|da\s+institui[cç][aã]o|,|\.|$))/i,
    );
    if (recipMatch && recipMatch[1].trim()) {
      recipient = recipMatch[1].trim().replace(/\.+$/, '');
    }
    return {
      type: 'expense',
      amount_cents,
      title: recipient.slice(0, 120),
      description: `Pix enviado para ${recipient}`.slice(0, 200),
      payment_method: 'pix',
      installments: 1,
      category_hint: resolveCategoryHint(recipient),
      raw_text: fullText,
    };
  }

  // 4. Compra / Pagamento aprovado no cartão ou NuPay (Crédito ou Débito)
  const isNuPayApproved =
    lower.includes('nupay') && (lower.includes('aprovado') || lower.includes('aprovada'));
  const isGenericPaymentApproved =
    lower.includes('pagamento') &&
    (lower.includes('aprovado') || lower.includes('aprovada')) &&
    !lower.includes('fatura') &&
    !lower.includes('boleto');
  const isCardPurchase =
    isNuPayApproved ||
    isGenericPaymentApproved ||
    (lower.includes('compra') && (lower.includes('aprovada') || lower.includes('aprovado') || lower.includes('crédito') || lower.includes('credito') || lower.includes('débito') || lower.includes('debito') || lower.includes('no valor') || lower.includes('no cartão') || lower.includes('no cartao'))) ||
    lower.includes('compra aprovada') ||
    lower.includes('compra no crédito aprovada') ||
    lower.includes('compra no débito aprovada') ||
    lower.includes('você pagou') ||
    lower.includes('voce pagou');

  if (isCardPurchase && amount_cents > 0) {
    const isDebit = lower.includes('débito') || lower.includes('debito');
    const payment_method = isDebit ? 'debit' : 'credit';

    // Extrair parcelamento (ex: "em 3x", "em 10x")
    let installments = 1;
    const instMatch = fullText.match(/\bem\s*(\d{1,2})x\b/i);
    if (instMatch && instMatch[1]) {
      const parsedInst = parseInt(instMatch[1], 10);
      if (parsedInst > 1 && parsedInst <= 48) installments = parsedInst;
    }

    // Extrair estabelecimento
    let establishment = isNuPayApproved ? 'Compra NuPay' : 'Compra Cartão';
    const estabMatch =
      fullText.match(/\baprovad[oa]\s+(?:em|no|na)\s+([A-Za-zÀ-ÖØ-öø-ÿ0-9\s\.\*\-_'&]+?)(?:\s*(?:no\s+valor|com\s+o|para\s+o|no\s+cart[aã]o|,|\.|$))/i) ||
      fullText.match(/\b(?:compra|pagamento)\s+de\s+r\$\s*[\d\.,]+\s+(?:aprovad[oa]\s+)?(?:em|no|na)\s+([A-Za-zÀ-ÖØ-öø-ÿ0-9\s\.\*\-_'&]+?)(?:\s*(?:no\s+valor|para\s+o|com\s+o|no\s+cart[aã]o|,|\.|$))/i) ||
      fullText.match(/\bvoc[êe]\s+pagou\s+r\$\s*[\d\.,]+\s+(?:em|no|na|para|pra)\s+([A-Za-zÀ-ÖØ-öø-ÿ0-9\s\.\*\-_'&]+?)(?:\s*(?:com\s+o|no\s+cart[aã]o|,|\.|$))/i) ||
      fullText.match(/\b(?:em|no|na)\s+([A-Za-zÀ-ÖØ-öø-ÿ0-9\s\.\*\-_'&]+?)(?:\s+(?:com|para)\s+o\s+cart[aã]o|\.|$)/i) ||
      fullText.match(/\bestabelecimento\s+([A-Za-zÀ-ÖØ-öø-ÿ0-9\s\.\*\-_'&]+)/i);

    if (estabMatch && estabMatch[1].trim()) {
      establishment = cleanEstablishmentName(estabMatch[1].trim());
    } else {
      establishment = cleanEstablishmentName(establishment);
    }

    const sourceLabel = isNuPayApproved ? 'NuPay' : 'Cartão';
    return {
      type: 'expense',
      amount_cents,
      title: establishment.slice(0, 120),
      description: `Compra aprovada via ${sourceLabel} (${payment_method}${installments > 1 ? ` em ${installments}x` : ''})`.slice(0, 200),
      payment_method,
      installments,
      category_hint: resolveCategoryHint(establishment),
      raw_text: fullText,
    };
  }

  // 5. Pagamento de boleto
  if (lower.includes('boleto') && amount_cents > 0) {
    return {
      type: 'expense',
      amount_cents,
      title: 'Boleto Pago',
      description: 'Pagamento de boleto via Nubank',
      payment_method: 'debit',
      installments: 1,
      category_hint: 'OUTROS',
      raw_text: fullText,
    };
  }

  // 6. Mensagens não reconhecidas como transação financeira válida -> IGNORAR
  // (Evita que mensagens com números, ofertas como "R$ 500 OFF", propagandas ou avisos virem despesas)
  return {
    type: 'ignore',
    amount_cents,
    title: titleInput ? cleanEstablishmentName(titleInput) : '',
    description: 'Notificação não reconhecida como transação financeira válida (ignorada)',
    payment_method: 'debit',
    installments: 1,
    raw_text: fullText,
  };
}

export function resolveCategoryHint(text: string): string {
  const s = text.toLowerCase();
  if (/lidia/i.test(s)) return 'LIDIA-F';
  if (/cabelo|barbearia|barbeiro|salao|sal[aã]o/i.test(s)) return 'CABELO-F';
  if (/posto|gasolina|combust[ií]vel|ipiranga|shell|petrobras/i.test(s)) return 'GASOLINA';
  if (/uber|99app|99\s*app|99taxis|99\s*pop|estacionamento|parking|oficina|mecanic|auto\s*pe[cç]as/i.test(s)) return 'CARRO';
  if (/mercado|supermercado|atacadao|atacad[aã]o|assai|assa[ií]|carrefour|pao\s*de\s*a[cç]ucar|hortifruti|feira|sacolao|sacol[aã]o/i.test(s)) return 'FEIRA';
  if (
    /mcdonald|burger|burguer|\bbk\b|\bbob'?s\b|pizza|ifood|habib|subway|restaurante|\bbar\b|^bar(?!bearia|beiro|raca\b)|boteco|cervejaria|choperia|padaria|lanche|cafeteria|sorvete|a[cç]a[ií]|pastel|sushi|giraffas|outback|kfc|popeyes|starbucks|cacau\s*show/i.test(
      s,
    )
  ) {
    return 'LANCHE/ETC';
  }
  if (/farm[aá]cia|drogaria|drogasil|pague\s*menos|panvel|raia|droga\s*raia/i.test(s)) return 'FARMÁCIA';
  if (/condom[ií]nio/i.test(s)) return 'CONDOMÍNIO-F';
  if (/energia|enel|cpfl|cemig|copel|elektro/i.test(s)) return 'ENERGIA-F';
  if (/claro|vivo|tim|\boi\b|recarreg/i.test(s)) return 'DADOS MÓVEIS-F';
  if (/internet|fibra|provedor/i.test(s)) return 'INTERNET-F';
  if (/netflix|spotify|amazon\s*prime|youtube|disney|hbo|max\.com|apple\.com|google\s*storage/i.test(s)) return 'ASSINATURAS';
  if (/renner|zara|c&a|riachuelo|roupa|vestuario|vestu[aá]rio|calcado|cal[cç]ado|centauro|acess[oó]rio/i.test(s)) return 'ROUPAS';
  if (/rdb|nuinvest|tesouro|investimento|caixinha/i.test(s)) return 'INVESTIMENTO';
  if (/steam|playstation|xbox|nintendo|epic\s*games|blizzard/i.test(s)) return 'JOGOS';
  return 'OUTROS';
}
