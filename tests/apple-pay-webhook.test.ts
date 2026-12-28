import { describe, expect, it } from 'vitest';
import {
  matchAccountSlugByName,
  matchCreditCardByName,
  parseFlexibleAmountCents,
  parseFlexibleDateIso,
  parseStructuredApplePayPayload,
} from '../worker/domain/applePayWebhook';

describe('parseFlexibleAmountCents', () => {
  it('converte números e strings BR/US do Apple Pay para centavos', () => {
    expect(parseFlexibleAmountCents('R$ 101,60')).toBe(10160);
    expect(parseFlexibleAmountCents('-R$ 49,90')).toBe(4990);
    expect(parseFlexibleAmountCents('1.250,50')).toBe(125050);
    expect(parseFlexibleAmountCents('1,250.50')).toBe(125050);
    expect(parseFlexibleAmountCents('49.90')).toBe(4990);
    expect(parseFlexibleAmountCents(49.9)).toBe(4990);
    expect(parseFlexibleAmountCents(100)).toBe(10000);
    expect(parseFlexibleAmountCents('')).toBe(0);
  });
});

describe('parseFlexibleDateIso', () => {
  it('converte formatos ISO, BR e extenso PT-BR do app Atalhos (iOS)', () => {
    expect(parseFlexibleDateIso('2026-12-27')).toBe('2026-12-27');
    expect(parseFlexibleDateIso('2026-12-27T21:47:00-03:00')).toBe('2026-12-27');
    expect(parseFlexibleDateIso('27/12/2026 21:47')).toBe('2026-12-27');
    expect(parseFlexibleDateIso('27/12/26')).toBe('2026-12-27');
    expect(parseFlexibleDateIso('27 de dez. de 2026 às 21:47')).toBe('2026-12-27');
    expect(parseFlexibleDateIso('5 de janeiro de 2027')).toBe('2027-01-05');
    expect(parseFlexibleDateIso('')).toBeNull();
  });
});

describe('parseStructuredApplePayPayload', () => {
  it('interpreta payload JSON do Apple Pay no cartão Bradesco', () => {
    const res = parseStructuredApplePayPayload({
      merchant: 'BURGER KING',
      amount: 'R$ 101,60',
      card: 'Bradesco',
      payment_method: 'credit',
      date: '27 de dez. de 2026 às 21:47',
    });

    expect(res).not.toBeNull();
    expect(res!.parsed.type).toBe('expense');
    expect(res!.parsed.amount_cents).toBe(10160);
    expect(res!.parsed.title).toBe('BURGER KING');
    expect(res!.parsed.payment_method).toBe('credit');
    expect(res!.parsed.category_hint).toBe('LANCHE/ETC');
    expect(res!.cardName).toBe('Bradesco');
    expect(res!.spentOn).toBe('2026-12-27');
    expect(res!.logTitle).toBe('Apple Pay • Bradesco');
  });

  it('detecta débito quando informado no campo payment_method ou no nome do cartão', () => {
    const res = parseStructuredApplePayPayload({
      merchant: 'Posto Shell',
      amount: 85.5,
      card: 'Bradesco Débito',
    });

    expect(res).not.toBeNull();
    expect(res!.parsed.payment_method).toBe('debit');
    expect(res!.parsed.amount_cents).toBe(8550);
    expect(res!.parsed.category_hint).toBe('GASOLINA');
  });

  it('retorna null para payloads tradicionais do MacroDroid ({ title, text })', () => {
    const res = parseStructuredApplePayPayload({
      title: 'Compra no débito aprovada',
      text: 'Compra de R$ 101,60 em BURGER KING',
    });
    expect(res).toBeNull();
  });
});

describe('matchCreditCardByName & matchAccountSlugByName', () => {
  const cards = [
    { id: 1, name: 'Nubank', account_id: 'nubank' },
    { id: 2, name: 'Bradesco', account_id: 'bradesco' },
    { id: 3, name: 'Mercado Pago', account_id: 'mercado-pago' },
  ];

  const accounts = [
    { slug: 'nubank', name: 'NUBANK' },
    { slug: 'bradesco', name: 'BRADESCO' },
    { slug: 'mercado-pago', name: 'MERCADO PAGO' },
  ];

  it('vincula corretamente o cartão pelo nome enviado pelo Apple Pay', () => {
    expect(matchCreditCardByName(cards, 'Bradesco')?.id).toBe(2);
    expect(matchCreditCardByName(cards, 'Bradesco Visa Infinite')?.id).toBe(2);
    expect(matchCreditCardByName(cards, 'Cartão Mercado Pago')?.id).toBe(3);
    expect(matchCreditCardByName(cards, 'Nubank Mastercard')?.id).toBe(1);
    expect(matchCreditCardByName(cards, 'Outro Banco')).toBeUndefined();
  });

  it('vincula corretamente a conta para compras no débito e Pix com hífen/underscore', () => {
    expect(matchAccountSlugByName(accounts, 'Bradesco Débito')).toBe('bradesco');
    expect(matchAccountSlugByName(accounts, 'Mercado Pago')).toBe('mercado-pago');

    const underscoreAccounts = [
      { slug: 'nubank', name: 'NUBANK' },
      { slug: 'bradesco', name: 'BRADESCO' },
      { slug: 'mercado_pago', name: 'MERCADO PAGO' },
    ];
    expect(matchAccountSlugByName(underscoreAccounts, 'mercado-pago')).toBe('mercado_pago');
    expect(matchAccountSlugByName(underscoreAccounts, 'Mercado Pago')).toBe('mercado_pago');
    expect(matchCreditCardByName(cards, 'mercado_pago')?.id).toBe(3);
  });
});
