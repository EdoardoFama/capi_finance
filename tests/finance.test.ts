import { describe, expect, it } from 'vitest';
import {
  addMonthsToDate,
  addMonthsYM,
  cardInvoicePeriod,
  clampDayInMonth,
  computeCarryForwardBase,
  computeInstallmentEntry,
  computeInvestmentNetCategoryCents,
  findInvestmentCategory,
  invoiceBinds,
  isDate,
  monthRange,
  resolveRefMonth,
  splitInstallmentAmounts,
} from '../worker/domain/finance';
import { parseSearchAmountCents } from '../worker/routes/search';

describe('monthRange', () => {
  it('retorna início e fim exclusivos de um mês comum', () => {
    expect(monthRange('2026-11')).toEqual(['2026-11-01', '2026-12-01']);
  });

  it('vira o ano corretamente em dezembro', () => {
    expect(monthRange('2026-12')).toEqual(['2026-12-01', '2027-01-01']);
  });

  it('rejeita formatos inválidos com erro HTTP 400', () => {
    expect(() => monthRange('2026-13')).toThrow('Mês inválido');
    expect(() => monthRange('2026-00')).toThrow('Mês inválido');
    expect(() => monthRange(undefined)).toThrow('Mês inválido');
    expect(() => monthRange('12-2026')).toThrow('Mês inválido');
  });
});

