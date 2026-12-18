import { describe, expect, it } from 'vitest';
import {
  deriveAutoRulePattern,
  matchWebhookRule,
  normalizeRulePattern,
} from '../worker/domain/webhookRules';

describe('deriveAutoRulePattern', () => {
  it('limpa sufixos de filial, @, * e números finais do Nubank', () => {
    expect(deriveAutoRulePattern('PAGUE MENOS@ 09')).toBe('PAGUE MENOS');
    expect(deriveAutoRulePattern('Assai Atacadista Lj305')).toBe('ASSAI ATACADISTA');
    expect(deriveAutoRulePattern('AMAZONMKTPLC*VITALCORP')).toBe('AMAZONMKTPLC');
    expect(deriveAutoRulePattern('MERCADOLIVRE*MERCADOLI')).toBe('MERCADOLIVRE');
    expect(deriveAutoRulePattern('POSTO SHELL 04')).toBe('POSTO SHELL');
  });

  it('normaliza espaços e maiúsculas', () => {
    expect(normalizeRulePattern('  pague   menos  ')).toBe('PAGUE MENOS');
  });
});

describe('matchWebhookRule', () => {
  const rules = [
    { id: 1, pattern: 'AMAZON', target_title: 'Amazon', category_id: 10 },
    { id: 2, pattern: 'AMAZON BR', target_title: 'Amazon Feira', category_id: 20 },
    { id: 3, pattern: 'PAGUE MENOS', target_title: 'Pague Menos', category_id: 30 },
  ];

  it('encontra regra case-insensitive e sem acento', () => {
    const matched = matchWebhookRule('PAGUE MENOS@ 09', 'Compra aprovada', rules);
    expect(matched?.id).toBe(3);
    expect(matched?.target_title).toBe('Pague Menos');
    expect(matched?.category_id).toBe(30);
  });

  it('prioriza padrão mais específico (mais longo) primeiro', () => {
    const matched = matchWebhookRule('AMAZON BR *Amazon BR', '', rules);
    expect(matched?.id).toBe(2);
    expect(matched?.target_title).toBe('Amazon Feira');
  });

  it('faz fallback no corpo da notificação quando título não bate', () => {
    const matched = matchWebhookRule('Compra Nubank', 'Compra aprovada em Pague Menos 09', rules);
    expect(matched?.id).toBe(3);
  });

  it('retorna null quando nenhuma regra corresponde', () => {
    expect(matchWebhookRule('Padaria Central', 'Compra de R$ 15,00', rules)).toBeNull();
  });
});
