import { describe, expect, it } from 'vitest';
import {
  cleanEstablishmentName,
  parseBrlCents,
  parseNubankNotification,
  resolveCategoryHint,
} from '../worker/nubank-parser';
import { parseWebhookPayload } from '../worker/domain/webhookPayload';
import { findBestUserCategory } from '../worker/routes/webhooks';

describe('parseBrlCents', () => {
  it('converte valores em formato brasileiro e decimal para centavos', () => {
    expect(parseBrlCents('R$ 1.234,56')).toBe(123456);
    expect(parseBrlCents('120,00')).toBe(12000);
    expect(parseBrlCents('45.50')).toBe(4550);
    expect(parseBrlCents('R$ 80')).toBe(8000);
    expect(parseBrlCents('')).toBe(0);
  });
});

describe('cleanEstablishmentName', () => {
  it('remove sufixos de cartão virtual, final e modalidade', () => {
    expect(cleanEstablishmentName('Assaí Atacadista para o cartão virtual com final 4821')).toBe(
      'Assaí Atacadista',
    );
    expect(cleanEstablishmentName('Drogasil no crédito')).toBe('Drogasil');
    expect(cleanEstablishmentName('  Uber Trip com final 1234.  ')).toBe('Uber Trip');
  });
});

describe('parseNubankNotification', () => {
  it('identifica compra à vista no crédito com limpeza de estabelecimento e categoria', () => {
    const res = parseNubankNotification(
      'Compra aprovada',
      'Compra de R$ 154,90 aprovada em Assaí Atacadista com o cartão final 4821.',
    );
    expect(res.type).toBe('expense');
    expect(res.amount_cents).toBe(15490);
    expect(res.payment_method).toBe('credit');
    expect(res.installments).toBe(1);
    expect(res.title).toBe('Assaí Atacadista');
    expect(res.category_hint).toBe('FEIRA');
  });

  it('identifica compra parcelada no crédito (ex: em 6x)', () => {
    const res = parseNubankNotification(
      'Compra no crédito aprovada',
      'Compra de R$ 600,00 em 6x aprovada em Drogasil para o cartão virtual final 9012.',
    );
    expect(res.type).toBe('expense');
    expect(res.amount_cents).toBe(60000);
    expect(res.payment_method).toBe('credit');
    expect(res.installments).toBe(6);
    expect(res.title).toBe('Drogasil');
    expect(res.category_hint).toBe('FARMÁCIA');
  });

  it('identifica compra no débito', () => {
    const res = parseNubankNotification(
      'Compra no débito aprovada',
      'Compra de R$ 35,00 aprovada em Posto Shell no débito.',
    );
    expect(res.type).toBe('expense');
    expect(res.amount_cents).toBe(3500);
    expect(res.payment_method).toBe('debit');
    expect(res.category_hint).toBe('GASOLINA');
  });

  it('identifica compra no débito no formato curto do Android (sem "aprovada" no corpo)', () => {
    const res = parseNubankNotification(
      'Compra no débito aprovada',
      'Compra de R$ 101,60 em BURGER KING',
    );
    expect(res.type).toBe('expense');
    expect(res.amount_cents).toBe(10160);
    expect(res.payment_method).toBe('debit');
    expect(res.installments).toBe(1);
    expect(res.title).toBe('BURGER KING');
    expect(res.category_hint).toBe('LANCHE/ETC');
  });

  it('identifica Pix enviado como despesa', () => {
    const res = parseNubankNotification(
      'Transferência realizada',
      'Você transferiu R$ 120,00 para Barbearia Prime via Pix.',
    );
    expect(res.type).toBe('expense');
    expect(res.amount_cents).toBe(12000);
    expect(res.payment_method).toBe('pix');
    expect(res.title).toBe('Barbearia Prime');
    expect(res.category_hint).toBe('CABELO-F');
  });

  it('identifica Pix recebido como entrada (inflow)', () => {
    const res = parseNubankNotification(
      'Transferência recebida',
      'Você recebeu uma transferência de Maria Silva no valor de R$ 250,00.',
    );
    expect(res.type).toBe('inflow');
    expect(res.amount_cents).toBe(25000);
    expect(res.payment_method).toBe('pix');
    expect(res.title).toContain('Maria Silva');
  });

  it('identifica Pix enviado e recebido de Bradesco e Mercado Pago', () => {
    const bradescoSent = parseNubankNotification(
      'Bradesco',
      'Você fez um Pix de R$ 75,00 para Padaria Central.',
    );
    expect(bradescoSent.type).toBe('expense');
    expect(bradescoSent.amount_cents).toBe(7500);
    expect(bradescoSent.payment_method).toBe('pix');
    expect(bradescoSent.title).toBe('Padaria Central');

    const mpReceived = parseNubankNotification(
      'Mercado Pago',
      'Você recebeu um Pix de R$ 180,00 de João Pereira.',
    );
    expect(mpReceived.type).toBe('inflow');
    expect(mpReceived.amount_cents).toBe(18000);
    expect(mpReceived.payment_method).toBe('pix');
  });

  it('identifica estorno/reembolso automático', () => {
    const res = parseNubankNotification(
      'Estorno recebido',
      'Sua compra em Amazon BR no valor de R$ 89,90 foi estornada.',
    );
    expect(res.type).toBe('refund');
    expect(res.amount_cents).toBe(8990);
  });

  it('ignora compras negadas, avisos de fatura, promoções e transferências próprias', () => {
    expect(
      parseNubankNotification(
        'Compra negada',
        'Tentativa de compra de R$ 200,00 em Loja X negada por limite insuficiente.',
      ).type,
    ).toBe('ignore');

    expect(
      parseNubankNotification('Fatura fechada', 'Sua fatura de R$ 2.500,00 fechou hoje.').type,
    ).toBe('ignore');

    expect(
      parseNubankNotification('Oferta especial', 'Ganhe R$ 50,00 de cashback no Nu Shopping!').type,
    ).toBe('ignore');

    expect(
      parseNubankNotification(
        'Pix enviado',
        'Você transferiu R$ 500,00 entre suas contas de mesma titularidade.',
      ).type,
    ).toBe('ignore');
  });

  it('resolve hints de categoria corretamente', () => {
    expect(resolveCategoryHint('iFood Restaurante')).toBe('LANCHE/ETC');
    expect(resolveCategoryHint('Bobs Center Norte')).toBe('LANCHE/ETC');
    expect(resolveCategoryHint('BarCentral')).toBe('LANCHE/ETC');
    expect(resolveCategoryHint('Barbearia Prime')).toBe('CABELO-F');
    expect(resolveCategoryHint('Nivi Acessorios')).toBe('ROUPAS');
    expect(resolveCategoryHint('Uber Trip')).toBe('CARRO');
    expect(resolveCategoryHint('Steam Games')).toBe('JOGOS');
    expect(resolveCategoryHint('Loja Desconhecida XYZ')).toBe('OUTROS');
  });

  it('identifica pagamento aprovado via NuPay (ex: Uber no crédito)', () => {
    const res = parseNubankNotification(
      'Pagamento com NuPay aprovado',
      'R$ 50,96 em 1x no crédito sem juros com NuPay APROVADO em Uber.',
    );
    expect(res.type).toBe('expense');
    expect(res.amount_cents).toBe(5096);
    expect(res.payment_method).toBe('credit');
    expect(res.installments).toBe(1);
    expect(res.title).toBe('Uber');
    expect(res.category_hint).toBe('CARRO');
  });

  it('identifica destinatário em Pix enviado do Bradesco usando "pra" e filtra mesma titularidade pelo nome do usuário', () => {
    const thirdParty = parseNubankNotification(
      'Pix enviado',
      'Você enviou um Pix de R$ 45,00 pra Pedro Silva Oliveira',
      'JOAO CARLOS SILVA DE SOUZA',
    );
    expect(thirdParty.type).toBe('expense');
    expect(thirdParty.amount_cents).toBe(4500);
    expect(thirdParty.payment_method).toBe('pix');
    expect(thirdParty.title).toBe('Pedro Silva Oliveira');

    const selfPix = parseNubankNotification(
      'Pix enviado',
      'Você enviou um Pix de R$ 0,01 pra Joao Carlos Silva de Souza',
      'JOAO CARLOS SILVA DE SOUZA',
    );
    expect(selfPix.type).toBe('ignore');
  });

  it('limpa corretamente nome do estabelecimento em estornos e Pix recebido sem remetente', () => {
    const refundUber = parseNubankNotification(
      'Estorno',
      'A compra em Uber no valor de R$ 19,34 foi estornada.',
    );
    expect(refundUber.type).toBe('refund');
    expect(refundUber.amount_cents).toBe(1934);
    expect(refundUber.title).toBe('Uber');

    const anonInflow = parseNubankNotification(
      'Transferência recebida',
      'Recebemos sua transferência de R$\u00a00,01.',
    );
    expect(anonInflow.type).toBe('inflow');
    expect(anonInflow.amount_cents).toBe(1);
    expect(anonInflow.title).toBe('Pix Recebido');
    expect(anonInflow.description).toBe('Recebimento automático via Pix');
  });
});

