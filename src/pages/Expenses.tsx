import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  api,
  enqueueOfflineExpense,
  getCategoryIcon,
  playSuccessSound,
  type Dashboard,
  type Expense,
  type Inflow,
  type PaymentMethod,
  type AccountId,
  ACCOUNT_DEFINITIONS,
} from '../api';
import { useMonth, useToast, useConfirm, useConfirmChoice, useViewMode } from '../context';
import { dayLabel, formatBRL, formatCurrencyInput, monthLabel, parseBRL, percent, shiftMonth, todayISO } from '../format';
import {
  AutocompleteInput,
  Card,
  CollapseButton,
  CollapsibleContent,
  IconEdit,
  IconPlus,
  IconTrash,
  Input,
  Modal,
  MonthPicker,
  PageTitle,
  ProgressBar,
  Spinner,
  textColor,
  useCollapsible,
} from '../components/ui';
import EditExpenseModal from '../components/EditExpenseModal';
import EditInflowModal from '../components/EditInflowModal';
import { markPendingCeilingCheck, notifyCeilingAlerts } from '../notifications';
import { useExpenseSuggestions } from '../suggestions';

type EntryType = 'expense' | 'inflow';

const QUICK_INFLOW_SUGGESTIONS = [
  'Salário',
  'Adiantamento',
  'Vale Alimentação',
  'Vale Refeição',
  'Pix Recebido',
  'Rendimento',
  'Freelance / Bico',
  'Reembolso',
];