describe('addMonthsYM e addMonthsToDate', () => {
  it('soma e subtrai meses atravessando virada de ano', () => {
    expect(addMonthsYM('2026-12', 1)).toBe('2027-01');
    expect(addMonthsYM('2026-01', -1)).toBe('2025-12');
    expect(addMonthsYM('2026-10', 4)).toBe('2027-02');
  });

  it('limita o dia ao último dia do mês destino (ex: 31 jan -> 28/29 fev)', () => {
    expect(addMonthsToDate('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonthsToDate('2024-01-31', 1)).toBe('2024-02-29'); // ano bissexto
    expect(addMonthsToDate('2026-11-30', 2)).toBe('2027-01-30');
  });
});

describe('isDate', () => {
  it('valida datas YYYY-MM-DD reais e rejeita formatos inválidos', () => {
    expect(isDate('2026-12-15')).toBe(true);
    expect(isDate('15/12/2026')).toBe(false);
    expect(isDate('2026-13-40')).toBe(false);
  });
});

describe('resolveRefMonth', () => {
  it('usa o mês da data real quando reference_month é omitido', () => {
    expect(resolveRefMonth(undefined, '2026-11-29')).toBe('2026-11');
    expect(resolveRefMonth('', '2026-11-29')).toBe('2026-11');
    expect(resolveRefMonth(null, '2026-12-01')).toBe('2026-12');
  });

  it('permite lançar gasto de 29/11 contabilizando no mês de referência 2026-12', () => {
    expect(resolveRefMonth('2026-12', '2026-11-29')).toBe('2026-12');
  });

  it('rejeita mês de referência malformado', () => {
    expect(() => resolveRefMonth('2026-99', '2026-11-29')).toThrow('Mês de referência inválido');
    expect(() => resolveRefMonth(202612, '2026-11-29')).toThrow('Mês de referência inválido');
  });
});

describe('computeInstallmentEntry (alinhamento de parcelas no dia 21)', () => {
  it('mantém data real e reference_month escolhido na 1ª parcela', () => {
    expect(computeInstallmentEntry('2026-11-29', 1, '2026-12')).toEqual({
      spent_on: '2026-11-29',
      reference_month: '2026-12',
    });
  });

  it('compra feita ANTES do dia 21 (10/11): parcela 2 cai na fatura de Dezembro com data 21/11', () => {
    expect(computeInstallmentEntry('2026-11-10', 2, '2026-11')).toEqual({
      spent_on: '2026-11-21',
      reference_month: '2026-12',
    });
    expect(computeInstallmentEntry('2026-11-10', 3, '2026-11')).toEqual({
      spent_on: '2026-12-21',
      reference_month: '2027-01',
    });
  });

  it('compra feita NO ou APÓS dia 21 (24/11): parcela 1 entra na fatura de Dez, parcela 2 em Jan com data 21/12', () => {
    expect(computeInstallmentEntry('2026-11-24', 1, '2026-12')).toEqual({
      spent_on: '2026-11-24',
      reference_month: '2026-12',
    });
    expect(computeInstallmentEntry('2026-11-24', 2, '2026-12')).toEqual({
      spent_on: '2026-12-21',
      reference_month: '2027-01',
    });
    expect(computeInstallmentEntry('2026-11-24', 3, '2026-12')).toEqual({
      spent_on: '2027-01-21',
      reference_month: '2027-02',
    });
  });

  it('compra de R$ 218,72 em 16/12/2026 parcelada em 2x cai exatamente nas faturas de Dez/2026 e Jan/2027', () => {
    const amounts = splitInstallmentAmounts(21_872, 2);
    expect(amounts).toEqual([10_936, 10_936]);

    const p1 = computeInstallmentEntry('2026-12-16', 1, '2026-12');
    const p2 = computeInstallmentEntry('2026-12-16', 2, '2026-12');
    expect(p1).toEqual({ spent_on: '2026-12-16', reference_month: '2026-12' });
    expect(p2).toEqual({ spent_on: '2026-12-21', reference_month: '2027-01' });

    const [decStart, decEnd] = invoiceBinds('2026-12');
    const [janStart, janEnd] = invoiceBinds('2027-01');
    expect(p1.spent_on >= decStart && p1.spent_on < decEnd).toBe(true);
    expect(p2.spent_on >= decStart && p2.spent_on < decEnd).toBe(false);
    expect(p2.spent_on >= janStart && p2.spent_on < janEnd).toBe(true);
  });
});

describe('splitInstallmentAmounts', () => {
  it('divide centavos igualmente e coloca o resto na 1ª parcela', () => {
    expect(splitInstallmentAmounts(21_872, 2)).toEqual([10_936, 10_936]);
    expect(splitInstallmentAmounts(10_000, 3)).toEqual([3_334, 3_333, 3_333]);
    expect(splitInstallmentAmounts(10_000, 1)).toEqual([10_000]);
  });
});

describe('invoiceBinds (ciclo de fatura dia 21)', () => {
  it('retorna janela [21 do mês anterior, 21 do mês atual)', () => {
    expect(invoiceBinds('2026-12')).toEqual(['2026-11-21', '2026-12-21']);
  });

  it('cruza virada de ano corretamente na fatura de janeiro', () => {
    expect(invoiceBinds('2027-01')).toEqual(['2026-12-21', '2027-01-21']);
  });

  it('rejeita mês inválido', () => {
    expect(() => invoiceBinds('2026-00')).toThrow('Mês inválido');
  });
});

describe('computeCarryForwardBase (encadeamento de saldo entre meses)', () => {
  it('consolida gastos anteriores no initial_cents evitando salto fantasma de saldo', () => {
    // Ex.: saldo base em Nov = R$ 3.000,00, gastou R$ 206,10 antes de Dez -> base em Dez = R$ 2.793,90
    expect(computeCarryForwardBase(300_000, 20_610)).toBe(279_390);
  });

  it('nunca deixa o saldo negativo (trava em 0)', () => {
    expect(computeCarryForwardBase(10_000, 25_000)).toBe(0);
    expect(computeCarryForwardBase(0, 5_000)).toBe(0);
  });
});

describe('computeInvestmentNetCategoryCents e findInvestmentCategory', () => {
  it('calcula valorização líquida (rendimento - saques) sem ficar negativa', () => {
    expect(computeInvestmentNetCategoryCents(400_000, 150_000)).toBe(250_000);
    expect(computeInvestmentNetCategoryCents(200_000, 500_000)).toBe(0);
    expect(computeInvestmentNetCategoryCents(0, 0)).toBe(0);
  });

  it('prioriza categoria marcada explicitamente com is_investment = 1', () => {
    const cats = [
      { id: 1, name: 'INVESTIMENTOS', is_investment: 0 },
      { id: 2, name: 'APORTE CARTEIRA', is_investment: 1 },
    ];
    expect(findInvestmentCategory(cats)?.id).toBe(2);
  });

  it('respeita desvinculação explícita (is_investment = -1)', () => {
    const cats = [
      { id: 1, name: 'INVESTIMENTOS', is_investment: -1 },
      { id: 2, name: 'FEIRA', is_investment: 0 },
    ];
    expect(findInvestmentCategory(cats)).toBeUndefined();
  });

  it('faz fallback por nome quando nenhuma está marcada', () => {
    const cats = [
      { id: 1, name: 'FEIRA', is_investment: 0 },
      { id: 2, name: 'Investimentos', is_investment: 0 },
    ];
    expect(findInvestmentCategory(cats)?.id).toBe(2);
  });
});

describe('parseSearchAmountCents (Busca Global por valor)', () => {
  it('interpreta valores monetários em múltiplos formatos', () => {
    expect(parseSearchAmountCents('410')).toBe(41_000);
    expect(parseSearchAmountCents('18,90')).toBe(1_890);
    expect(parseSearchAmountCents('R$ 95,87')).toBe(9_587);
    expect(parseSearchAmountCents('1.250,50')).toBe(125_050);
    expect(parseSearchAmountCents('150.25')).toBe(15_025);
  });

  it('retorna null para termos de texto comuns', () => {
    expect(parseSearchAmountCents('Assaí')).toBeNull();
    expect(parseSearchAmountCents('Amazon 2026')).toBeNull();
    expect(parseSearchAmountCents('0')).toBeNull();
  });
});

describe('múltiplos cartões (clampDayInMonth e fechamentos customizados)', () => {
  it('limita dias de fechamento 29..31 ao último dia real de fevereiro', () => {
    expect(clampDayInMonth('2026-02', 30)).toBe('2026-02-28');
    expect(clampDayInMonth('2024-02', 30)).toBe('2024-02-29'); // ano bissexto
    expect(clampDayInMonth('2026-04', 31)).toBe('2026-04-30');
    expect(clampDayInMonth('2026-12', 10)).toBe('2026-12-10');
  });

  it('calcula janela da fatura com dia de fechamento diferente por cartão (ex: Bradesco dia 10, outro dia 30)', () => {
    expect(invoiceBinds('2026-12', 10)).toEqual(['2026-11-10', '2026-12-10']);
    expect(invoiceBinds('2026-03', 30)).toEqual(['2026-02-28', '2026-03-30']);
  });

  it('distribui parcelas futuras respeitando o dia de fechamento do cartão escolhido', () => {
    // Cartão Bradesco fechando dia 10: compra em 15/11 já entra na fatura de Dezembro; parcela 2 vai para Janeiro
    const p1 = computeInstallmentEntry('2026-11-15', 1, '2026-12', 10);
    const p2 = computeInstallmentEntry('2026-11-15', 2, '2026-12', 10);
    const p3 = computeInstallmentEntry('2026-11-15', 3, '2026-12', 10);

    expect(p1).toEqual({ spent_on: '2026-11-15', reference_month: '2026-12' });
    expect(p2).toEqual({ spent_on: '2026-12-10', reference_month: '2027-01' });
    expect(p3).toEqual({ spent_on: '2027-01-10', reference_month: '2027-02' });
  });

  it('calcula janela da fatura corretamente quando fechamento é no mês anterior ao vencimento (closingDay > dueDay)', () => {
    // Nubank fechando dia 27 e vencendo dia 03: fatura de 2026-12 cobre 27/10 a 26/11
    expect(cardInvoicePeriod('2026-12', 27, 3)).toEqual(['2026-10-27', '2026-11-27']);
    // Bradesco fechando dia 22 e vencendo dia 03: fatura de 2027-01 cobre 22/11 a 21/12
    expect(cardInvoicePeriod('2027-01', 22, 3)).toEqual(['2026-11-22', '2026-12-22']);
    // Mercado Pago fechando dia 06 e vencendo dia 10: fatura de 2026-12 cobre 06/11 a 05/12
    expect(cardInvoicePeriod('2026-12', 6, 10)).toEqual(['2026-11-06', '2026-12-06']);
  });
});