describe('findBestUserCategory', () => {
  const uncleCategories = [
    { id: 107, name: 'Academia' },
    { id: 92, name: 'Carro' },
    { id: 102, name: 'Feira' },
    { id: 109, name: 'Farmácia' },
    { id: 116, name: 'Lanche' },
    { id: 110, name: 'Outro' },
    { id: 108, name: 'Roupas' },
    { id: 113, name: 'Streaming' },
    { id: 111, name: 'Uber' },
  ];

  it('usa "Outro" (singular) como fallback em vez de cair na primeira categoria alfabética ("Academia")', () => {
    expect(findBestUserCategory(uncleCategories, 'OUTROS', 'Loja Desconhecida')?.name).toBe('Outro');
    expect(findBestUserCategory(uncleCategories, undefined, 'Destinatário Pix')?.name).toBe('Outro');
  });

  it('prioriza "Uber", "Lanche" e "Streaming" quando o usuário possui essas categorias', () => {
    expect(findBestUserCategory(uncleCategories, 'CARRO', 'Uber')?.name).toBe('Uber');
    expect(findBestUserCategory(uncleCategories, 'CARRO', 'Estacionamento Shopping')?.name).toBe('Carro');
    expect(findBestUserCategory(uncleCategories, 'LANCHE/ETC', 'Bobs Center Norte')?.name).toBe('Lanche');
    expect(findBestUserCategory(uncleCategories, 'ASSINATURAS', 'Netflix')?.name).toBe('Streaming');
  });
});