export default function Expenses() {
  const { month, setMonth } = useMonth();
  const { isSimple } = useViewMode();
  const toast = useToast();
  const confirm = useConfirm();
  const confirmChoice = useConfirmChoice();
  const [params, setParams] = useSearchParams();
  const {
    titles: savedTitles,
    descriptions: savedDescriptions,
    inflowDescriptions: savedInflowDescriptions,
    rememberExpense,
    rememberInflow,
    forget: forgetSuggestion,
  } = useExpenseSuggestions();

  // Tipo de Lançamento: Saída vs Entrada
  const [entryType, setEntryType] = useState<EntryType>('expense');

  const [dash, setDash] = useState<Dashboard | null>(null);
  const [expenses, setExpenses] = useState<Expense[] | null>(null);
  const [inflows, setInflows] = useState<Inflow[] | null>(null);
  const [editingExpense, setEditingExpense] = useState<Expense | null>(null);
  const [editingInflow, setEditingInflow] = useState<Inflow | null>(null);

  // Estados do Formulário de Saída
  const [amount, setAmount] = useState(params.get('valor') || '');
  const [calcExpr, setCalcExpr] = useState('');
  const [showCalc, setShowCalc] = useState(false);
  const [title, setTitle] = useState(params.get('titulo') || '');
  const [categoryId, setCategoryId] = useState<number | null>(Number(params.get('categoria')) || null);
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState('');
  const [date, setDate] = useState(params.get('data') || todayISO());
  const [expenseRefMode, setExpenseRefMode] = useState<'current' | 'next'>('current');
  const [accountId, setAccountId] = useState<string>(params.get('conta') || '');
  const [creditCardId, setCreditCardId] = useState<number | null>(Number(params.get('cartao')) || null);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(() => {
    const m = params.get('metodo');
    if (m === 'credit' || m === 'debit' || m === 'pix' || m === 'voucher') return m;
    return params.has('cartao') ? 'credit' : 'debit';
  });
  const [installments, setInstallments] = useState(1);
  const [isInstallmentModalOpen, setIsInstallmentModalOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  // Estados do Formulário de Entrada
  const [inflowAmount, setInflowAmount] = useState('');
  const [inflowAccountId, setInflowAccountId] = useState<string>(params.get('conta') || '');
  const [inflowDescription, setInflowDescription] = useState('');
  const [inflowNote, setInflowNote] = useState('');
  const [inflowDate, setInflowDate] = useState(todayISO);
  const [inflowRefMode, setInflowRefMode] = useState<'current' | 'next'>('current');
  const [inflowBusy, setInflowBusy] = useState(false);

  // Filtro da lista de lançamentos
  const [listFilter, setListFilter] = useState<'all' | 'expense' | 'inflow'>('all');
  const recentCollapse = useCollapsible('expenses_recent', true);

  const load = useCallback(async (opts?: { isAfterMutation?: boolean }) => {
    const [d, e, inf] = await Promise.all([
      api<Dashboard>(`/dashboard?month=${month}`),
      api<Expense[]>(`/expenses?month=${month}`),
      api<Inflow[]>(`/inflows?month=${month}`),
    ]);
    setDash(d);
    setExpenses(e);
    setInflows(inf);
    notifyCeilingAlerts(d.categories, month, opts);
  }, [month]);

  useEffect(() => {
    setExpenses(null);
    setInflows(null);
    load().catch((e) => toast(e.message, 'error'));
  }, [load, toast]);

  useEffect(() => {
    if (params.has('categoria') || params.has('conta') || params.has('cartao') || params.has('metodo')) {
      setParams({}, { replace: true });
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const accountsList = useMemo(() => {
    if (dash?.accounts && dash.accounts.length > 0) {
      return dash.accounts.map((a) => ({
        id: a.account_id,
        name: a.name,
        color: a.color || '#10b981',
        current_cents: a.current_cents,
      }));
    }
    return [];
  }, [dash?.accounts]);

  const creditCardsList = useMemo(() => dash?.credit_cards ?? [], [dash?.credit_cards]);

  useEffect(() => {
    if (accountsList.length > 0) {
      if (!accountId || !accountsList.some((a) => a.id === accountId)) {
        setAccountId(accountsList[0].id);
      }
      if (!inflowAccountId || !accountsList.some((a) => a.id === inflowAccountId)) {
        setInflowAccountId(accountsList[0].id);
      }
    }
  }, [accountsList, accountId, inflowAccountId]);

  useEffect(() => {
    if (creditCardsList.length > 0) {
      if (!creditCardId || !creditCardsList.some((c) => c.id === creditCardId)) {
        const byAccount = creditCardsList.find((c) => c.account_id === accountId);
        setCreditCardId((byAccount ?? creditCardsList[0]).id);
      }
    }
  }, [creditCardsList, creditCardId, accountId]);

  const selectedCard = useMemo(
    () => creditCardsList.find((c) => c.id === creditCardId) ?? creditCardsList[0] ?? null,
    [creditCardsList, creditCardId],
  );

  const selected = dash?.categories.find((c) => c.id === categoryId);

  function handleSelectAccount(accId: string) {
    setAccountId(accId);
    const matchedCard = creditCardsList.find((c) => c.account_id === accId);
    if (matchedCard) {
      setCreditCardId(matchedCard.id);
    }
  }

  function handleSelectCreditCard(cardId: number) {
    setCreditCardId(cardId);
    const card = creditCardsList.find((c) => c.id === cardId);
    if (card && accountsList.some((a) => a.id === card.account_id)) {
      setAccountId(card.account_id);
    }
  }

  function handleSelectPaymentMethod(method: PaymentMethod) {
    setPaymentMethod(method);
    if (method === 'credit') {
      if (creditCardsList.length > 0) {
        const matched = creditCardsList.find((c) => c.account_id === accountId);
        if (matched) setCreditCardId(matched.id);
        else if (!creditCardId) setCreditCardId(creditCardsList[0].id);
      }
      if (creditCardsList.length <= 1) {
        setIsInstallmentModalOpen(true);
      }
    } else {
      setInstallments(1);
    }
  }

  // Item 75: Calculadora embutida no campo de valor (ex: "15 + 28,50")
  function evaluateCalcExpression() {
    if (!calcExpr.trim()) return;
    try {
      const sanitized = calcExpr
        .replace(/\./g, '')
        .replace(/,/g, '.')
        .replace(/[^0-9+\-*/().\s]/g, '');
      if (!sanitized) return;
      // Avalia operação aritmética segura
      const res = Function(`"use strict"; return (${sanitized})`)();
      if (typeof res === 'number' && Number.isFinite(res) && res > 0) {
        setAmount(res.toFixed(2).replace('.', ','));
        setCalcExpr('');
        setShowCalc(false);
        toast(`Calculado: R$ ${res.toFixed(2).replace('.', ',')}`);
      } else {
        toast('Expressão inválida', 'error');
      }
    } catch {
      toast('Não foi possível calcular a expressão', 'error');
    }
  }

  const expenseBaseMonth = date.slice(0, 7);
  const expenseRefMonth =
    expenseRefMode === 'next' ? shiftMonth(expenseBaseMonth, 1) : expenseBaseMonth;
  const inflowBaseMonth = inflowDate.slice(0, 7);
  const inflowRefMonth =
    inflowRefMode === 'next' ? shiftMonth(inflowBaseMonth, 1) : inflowBaseMonth;

  // Submissão de Saída
  async function submitExpense(e: FormEvent) {
    e.preventDefault();
    const cents = parseBRL(amount);
    if (!cents) return toast('Informe um valor válido', 'error');
    if (!title.trim()) return toast('Informe o título do gasto', 'error');
    if (!categoryId) return toast('Escolha uma categoria', 'error');
    setBusy(true);

    const effectiveCardId =
      paymentMethod === 'credit' ? (selectedCard?.id ?? creditCardId ?? undefined) : undefined;
    const effectiveAccountId =
      paymentMethod === 'credit' && selectedCard ? selectedCard.account_id : accountId;

    const payload = {
      amount_cents: cents,
      category_id: categoryId,
      title: title.trim(),
      description: description.trim(),
      tags: tags.trim(),
      spent_on: date,
      reference_month: expenseRefMonth,
      account_id: effectiveAccountId,
      credit_card_id: effectiveCardId,
      payment_method: paymentMethod,
      installments: paymentMethod === 'credit' ? installments : 1,
    };

    try {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        enqueueOfflineExpense(payload);
        playSuccessSound('coin');
        toast('📴 Sem internet: Lançamento salvo no Modo Offline! Sincronizará assim que conectar.');
      } else {
        await api<Expense>('/expenses', {
          method: 'POST',
          body: payload,
        });
        playSuccessSound('coin');

        const accInfo = accountsList.find((a) => a.id === effectiveAccountId);
        if (paymentMethod === 'credit' && installments > 1) {
          toast(
            `${formatBRL(cents)} parcelado em ${installments}x de ${formatBRL(Math.round(cents / installments))}${selectedCard ? ` (${selectedCard.name})` : ''}`,
          );
        } else if (paymentMethod === 'credit' && selectedCard) {
          toast(`${formatBRL(cents)} registrado no cartão ${selectedCard.name}`);
        } else {
          toast(`${formatBRL(cents)} registrado como saída em ${accInfo?.name ?? 'Conta'}`);
        }
      }

      rememberExpense({ title: title.trim(), description: description.trim() });

      setAmount('');
      setTitle('');
      setDescription('');
      setTags('');
      setExpenseRefMode('current');
      setInstallments(1);

      if (expenseRefMonth !== month) {
        markPendingCeilingCheck(expenseRefMonth);
        setMonth(expenseRefMonth);
      } else {
        await load({ isAfterMutation: true });
      }
    } catch (err) {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        enqueueOfflineExpense(payload);
        toast('📴 Salvo na fila Offline! Sincronizará automaticamente ao reconectar.');
      } else {
        toast((err as Error).message, 'error');
      }
    } finally {
      setBusy(false);
    }
  }

  // Submissão de Entrada
  async function submitInflow(e: FormEvent) {
    e.preventDefault();
    const cents = parseBRL(inflowAmount);
    if (!cents) return toast('Informe um valor válido para a entrada', 'error');
    if (!inflowDescription.trim()) return toast('Informe a descrição ou origem do recurso', 'error');
    setInflowBusy(true);
    try {
      await api<Inflow>('/inflows', {
        method: 'POST',
        body: {
          amount_cents: cents,
          account_id: inflowAccountId,
          description: inflowDescription.trim(),
          note: inflowNote.trim(),
          received_on: inflowDate,
          reference_month: inflowRefMonth,
        },
      });
      playSuccessSound('coin');

      const accInfo = accountsList.find((a) => a.id === inflowAccountId);
      toast(`+ ${formatBRL(cents)} creditado no saldo de ${accInfo?.name ?? 'Conta'}!`);

      rememberInflow(inflowDescription.trim());
      if (inflowNote.trim()) rememberExpense({ description: inflowNote.trim() });

      setInflowAmount('');
      setInflowDescription('');
      setInflowNote('');
      setInflowRefMode('current');

      if (inflowRefMonth !== month) setMonth(inflowRefMonth);
      else await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setInflowBusy(false);
    }
  }

  // Exclusão de Saída
  async function removeExpense(exp: Expense) {
    if (exp.installment_total > 1 && exp.installment_group_id) {
      const choice = await confirmChoice({
        title: 'Excluir Gasto Parcelado',
        message: `Este gasto é parcelado (${exp.installment_current}/${exp.installment_total}) no valor de ${formatBRL(exp.amount_cents)}.\n\nComo deseja proceder com a exclusão?`,
        confirmText: 'Excluir todas as parcelas',
        secondaryText: 'Apenas esta parcela',
        cancelText: 'Cancelar',
        variant: 'danger',
      });
      if (!choice) return;
      const deleteAll = choice === 'confirm';
      try {
        await api(`/expenses/${exp.id}?all_installments=${deleteAll}`, { method: 'DELETE' });
        toast(deleteAll ? 'Todas as parcelas foram excluídas' : 'Parcela excluída');
        await load();
      } catch (err) {
        toast((err as Error).message, 'error');
      }
      return;
    }

    const ok = await confirm({
      title: 'Excluir Saída?',
      message: `Deseja realmente excluir a saída de ${formatBRL(exp.amount_cents)} (${exp.title || exp.category_name})?`,
      confirmText: 'Excluir',
      cancelText: 'Cancelar',
      variant: 'danger',
    });
    if (!ok) return;

    try {
      await api(`/expenses/${exp.id}`, { method: 'DELETE' });
      toast('Lançamento excluído');
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  }

  // Exclusão de Entrada
  async function removeInflow(inf: Inflow) {
    const accInfo = accountsList.find((a) => a.id === inf.account_id);
    const ok = await confirm({
      title: 'Excluir Entrada?',
      message: `Excluir a entrada de ${formatBRL(inf.amount_cents)} (${inf.description || 'Entrada'})?\n\nO saldo da conta ${accInfo?.name ?? 'Conta'} será ajustado (descontando esse valor).`,
      confirmText: 'Excluir Entrada',
      cancelText: 'Cancelar',
      variant: 'danger',
    });
    if (!ok) return;

    try {
      await api(`/inflows/${inf.id}`, { method: 'DELETE' });
      toast('Entrada excluída e saldo ajustado');
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  }

  const fixedCategories = useMemo(
    () => (dash?.categories ?? []).filter((c) => c.is_fixed === 1),
    [dash],
  );
  const variableCategories = useMemo(
    () => (dash?.categories ?? []).filter((c) => c.is_fixed === 0),
    [dash],
  );

  const parsedAmount = parseBRL(amount) ?? 0;
  const currentInstallmentValue = parsedAmount
    ? paymentMethod === 'credit' && installments > 1
      ? Math.round(parsedAmount / installments)
      : parsedAmount
    : 0;

  // Itens unificados para o histórico da tela
  type TimelineItem =
    | { kind: 'expense'; data: Expense; date: string; id: string }
    | { kind: 'inflow'; data: Inflow; date: string; id: string };

  const timelineItems = useMemo(() => {
    const list: TimelineItem[] = [];
    if (listFilter === 'all' || listFilter === 'expense') {
      (expenses ?? []).forEach((e) =>
        list.push({ kind: 'expense', data: e, date: e.spent_on, id: `exp_${e.id}` }),
      );
    }
    if (listFilter === 'all' || listFilter === 'inflow') {
      (inflows ?? []).forEach((i) =>
        list.push({ kind: 'inflow', data: i, date: i.received_on, id: `inf_${i.id}` }),
      );
    }
    return list;
  }, [expenses, inflows, listFilter]);

  const groupedTimeline = useMemo(() => {
    const map = new Map<string, TimelineItem[]>();
    for (const item of timelineItems) {
      map.set(item.date, [...(map.get(item.date) ?? []), item]);
    }
    return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [timelineItems]);

  const totalSpent = useMemo(
    () => (expenses ?? []).reduce((s, x) => s + x.amount_cents, 0),
    [expenses],
  );
  const totalReceived = useMemo(
    () => (inflows ?? []).reduce((s, x) => s + x.amount_cents, 0),
    [inflows],
  );

  return (
    <div className="space-y-5">
      <PageTitle
        title="Novo Lançamento"
        subtitle="Registre uma saída (gasto) ou dê entrada de valores nas suas carteiras"
      />

      <div className="space-y-5 xl:space-y-0 xl:grid xl:grid-cols-12 xl:gap-6 xl:items-start">
      <div className="xl:col-span-7 space-y-5">
      {/* Seletor de Tipo: Saída (Gasto) vs Entrada */}
      <div className="grid grid-cols-2 gap-2 rounded-2xl border border-white/[0.08] bg-zinc-950 p-1.5 shadow-xl shadow-black/40">
        <button
          type="button"
          onClick={() => setEntryType('expense')}
          className={`flex items-center justify-center gap-2 rounded-xl py-2.5 text-xs sm:text-sm font-extrabold transition-all duration-200 ${
            entryType === 'expense'
              ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40 shadow-sm shadow-rose-500/10'
              : 'text-zinc-400 hover:text-white'
          }`}
        >
          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-rose-500/20 text-rose-300 text-xs font-black">
            ↓
          </span>
          <span>Saída (Gasto)</span>
        </button>

        <button
          type="button"
          onClick={() => setEntryType('inflow')}
          className={`flex items-center justify-center gap-2 rounded-xl py-2.5 text-xs sm:text-sm font-extrabold transition-all duration-200 ${
            entryType === 'inflow'
              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 shadow-sm shadow-emerald-500/10'
              : 'text-zinc-400 hover:text-white'
          }`}
        >
          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-300 text-xs font-black">
            ↑
          </span>
          <span>Entrada (Receber)</span>
        </button>
      </div>

      {/* =========================================================
          FORMULÁRIO DE ENTRADA (RECEBIMENTO EM CARTEIRA)
          ========================================================= */}
      {entryType === 'inflow' && (
        <Card className="!p-5 sm:!p-6 border-emerald-500/30 bg-gradient-to-br from-zinc-950 via-zinc-950 to-emerald-950/20">
          <form onSubmit={submitInflow} className="space-y-5">
            {/* 1. Valor da Entrada */}
            <div className="rounded-2xl border border-emerald-500/30 bg-gradient-to-br from-zinc-900/90 to-zinc-950 p-4 focus-within:border-emerald-400 focus-within:ring-2 focus-within:ring-emerald-500/20 transition">
              <label className="text-[11px] font-bold tracking-wider text-emerald-400 uppercase">
                Valor da Entrada (Recebimento)
              </label>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="text-2xl font-bold text-emerald-400 select-none">R$</span>
                <input
                  value={inflowAmount}
                  onChange={(e) => setInflowAmount(formatCurrencyInput(e.target.value))}
                  inputMode="decimal"
                  placeholder="0,00"
                  className="w-full bg-transparent py-1 text-3xl sm:text-4xl font-black tracking-tight text-white tabular-nums outline-none placeholder:text-zinc-700"
                  autoFocus
                />
              </div>
            </div>

            {/* 2. Carteira que vai receber o valor */}
            <div className="space-y-2.5">
              <label className="block text-xs font-bold tracking-wider text-zinc-400 uppercase">
                Carteira de Destino (Receberá o saldo) <span className="text-emerald-400">*</span>
              </label>

              {accountsList.length === 0 ? (
                <div className="rounded-xl border border-dashed border-white/10 bg-zinc-900/40 p-4 text-center">
                  <p className="text-xs text-zinc-400">Você ainda não tem contas cadastradas.</p>
                  <Link to="/" className="text-xs font-bold text-emerald-400 hover:underline mt-1 inline-block">
                    + Cadastrar Conta na Tela Inicial
                  </Link>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  {accountsList.map((acc) => {
                    const active = inflowAccountId === acc.id;
                    return (
                      <button
                        type="button"
                        key={acc.id}
                        onClick={() => setInflowAccountId(acc.id)}
                        className={`min-w-0 flex flex-col items-start justify-between rounded-2xl border p-3 text-left transition-all ${
                          active
                            ? 'border-emerald-500/80 bg-emerald-500/15 ring-2 ring-emerald-500/30 shadow-lg scale-[1.02]'
                            : 'border-white/[0.07] bg-zinc-900/70 text-zinc-400 hover:border-white/15 hover:bg-zinc-900'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <span
                            className="h-2.5 w-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: acc.color }}
                          />
                          <span className="font-extrabold text-[11px] sm:text-xs text-zinc-100 truncate">
                            {acc.name}
                          </span>
                        </div>
                        <span className="mt-2 text-[11px] font-semibold tabular-nums text-zinc-400">
                          Saldo: {formatBRL(acc.current_cents)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* 3. Descrição / Origem do Recurso com atalhos */}
            <div className="space-y-2.5">
              <label className="block text-xs font-bold tracking-wider text-zinc-400 uppercase">
                Descrição da Entrada <span className="text-emerald-400">*</span>
              </label>
              <AutocompleteInput
                placeholder="Ex: Salário, Vale Alimentação, Pix recebido, Venda..."
                value={inflowDescription}
                onValueChange={setInflowDescription}
                suggestions={savedInflowDescriptions}
                onRemoveSuggestion={(val) => forgetSuggestion('inflowDescriptions', val)}
                maxLength={120}
                required
              />

              {/* Sugestões rápidas de preenchimento */}
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <span className="text-[10px] font-semibold uppercase text-zinc-500 mr-1">Atalhos:</span>
                {QUICK_INFLOW_SUGGESTIONS.map((sug) => (
                  <button
                    key={sug}
                    type="button"
                    onClick={() => setInflowDescription(sug)}
                    className="rounded-lg border border-white/[0.06] bg-zinc-900/80 px-2.5 py-1 text-[11px] font-medium text-zinc-300 hover:border-emerald-500/40 hover:bg-emerald-500/15 hover:text-emerald-300 transition"
                  >
                    {sug}
                  </button>
                ))}
              </div>
            </div>

            {/* 3b. Observação / Detalhe opcional da Entrada */}
            <div>
              <label className="mb-1 block text-xs font-bold tracking-wider text-zinc-400 uppercase">
                Observação / Detalhe (opcional)
              </label>
              <AutocompleteInput
                placeholder="Ex: Referente à ajuda na feira, reembolso da farmácia..."
                value={inflowNote}
                onValueChange={setInflowNote}
                suggestions={savedDescriptions}
                onRemoveSuggestion={(val) => forgetSuggestion('descriptions', val)}
                maxLength={300}
              />
            </div>

            {/* 4. Data do Recebimento e Mês de Referência */}
            <div className="grid gap-3 sm:grid-cols-[auto_1fr] items-start">
              <div>
                <label className="mb-1 block text-xs font-bold tracking-wider text-zinc-400 uppercase">
                  Data do Recebimento
                </label>
                <Input
                  type="date"
                  value={inflowDate}
                  onChange={(e) => setInflowDate(e.target.value)}
                  required
                  className="sm:w-48"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold tracking-wider text-zinc-400 uppercase">
                  Contabilizar no Mês (Referência)
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setInflowRefMode('current')}
                    className={`rounded-xl border px-3 py-2 text-xs font-bold capitalize transition ${
                      inflowRefMode === 'current'
                        ? 'border-emerald-500/70 bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-500/40'
                        : 'border-white/[0.08] bg-zinc-900/70 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    Mês atual • {monthLabel(inflowBaseMonth)}
                  </button>
                  <button
                    type="button"
                    onClick={() => setInflowRefMode('next')}
                    className={`rounded-xl border px-3 py-2 text-xs font-bold capitalize transition ${
                      inflowRefMode === 'next'
                        ? 'border-purple-500/70 bg-purple-500/20 text-purple-200 ring-1 ring-purple-500/40'
                        : 'border-white/[0.08] bg-zinc-900/70 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    Próximo mês • {monthLabel(shiftMonth(inflowBaseMonth, 1))}
                  </button>
                </div>
                {inflowRefMode === 'next' && (
                  <p className="mt-1.5 text-[11px] text-purple-300">
                    A data real será mantida, mas o valor contabilizará nas metas e extrato de{' '}
                    <strong className="capitalize">{monthLabel(inflowRefMonth)}</strong>.
                  </p>
                )}
              </div>
            </div>

            {/* Botão de Envio de Entrada */}
            <button
              disabled={inflowBusy}
              className="w-full rounded-2xl bg-gradient-to-r from-emerald-400 to-teal-400 py-3.5 text-sm font-extrabold text-black shadow-lg shadow-emerald-500/20 transition hover:brightness-110 active:scale-[0.99] disabled:opacity-60"
            >
              {inflowBusy ? 'Creditando saldo…' : 'Confirmar e Lançar Entrada'}
            </button>
          </form>
        </Card>
      )}

      {/* =========================================================
          FORMULÁRIO DE SAÍDA (GASTO)
          ========================================================= */}
      {entryType === 'expense' && (
        <Card className="!p-5 sm:!p-6">
          <form onSubmit={submitExpense} className="space-y-5">
            {/* 1. VALOR EM DESTAQUE + CALCULADORA EMBUTIDA (ITEM 75) */}
            <div className="rounded-2xl border border-white/[0.08] bg-gradient-to-br from-zinc-900/90 to-zinc-950 p-4 focus-within:border-emerald-500/60 focus-within:ring-2 focus-within:ring-emerald-500/20 transition space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="text-[11px] font-bold tracking-wider text-zinc-400 uppercase">
                  Valor da Saída (Gasto)
                </label>
                <div className="flex items-center gap-2">
                  {!isSimple && (
                    <button
                      type="button"
                      onClick={() => setShowCalc((v) => !v)}
                      className={`rounded-lg border px-2 py-0.5 text-[11px] font-bold transition ${
                        showCalc
                          ? 'border-emerald-500/40 bg-emerald-500/20 text-emerald-300'
                          : 'border-white/10 bg-zinc-900 text-zinc-400 hover:text-white'
                      }`}
                    >
                      🧮 Calculadora
                    </button>
                  )}
                  {paymentMethod === 'credit' && installments > 1 && (
                    <button
                      type="button"
                      onClick={() => setIsInstallmentModalOpen(true)}
                      className="rounded-full bg-purple-500/20 border border-purple-500/40 px-2.5 py-0.5 text-xs font-bold text-purple-300 hover:bg-purple-500/30 transition"
                    >
                      {installments}x {parsedAmount ? `de ${formatBRL(currentInstallmentValue)}` : ''} • alterar
                    </button>
                  )}
                </div>
              </div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="text-2xl font-bold text-emerald-400 select-none">R$</span>
                <input
                  value={amount}
                  onChange={(e) => setAmount(formatCurrencyInput(e.target.value))}
                  inputMode="decimal"
                  placeholder="0,00"
                  className="w-full bg-transparent py-1 text-3xl sm:text-4xl font-black tracking-tight text-white tabular-nums outline-none placeholder:text-zinc-700"
                />
              </div>

              {showCalc && (
                <div className="pt-2 border-t border-white/[0.06] space-y-2">
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={calcExpr}
                      onChange={(e) => setCalcExpr(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          evaluateCalcExpression();
                        }
                      }}
                      placeholder="Ex: 15 + 28,50 + 12"
                      className="min-w-0 flex-1 rounded-xl border border-white/10 bg-black/70 px-3 py-1.5 text-xs font-mono text-emerald-300 placeholder:text-zinc-600 outline-none"
                    />
                    {['+', '-', '*'].map((op) => (
                      <button
                        key={op}
                        type="button"
                        onClick={() => setCalcExpr((p) => `${p || amount} ${op} `)}
                        className="rounded-lg border border-white/10 bg-zinc-800 px-2.5 py-1.5 text-xs font-extrabold text-white hover:bg-zinc-700"
                      >
                        {op}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={evaluateCalcExpression}
                      className="rounded-xl bg-emerald-400 px-3 py-1.5 text-xs font-extrabold text-black hover:bg-emerald-300"
                    >
                      = Calcular
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* 2. CONTA E FORMA DE PAGAMENTO */}
            <div className="space-y-2.5">
              <label className="block text-xs font-bold tracking-wider text-zinc-400 uppercase">
                Origem do Pagamento (Conta / Benefício)
              </label>

              {/* Mostradores/Botões de Conta Dinâmicos */}
              {accountsList.length === 0 ? (
                <div className="rounded-xl border border-dashed border-white/10 bg-zinc-900/40 p-4 text-center">
                  <p className="text-xs text-zinc-400">Você ainda não tem contas cadastradas.</p>
                  <Link to="/" className="text-xs font-bold text-emerald-400 hover:underline mt-1 inline-block">
                    + Cadastrar Conta na Tela Inicial
                  </Link>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  {accountsList.map((acc) => {
                    const active = accountId === acc.id;
                    return (
                      <button
                        type="button"
                        key={acc.id}
                        onClick={() => handleSelectAccount(acc.id)}
                        className={`min-w-0 flex flex-col items-start justify-between rounded-2xl border p-3 text-left transition-all ${
                          active
                            ? 'border-emerald-500/80 bg-emerald-500/15 ring-2 ring-emerald-500/30 shadow-lg'
                            : 'border-white/[0.07] bg-zinc-900/70 text-zinc-400 hover:border-white/15 hover:bg-zinc-900'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <span
                            className="h-2.5 w-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: acc.color }}
                          />
                          <span className="font-extrabold text-[11px] sm:text-xs text-zinc-100 truncate">
                            {acc.name}
                          </span>
                        </div>
                        <span className="mt-2 text-[11px] font-semibold tabular-nums text-zinc-400">
                          {formatBRL(acc.current_cents)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Formas de pagamento */}
              <div className="grid grid-cols-3 gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => handleSelectPaymentMethod('debit')}
                  className={`flex flex-col items-center justify-center rounded-xl border py-2.5 text-xs font-bold transition ${
                    paymentMethod === 'debit'
                      ? 'border-emerald-500 bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-500/50'
                      : 'border-white/[0.07] bg-zinc-900/50 text-zinc-400 hover:border-white/15'
                  }`}
                >
                  <span>Débito</span>
                  <span className="text-[10px] font-normal text-zinc-500">Abate na hora</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleSelectPaymentMethod('pix')}
                  className={`flex flex-col items-center justify-center rounded-xl border py-2.5 text-xs font-bold transition ${
                    paymentMethod === 'pix'
                      ? 'border-teal-500 bg-teal-500/20 text-teal-200 ring-1 ring-teal-500/50'
                      : 'border-white/[0.07] bg-zinc-900/50 text-zinc-400 hover:border-white/15'
                  }`}
                >
                  <span>Pix</span>
                  <span className="text-[10px] font-normal text-zinc-500">Transferência</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleSelectPaymentMethod('credit')}
                  className={`flex flex-col items-center justify-center rounded-xl border py-2.5 text-xs font-bold transition ${
                    paymentMethod === 'credit'
                      ? 'border-purple-400 bg-purple-500/20 text-purple-200 ring-1 ring-purple-400/50'
                      : 'border-white/[0.07] bg-zinc-900/50 text-zinc-400 hover:border-white/15'
                  }`}
                >
                  <span>Crédito</span>
                  <span className="text-[10px] font-normal text-zinc-400">
                    {installments > 1 ? `${installments}x parcelas` : 'Vai p/ fatura'}
                  </span>
                </button>
              </div>

              {/* Seletor de Cartão de Crédito + Parcelamento rápido */}
              {paymentMethod === 'credit' && (
                <div className="rounded-2xl border border-purple-500/30 bg-purple-500/[0.06] p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-purple-300">
                      💳 Qual cartão de crédito?
                    </span>
                    <Link
                      to="/cartao"
                      className="text-[11px] font-bold text-emerald-400 hover:underline"
                    >
                      + Gerenciar cartões
                    </Link>
                  </div>

                  {creditCardsList.length > 0 && (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {creditCardsList.map((card) => {
                        const isCardActive = (selectedCard?.id ?? creditCardId) === card.id;
                        return (
                          <button
                            key={card.id}
                            type="button"
                            onClick={() => handleSelectCreditCard(card.id)}
                            className={`flex flex-col items-start rounded-xl border px-3 py-2 text-left transition ${
                              isCardActive
                                ? 'bg-zinc-900 text-white shadow-md'
                                : 'border-white/[0.08] bg-zinc-950/60 text-zinc-400 hover:border-white/20 hover:text-zinc-200'
                            }`}
                            style={
                              isCardActive
                                ? {
                                    borderColor: card.color,
                                    boxShadow: `0 0 0 1px ${card.color}66`,
                                  }
                                : undefined
                            }
                          >
                            <div className="flex items-center gap-1.5 w-full min-w-0">
                              <span
                                className="h-2.5 w-2.5 shrink-0 rounded-full"
                                style={{ backgroundColor: card.color }}
                              />
                              <span className="text-xs font-extrabold truncate">{card.name}</span>
                            </div>
                            <span className="mt-0.5 text-[10px] text-zinc-500">
                              Fecha dia {card.closing_day} • Vence {card.due_day}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* Atalho de Parcelamento */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/[0.07]">
                    <span className="text-[11px] font-bold text-zinc-400">Parcelas:</span>
                    <div className="flex flex-wrap items-center gap-1">
                      {[1, 2, 3, 4, 6, 10, 12].map((n) => (
                        <button
                          key={n}
                          type="button"
                          onClick={() => setInstallments(n)}
                          className={`rounded-lg border px-2 py-1 text-[11px] font-bold transition ${
                            installments === n
                              ? 'border-purple-400 bg-purple-500/30 text-purple-100'
                              : 'border-white/[0.08] bg-zinc-900/70 text-zinc-400 hover:text-white'
                          }`}
                        >
                          {n}x
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => setIsInstallmentModalOpen(true)}
                        className="rounded-lg border border-purple-500/30 bg-purple-500/10 px-2 py-1 text-[11px] font-bold text-purple-300 hover:bg-purple-500/20 transition"
                      >
                        {installments > 12 || ![1, 2, 3, 4, 6, 10, 12].includes(installments)
                          ? `${installments}x • alterar`
                          : 'Mais…'}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* 3. SELEÇÃO DE CATEGORIA (AGRUPADA POR FIXAS E VARIÁVEIS) */}
            <div className="space-y-3">
              <label className="block text-xs font-bold tracking-wider text-zinc-400 uppercase">
                {isSimple ? 'Em qual categoria você gastou?' : 'Categoria da Saída'}{' '}
                <span className="text-emerald-400">*</span>
              </label>

              {!dash ? (
                <p className="text-sm text-zinc-500">Carregando categorias…</p>
              ) : dash.categories.length === 0 ? (
                <p className="text-sm text-zinc-500">Crie categorias na tela de Orçamento.</p>
              ) : isSimple ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 rounded-2xl border border-white/[0.08] bg-zinc-900/40 p-3.5">
                  {dash.categories.map((c) => {
                    const active = c.id === categoryId;
                    return (
                      <button
                        type="button"
                        key={c.id}
                        onClick={() => setCategoryId(c.id)}
                        className={`flex items-center gap-2 rounded-xl border px-3 py-2.5 text-left text-xs sm:text-sm font-bold transition-all ${
                          active
                            ? 'border-emerald-400 bg-emerald-400 text-black shadow-md shadow-emerald-500/20'
                            : 'border-white/[0.08] bg-zinc-900 text-zinc-200 hover:border-white/20 hover:bg-zinc-800'
                        }`}
                      >
                        <span className="text-base shrink-0">{getCategoryIcon(c.name, c.icon)}</span>
                        <span className="truncate">{c.name}</span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="space-y-3 rounded-2xl border border-white/[0.06] bg-zinc-900/40 p-3.5">
                  {/* Fixas */}
                  {fixedCategories.length > 0 && (
                    <div>
                      <p className="mb-2 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-blue-400">
                        <span className="h-1.5 w-1.5 rounded-full bg-blue-400" />
                        Fixas (Com Meta / Teto)
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {fixedCategories.map((c) => {
                          const pct = percent(c.spent_cents, c.budget_cents);
                          const active = c.id === categoryId;
                          return (
                            <button
                              type="button"
                              key={c.id}
                              onClick={() => setCategoryId(c.id)}
                              className={`rounded-xl border px-3 py-1.5 text-xs font-bold transition-all ${
                                active
                                  ? 'border-emerald-400 bg-emerald-400 text-black shadow-md shadow-emerald-500/20 scale-[1.02]'
                                  : 'border-white/[0.07] bg-zinc-900 text-zinc-300 hover:border-white/20 hover:bg-zinc-800'
                              }`}
                            >
                              <span className="mr-1">{getCategoryIcon(c.name, c.icon)}</span>
                              {c.name}
                              {pct >= 100 && !active && (
                                <span className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full bg-red-400" title="Teto atingido" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Variáveis */}
                  {variableCategories.length > 0 && (
                    <div className={fixedCategories.length > 0 ? 'border-t border-white/[0.06] pt-3' : ''}>
                      <p className="mb-2 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-purple-300">
                        <span className="h-1.5 w-1.5 rounded-full bg-purple-400" />
                        Variáveis (Consomem do "Por Fora")
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {variableCategories.map((c) => {
                          const active = c.id === categoryId;
                          return (
                            <button
                              type="button"
                              key={c.id}
                              onClick={() => setCategoryId(c.id)}
                              className={`rounded-xl border px-3 py-1.5 text-xs font-bold transition-all ${
                                active
                                  ? 'border-purple-400 bg-purple-400 text-black shadow-md shadow-purple-500/20 scale-[1.02]'
                                  : 'border-purple-500/20 bg-purple-950/20 text-purple-200 hover:border-purple-500/40 hover:bg-purple-900/30'
                              }`}
                            >
                              <span className="mr-1">{getCategoryIcon(c.name, c.icon)}</span>
                              {c.name}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Preview Inteligente do Impacto no Orçamento */}
              {!isSimple && selected && dash && (
                <div className="rounded-2xl border border-white/[0.08] bg-zinc-900/75 p-3.5">
                  {selected.is_fixed === 1 ? (
                    (() => {
                      const selPct = percent(selected.spent_cents, selected.budget_cents);
                      const previewSpent = selected.spent_cents + currentInstallmentValue;
                      const previewPct = percent(previewSpent, selected.budget_cents);
                      const remainingAfter = selected.budget_cents - previewSpent;
                      return (
                        <>
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-semibold text-zinc-300">
                              {selected.name}: <span className="text-zinc-400">{formatBRL(selected.spent_cents)} de {formatBRL(selected.budget_cents)}</span>
                            </span>
                            <span className={`font-extrabold ${textColor(selPct)}`}>{selPct}%</span>
                          </div>
                          <ProgressBar spent={previewSpent} budget={selected.budget_cents} className="mt-2 h-2" />
                          {currentInstallmentValue > 0 && (
                            <p className={`mt-2 text-xs font-medium ${remainingAfter < 0 ? 'text-red-400' : 'text-emerald-400'}`}>
                              Após lançar +{formatBRL(currentInstallmentValue)}:{' '}
                              {remainingAfter >= 0
                                ? `Ainda restarão ${formatBRL(remainingAfter)} (${previewPct}% do teto)`
                                : `Excederá o teto em ${formatBRL(-remainingAfter)} (${previewPct}%)`}
                            </p>
                          )}
                        </>
                      );
                    })()
                  ) : (
                    (() => {
                      const porForaBudget = dash.por_fora_budget_cents;
                      const porForaSpent = dash.por_fora_spent_cents;
                      const previewPorForaSpent = porForaSpent + currentInstallmentValue;
                      const remainingPorForaAfter = porForaBudget - previewPorForaSpent;
                      return (
                        <>
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-semibold text-purple-200">
                              {selected.name} <span className="text-zinc-400 font-normal">(Variável • acumulado no mês: {formatBRL(selected.spent_cents)})</span>
                            </span>
                            <span className="font-bold text-purple-300">
                              Livre Por Fora: {formatBRL(dash.por_fora_remaining_cents)}
                            </span>
                          </div>
                          {currentInstallmentValue > 0 && (
                            <p className={`mt-2 text-xs font-medium ${remainingPorForaAfter < 0 ? 'text-red-400' : 'text-purple-300'}`}>
                              Após lançar +{formatBRL(currentInstallmentValue)}:{' '}
                              {remainingPorForaAfter >= 0
                                ? `Seu saldo livre "Por Fora" ficará em ${formatBRL(remainingPorForaAfter)}`
                                : `Seu saldo "Por Fora" ficará negativo em ${formatBRL(remainingPorForaAfter)}`}
                            </p>
                          )}
                        </>
                      );
                    })()
                  )}
                </div>
              )}
            </div>

            {/* 4. TÍTULO, DESCRIÇÃO E DATA */}
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-bold tracking-wider text-zinc-400 uppercase">
                  Título / Estabelecimento <span className="text-emerald-400">*</span>
                </label>
                <AutocompleteInput
                  placeholder="Ex: Supermercado, Uber, iFood, Farmácia..."
                  value={title}
                  onValueChange={setTitle}
                  suggestions={savedTitles}
                  onRemoveSuggestion={(val) => forgetSuggestion('titles', val)}
                  maxLength={120}
                  required
                />
              </div>

              <div className={isSimple ? '' : 'grid gap-3 sm:grid-cols-[1fr_auto]'}>
                {!isSimple && (
                  <div>
                    <label className="mb-1 block text-xs font-bold tracking-wider text-zinc-400 uppercase">
                      Observação / Detalhe (opcional)
                    </label>
                    <AutocompleteInput
                      placeholder="Ex: Compra da semana, Jantar de sexta..."
                      value={description}
                      onValueChange={setDescription}
                      suggestions={savedDescriptions}
                      onRemoveSuggestion={(val) => forgetSuggestion('descriptions', val)}
                      maxLength={200}
                    />
                  </div>
                )}
                <div>
                  <label className="mb-1 block text-xs font-bold tracking-wider text-zinc-400 uppercase">
                    Data da Compra
                  </label>
                  <Input
                    type="date"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                    required
                    className="sm:w-44"
                  />
                </div>
              </div>

              {/* Contabilizar no Mês (Referência) */}
              <div className="rounded-2xl border border-white/[0.07] bg-zinc-900/50 p-3 space-y-2">
                <label className="block text-[11px] font-bold tracking-wider text-zinc-400 uppercase">
                  Contabilizar nas Categorias e Extrato de
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setExpenseRefMode('current')}
                    className={`rounded-xl border px-3 py-2 text-xs font-bold capitalize transition ${
                      expenseRefMode === 'current'
                        ? 'border-emerald-500/70 bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-500/40'
                        : 'border-white/[0.07] bg-zinc-900 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    Mês atual • {monthLabel(expenseBaseMonth)}
                  </button>
                  <button
                    type="button"
                    onClick={() => setExpenseRefMode('next')}
                    className={`rounded-xl border px-3 py-2 text-xs font-bold capitalize transition ${
                      expenseRefMode === 'next'
                        ? 'border-purple-500/70 bg-purple-500/20 text-purple-200 ring-1 ring-purple-500/40'
                        : 'border-white/[0.07] bg-zinc-900 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    Próximo mês • {monthLabel(shiftMonth(expenseBaseMonth, 1))}
                  </button>
                </div>
                {expenseRefMode === 'next' && (
                  <p className="text-[11px] text-purple-300">
                    A data real da compra será mantida, mas o gasto entrará nas categorias e extrato de{' '}
                    <strong className="capitalize">{monthLabel(expenseRefMonth)}</strong>.
                  </p>
                )}
              </div>

              {/* Item 44: Tags Opcionais */}
              {!isSimple && (
                <div>
                  <label className="mb-1 block text-xs font-bold tracking-wider text-zinc-400 uppercase">
                    Tags / Marcadores (opcional)
                  </label>
                  <Input
                    placeholder="Ex: #viagem #casa #reforma"
                    value={tags}
                    onChange={(e) => setTags(e.target.value)}
                    maxLength={120}
                  />
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {['#mercado', '#casa', '#viagem', '#lazer', '#trabalho', '#emergencia'].map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() =>
                          setTags((prev) => (prev.includes(t) ? prev : `${prev} ${t}`.trim()))
                        }
                        className="rounded-lg border border-white/[0.07] bg-zinc-900/60 px-2 py-0.5 text-[10px] font-semibold text-zinc-400 hover:border-emerald-500/40 hover:text-emerald-300 transition"
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <button
              disabled={busy}
              className="w-full rounded-2xl bg-gradient-to-r from-emerald-400 to-teal-400 py-3.5 text-sm font-extrabold text-black shadow-lg shadow-emerald-500/20 transition hover:brightness-110 active:scale-[0.99] disabled:opacity-60"
            >
              {busy
                ? 'Registrando saída…'
                : paymentMethod === 'credit' && installments > 1
                ? `Confirmar Saída em ${installments}x no Cartão`
                : 'Confirmar e Lançar Saída'}
            </button>
          </form>
        </Card>
      )}

      {/* Pop-up Modal de Parcelas do Cartão */}
      <Modal
        isOpen={isInstallmentModalOpen}
        onClose={() => setIsInstallmentModalOpen(false)}
        maxWidth="max-w-sm"
      >
        <h3 className="text-lg font-bold text-white">Parcelamento no Cartão</h3>
        <p className="mt-1 text-xs text-zinc-400">
          {parsedAmount
            ? `Valor total da compra: ${formatBRL(parsedAmount)}`
            : 'Selecione em quantas parcelas deseja dividir'}
        </p>

        <div className="mt-4 max-h-64 overflow-y-auto space-y-1.5 pr-1">
          {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 18, 24].map((n) => {
            const perMonth = parsedAmount ? Math.round(parsedAmount / n) : 0;
            return (
              <button
                key={n}
                type="button"
                onClick={() => {
                  setInstallments(n);
                  setIsInstallmentModalOpen(false);
                }}
                className={`w-full flex items-center justify-between rounded-xl px-3.5 py-2.5 text-sm transition ${
                  installments === n
                    ? 'bg-emerald-400 text-black font-bold'
                    : 'bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
                }`}
              >
                <span>{n === 1 ? '1x à vista na fatura' : `${n}x sem juros`}</span>
                {parsedAmount > 0 && (
                  <span
                    className={`text-xs tabular-nums ${
                      installments === n ? 'text-black font-semibold' : 'text-zinc-400'
                    }`}
                  >
                    {formatBRL(perMonth)} /mês
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => setIsInstallmentModalOpen(false)}
          className="mt-4 w-full rounded-xl bg-zinc-900 py-2.5 text-sm font-semibold text-zinc-300 hover:bg-zinc-800"
        >
          Fechar
        </button>
      </Modal>
      </div>

      {/* =========================================================
          LISTA DE LANÇAMENTOS DO MÊS (SAÍDAS E ENTRADAS)
          ========================================================= */}
      <div className="pt-3 xl:pt-0 xl:col-span-5 xl:sticky xl:top-6 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            className="flex items-center gap-2.5 cursor-pointer select-none group"
            onClick={recentCollapse.toggle}
          >
            <CollapseButton
              isOpen={recentCollapse.isOpen}
              onToggle={recentCollapse.toggle}
            />
            <div>
              <h2 className="text-base font-bold text-white group-hover:text-emerald-300 transition">
                Lançamentos do Mês
              </h2>
              <div className="flex items-center gap-3 text-xs text-zinc-400 mt-0.5">
                <span>
                  Saídas: <strong className="text-zinc-200">{formatBRL(totalSpent)}</strong>
                </span>
                <span>•</span>
                <span>
                  Entradas: <strong className="text-emerald-400">+{formatBRL(totalReceived)}</strong>
                </span>
              </div>
            </div>
          </div>

          {/* Filtro Todos / Saídas / Entradas */}
          {recentCollapse.isOpen && (
            <div className="flex items-center rounded-xl border border-white/[0.08] bg-zinc-900 p-1 text-xs">
            <button
              type="button"
              onClick={() => setListFilter('all')}
              className={`rounded-lg px-2.5 py-1 font-bold transition ${
                listFilter === 'all' ? 'bg-zinc-800 text-white shadow-sm' : 'text-zinc-400 hover:text-white'
              }`}
            >
              Todos ({timelineItems.length})
            </button>
            <button
              type="button"
              onClick={() => setListFilter('expense')}
              className={`rounded-lg px-2.5 py-1 font-bold transition ${
                listFilter === 'expense' ? 'bg-rose-500/20 text-rose-300 shadow-sm' : 'text-zinc-400 hover:text-white'
              }`}
            >
              Saídas ({expenses?.length ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setListFilter('inflow')}
              className={`rounded-lg px-2.5 py-1 font-bold transition ${
                listFilter === 'inflow' ? 'bg-emerald-500/20 text-emerald-300 shadow-sm' : 'text-zinc-400 hover:text-white'
              }`}
            >
              Entradas ({inflows?.length ?? 0})
            </button>
          </div>
          )}
        </div>

        <CollapsibleContent isOpen={recentCollapse.isOpen} innerClassName="space-y-3">
            <MonthPicker />

        {!expenses || !inflows ? (
          <Spinner />
        ) : timelineItems.length === 0 ? (
          <Card className="text-center text-sm text-zinc-500 py-10">
            Nenhum lançamento encontrado para este filtro no mês selecionado.
          </Card>
        ) : (
          <div className="space-y-4 xl:max-h-[calc(100dvh-13rem)] xl:overflow-y-auto xl:pr-1">
            {groupedTimeline.map(([day, items]) => (
              <div key={day}>
                <div className="mb-1.5 flex justify-between px-1 text-xs font-semibold text-zinc-400">
                  <span className="capitalize">{dayLabel(day)}</span>
                  <span className="tabular-nums text-zinc-400">
                    {items.length} {items.length === 1 ? 'item' : 'itens'}
                  </span>
                </div>
                <Card className="divide-y divide-white/[0.06] !p-0 overflow-hidden">
                  {items.map((item) => {
                    if (item.kind === 'inflow') {
                      const inf = item.data;
                      const accInfo = accountsList.find((a) => a.id === inf.account_id);
                      return (
                        <div
                          key={item.id}
                          className="flex items-center gap-3 px-4 py-3.5 hover:bg-zinc-900/50 transition bg-emerald-500/[0.02]"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <p className="truncate font-bold text-sm text-zinc-100">
                                {inf.description || 'Entrada em conta'}
                              </p>
                              <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 text-[10px] font-extrabold text-emerald-300 border border-emerald-500/30">
                                Entrada
                              </span>
                              <span
                                className="rounded-md px-2 py-0.5 text-[10px] font-semibold border bg-zinc-800 text-zinc-300 border-zinc-700"
                              >
                                {accInfo?.name ?? inf.account_id}
                              </span>
                              {inf.reference_month && inf.reference_month !== inf.received_on.slice(0, 7) && (
                                <span className="rounded-md px-2 py-0.5 text-[10px] font-bold border bg-indigo-500/15 text-indigo-300 border-indigo-500/30 capitalize">
                                  Ref: {monthLabel(inf.reference_month)}
                                </span>
                              )}
                            </div>
                            <p className="truncate text-xs text-zinc-400 mt-0.5">
                              {inf.note?.trim() ? inf.note : 'Crédito em conta'}
                            </p>
                          </div>
                          <span className="font-extrabold text-sm sm:text-base tabular-nums text-emerald-400">
                            +{formatBRL(inf.amount_cents)}
                          </span>
                          <button
                            onClick={() => setEditingInflow(inf)}
                            className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 transition"
                            aria-label="Editar entrada"
                            title="Editar entrada"
                          >
                            <IconEdit className="h-4 w-4" />
                          </button>
                          <button
                            onClick={() => removeInflow(inf)}
                            className="rounded-lg p-1.5 text-zinc-600 hover:bg-red-500/10 hover:text-red-400 transition"
                            aria-label="Excluir entrada"
                            title="Excluir entrada"
                          >
                            <IconTrash className="h-4 w-4" />
                          </button>
                        </div>
                      );
                    }

                    // Saída
                    const exp = item.data;
                    const accInfo = accountsList.find((a) => a.id === exp.account_id);
                    const cardInfo =
                      exp.payment_method === 'credit'
                        ? creditCardsList.find((c) => c.id === exp.credit_card_id)
                        : null;
                    const badgeLabel =
                      exp.payment_method === 'credit'
                        ? `${exp.credit_card_name || cardInfo?.name || accInfo?.name || 'Cartão'} • ${
                            exp.installment_total > 1
                              ? `Crédito (${exp.installment_current}/${exp.installment_total})`
                              : 'Crédito'
                          }`
                        : `${accInfo?.name ?? exp.account_id.toUpperCase()}${
                            exp.payment_method === 'pix'
                              ? ' • Pix'
                              : exp.payment_method === 'debit'
                              ? ' • Débito'
                              : ''
                          }`;
                    const badgeColor =
                      exp.payment_method === 'credit'
                        ? exp.credit_card_color || cardInfo?.color || '#a855f7'
                        : accInfo?.color || '#10b981';

                    return (
                      <div
                        key={item.id}
                        className="flex items-center gap-3 px-4 py-3 hover:bg-zinc-900/50 transition"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <p className="truncate font-bold text-sm text-zinc-100">
                              {exp.title || exp.category_name}
                            </p>
                            <span className="rounded-md bg-zinc-900 px-2 py-0.5 text-[10px] font-bold text-emerald-400 border border-white/[0.07]">
                              {exp.category_name}
                            </span>
                            <span
                              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-semibold border"
                              style={{
                                backgroundColor: `${badgeColor}1a`,
                                borderColor: `${badgeColor}44`,
                                color: '#f4f4f5',
                              }}
                            >
                              <span
                                className="h-1.5 w-1.5 rounded-full shrink-0"
                                style={{ backgroundColor: badgeColor }}
                              />
                              {badgeLabel}
                            </span>
                            {exp.reference_month && exp.reference_month !== exp.spent_on.slice(0, 7) && (
                              <span className="rounded-md px-2 py-0.5 text-[10px] font-bold border bg-indigo-500/15 text-indigo-300 border-indigo-500/30 capitalize">
                                Ref: {monthLabel(exp.reference_month)}
                              </span>
                            )}
                          </div>
                          {exp.description && (
                            <p className="truncate text-xs text-zinc-400 mt-0.5">{exp.description}</p>
                          )}
                        </div>
                        <span className="font-bold text-sm sm:text-base tabular-nums text-white">
                          {formatBRL(exp.amount_cents)}
                        </span>
                        <button
                          onClick={() => setEditingExpense(exp)}
                          className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 transition"
                          title="Editar saída"
                          aria-label="Editar"
                        >
                          <IconEdit className="h-4 w-4" />
                        </button>
                        <button
                          onClick={() => removeExpense(exp)}
                          className="rounded-lg p-1.5 text-zinc-600 hover:bg-red-500/10 hover:text-red-400 transition"
                          aria-label="Excluir saída"
                          title="Excluir"
                        >
                          <IconTrash className="h-4 w-4" />
                        </button>
                      </div>
                    );
                  })}
                </Card>
              </div>
            ))}
          </div>
        )}
        </CollapsibleContent>
      </div>
      </div>

      {/* Modal de Edição */}
      <EditExpenseModal
        expense={editingExpense}
        categories={dash?.categories ?? []}
        isOpen={Boolean(editingExpense)}
        onClose={() => setEditingExpense(null)}
        onSaved={() => load({ isAfterMutation: true })}
      />
      <EditInflowModal
        inflow={editingInflow}
        accounts={accountsList.map((a, idx) => ({
          id: idx + 1,
          slug: a.id,
          name: a.name,
          color: a.color,
          sort_order: idx,
        }))}
        isOpen={Boolean(editingInflow)}
        onClose={() => setEditingInflow(null)}
        onSaved={load}
      />
    </div>
  );
}
