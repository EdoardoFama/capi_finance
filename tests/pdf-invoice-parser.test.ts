import { describe, expect, it } from 'vitest';
import {
  cleanInvoiceMerchant,
  groupTokensIntoLines,
  guessCategoryHint,
  parseInvoicePages,
  type PdfPageData,
} from '../src/pdf-invoice-parser';

function makePage(pageNumber: number, rows: Array<{ y: number; items: Array<[number, string]> }>, width = 595): PdfPageData {
  const tokens = rows.flatMap((r) => r.items.map(([x, str]) => ({ x, y: r.y, str })));
  return { pageNumber, width, lines: groupTokensIntoLines(tokens) };
}

describe('parseInvoicePages (Nubank, Mercado Pago e Bradesco)', () => {
  it('extrai fatura Nubank com datas desalinhadas, parcelas e ignora pagamentos', () => {
    const page1 = makePage(1, [
      { y: 700, items: [[138, 'Esta é a sua fatura de dezembro, no valor de R$ 150,40']] },
      { y: 650, items: [[138, 'Data de vencimento: 03 DEZ 2026']] },
      { y: 630, items: [[138, 'Período vigente: 27 OUT a 26 NOV']] },
      { y: 610, items: [[138, 'Limite total do cartão de crédito: R$ 10.000,00']] },
    ]);
    const page2 = makePage(2, [
      { y: 720, items: [[50, 'TRANSAÇÕES']] },
      { y: 690, items: [[123, '27 OUT'], [172, '•••• 1234'], [214, 'Kiwify*Curso - Parcela 9/12'], [500, 'R$ 50,00']] },
      // Simula leve desalinhamento de 2px em Y na data (real no PDF Nubank)
      { y: 672, items: [[123, '10 NOV']] },
      { y: 670, items: [[172, '•••• 1234'], [214, 'Mp *Hbomaxassin'], [500, 'R$ 39,90']] },
      { y: 645, items: [[123, '22 NOV'], [172, '•••• 1234'], [214, 'Padaria Central'], [500, 'R$ 60,50']] },
      { y: 610, items: [[119, 'Pagamentos'], [493, '-R$ 200,00']] },
      { y: 590, items: [[123, '03 NOV'], [185, 'Pagamento em 03 NOV'], [492, '−R$ 200,00']] },
    ]);

    const res = parseInvoicePages([page1, page2], 'Nubank_2026-12-03.pdf');
    expect(res.bank).toBe('nubank');
    expect(res.invoice_month).toBe('2026-12');
    expect(res.due_day).toBe(3);
    expect(res.closing_day).toBe(27);
    expect(res.limit_cents).toBe(1_000_000);
    expect(res.declared_total_cents).toBe(15_040);
    expect(res.items_total_cents).toBe(15_040);
    expect(res.items).toHaveLength(3);
    expect(res.items[0]).toMatchObject({
      spent_on: '2026-10-27',
      title: 'Kiwify - Curso',
      amount_cents: 5_000,
      installment_current: 9,
      installment_total: 12,
    });
    expect(res.items[1]).toMatchObject({
      spent_on: '2026-11-10',
      title: 'HBO Max',
      amount_cents: 3_990,
      category_hint: 'Assinaturas',
    });
  });

  it('extrai fatura Mercado Pago ignorando Movimentações na fatura e somando parcelas corretamente', () => {
    const page1 = makePage(1, [
      { y: 740, items: [[42, 'Pague sua fatura pelo app Mercado Pago']] },
      { y: 710, items: [[42, 'Vence em 10/12/2026']] },
      { y: 690, items: [[42, 'Consumos de 06/11 a 05/12 R$ 230,50']] },
      { y: 670, items: [[42, 'Limite utilizado R$ 4.000,00']] },
      { y: 650, items: [[42, 'Limite disponível R$ 6.000,00']] },
    ]);
    const page2 = makePage(2, [
      { y: 740, items: [[42, 'Movimentações na fatura']] },
      { y: 715, items: [[42, '09/11'], [94, 'Pagamento da fatura de novembro/2026'], [500, 'R$ 500,00']] },
      { y: 680, items: [[42, 'Cartão Visa [************9999]']] },
      { y: 655, items: [[42, '04/09'], [94, 'MERCADOLIVRE*LOJATESTE'], [393, 'Parcela 4 de 12'], [505, 'R$ 110,50']] },
      { y: 630, items: [[42, '15/11'], [94, 'MERCADOLIVRE*MERCADOLIVRE'], [505, 'R$ 120,00']] },
      { y: 605, items: [[40, 'Total'], [505, 'R$ 230,50']] },
    ]);

    const res = parseInvoicePages([page1, page2], 'fatura-cartao-mercado-pago-2026-12.pdf');
    expect(res.bank).toBe('mercado_pago');
    expect(res.invoice_month).toBe('2026-12');
    expect(res.due_day).toBe(10);
    expect(res.closing_day).toBe(6);
    expect(res.limit_cents).toBe(1_000_000);
    expect(res.items_total_cents).toBe(23_050);
    expect(res.items).toHaveLength(2);
    expect(res.items[0]).toMatchObject({
      spent_on: '2026-09-04',
      title: 'Mercado Livre - Lojateste',
      installment_current: 4,
      installment_total: 12,
      amount_cents: 11_050,
    });
  });

  it('extrai fatura Bradesco em 2 colunas com 2 cartões, parcelas coladas e cobranças repetidas no mesmo dia', () => {
    const page1 = makePage(1, [
      { y: 750, items: [[50, 'Banco Bradesco S/A']] },
      { y: 720, items: [[400, 'Total da fatura'], [500, 'Vencimento']] },
      { y: 700, items: [[400, 'R$ 516,26'], [500, '03/01/2027']] },
      { y: 680, items: [[400, 'Previsão de fechamento da próxima fatura: 22/01/2027']] },
      { y: 660, items: [[400, 'Limite de compras R$ 9.000,00']] },
    ]);
    const page2 = makePage(2, [
      { y: 720, items: [[45, 'Data'], [67, 'Histórico de Lançamentos'], [204, 'Cidade'], [253, 'US$'], [332, 'R$'], [365, 'Limites']] },
      { y: 700, items: [[45, '03/12'], [74, 'PAGTO. POR DEB EM C/C'], [319, '1.200,00 -']] },
      { y: 680, items: [[45, 'TITULAR TESTE'], [210, 'Cartão'], [232, '4066 XXXX XXXX 7100']] },
      // Coluna direita misturada no mesmo Y deve ser ignorada!
      { y: 660, items: [[45, '31/08'], [67, 'PARC=110LOJA EXEMPLO04/10'], [205, 'SAO PAULO'], [326, '185,00'], [364, 'Compras'], [401, 'R$ 9.000,00']] },
      { y: 640, items: [[45, '05/11'], [67, 'ITA FARMA'], [114, '02/02'], [205, 'SAO PAULO'], [329, '27,00'], [366, 'Rotativo'], [438, '14,99%']] },
      { y: 620, items: [[45, '29/11'], [67, 'PostoCentral'], [205, 'SAO PAULO'], [326, '124,46']] },
      { y: 600, items: [[45, 'Total para TITULAR TESTE'], [317, '336,46']] },
      { y: 580, items: [[45, 'TITULAR TESTE'], [210, 'Cartão'], [232, '4066 XXXX XXXX 5528']] },
      // Duas cobranças idênticas no mesmo dia devem ser preservadas
      { y: 560, items: [[45, '01/12'], [67, 'ACADEMIA REXFIT'], [205, 'SAO PAULO'], [329, '89,90']] },
      { y: 540, items: [[45, '01/12'], [67, 'ACADEMIA REXFIT'], [205, 'SAO PAULO'], [329, '89,90']] },
      { y: 520, items: [[45, 'Total para TITULAR TESTE'], [324, '179,80']] },
      { y: 500, items: [[45, 'Total da fatura em real'], [316, '516,26']] },
    ]);

    const res = parseInvoicePages([page1, page2], 'Bradesco_Fatura.pdf');
    expect(res.bank).toBe('bradesco');
    expect(res.invoice_month).toBe('2027-01');
    expect(res.closing_day).toBe(22);
    expect(res.due_day).toBe(3);
    expect(res.limit_cents).toBe(900_000);
    expect(res.declared_total_cents).toBe(51_626);
    expect(res.items_total_cents).toBe(51_626);
    expect(res.items).toHaveLength(5);
    expect(res.items[0]).toMatchObject({
      spent_on: '2026-08-31',
      title: 'Loja Exemplo',
      installment_current: 4,
      installment_total: 10,
      amount_cents: 18_500,
    });
    expect(res.items[1]).toMatchObject({
      spent_on: '2026-11-05',
      title: 'Ita Farma',
      installment_current: 2,
      installment_total: 2,
      category_hint: 'Saúde',
    });
    expect(res.items[2].title).toBe('Posto Central');
    expect(res.items[3].amount_cents).toBe(8_990);
    expect(res.items[4].amount_cents).toBe(8_990);
  });

  it('higieniza nomes de estabelecimentos e sugere categorias corretamente', () => {
    expect(cleanInvoiceMerchant('Ec *Mp*Melimais')).toBe('Meli+ (Mercado Livre)');
    expect(cleanInvoiceMerchant('SHOPEE *N7PARTS')).toBe('Shopee - N7PARTS');
    expect(guessCategoryHint('NORDESTE ATACAREJO')).toBe('Mercado');
    expect(guessCategoryHint('Posto Padre Ze')).toBe('Transporte');
    expect(guessCategoryHint('ACADEMIA REXFIT')).toBe('Saúde');
  });
});
