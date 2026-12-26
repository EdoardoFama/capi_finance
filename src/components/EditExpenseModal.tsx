import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  api,
  getCreditCards,
  type AccountId,
  type Category,
  type CreditCardItem,
  type Expense,
  type PaymentMethod,
  type UserAccount,
  ACCOUNT_DEFINITIONS,
} from '../api';
import { formatBRL, formatCurrencyInput, monthLabel, parseBRL, shiftMonth } from '../format';
import { useToast } from '../context';
import { AutocompleteInput, CustomSelect, Modal, openNativePicker } from './ui';
import { useExpenseSuggestions } from '../suggestions';

type Props = {
  expense: Expense | null;
  categories: Category[];
  isOpen: boolean;
  onClose: () => void;
  onSaved: () => void;
};

export default function EditExpenseModal({ expense, categories, isOpen, onClose, onSaved }: Props) {
  const toast = useToast();

  if (!isOpen || !expense) return null;

  return <EditExpenseForm expense={expense} categories={categories} onClose={onClose} onSaved={onSaved} toast={toast} />;
}

function EditExpenseForm({
  expense,
  categories,
  onClose,
  onSaved,
  toast,
}: {
  expense: Expense;
  categories: Category[];
  onClose: () => void;
  onSaved: () => void;
  toast: ReturnType<typeof useToast>;
}) {
  const [title, setTitle] = useState(expense.title || '');
  const [amount, setAmount] = useState((expense.amount_cents / 100).toFixed(2).replace('.', ','));
  const [categoryId, setCategoryId] = useState<number>(expense.category_id);
  const [spentOn, setSpentOn] = useState(expense.spent_on);
  const [referenceMonth, setReferenceMonth] = useState(
    expense.reference_month || expense.spent_on.slice(0, 7),
  );
  const [accountId, setAccountId] = useState<AccountId>(expense.account_id || 'nubank');
  const [creditCardId, setCreditCardId] = useState<number | null>(expense.credit_card_id ?? null);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(expense.payment_method || 'debit');
  const initialInstallments = Math.max(1, Number(expense.installment_total || 1));
  const [installments, setInstallments] = useState<number>(initialInstallments);
  const [description, setDescription] = useState(expense.description || '');
  const [allInstallments, setAllInstallments] = useState(false);
  const [saving, setSaving] = useState(false);
  const [userAccounts, setUserAccounts] = useState<UserAccount[]>([]);
  const [creditCards, setCreditCards] = useState<CreditCardItem[]>([]);
  const {
    titles: savedTitles,
    descriptions: savedDescriptions,
    rememberExpense,
    forget: forgetSuggestion,
  } = useExpenseSuggestions();

  useEffect(() => {
    let active = true;
    Promise.all([
      api<UserAccount[]>('/accounts').catch(() => []),
      getCreditCards().catch(() => []),
    ]).then(([accs, cards]) => {
      if (!active) return;
      setUserAccounts(accs);
      setCreditCards(cards);
      if (cards.length > 0 && !expense.credit_card_id) {
        const matched = cards.find((c) => c.account_id === expense.account_id);
        setCreditCardId((matched ?? cards[0]).id);
      }
    });
    return () => {
      active = false;
    };
  }, [expense.account_id, expense.credit_card_id]);

  const accountOptions = useMemo(() => {
    if (userAccounts.length > 0) {
      return userAccounts.map((a) => ({
        id: a.slug,
        label: a.name,
        color: a.color || '#10b981',
      }));
    }
    return ACCOUNT_DEFINITIONS.map((a) => ({
      id: a.id,
      label: a.tag,
      color: a.color,
    }));
  }, [userAccounts]);

  const selectedCard = useMemo(
    () => creditCards.find((c) => c.id === creditCardId) ?? creditCards[0] ?? null,
    [creditCards, creditCardId],
  );

  const isReparceling =
    paymentMethod === 'credit'
      ? installments !== initialInstallments
      : initialInstallments > 1;

  function handleAccountChange(acc: AccountId) {
    setAccountId(acc);
    const matchedCard = creditCards.find((c) => c.account_id === acc);
    if (matchedCard) {
      setCreditCardId(matchedCard.id);
    }
  }

  function handleCreditCardChange(cardId: number) {
    setCreditCardId(cardId);
    const card = creditCards.find((c) => c.id === cardId);
    if (card && accountOptions.some((a) => a.id === card.account_id)) {
      setAccountId(card.account_id);
    }
  }

  function handlePaymentMethodChange(method: PaymentMethod) {
    setPaymentMethod(method);
    if (method === 'credit') {
      if (!creditCardId && creditCards.length > 0) {
        const matched = creditCards.find((c) => c.account_id === accountId);
        setCreditCardId((matched ?? creditCards[0]).id);
      }
    } else {
      setInstallments(1);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const cents = parseBRL(amount);
    if (!cents || cents <= 0) return toast('Informe um valor válido', 'error');
    if (!title.trim()) return toast('Informe o título do lançamento', 'error');
    if (!categoryId) return toast('Selecione uma categoria', 'error');
    if (!spentOn) return toast('Informe a data', 'error');

    setSaving(true);
    try {
      const targetInstallments = paymentMethod === 'credit' ? installments : 1;
      const effectiveCardId =
        paymentMethod === 'credit' ? (selectedCard?.id ?? creditCardId ?? null) : null;
      const effectiveAccountId =
        paymentMethod === 'credit' && selectedCard ? selectedCard.account_id : accountId;

      await api(`/expenses/${expense.id}?all_installments=${allInstallments}`, {
        method: 'PUT',
        body: {
          title: title.trim(),
          amount_cents: cents,
          category_id: categoryId,
          spent_on: spentOn,
          reference_month: referenceMonth,
          account_id: effectiveAccountId,
          credit_card_id: effectiveCardId,
          payment_method: paymentMethod,
          installments: targetInstallments,
          description: description.trim(),
        },
      });

      rememberExpense({ title: title.trim(), description: description.trim() });
      toast(
        isReparceling && targetInstallments > 1
          ? `Parcelamento atualizado para ${targetInstallments}x nas faturas!`
          : 'Lançamento atualizado com sucesso!',
      );
      onSaved();
      onClose();
    } catch (err) {
      toast((err as Error).message || 'Falha ao atualizar', 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal isOpen={true} onClose={onClose} maxWidth="max-w-lg" className="overflow-y-auto max-h-[90vh]">
      <div className="flex items-center justify-between border-b border-zinc-900 pb-3">
        <div>
          <h3 className="text-lg font-bold text-white">Editar Lançamento</h3>
          {expense.installment_total > 1 && (
            <p className="text-xs text-purple-400 font-medium">
              Parcela {expense.installment_current} de {expense.installment_total}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1 text-zinc-500 hover:bg-zinc-900 hover:text-white"
        >
          ✕
        </button>
      </div>

      <form onSubmit={handleSubmit} className="mt-4 space-y-4">
        {/* Título */}
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-zinc-400 mb-1">
            Título / Nome
          </label>
          <AutocompleteInput
            value={title}
            onValueChange={setTitle}
            suggestions={savedTitles}
            onRemoveSuggestion={(val) => forgetSuggestion('titles', val)}
            placeholder="Ex: Compra do Mês, Supermercado..."
            maxLength={120}
            required
            className="!px-3 !py-2 !text-sm !border-zinc-800"
          />
        </div>

        {/* Valor e Data */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-zinc-400 mb-1">
              Valor (R$)
            </label>
            <input
              type="text"
              value={amount}
              onChange={(e) => setAmount(formatCurrencyInput(e.target.value))}
              placeholder="0,00"
              required
              className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-600 outline-none focus:border-emerald-500/60"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-zinc-400 mb-1">
              Data Real
            </label>
            <input
              type="date"
              value={spentOn}
              onClick={(e) => openNativePicker(e.currentTarget)}
              onChange={(e) => setSpentOn(e.target.value)}
              required
              className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-emerald-500/60"
            />
          </div>
        </div>

        {/* Mês de Referência (Orçamento / Categorias) */}
        {(() => {
          const baseYM = spentOn ? spentOn.slice(0, 7) : referenceMonth;
          const nextYM = shiftMonth(baseYM, 1);
          return (
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Mês de Referência (Orçamento / Categorias)
                </label>
                <input
                  type="month"
                  value={referenceMonth}
                  onClick={(e) => openNativePicker(e.currentTarget)}
                  onChange={(e) => e.target.value && setReferenceMonth(e.target.value)}
                  className="rounded-lg border border-zinc-700 bg-zinc-950 px-2 py-1 text-xs text-zinc-100 outline-none focus:border-emerald-500/60"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setReferenceMonth(baseYM)}
                  className={`rounded-lg border px-2.5 py-1.5 text-xs font-bold capitalize transition ${
                    referenceMonth === baseYM
                      ? 'border-emerald-500/60 bg-emerald-500/20 text-emerald-300'
                      : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  Mês da data • {monthLabel(baseYM)}
                </button>
                <button
                  type="button"
                  onClick={() => setReferenceMonth(nextYM)}
                  className={`rounded-lg border px-2.5 py-1.5 text-xs font-bold capitalize transition ${
                    referenceMonth === nextYM
                      ? 'border-purple-500/60 bg-purple-500/20 text-purple-300'
                      : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  Próximo mês • {monthLabel(nextYM)}
                </button>
              </div>
            </div>
          );
        })()}

        {/* Categoria */}
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-zinc-400 mb-1">
            Categoria
          </label>
          <CustomSelect
            value={String(categoryId)}
            onChange={(val) => setCategoryId(Number(val))}
            options={categories.map((c) => ({
              value: String(c.id),
              label: c.name,
            }))}
            searchPlaceholder="Pesquisar categoria..."
          />
        </div>

        {/* Conta de Pagamento (dinâmica com as contas do usuário) */}
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-zinc-400 mb-1.5">
            Conta / Carteira
          </label>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {accountOptions.map((acc) => {
              const active = accountId === acc.id;
              return (
                <button
                  key={acc.id}
                  type="button"
                  onClick={() => handleAccountChange(acc.id)}
                  className={`flex items-center gap-1.5 rounded-xl border px-2.5 py-2 text-left text-xs font-semibold transition ${
                    active
                      ? 'bg-zinc-800 text-white'
                      : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
                  }`}
                  style={
                    active
                      ? { borderColor: acc.color, boxShadow: `0 0 0 1px ${acc.color}66` }
                      : undefined
                  }
                >
                  <span
                    className="h-2 w-2 rounded-full shrink-0"
                    style={{ backgroundColor: acc.color }}
                  />
                  <span className="truncate">{acc.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Forma de Pagamento */}
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-zinc-400 mb-1.5">
            Forma de Pagamento
          </label>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {(
              [
                { id: 'credit', label: 'Crédito', activeCls: 'border-purple-500/60 bg-purple-500/20 text-purple-200 ring-1 ring-purple-500' },
                { id: 'debit', label: 'Débito', activeCls: 'border-emerald-500/60 bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-500' },
                { id: 'pix', label: 'Pix', activeCls: 'border-teal-500/60 bg-teal-500/20 text-teal-200 ring-1 ring-teal-500' },
                { id: 'voucher', label: 'Benefício', activeCls: 'border-amber-500/60 bg-amber-500/20 text-amber-200 ring-1 ring-amber-500' },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => handlePaymentMethodChange(m.id)}
                className={`rounded-xl border p-2 text-center text-xs font-semibold transition ${
                  paymentMethod === m.id
                    ? m.activeCls
                    : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        {/* Cartão de Crédito (quando paymentMethod = 'credit') */}
        {paymentMethod === 'credit' && creditCards.length > 0 && (
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-purple-300 mb-1.5">
              💳 Cartão de Crédito
            </label>
            <div className="grid grid-cols-2 gap-2">
              {creditCards.map((card) => {
                const isCardActive = (selectedCard?.id ?? creditCardId) === card.id;
                return (
                  <button
                    key={card.id}
                    type="button"
                    onClick={() => handleCreditCardChange(card.id)}
                    className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs transition ${
                      isCardActive
                        ? 'bg-zinc-900 text-white'
                        : 'border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:text-zinc-200'
                    }`}
                    style={
                      isCardActive
                        ? { borderColor: card.color, boxShadow: `0 0 0 1px ${card.color}66` }
                        : undefined
                    }
                  >
                    <span className="flex items-center gap-1.5 min-w-0 font-bold">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: card.color }}
                      />
                      <span className="truncate">{card.name}</span>
                    </span>
                    <span className="text-[10px] text-zinc-500 shrink-0">
                      Dia {card.closing_day}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Parcelamento (apenas no Crédito) */}
        {paymentMethod === 'credit' && (() => {
          const parsedCents = parseBRL(amount) || 0;
          const cardClosingDay = selectedCard?.closing_day ?? 21;
          const day = spentOn ? Number(spentOn.slice(8, 10)) : 1;
          const spentYM = spentOn ? spentOn.slice(0, 7) : referenceMonth;
          const firstInvoiceYM = day >= cardClosingDay ? shiftMonth(spentYM, 1) : spentYM;
          const lastInvoiceYM = shiftMonth(firstInvoiceYM, installments - 1);
          const perInstallmentCents =
            initialInstallments === 1 && installments > 1
              ? Math.floor(parsedCents / installments)
              : parsedCents;
          const quickOptions = [1, 2, 3, 4, 6, 10, 12];
          const selectOptions = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 15, 18, 24];
          if (!selectOptions.includes(installments)) {
            selectOptions.push(installments);
            selectOptions.sort((a, b) => a - b);
          }

          return (
            <div className="rounded-xl border border-purple-500/30 bg-purple-500/5 p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <label className="block text-xs font-semibold uppercase tracking-wider text-purple-300">
                  Parcelamento no Cartão
                </label>
                <select
                  value={installments}
                  onChange={(e) => setInstallments(Number(e.target.value))}
                  className="rounded-lg border border-purple-500/40 bg-zinc-950 px-2.5 py-1 text-xs font-semibold text-purple-200 outline-none focus:border-purple-400"
                >
                  {selectOptions.map((n) => (
                    <option key={n} value={n}>
                      {n === 1 ? '1x (À vista)' : `${n}x sem juros`}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-7 gap-1.5">
                {quickOptions.map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setInstallments(n)}
                    className={`rounded-lg border py-1 text-xs font-bold transition ${
                      installments === n
                        ? 'border-purple-400 bg-purple-500/30 text-purple-100'
                        : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {n}x
                  </button>
                ))}
              </div>

              {installments > 1 && initialInstallments === 1 && parsedCents > 0 && (
                <p className="text-xs text-purple-200/90 leading-relaxed">
                  Vai dividir <strong>{formatBRL(parsedCents)}</strong> em{' '}
                  <strong>{installments}x de {formatBRL(perInstallmentCents)}</strong> • Faturas:{' '}
                  <span className="capitalize">{monthLabel(firstInvoiceYM)}</span> até{' '}
                  <span className="capitalize">{monthLabel(lastInvoiceYM)}</span>.
                </p>
              )}

              {initialInstallments > 1 && installments !== initialInstallments && (
                <p className="text-xs text-amber-300/90 leading-relaxed">
                  {installments === 1
                    ? `As ${initialInstallments} parcelas serão unificadas em 1 lançamento à vista na fatura de `
                    : `O valor total das ${initialInstallments} parcelas será redistribuído em ${installments}x nas faturas de `}
                  <span className="capitalize font-semibold">{monthLabel(firstInvoiceYM)}</span>
                  {installments > 1 && (
                    <>
                      {' '}até <span className="capitalize font-semibold">{monthLabel(lastInvoiceYM)}</span>
                    </>
                  )}
                  .
                </p>
              )}
            </div>
          );
        })()}

        {/* Observação */}
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-zinc-400 mb-1">
            Observação (Opcional)
          </label>
          <AutocompleteInput
            value={description}
            onValueChange={setDescription}
            suggestions={savedDescriptions}
            onRemoveSuggestion={(val) => forgetSuggestion('descriptions', val)}
            placeholder="Ex: Detalhe sobre o gasto..."
            maxLength={200}
            className="!px-3 !py-2 !text-sm !border-zinc-800"
          />
        </div>

        {/* Opção para parcelas em lote */}
        {expense.installment_total > 1 && !isReparceling && (
          <div className="rounded-xl border border-purple-500/30 bg-purple-500/10 p-3">
            <label className="flex items-center gap-2 cursor-pointer text-xs text-purple-200">
              <input
                type="checkbox"
                checked={allInstallments}
                onChange={(e) => setAllInstallments(e.target.checked)}
                className="h-4 w-4 rounded border-zinc-700 bg-zinc-900 text-purple-600 focus:ring-purple-500"
              />
              <span>
                Aplicar título, categoria, conta e cartão em <strong>todas as {expense.installment_total} parcelas</strong>
              </span>
            </label>
          </div>
        )}

        {/* Ações */}
        <div className="flex justify-end gap-2 pt-2 border-t border-zinc-900">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded-xl border border-zinc-800 px-4 py-2 text-sm font-semibold text-zinc-400 hover:bg-zinc-900 hover:text-white transition"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={saving}
            className="rounded-xl bg-emerald-400 px-5 py-2 text-sm font-bold text-black hover:bg-emerald-300 transition disabled:opacity-50"
          >
            {saving ? 'Salvando...' : 'Salvar Alterações'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
