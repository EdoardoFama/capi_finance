import { describe, expect, it } from 'vitest';
import { groupTokensIntoLines, type PdfPageData } from '../src/pdf-invoice-parser';
import {
  cleanStatementCounterparty,
  guessStatementCategoryHint,
  parseNubankAccountCsv,
  parseNubankStatementPages,
} from '../src/statement-parser';

function makePage(
  pageNumber: number,
  rows: Array<{ y: number; items: Array<[number, string]> }>,
  width = 595.28,
): PdfPageData {
  const tokens = rows.flatMap((r) => r.items.map(([x, str]) => ({ x, y: r.y, str })));
  return { pageNumber, width, lines: groupTokensIntoLines(tokens) };
}

describe('parseNubankStatementPages & parseNubankAccountCsv', () => {
  it('extrai Extrato da Conta Nubank em PDF com múltiplas páginas, quebras de dia entre páginas e saldo final', () => {
    const page1 = makePage(1, [
      { y: 774.9, items: [[475.1, 'Titular Teste']] },
      { y: 762.4, items: [[363.2, 'CPF'], [386.5, '•••.123.456-••'], [442.1, 'Agência'], [484.1, '0001'], [508.5, 'Conta']] },
      { y: 699.2, items: [[57.0, '01 DE DEZEMBRO DE 2026'], [176.3, 'a'], [183.3, '26 DE DEZEMBRO DE 2026'], [468.9, 'VALORES EM R$']] },
      { y: 670.3, items: [[337.6, 'Saldo inicial'], [494.3, '3.005,80']] },
      { y: 650.4, items: [[337.6, 'Rendimento líquido'], [510.3, '+0,00']] },
      { y: 644.8, items: [[57.0, 'Saldo final do período']] },
      { y: 630.4, items: [[337.6, 'Total de entradas'], [492.2, '+1.604,40']] },
      { y: 624.0, items: [[57.0, 'R$ 2.922,04']] },
      { y: 610.4, items: [[337.6, 'Total de saídas'], [497.0, '-1.688,16']] },
      { y: 590.3, items: [[337.6, 'Saldo final do período'], [498.7, '2.922,04']] },
      { y: 560.7, items: [[57.0, 'Movimentações']] },
      { y: 538.8, items: [[58.0, '04 DEZ 2026'], [120.0, 'Total de entradas'], [502.7, '+ 20,00']] },
      { y: 517.8, items: [[120.0, 'Transferência Recebida'], [262.0, 'Mateus Pereira - •••.333.754-•• - NU'], [510.1, '20,00']] },
      { y: 497.8, items: [[262.0, 'PAGAMENTOS - IP (0260) Agência: 1 Conta:']] },
      { y: 477.8, items: [[262.0, '93354712-4']] },
      { y: 326.7, items: [[58.0, '12 DEZ 2026'], [120.0, 'Total de saídas'], [505.7, '- 1.688,16']] },
      { y: 108.5, items: [[57.0, 'Tem alguma dúvida? Mande uma mensagem para nosso time']] },
      { y: 52.5, items: [[516.6, '1 de 2']] },
    ]);

    // Dia 12 DEZ 2026 continua no topo da página 2 sem repetir a data na coluna esquerda
    const page2 = makePage(2, [
      { y: 780.9, items: [[475.1, 'Titular Teste']] },
      { y: 705.2, items: [[57.0, '01 DE DEZEMBRO DE 2026'], [176.3, 'a'], [183.3, '26 DE DEZEMBRO DE 2026'], [468.9, 'VALORES EM R$']] },
      { y: 673.8, items: [[120.0, 'Pagamento de boleto efetuado'], [261.8, 'CONDOMINIO DO EDIFICIO SANTA CECILIA'], [505.4, '633,00']] },
      { y: 652.8, items: [[120.0, 'Transferência enviada pelo Pix'], [261.8, 'BARATAO COMBUSTIVEIS - 41.524.064/0001-79 -'], [511.7, '92,98']] },
      { y: 632.8, items: [[261.8, 'ITAÚ UNIBANCO S.A. (0341)']] },
      { y: 600.0, items: [[120.0, 'Pagamento de fatura'], [261.8, 'Fatura Cartão Nubank'], [501.0, '930,74']] },
      { y: 575.0, items: [[120.0, 'Compra no débito'], [258.6, 'PAGUE MENOS@ 09'], [513.0, '31,44']] },
      { y: 530.0, items: [[58.0, '15 DEZ 2026'], [120.0, 'Total de entradas'], [492.5, '+ 1.584,40']] },
      { y: 509.0, items: [[120.0, 'Transferência recebida pelo Pix'], [261.7, 'EDOARDO FAMA - •••.659.137-•• - BCO SANTANDER'], [500.6, '1.584,40']] },
      { y: 451.8, items: [[57.0, 'O saldo líquido corresponde ao total de depósitos e rendimentos em conta']] },
    ]);

    const res = parseNubankStatementPages([page1, page2]);
    expect(res.source_format).toBe('pdf');
    expect(res.period_start).toBe('2026-12-01');
    expect(res.period_end).toBe('2026-12-26');
    expect(res.reference_month).toBe('2026-12');
    expect(res.initial_balance_cents).toBe(300_580);
    expect(res.closing_balance_cents).toBe(292_204);
    expect(res.declared_inflows_cents).toBe(160_440);
    expect(res.declared_expenses_cents).toBe(168_816);
    expect(res.parsed_inflows_cents).toBe(160_440);
    expect(res.parsed_expenses_cents).toBe(168_816);
    expect(res.items).toHaveLength(6);

    expect(res.items[0]).toMatchObject({
      date: '2026-12-04',
      kind: 'inflow',
      amount_cents: 2_000,
    });
    expect(res.items[1]).toMatchObject({
      date: '2026-12-12',
      kind: 'expense',
      payment_method: 'debit',
      amount_cents: 63_300,
      category_hint: 'Condomínio',
    });
    expect(res.items[2]).toMatchObject({
      date: '2026-12-12',
      kind: 'expense',
      payment_method: 'pix',
      amount_cents: 9_298,
      category_hint: 'Gasolina',
    });
    // Pagamento de fatura recebe auto_skip_reason para não duplicar por padrão
    expect(res.items[3]).toMatchObject({
      date: '2026-12-12',
      kind: 'expense',
      amount_cents: 93_074,
    });
    expect(res.items[3].auto_skip_reason).toContain('Pagamento de fatura');

    expect(res.items[4]).toMatchObject({
      date: '2026-12-12',
      kind: 'expense',
      payment_method: 'debit',
      title: 'Pague Menos',
      amount_cents: 3_144,
      category_hint: 'Farmácia',
    });
  });

  it('extrai Extrato CSV da conta Nubank separando entradas, Pix, boletos e débito', () => {
    const csv = [
      'Data,Valor,Identificador,Descrição',
      '04/12/2026,20.00,id-1,Transferência Recebida - Mateus Pereira de Brito - •••.333.754-•• - NU PAGAMENTOS',
      '08/12/2026,-92.98,id-2,Transferência enviada pelo Pix - BARATAO COMBUSTIVEIS - 41.524.064/0001-79 - ITAÚ UNIBANCO',
      '21/12/2026,-420.35,id-3,Pagamento de boleto efetuado - SUHAI SEGURADORA SA',
      '26/12/2026,-101.60,id-4,Compra no débito - BURGER KING',
    ].join('\n');

    const res = parseNubankAccountCsv(csv);
    expect(res.source_format).toBe('csv');
    expect(res.period_start).toBe('2026-12-04');
    expect(res.period_end).toBe('2026-12-26');
    expect(res.parsed_inflows_cents).toBe(2_000);
    expect(res.parsed_expenses_cents).toBe(61_493);
    expect(res.items).toHaveLength(4);
    expect(res.items[1]).toMatchObject({
      kind: 'expense',
      payment_method: 'pix',
      category_hint: 'Gasolina',
      amount_cents: 9_298,
    });
    expect(res.items[2]).toMatchObject({
      kind: 'expense',
      payment_method: 'debit',
      category_hint: 'Moto',
      amount_cents: 42_035,
    });
    expect(res.items[3]).toMatchObject({
      kind: 'expense',
      payment_method: 'debit',
      title: 'Burger King',
      category_hint: 'Lanche',
      amount_cents: 10_160,
    });
  });

  it('limpa contrapartes com sufixos de loja/CNPJ8 e sugere categorias precisas', () => {
    expect(cleanStatementCounterparty('22844544MariaJose', 'Compra no débito', 'expense').title).toBe('Maria Jose');
    expect(cleanStatementCounterparty('PAGUE MENOS@        09', 'Compra no débito', 'expense').title).toBe('Pague Menos');
    expect(guessStatementCategoryHint('SUPER BOX UNIAO')).toBe('Feira');
    expect(guessStatementCategoryHint('POSTO CATOLE')).toBe('Gasolina');
    expect(guessStatementCategoryHint('SUBWAY PARTAGE SHOPPIN')).toBe('Lanche');
  });
});