describe('parseWebhookPayload', () => {
  it('faz parse de JSON válido padrão do MacroDroid', () => {
    const res = parseWebhookPayload(
      JSON.stringify({
        title: 'Compra no débito aprovada',
        text: 'Compra de R$ 101,60 em BURGER KING',
      }),
      'application/json',
    );
    expect(res.title).toBe('Compra no débito aprovada');
    expect(res.text).toBe('Compra de R$ 101,60 em BURGER KING');
  });

  it('recupera JSON do MacroDroid com quebra de linha literal dentro da string', () => {
    const raw = '{\n  "title": "Compra no débito aprovada",\n  "text": "Compra de R$ 101,60\nem BURGER KING"\n}';
    const res = parseWebhookPayload(raw, 'application/json');
    expect(res.title).toBe('Compra no débito aprovada');
    expect(res.text).toContain('R$ 101,60');
    expect(res.text).toContain('BURGER KING');
  });

  it('recupera JSON do MacroDroid com aspas duplas não escapadas no nome do estabelecimento', () => {
    const raw = '{"title": "Compra aprovada", "text": "Compra de R$ 45,00 em BAR "DO ZÉ" no crédito"}';
    const res = parseWebhookPayload(raw, 'application/json');
    expect(res.title).toBe('Compra aprovada');
    expect(res.text).toContain('R$ 45,00');
    expect(res.text).toContain('BAR "DO ZÉ"');
  });

  it('aceita payload form-urlencoded e fallback via query string', () => {
    const form = parseWebhookPayload(
      'title=Compra+no+d%C3%A9bito+aprovada&text=Compra+de+R%24+50%2C00+em+PADARIA',
      'application/x-www-form-urlencoded',
    );
    expect(form.title).toBe('Compra no débito aprovada');
    expect(form.text).toBe('Compra de R$ 50,00 em PADARIA');

    const queryOnly = parseWebhookPayload('', '', {
      title: 'Compra aprovada',
      text: 'Compra de R$ 20,00 em MERCADO',
    });
    expect(queryOnly.title).toBe('Compra aprovada');
    expect(queryOnly.text).toBe('Compra de R$ 20,00 em MERCADO');
  });
});
