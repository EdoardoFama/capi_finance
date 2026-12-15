import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import {
  api,
  deleteInvestmentWithdrawal,
  getCategoryIcon,
  linkInvestmentCategory,
  type InvestmentAccount,
  type InvestmentSnapshot,
  type InvestmentWithdrawal,
  type InvestmentsData,
  type RedeemResult,
  type UserAccount,
} from '../api';
import { useMonth, useToast, useConfirm, useViewMode } from '../context';
import { centsToInput, dayLabel, formatBRL, formatCurrencyInput, monthLabel, parseBRL, shiftMonth, todayISO } from '../format';
import {
  Card,
  CollapseButton,
  CollapsibleContent,
  CustomSelect,
  IconArrowDownLeft,
  IconEdit,
  IconPlus,
  IconTrash,
  IconTrendingUp,
  Modal,
  MonthPicker,
  openNativePicker,
  PageTitle,
  Spinner,
  useCollapsible,
} from '../components/ui';
import DistributionChart from '../components/DistributionChart';

const MONTH_NAMES = [
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
];

function formatMonthHeader(ym: string) {
  if (!ym || !ym.includes('-')) return ym;
  const [y, m] = ym.split('-').map(Number);
  return `${MONTH_NAMES[(m || 1) - 1].slice(0, 3).toUpperCase()}/${String(y).slice(2)}`;
}

export default function Investments() {
  const { month } = useMonth();
  const { isSimple } = useViewMode();
  const toast = useToast();
  const confirm = useConfirm();
  const [data, setData] = useState<InvestmentsData | null>(null);
  const [userAccounts, setUserAccounts] = useState<UserAccount[]>([]);
  const [loading, setLoading] = useState(true);

  // Dois meios distintos: 'valuation' (Atualização de Valor) e 'withdrawals' (Saques por Carteira)
  const [activeTab, setActiveTab] = useState<'valuation' | 'withdrawals'>('valuation');
  const [withdrawalWalletFilter, setWithdrawalWalletFilter] = useState<string>('all');

  const summaryCollapse = useCollapsible('invest_summary', true);
  const tableCollapse = useCollapsible('invest_table', true);
  const tableScrollRef = useRef<HTMLDivElement | null>(null);

  // Anos agrupados (recolhidos em 1 coluna resumo anual) persistidos no localStorage
  const [collapsedYears, setCollapsedYears] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('capi_invest_collapsed_years');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed.filter((y): y is string => typeof y === 'string');
      }
    } catch {
      // fallback
    }
    return [];
  });

  const updateCollapsedYears = useCallback((updater: (prev: string[]) => string[]) => {
    setCollapsedYears((prev) => {
      const next = Array.from(new Set(updater(prev))).sort();
      try {
        localStorage.setItem('capi_invest_collapsed_years', JSON.stringify(next));
      } catch {
        // fallback
      }
      return next;
    });
  }, []);

  const toggleYearGroup = useCallback(
    (year: string) => {
      updateCollapsedYears((prev) =>
        prev.includes(year) ? prev.filter((y) => y !== year) : [...prev, year],
      );
    },
    [updateCollapsedYears],
  );

  const scrollTableBy = useCallback((delta: number) => {
    tableScrollRef.current?.scrollBy({ left: delta, behavior: 'smooth' });
  }, []);

  // Modal de Atualização de Saldos do Mês (Cálculo Automático)
  const [isUpdateModalOpen, setIsUpdateModalOpen] = useState(false);
  const [targetMonth, setTargetMonth] = useState('');
  const [formBalances, setFormBalances] = useState<Record<number, string>>({});
  const [saving, setSaving] = useState(false);

  // Modal de Adição de Corretora
  const [isAddAccountOpen, setIsAddAccountOpen] = useState(false);
  const [newAccountName, setNewAccountName] = useState('');
  const [newAccountColor, setNewAccountColor] = useState('#10b981');
  const [newAccountInitial, setNewAccountInitial] = useState('');

  // Modal de Edição de Corretora
  const [isEditAccountOpen, setIsEditAccountOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<InvestmentAccount | null>(null);
  const [editAccountName, setEditAccountName] = useState('');
  const [editAccountColor, setEditAccountColor] = useState('#10b981');

  // Modal de Saque / Resgate de Investimento
  const [isRedeemOpen, setIsRedeemOpen] = useState(false);
  const [redeemAccountId, setRedeemAccountId] = useState<number | null>(null);
  const [redeemDestAccount, setRedeemDestAccount] = useState<string>('');
  const [redeemAmount, setRedeemAmount] = useState('');
  const [redeemDate, setRedeemDate] = useState(todayISO());
  const [redeemNote, setRedeemNote] = useState('');
  const [redeeming, setRedeeming] = useState(false);

  // Modal de Vínculo com Categoria
  const [isCategoryModalOpen, setIsCategoryModalOpen] = useState(false);
  const [linkingCat, setLinkingCat] = useState(false);

  const load = useCallback(async () => {
    try {
      const [invRes, accsRes] = await Promise.all([
        api<InvestmentsData>('/investments'),
        api<UserAccount[]>('/accounts').catch(() => []),
      ]);
      setData(invRes);
      setUserAccounts(accsRes);
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    load();
  }, [load]);

  const months = useMemo(() => {
    if (!data) return [];
    const set = new Set<string>();
    data.snapshots.forEach((s) => set.add(s.month));
    (data.withdrawals ?? []).forEach((w) => set.add(w.month));
    const nowMonth = new Date().toISOString().slice(0, 7);
    set.add(nowMonth);
    if (month) set.add(month);
    return Array.from(set).sort();
  }, [data, month]);

  const snapshotMap = useMemo(() => {
    const map = new Map<string, InvestmentSnapshot>();
    data?.snapshots.forEach((s) => {
      map.set(`${s.account_id}_${s.month}`, s);
    });
    return map;
  }, [data]);

  // Mapa de saques por (account_id, month) e total histórico por account_id
  const withdrawalsByAccountMonth = useMemo(() => {
    const byAccMonth = new Map<string, number>();
    const totalByAcc = new Map<number, { amount_cents: number; count: number }>();
    for (const w of data?.withdrawals ?? []) {
      const key = `${w.account_id}_${w.month}`;
      byAccMonth.set(key, (byAccMonth.get(key) ?? 0) + w.amount_cents);
      const prev = totalByAcc.get(w.account_id) ?? { amount_cents: 0, count: 0 };
      prev.amount_cents += w.amount_cents;
      prev.count += 1;
      totalByAcc.set(w.account_id, prev);
    }
    return { byAccMonth, totalByAcc };
  }, [data]);

  // Saldo anterior a um mês de referência
  const getPreviousBalance = useCallback(
    (accountId: number, beforeMonth: string): number => {
      if (!data) return 0;
      const pastSnaps = data.snapshots
        .filter((s) => s.account_id === accountId && s.month < beforeMonth)
        .sort((a, b) => b.month.localeCompare(a.month));
      return pastSnaps[0]?.balance_cents ?? 0;
    },
    [data],
  );

  // Saldo íntegro efetivo de uma conta em determinado mês (herda do anterior caso ainda não tenha snapshot no mês)
  const getAccountBalanceAtMonth = useCallback(
    (accountId: number, m: string): number => {
      const snap = snapshotMap.get(`${accountId}_${m}`);
      if (snap) return snap.balance_cents;
      return getPreviousBalance(accountId, m);
    },
    [snapshotMap, getPreviousBalance],
  );

  // Saldo íntegro mais recente registrado de uma conta
  const getAccountLatestBalance = useCallback(
    (accountId: number): number => {
      if (!data) return 0;
      const pastSnaps = data.snapshots
        .filter((s) => s.account_id === accountId)
        .sort((a, b) => b.month.localeCompare(a.month));
      return pastSnaps[0]?.balance_cents ?? 0;
    },
    [data],
  );

  const monthlySummaries = useMemo(() => {
    if (!data) return {};
    const summaries: Record<
      string,
      {
        totalBalance: number;
        totalYield: number;
        totalWithdrawn: number;
        totalDelta: number;
        netCategoryValue: number;
      }
    > = {};

    for (let i = 0; i < months.length; i++) {
      const m = months[i];
      let totalBalance = 0;
      let rawDeltaSum = 0;
      let totalWithdrawn = 0;

      data.accounts.forEach((acc) => {
        const snap = snapshotMap.get(`${acc.id}_${m}`);
        const wCents = withdrawalsByAccountMonth.byAccMonth.get(`${acc.id}_${m}`) ?? 0;
        totalWithdrawn += wCents;

        if (snap) {
          totalBalance += snap.balance_cents;
          rawDeltaSum += snap.delta_cents;
        } else {
          totalBalance += getPreviousBalance(acc.id, m);
        }
      });

      const totalYield = Math.max(0, rawDeltaSum + totalWithdrawn);
      const netCategoryValue = Math.max(0, totalYield - totalWithdrawn);

      summaries[m] = {
        totalBalance,
        totalYield,
        totalWithdrawn,
        totalDelta: rawDeltaSum,
        netCategoryValue,
      };
    }
    return summaries;
  }, [data, months, snapshotMap, withdrawalsByAccountMonth, getPreviousBalance]);

  // Mês de referência sincronizado com o seletor global
  const referenceMonth = month || new Date().toISOString().slice(0, 7);
  const referenceYear = referenceMonth.slice(0, 4);

  // Agrupamento de meses por ano para a planilha
  const yearGroups = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const m of months) {
      const y = m.slice(0, 4);
      const list = map.get(y);
      if (list) list.push(m);
      else map.set(y, [m]);
    }
    return Array.from(map.entries()).map(([year, yearMonths]) => ({
      year,
      months: yearMonths,
      lastMonth: yearMonths[yearMonths.length - 1],
      isCollapsed: collapsedYears.includes(year),
    }));
  }, [months, collapsedYears]);

  type TableColumn =
    | { kind: 'month'; key: string; year: string; month: string }
    | { kind: 'year'; key: string; year: string; months: string[]; lastMonth: string };

  const tableColumns = useMemo<TableColumn[]>(() => {
    const cols: TableColumn[] = [];
    for (const grp of yearGroups) {
      if (grp.isCollapsed) {
        cols.push({
          kind: 'year',
          key: `year_${grp.year}`,
          year: grp.year,
          months: grp.months,
          lastMonth: grp.lastMonth,
        });
      } else {
        for (const m of grp.months) {
          cols.push({ kind: 'month', key: m, year: grp.year, month: m });
        }
      }
    }
    return cols;
  }, [yearGroups]);

  const yearlySummaries = useMemo(() => {
    const map: Record<
      string,
      {
        closingBalance: number;
        totalYield: number;
        totalWithdrawn: number;
        netCategoryValue: number;
      }
    > = {};
    for (const grp of yearGroups) {
      let totalYield = 0;
      let totalWithdrawn = 0;
      let netCategoryValue = 0;
      for (const m of grp.months) {
        const s = monthlySummaries[m];
        if (!s) continue;
        totalYield += s.totalYield;
        totalWithdrawn += s.totalWithdrawn;
        netCategoryValue += s.netCategoryValue;
      }
      map[grp.year] = {
        closingBalance: monthlySummaries[grp.lastMonth]?.totalBalance ?? 0,
        totalYield,
        totalWithdrawn,
        netCategoryValue,
      };
    }
    return map;
  }, [yearGroups, monthlySummaries]);

  function openMonthEditor(monthStr: string) {
    setTargetMonth(monthStr);
    const balances: Record<number, string> = {};

    data?.accounts.forEach((acc) => {
      const snap = snapshotMap.get(`${acc.id}_${monthStr}`);
      if (snap) {
        balances[acc.id] = centsToInput(snap.balance_cents);
      } else {
        balances[acc.id] = '';
      }
    });

    setFormBalances(balances);
    setIsUpdateModalOpen(true);
  }

  async function handleSaveMonth(e: FormEvent) {
    e.preventDefault();
    if (!targetMonth || !data) return;
    setSaving(true);
    try {
      for (const acc of data.accounts) {
        const rawBal = formBalances[acc.id] || '';
        const prevBal = getPreviousBalance(acc.id, targetMonth);
        const withdrawnInMonth = withdrawalsByAccountMonth.byAccMonth.get(`${acc.id}_${targetMonth}`) ?? 0;
        const defaultIntact = Math.max(0, prevBal - withdrawnInMonth);
        const balCents = rawBal.trim() ? (parseBRL(rawBal) ?? 0) : defaultIntact;
        const autoDelta = balCents - prevBal;

        await api('/investments/snapshot', {
          method: 'POST',
          body: {
            account_id: acc.id,
            month: targetMonth,
            balance_cents: balCents,
            delta_cents: autoDelta,
          },
        });
      }
      toast(`Saldos íntegros de ${formatMonthHeader(targetMonth)} atualizados!`);
      setIsUpdateModalOpen(false);
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  }

  function openRedeemModal(preferredAccountId?: number) {
    if (!data || data.accounts.length === 0) return;
    const initialAccId =
      preferredAccountId ??
      data.accounts.find((acc) => getAccountLatestBalance(acc.id) > 0)?.id ??
      data.accounts[0].id;

    setRedeemAccountId(initialAccId);
    setRedeemAmount('');
    setRedeemNote('');
    // Se o mês selecionado for o atual, usa hoje; senão usa dia 01 do mês selecionado
    const nowIso = todayISO();
    setRedeemDate(nowIso.startsWith(referenceMonth) ? nowIso : `${referenceMonth}-01`);

    const defaultDest =
      userAccounts.find((a) => a.slug === 'nubank')?.slug ??
      userAccounts[0]?.slug ??
      'nubank';
    setRedeemDestAccount(defaultDest);

    setIsRedeemOpen(true);
  }

  async function handleConfirmRedeem(e: FormEvent) {
    e.preventDefault();
    if (!redeemAccountId) return;
    const amountCents = parseBRL(redeemAmount);
    if (!amountCents || amountCents <= 0) {
      return toast('Informe um valor de saque válido', 'error');
    }

    const opMonth = redeemDate.slice(0, 7);
    const currentBal = getAccountBalanceAtMonth(redeemAccountId, opMonth) || getAccountLatestBalance(redeemAccountId);
    if (amountCents > currentBal) {
      return toast(`O valor informado excede o valor íntegro disponível (${formatBRL(currentBal)})`, 'error');
    }

    setRedeeming(true);
    try {
      const res = await api<RedeemResult>('/investments/redeem', {
        method: 'POST',
        body: {
          account_id: redeemAccountId,
          destination_account_id: redeemDestAccount || 'nubank',
          amount_cents: amountCents,
          month: opMonth,
          date: redeemDate,
          note: redeemNote.trim(),
        },
      });

      const destName = userAccounts.find((a) => a.slug === redeemDestAccount)?.name ?? 'conta';
      toast(
        `Saque de ${formatBRL(res.redeemed_cents)} registrado! Novo valor íntegro de ${res.account_name}: ${formatBRL(res.new_balance_cents)} (creditado em ${destName}).`,
      );
      setIsRedeemOpen(false);
      setRedeemAmount('');
      setRedeemNote('');
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setRedeeming(false);
    }
  }

  async function handleReverseWithdrawal(w: InvestmentWithdrawal) {
    const ok = await confirm({
      title: 'Estornar Saque de Investimento?',
      message: `Deseja estornar o saque de ${formatBRL(w.amount_cents)} feito em ${w.account_name}?\n\nO valor íntegro da carteira será restaurado (+${formatBRL(w.amount_cents)}) e a entrada correspondente na conta de destino será removida.`,
      confirmText: 'Estornar Saque',
      cancelText: 'Cancelar',
      variant: 'danger',
    });
    if (!ok) return;

    try {
      await deleteInvestmentWithdrawal(w.id);
      toast(`Saque de ${formatBRL(w.amount_cents)} estornado! Valor íntegro restaurado em ${w.account_name}.`);
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  }

  async function handleSelectLinkedCategory(val: string) {
    setLinkingCat(true);
    try {
      if (val === 'create_default') {
        await linkInvestmentCategory({ create_default: true });
        toast('Categoria INVESTIMENTOS vinculada com sucesso!');
      } else if (val === 'none') {
        await linkInvestmentCategory({ category_id: null });
        toast('Vínculo com categoria desativado.');
      } else {
        await linkInvestmentCategory({ category_id: Number(val) });
        toast('Categoria de investimento vinculada!');
      }
      setIsCategoryModalOpen(false);
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setLinkingCat(false);
    }
  }

  function openEditAccountModal(acc: InvestmentAccount) {
    setEditingAccount(acc);
    setEditAccountName(acc.name);
    setEditAccountColor(acc.color);
    setIsEditAccountOpen(true);
  }

  async function handleSaveEditAccount(e: FormEvent) {
    e.preventDefault();
    if (!editingAccount) return;
    const name = editAccountName.trim().toUpperCase();
    if (!name) return toast('Informe o nome da corretora', 'error');

    try {
      await api(`/investments/accounts/${editingAccount.id}`, {
        method: 'PUT',
        body: { name, color: editAccountColor },
      });
      toast(`Corretora ${name} atualizada!`);
      setIsEditAccountOpen(false);
      setEditingAccount(null);
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  }

  async function handleDeleteAccount(accId: number, accName: string) {
    const ok = await confirm({
      title: 'Excluir Corretora?',
      message: `Deseja realmente excluir a corretora "${accName}" e todo o histórico de saldos e saques dela?\n\nEsta ação não poderá ser desfeita.`,
      confirmText: 'Excluir Corretora',
      cancelText: 'Cancelar',
      variant: 'danger',
    });
    if (!ok) return;

    try {
      await api(`/investments/accounts/${accId}`, { method: 'DELETE' });
      toast(`Corretora "${accName}" excluída.`);
      if (isEditAccountOpen) setIsEditAccountOpen(false);
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  }

  async function handleAddAccount(e: FormEvent) {
    e.preventDefault();
    const name = newAccountName.trim().toUpperCase();
    if (!name) return toast('Informe o nome da conta', 'error');
    const initialCents = newAccountInitial.trim() ? (parseBRL(newAccountInitial) ?? 0) : 0;
    try {
      await api('/investments/accounts', {
        method: 'POST',
        body: {
          name,
          color: newAccountColor,
          ...(initialCents > 0 ? { initial_balance_cents: initialCents } : {}),
        },
      });
      toast(`Corretora ${name} adicionada!`);
      setNewAccountName('');
      setNewAccountInitial('');
      setIsAddAccountOpen(false);
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  }

  // Alocação por conta no mês de referência
  const portfolioDistribution = useMemo(() => {
    if (!data) return [];
    return data.accounts.map((acc) => {
      const bal = getAccountBalanceAtMonth(acc.id, referenceMonth);
      return {
        id: acc.id,
        name: acc.name,
        amount_cents: bal,
        color: acc.color,
        onRedeem: () => openRedeemModal(acc.id),
        onEdit: () => openEditAccountModal(acc),
        onDelete: () => handleDeleteAccount(acc.id, acc.name),
      };
    });
  }, [data, referenceMonth, getAccountBalanceAtMonth]);

  const filteredWithdrawals = useMemo(() => {
    const all = data?.withdrawals ?? [];
    if (withdrawalWalletFilter === 'all') return all;
    return all.filter((w) => String(w.account_id) === withdrawalWalletFilter);
  }, [data, withdrawalWalletFilter]);

  if (loading || !data) return <Spinner />;

  const currentSummary = monthlySummaries[referenceMonth] ?? {
    totalBalance: 0,
    totalYield: 0,
    totalWithdrawn: 0,
    totalDelta: 0,
    netCategoryValue: 0,
  };

  const redeemOpMonth = redeemDate ? redeemDate.slice(0, 7) : referenceMonth;
  const selectedRedeemAcc = data.accounts.find((a) => a.id === redeemAccountId);
  const selectedRedeemBal = selectedRedeemAcc
    ? getAccountBalanceAtMonth(selectedRedeemAcc.id, redeemOpMonth) || getAccountLatestBalance(selectedRedeemAcc.id)
    : 0;
  const parsedRedeemCents = parseBRL(redeemAmount) ?? 0;
  const redeemRemainingCents = Math.max(0, selectedRedeemBal - parsedRedeemCents);
  const isRedeemOverLimit = parsedRedeemCents > selectedRedeemBal;
  const linkedCat = data.linked_category;

  return (
    <div className="space-y-5">
      {/* Cabeçalho */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PageTitle
          title="Carteira de Investimentos"
          subtitle={`Valorização patrimonial e controle separado de saques • ${monthLabel(referenceMonth)}`}
        />
        <div className="flex flex-wrap items-center gap-2">
          <div className="hidden 2xl:block w-64">
            <MonthPicker />
          </div>
          <button
            onClick={() => setIsAddAccountOpen(true)}
            className="flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-zinc-900 px-3.5 py-2.5 text-xs font-bold text-zinc-200 hover:bg-zinc-800 transition active:scale-95"
          >
            <IconPlus className="h-4 w-4 text-emerald-400" /> Nova Corretora
          </button>
          <button
            onClick={() => openRedeemModal()}
            className="flex items-center gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/15 px-3.5 py-2.5 text-xs font-extrabold text-amber-300 hover:bg-amber-500/25 transition active:scale-95"
          >
            <IconArrowDownLeft className="h-4 w-4" /> Registrar Saque
          </button>
          <button
            onClick={() => openMonthEditor(referenceMonth)}
            className="flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-400 to-teal-400 px-4 py-2.5 text-xs font-extrabold text-black shadow-lg shadow-emerald-500/20 transition hover:brightness-110 active:scale-95"
          >
            <IconEdit className="h-4 w-4" /> Atualizar Saldos
          </button>
        </div>
      </div>

      {/* Seletor de Mês Sincronizado */}
      <div className="2xl:hidden lg:max-w-md">
        <MonthPicker />
      </div>

      {/* Cards Executivos de Resumo (4 Métricas Claras: Valor Íntegro, Valorização, Saques e Categoria) */}
      <div className="space-y-2">
        <div
          className="flex items-center justify-between cursor-pointer select-none group"
          onClick={summaryCollapse.toggle}
        >
          <div className="flex items-center gap-2">
            <CollapseButton
              isOpen={summaryCollapse.isOpen}
              onToggle={summaryCollapse.toggle}
            />
            <h3 className="text-sm font-bold text-zinc-300 group-hover:text-white transition">
              Resumo de {monthLabel(referenceMonth)}
            </h3>
          </div>
          <span className="text-xs text-zinc-500 font-medium">
            {summaryCollapse.isOpen ? 'Recolher métricas' : 'Expandir métricas'}
          </span>
        </div>

        <CollapsibleContent isOpen={summaryCollapse.isOpen}>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {/* 1. Valor Íntegro Total */}
            <Card className="border-emerald-500/25 bg-gradient-to-br from-zinc-900/95 via-zinc-950 to-emerald-950/25">
              <p className="text-[11px] font-bold text-emerald-400 uppercase tracking-wider">
                Valor Íntegro ({formatMonthHeader(referenceMonth)})
              </p>
              <p className="mt-1 text-2xl font-black tracking-tight text-white tabular-nums">
                {formatBRL(currentSummary.totalBalance)}
              </p>
              <p className="mt-1 text-[11px] text-zinc-500">
                Patrimônio real já descontando saques
              </p>
            </Card>

            {/* 2. Valorização Bruta no Mês */}
            <Card>
              <p className="text-[11px] font-bold text-zinc-400 uppercase tracking-wider">
                Valorizou no Mês
              </p>
              <p className="mt-1 text-2xl font-black tracking-tight text-emerald-400 tabular-nums">
                +{formatBRL(currentSummary.totalYield)}
              </p>
              <p className="mt-1 text-[11px] text-zinc-500">
                Crescimento / aportes antes dos saques
              </p>
            </Card>

            {/* 3. Saques Realizados no Mês */}
            <Card
              className={
                currentSummary.totalWithdrawn > 0
                  ? 'border-amber-500/30 bg-gradient-to-br from-zinc-950 to-amber-950/20 cursor-pointer hover:border-amber-500/50 transition'
                  : ''
              }
            >
              <div onClick={() => setActiveTab('withdrawals')}>
                <p className="text-[11px] font-bold text-amber-300/90 uppercase tracking-wider">
                  Saques no Mês
                </p>
                <p
                  className={`mt-1 text-2xl font-black tracking-tight tabular-nums ${
                    currentSummary.totalWithdrawn > 0 ? 'text-amber-300' : 'text-zinc-500'
                  }`}
                >
                  {currentSummary.totalWithdrawn > 0 ? `-${formatBRL(currentSummary.totalWithdrawn)}` : formatBRL(0)}
                </p>
                <p className="mt-1 text-[11px] text-zinc-500">
                  {currentSummary.totalWithdrawn > 0
                    ? 'Toque para ver saques por carteira →'
                    : 'Nenhum resgate neste mês'}
                </p>
              </div>
            </Card>

            {/* 4. Valor Atribuído à Categoria de Investimento (Valorizou - Sacou) */}
            <Card className="border-blue-500/25 bg-gradient-to-br from-zinc-950 to-blue-950/20">
              <div className="flex items-start justify-between gap-2">
                <p className="text-[11px] font-bold text-blue-300 uppercase tracking-wider">
                  Na Categoria ({linkedCat ? linkedCat.name : 'Investimento'})
                </p>
                <button
                  type="button"
                  onClick={() => setIsCategoryModalOpen(true)}
                  className="rounded-md border border-white/10 bg-zinc-900 px-1.5 py-0.5 text-[10px] font-bold text-zinc-300 hover:text-white hover:bg-zinc-800 transition shrink-0"
                  title="Configurar qual categoria recebe a valorização líquida"
                >
                  ⚙️ Vincular
                </button>
              </div>
              <p className="mt-1 text-2xl font-black tracking-tight text-blue-300 tabular-nums">
                {formatBRL(currentSummary.netCategoryValue)}
              </p>
              <div className="mt-1 flex items-center justify-between gap-1 text-[11px] text-zinc-400">
                <span className="truncate">
                  {currentSummary.totalYield > 0 || currentSummary.totalWithdrawn > 0
                    ? `${formatBRL(currentSummary.totalYield)} − ${formatBRL(currentSummary.totalWithdrawn)} saques`
                    : 'Valorização − Saques do mês'}
                </span>
                {linkedCat && (
                  <Link to="/" className="text-blue-300 hover:underline font-bold shrink-0">
                    Ver Home →
                  </Link>
                )}
              </div>
            </Card>
          </div>
        </CollapsibleContent>
      </div>

      {/* SELETOR DOS DOIS MEIOS DISTINTOS: 1) Atualização de Valor | 2) Saques por Carteira */}
      <div className="grid grid-cols-2 gap-2 rounded-2xl border border-white/[0.08] bg-zinc-950/90 p-1.5 shadow-lg lg:max-w-xl">
        <button
          type="button"
          onClick={() => setActiveTab('valuation')}
          className={`flex items-center justify-center gap-2 rounded-xl py-2.5 px-3 text-xs sm:text-sm font-extrabold transition ${
            activeTab === 'valuation'
              ? 'bg-gradient-to-r from-emerald-500/25 to-teal-500/20 text-emerald-300 border border-emerald-500/35 shadow-sm'
              : 'text-zinc-400 hover:text-white hover:bg-zinc-900/60'
          }`}
        >
          <IconTrendingUp className="h-4 w-4 shrink-0" />
          <span>1. Atualização de Valor</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('withdrawals')}
          className={`flex items-center justify-center gap-2 rounded-xl py-2.5 px-3 text-xs sm:text-sm font-extrabold transition ${
            activeTab === 'withdrawals'
              ? 'bg-gradient-to-r from-amber-500/25 to-orange-500/20 text-amber-300 border border-amber-500/35 shadow-sm'
              : 'text-zinc-400 hover:text-white hover:bg-zinc-900/60'
          }`}
        >
          <IconArrowDownLeft className="h-4 w-4 shrink-0" />
          <span>
            2. Saques por Carteira
            {(data.withdrawals?.length ?? 0) > 0 ? ` (${data.withdrawals!.length})` : ''}
          </span>
        </button>
      </div>

      {/* ================= MEIO 2: PAINEL DEDICADO DE SAQUES POR CARTEIRA ================= */}
      {activeTab === 'withdrawals' ? (
        <div className="space-y-5 xl:space-y-0 xl:grid xl:grid-cols-12 xl:gap-6 xl:items-start">
          {/* Resumo de Saques Evidenciado em Cada Carteira */}
          <div className="xl:col-span-7 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-extrabold text-white">
                  Saques e Valor Íntegro por Carteira ({monthLabel(referenceMonth)})
                </h2>
                <p className="text-xs text-zinc-400">
                  Ao sacar de qualquer carteira, o valor íntegro já é atualizado na hora e o saque fica registrado separadamente.
                </p>
              </div>
              <button
                type="button"
                onClick={() => openRedeemModal()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-extrabold text-black hover:bg-amber-300 transition shadow-lg shadow-amber-500/15"
              >
                <IconArrowDownLeft className="h-4 w-4" /> Novo Saque
              </button>
            </div>

            {data.accounts.length === 0 ? (
              <Card className="p-6 text-center text-sm text-zinc-400">
                Cadastre uma corretora primeiro para registrar saques.
              </Card>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-2 2xl:grid-cols-3 gap-3.5">
                {data.accounts.map((acc) => {
                  const intactBal = getAccountBalanceAtMonth(acc.id, referenceMonth);
                  const snap = snapshotMap.get(`${acc.id}_${referenceMonth}`);
                  const monthWithdrawn =
                    withdrawalsByAccountMonth.byAccMonth.get(`${acc.id}_${referenceMonth}`) ?? 0;
                  const monthYield = snap ? (snap.delta_cents ?? 0) + monthWithdrawn : 0;
                  const allTimeWithdrawn = withdrawalsByAccountMonth.totalByAcc.get(acc.id) ?? {
                    amount_cents: 0,
                    count: 0,
                  };

                  return (
                    <Card
                      key={acc.id}
                      className={`flex flex-col justify-between gap-3.5 p-4 ${
                        monthWithdrawn > 0 ? 'border-amber-500/35 bg-gradient-to-br from-zinc-950 to-amber-950/15' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="h-3 w-3 rounded-full shrink-0 ring-2 ring-white/10"
                            style={{ backgroundColor: acc.color }}
                          />
                          <h3 className="font-extrabold text-sm text-white truncate">{acc.name}</h3>
                        </div>
                        {monthWithdrawn > 0 && (
                          <span className="rounded-full border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 text-[10px] font-extrabold text-amber-300 shrink-0">
                            Sacou no mês
                          </span>
                        )}
                      </div>

                      <div className="grid grid-cols-2 gap-2 rounded-xl border border-white/[0.06] bg-zinc-900/50 p-3">
                        <div>
                          <span className="text-[10px] font-bold uppercase text-zinc-400 block">
                            Valor Íntegro Atual
                          </span>
                          <p className="text-base font-black text-white tabular-nums mt-0.5">
                            {formatBRL(intactBal)}
                          </p>
                        </div>
                        <div className="text-right">
                          <span className="text-[10px] font-bold uppercase text-amber-300/90 block">
                            Sacado em {formatMonthHeader(referenceMonth)}
                          </span>
                          <p
                            className={`text-base font-black tabular-nums mt-0.5 ${
                              monthWithdrawn > 0 ? 'text-amber-300' : 'text-zinc-500'
                            }`}
                          >
                            {monthWithdrawn > 0 ? `-${formatBRL(monthWithdrawn)}` : formatBRL(0)}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center justify-between text-[11px] text-zinc-400 px-0.5">
                        <span>
                          Valorização mês:{' '}
                          <strong className={monthYield > 0 ? 'text-emerald-400' : 'text-zinc-300'}>
                            {monthYield > 0 ? `+${formatBRL(monthYield)}` : formatBRL(monthYield)}
                          </strong>
                        </span>
                        <span>
                          Total histórico sacado:{' '}
                          <strong className="text-amber-300">
                            {formatBRL(allTimeWithdrawn.amount_cents)}
                          </strong>{' '}
                          ({allTimeWithdrawn.count}x)
                        </span>
                      </div>

                      <button
                        type="button"
                        onClick={() => openRedeemModal(acc.id)}
                        disabled={intactBal <= 0}
                        className="w-full rounded-xl border border-amber-500/35 bg-amber-500/15 py-2 text-xs font-extrabold text-amber-300 hover:bg-amber-500/25 transition disabled:opacity-40"
                      >
                        ↙ Sacar de {acc.name}
                      </button>
                    </Card>
                  );
                })}
              </div>
            )}
          </div>

          {/* Histórico Detalhado de Saques Realizados */}
          <Card className="xl:col-span-5 xl:sticky xl:top-6 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-3">
              <div>
                <h3 className="text-sm font-extrabold text-white">Histórico de Saques Realizados</h3>
                <p className="text-xs text-zinc-500">
                  Registro individual de todos os saques feitos nas carteiras
                </p>
              </div>
              <div className="w-full sm:w-56">
                <CustomSelect
                  value={withdrawalWalletFilter}
                  onChange={setWithdrawalWalletFilter}
                  options={[
                    { value: 'all', label: 'Todas as carteiras' },
                    ...data.accounts.map((a) => ({
                      value: String(a.id),
                      label: a.name,
                    })),
                  ]}
                  placeholder="Filtrar carteira..."
                />
              </div>
            </div>

            {filteredWithdrawals.length === 0 ? (
              <div className="py-8 text-center text-sm text-zinc-500">
                Nenhum saque registrado até o momento.
              </div>
            ) : (
              <div className="divide-y divide-white/[0.06]">
                {filteredWithdrawals.map((w) => {
                  const destName =
                    userAccounts.find((a) => a.slug === w.destination_account_id)?.name ??
                    w.destination_account_id.toUpperCase();
                  return (
                    <div
                      key={w.id}
                      className="flex flex-wrap items-center justify-between gap-3 py-3 px-1 hover:bg-zinc-900/40 rounded-xl transition"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span
                          className="h-3 w-3 rounded-full shrink-0"
                          style={{ backgroundColor: w.account_color || '#f59e0b' }}
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-extrabold text-sm text-white">
                              {w.account_name}
                            </span>
                            <span className="rounded-md bg-zinc-900 border border-white/[0.07] px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                              ➔ {destName}
                            </span>
                            <span className="text-[11px] text-zinc-500 capitalize">
                              {dayLabel(w.withdrawn_on)} ({formatMonthHeader(w.month)})
                            </span>
                          </div>
                          {w.note && (
                            <p className="text-xs text-zinc-400 truncate mt-0.5">{w.note}</p>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-3 ml-auto">
                        <span className="font-black text-sm sm:text-base text-amber-300 tabular-nums">
                          -{formatBRL(w.amount_cents)}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleReverseWithdrawal(w)}
                          className="rounded-lg border border-red-500/25 bg-red-500/10 px-2.5 py-1 text-[11px] font-bold text-red-300 hover:bg-red-500/20 transition"
                          title="Estornar saque e devolver saldo à corretora"
                        >
                          Estornar
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </div>
      ) : isSimple ? (
        /* ================= MEIO 1 (MODO SIMPLES): LISTA DIRETA E CLARA DAS CARTEIRAS ================= */
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-base sm:text-lg font-extrabold text-white">
                Onde meu dinheiro está guardado
              </h2>
              <p className="text-xs text-zinc-400">
                Toque em Atualizar Valor para informar o saldo atual ou em Sacar para resgatar já abatendo do valor íntegro
              </p>
            </div>
          </div>

          {data.accounts.length === 0 ? (
            <Card className="p-6 text-center space-y-3">
              <p className="text-sm font-bold text-zinc-200">Nenhum banco ou corretora cadastrado</p>
              <button
                type="button"
                onClick={() => setIsAddAccountOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-400 px-4 py-2.5 text-xs font-extrabold text-black hover:bg-emerald-300"
              >
                <IconPlus className="h-4 w-4" /> Adicionar Banco / Corretora
              </button>
            </Card>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3.5">
              {data.accounts.map((acc) => {
                const currentBal = getAccountBalanceAtMonth(acc.id, referenceMonth);
                const snap = snapshotMap.get(`${acc.id}_${referenceMonth}`);
                const monthWithdrawn =
                  withdrawalsByAccountMonth.byAccMonth.get(`${acc.id}_${referenceMonth}`) ?? 0;
                const monthYield = snap ? (snap.delta_cents ?? 0) + monthWithdrawn : 0;

                return (
                  <Card key={acc.id} className="flex flex-col justify-between gap-4 p-5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <span
                          className="h-3.5 w-3.5 rounded-full shrink-0 ring-2 ring-white/10"
                          style={{ backgroundColor: acc.color }}
                        />
                        <h3 className="text-base font-extrabold text-white">{acc.name}</h3>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openEditAccountModal(acc)}
                          className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-white"
                          title={`Editar ${acc.name}`}
                        >
                          <IconEdit className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteAccount(acc.id, acc.name)}
                          className="rounded-lg p-1.5 text-zinc-500 hover:bg-red-500/20 hover:text-red-400"
                          title={`Excluir ${acc.name}`}
                        >
                          <IconTrash className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    <div>
                      <p className="text-xs font-semibold text-zinc-400">Valor Íntegro Guardado:</p>
                      <p className="text-2xl sm:text-3xl font-black text-emerald-400 tabular-nums mt-0.5">
                        {formatBRL(currentBal)}
                      </p>
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                        {monthYield !== 0 && (
                          <span className="rounded-lg bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 font-bold text-emerald-300">
                            Valorizou {monthYield > 0 ? `+${formatBRL(monthYield)}` : formatBRL(monthYield)}
                          </span>
                        )}
                        {monthWithdrawn > 0 && (
                          <span className="rounded-lg bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 font-bold text-amber-300">
                            Sacado -{formatBRL(monthWithdrawn)}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2 pt-2 border-t border-white/[0.06]">
                      <button
                        type="button"
                        onClick={() => openMonthEditor(referenceMonth)}
                        className="rounded-xl border border-white/10 bg-zinc-900 py-2.5 text-xs font-bold text-zinc-200 hover:bg-zinc-800 transition"
                      >
                        ✏️ Atualizar Valor
                      </button>
                      <button
                        type="button"
                        onClick={() => openRedeemModal(acc.id)}
                        className="rounded-xl border border-amber-500/30 bg-amber-500/15 py-2.5 text-xs font-extrabold text-amber-300 hover:bg-amber-500/25 transition"
                      >
                        ↙ Sacar Dinheiro
                      </button>
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        /* ================= MEIO 1 (MODO DETALHADO): ATUALIZAÇÃO DE VALOR & EVOLUÇÃO ================= */
        <>
          {(() => {
            const baseBalance = currentSummary.totalBalance;
            const now = new Date();
            const dayOfMonth = now.getDate();
            const businessDaysElapsed = Math.max(1, Math.round((dayOfMonth / 30) * 21));
            const dailyRate = 0.00042;
            const dailyYieldCents = Math.round(baseBalance * dailyRate);
            const projectedSoFarCents = Math.round(baseBalance * (Math.pow(1 + dailyRate, businessDaysElapsed) - 1));
            const projectedFullMonthCents = Math.round(baseBalance * (Math.pow(1 + dailyRate, 21) - 1));

            const ipcaMonthlyRate = 0.0038;
            const inflationCostCents = Math.round(baseBalance * ipcaMonthlyRate);
            const actualYieldCents = currentSummary.totalYield > 0 ? currentSummary.totalYield : projectedFullMonthCents;
            const realGainAboveInflationCents = actualYieldCents - inflationCostCents;

            return (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                {/* Projeção Diária CDI + Ganho Real vs IPCA */}
                <Card className="lg:col-span-5 border-emerald-500/25 bg-gradient-to-br from-zinc-950 via-zinc-950 to-emerald-950/20 space-y-3.5">
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                        ⚡ Projeção Diária (~100% CDI)
                      </span>
                      <h3 className="text-sm font-extrabold text-white mt-1">
                        Simulador de Rendimento & Inflação
                      </h3>
                    </div>
                    <button
                      type="button"
                      onClick={() => openMonthEditor(referenceMonth)}
                      className="rounded-xl border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-1.5 text-[11px] font-bold text-emerald-300 hover:bg-emerald-500/25 transition"
                    >
                      ✏️ Atualizar Saldos
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 text-xs">
                    <div className="rounded-xl border border-white/[0.06] bg-zinc-900/50 p-2.5">
                      <span className="text-[10px] text-zinc-400 block">Rendimento p/ Dia Útil</span>
                      <p className="font-extrabold text-emerald-400 text-sm tabular-nums mt-0.5">
                        +{formatBRL(dailyYieldCents)}/dia
                      </p>
                    </div>
                    <div className="rounded-xl border border-white/[0.06] bg-zinc-900/50 p-2.5">
                      <span className="text-[10px] text-zinc-400 block">Projetado até Hoje ({businessDaysElapsed} d.u.)</span>
                      <p className="font-extrabold text-emerald-300 text-sm tabular-nums mt-0.5">
                        +{formatBRL(projectedSoFarCents)}
                      </p>
                    </div>
                  </div>

                  <div className="rounded-xl border border-white/[0.06] bg-zinc-900/40 p-3 text-xs space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-zinc-400">Projeção Fechamento Mensal (CDI):</span>
                      <span className="font-bold text-emerald-300 tabular-nums">+{formatBRL(projectedFullMonthCents)}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-zinc-400">Inflação Estimada no Mês (IPCA ~0,38%):</span>
                      <span className="font-bold text-amber-400 tabular-nums">-{formatBRL(inflationCostCents)}</span>
                    </div>
                    <div className="flex items-center justify-between border-t border-white/[0.06] pt-1.5">
                      <span className="font-bold text-zinc-200">Ganho Real Acima da Inflação:</span>
                      <span className={`font-extrabold tabular-nums ${realGainAboveInflationCents >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                        {realGainAboveInflationCents >= 0 ? '+' : ''}{formatBRL(realGainAboveInflationCents)}
                      </span>
                    </div>
                  </div>
                  <p className="text-[10px] text-zinc-500">
                    💡 Atualize os saldos pelo botão acima e use a aba <strong>Saques por Carteira</strong> para resgates sem misturar rendimento com retiradas.
                  </p>
                </Card>

                {/* Gráfico de Evolução Patrimonial */}
                <Card className="lg:col-span-7 space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="text-sm font-extrabold text-white flex items-center gap-2">
                        <span>📈</span> Curva de Evolução Patrimonial
                      </h3>
                      <p className="text-[11px] text-zinc-400">
                        Crescimento histórico do valor íntegro acumulado mês a mês
                      </p>
                    </div>
                  </div>

                  <div className="flex items-end justify-between gap-2 h-44 pt-6 px-2">
                    {(() => {
                      const chartMonths = months.slice(-8);
                      const maxTotal = Math.max(...chartMonths.map((m) => monthlySummaries[m]?.totalBalance ?? 0), 1);
                      return chartMonths.map((m) => {
                        const bal = monthlySummaries[m]?.totalBalance ?? 0;
                        const hPct = Math.max(8, Math.round((bal / maxTotal) * 100));
                        const isSelected = m === referenceMonth;
                        return (
                          <div key={m} className="flex-1 flex flex-col items-center gap-1.5 h-full justify-end">
                            <span className="text-[9px] font-bold text-zinc-400 tabular-nums truncate max-w-full">
                              {bal > 0 ? `R$${(bal / 100000).toFixed(1)}k` : '—'}
                            </span>
                            <div className="w-full flex justify-center items-end h-28">
                              <div
                                onClick={() => openMonthEditor(m)}
                                className={`cursor-pointer w-full max-w-10 rounded-t-xl transition-all duration-500 ${
                                  isSelected
                                    ? 'bg-gradient-to-t from-emerald-600 to-teal-300 shadow-lg shadow-emerald-500/25'
                                    : 'bg-zinc-800 hover:bg-zinc-700'
                                }`}
                                style={{ height: `${hPct}%` }}
                                title={`${formatMonthHeader(m)}: ${formatBRL(bal)}`}
                              />
                            </div>
                            <span className={`text-[10px] font-bold uppercase ${isSelected ? 'text-emerald-300' : 'text-zinc-500'}`}>
                              {formatMonthHeader(m)}
                            </span>
                          </div>
                        );
                      });
                    })()}
                  </div>
                </Card>
              </div>
            );
          })()}

          {/* Distribuição da Carteira por Conta */}
          <DistributionChart
            title={`Alocação do Valor Íntegro (${formatMonthHeader(referenceMonth)})`}
            subtitle="Participação atual de cada corretora já descontando eventuais saques"
            items={portfolioDistribution}
            storageKey="invest_distribution"
          />

          {/* Planilha de Evolução Patrimonial (Com Valorização e Saques separados por carteira!) */}
          <Card className="!p-0 overflow-hidden">
            <div
              className={`flex flex-wrap items-center justify-between gap-2 px-4 py-3.5 ${
                tableCollapse.isOpen ? 'border-b border-white/[0.06]' : ''
              } bg-zinc-900/40 cursor-pointer select-none group`}
              onClick={tableCollapse.toggle}
            >
              <div className="flex items-center gap-2.5">
                <CollapseButton
                  isOpen={tableCollapse.isOpen}
                  onToggle={tableCollapse.toggle}
                />
                <div>
                  <h2 className="font-bold text-sm text-white group-hover:text-emerald-300 transition">
                    Planilha de Evolução Patrimonial (Saldos, Valorização e Saques)
                  </h2>
                  <p className="text-[11px] text-zinc-500">
                    Clique no mês para atualizar saldos ou agrupe anos antigos para facilitar a leitura
                  </p>
                </div>
              </div>
              {tableCollapse.isOpen && (
                <div
                  className="flex items-center gap-1.5"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() => scrollTableBy(-360)}
                    className="h-7 w-7 rounded-lg bg-zinc-900 border border-white/[0.08] text-zinc-300 hover:bg-zinc-800 hover:text-white flex items-center justify-center text-xs transition"
                    title="Rolar meses para a esquerda"
                    aria-label="Rolar para esquerda"
                  >
                    ‹
                  </button>
                  <span className="rounded-lg bg-zinc-900 border border-white/[0.06] px-2.5 py-1 text-[11px] font-medium text-zinc-400">
                    Arraste ↔
                  </span>
                  <button
                    type="button"
                    onClick={() => scrollTableBy(360)}
                    className="h-7 w-7 rounded-lg bg-zinc-900 border border-white/[0.08] text-zinc-300 hover:bg-zinc-800 hover:text-white flex items-center justify-center text-xs transition"
                    title="Rolar meses para a direita"
                    aria-label="Rolar para direita"
                  >
                    ›
                  </button>
                </div>
              )}
            </div>

            <CollapsibleContent isOpen={tableCollapse.isOpen}>
              {/* Barra de Agrupamento por Ano (salvo automaticamente) */}
              {yearGroups.length > 1 && (
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-zinc-950/90 border-b border-white/[0.06]">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-zinc-500 mr-1">
                      Agrupar por ano:
                    </span>
                    {yearGroups.map((grp) => (
                      <button
                        key={grp.year}
                        type="button"
                        onClick={() => toggleYearGroup(grp.year)}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition ${
                          grp.isCollapsed
                            ? 'border-amber-500/35 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                            : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                        }`}
                        title={
                          grp.isCollapsed
                            ? `Clique para expandir os ${grp.months.length} meses de ${grp.year}`
                            : `Clique para agrupar ${grp.year} em 1 coluna resumo`
                        }
                      >
                        <span>{grp.isCollapsed ? '▸' : '▾'}</span>
                        <span>{grp.year}</span>
                        <span className="text-[10px] opacity-75">
                          {grp.isCollapsed ? '(agrupado)' : `(${grp.months.length}m)`}
                        </span>
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        updateCollapsedYears(() =>
                          yearGroups.filter((g) => g.year !== referenceYear).map((g) => g.year),
                        )
                      }
                      className="rounded-lg border border-white/[0.08] bg-zinc-900 px-2.5 py-1 text-[10px] font-bold text-zinc-300 hover:bg-zinc-800 hover:text-white transition"
                      title={`Agrupar todos os anos anteriores e manter apenas ${referenceYear} aberto`}
                    >
                      Só {referenceYear} aberto
                    </button>
                    {collapsedYears.length > 0 && (
                      <button
                        type="button"
                        onClick={() => updateCollapsedYears(() => [])}
                        className="rounded-lg border border-white/[0.08] bg-zinc-900 px-2.5 py-1 text-[10px] font-bold text-zinc-400 hover:bg-zinc-800 hover:text-white transition"
                      >
                        Expandir todos
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div ref={tableScrollRef} className="overflow-x-auto table-scrollbar">
                <table className="w-full text-left text-xs whitespace-nowrap border-collapse">
                  <thead>
                    {/* Linha 1: Cabeçalho de Grupos de Ano */}
                    {yearGroups.length > 1 && (
                      <tr className="border-b border-white/[0.06] bg-zinc-950/90 text-[10px] font-extrabold uppercase tracking-wider">
                        <th className="sticky left-0 z-20 bg-zinc-950 px-4 py-1.5 border-r border-white/[0.08] text-zinc-500">
                          Período / Ano
                        </th>
                        {yearGroups.map((grp) => (
                          <th
                            key={grp.year}
                            colSpan={grp.isCollapsed ? 1 : grp.months.length}
                            onClick={() => toggleYearGroup(grp.year)}
                            className={`px-3 py-1.5 text-center border-l border-white/[0.06] cursor-pointer select-none transition ${
                              grp.isCollapsed
                                ? 'bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
                                : 'bg-zinc-900/60 text-zinc-300 hover:bg-zinc-800/80 hover:text-emerald-300'
                            }`}
                            title={
                              grp.isCollapsed
                                ? `Expandir meses de ${grp.year}`
                                : `Agrupar ${grp.year} em resumo anual`
                            }
                          >
                            <span className="inline-flex items-center gap-1.5">
                              <span>{grp.isCollapsed ? '▸' : '▾'}</span>
                              <span>{grp.year}</span>
                              <span className="text-[9px] font-semibold opacity-70">
                                {grp.isCollapsed ? `(${grp.months.length}m agrupados)` : `(${grp.months.length}m)`}
                              </span>
                            </span>
                          </th>
                        ))}
                      </tr>
                    )}

                    {/* Linha 2: Cabeçalho de Meses / Resumo Anual */}
                    <tr className="border-b border-white/[0.08] bg-zinc-900/90 text-zinc-400 font-bold uppercase tracking-wider text-[11px]">
                      <th className="sticky left-0 z-20 bg-zinc-900 px-4 py-3 border-r border-white/[0.08] min-w-52">
                        Instituição / Mês
                      </th>
                      {tableColumns.map((col) =>
                        col.kind === 'year' ? (
                          <th
                            key={col.key}
                            className="px-4 py-3 text-right min-w-32 bg-amber-500/[0.07] text-amber-300 border-l border-amber-500/20 hover:bg-amber-500/15 cursor-pointer transition"
                            onClick={() => toggleYearGroup(col.year)}
                            title={`Clique para expandir os meses de ${col.year}`}
                          >
                            <span className="inline-flex items-center gap-1">
                              <span>TOTAL {col.year}</span>
                              <span className="text-[10px] opacity-80">▸</span>
                            </span>
                          </th>
                        ) : (
                          <th
                            key={col.key}
                            className={`px-4 py-3 text-right min-w-28 hover:text-emerald-300 cursor-pointer transition ${
                              col.month === referenceMonth ? 'text-emerald-300 bg-emerald-500/[0.06]' : ''
                            }`}
                            onClick={() => openMonthEditor(col.month)}
                            title="Clique para editar saldos deste mês"
                          >
                            <span className="inline-flex items-center gap-1 hover:underline">
                              {formatMonthHeader(col.month)}
                              <span className="text-[10px] opacity-60">✏️</span>
                            </span>
                          </th>
                        ),
                      )}
                    </tr>
                  </thead>

                  <tbody className="divide-y divide-white/[0.05] font-medium">
                    {data.accounts.map((acc) => (
                      <Fragment key={acc.id}>
                        {/* 1. Linha Valor Íntegro da Carteira */}
                        <tr className="hover:bg-zinc-900/40 transition">
                          <td className="sticky left-0 z-10 bg-zinc-950 px-4 py-3 border-r border-white/[0.06] font-bold flex items-center justify-between gap-2 text-zinc-100">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span
                                className="w-2.5 h-2.5 rounded-full shrink-0 ring-2 ring-white/10"
                                style={{ backgroundColor: acc.color }}
                              />
                              <span className="truncate">{acc.name}</span>
                            </div>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => openRedeemModal(acc.id)}
                                className="rounded-md border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-300 hover:bg-amber-500/20 transition"
                                title={`Sacar saldo de ${acc.name}`}
                              >
                                Sacar
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditAccountModal(acc)}
                                className="rounded-md p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 transition"
                                title={`Editar ${acc.name}`}
                              >
                                <IconEdit className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteAccount(acc.id, acc.name)}
                                className="rounded-md p-1 text-zinc-500 hover:bg-red-500/20 hover:text-red-400 transition"
                                title={`Excluir ${acc.name}`}
                              >
                                <IconTrash className="h-3 w-3" />
                              </button>
                            </div>
                          </td>
                          {tableColumns.map((col) => {
                            if (col.kind === 'year') {
                              const closingBal = getAccountBalanceAtMonth(acc.id, col.lastMonth);
                              return (
                                <td
                                  key={col.key}
                                  className="px-4 py-3 text-right tabular-nums font-bold text-amber-100 bg-amber-500/[0.04] border-l border-amber-500/15"
                                  title={`Saldo no fechamento de ${col.year} (${formatMonthHeader(col.lastMonth)})`}
                                >
                                  {closingBal > 0 ? formatBRL(closingBal) : '—'}
                                </td>
                              );
                            }
                            const snap = snapshotMap.get(`${acc.id}_${col.month}`);
                            const fallbackBal = getPreviousBalance(acc.id, col.month);
                            return (
                              <td key={col.key} className="px-4 py-3 text-right tabular-nums font-bold text-zinc-100">
                                {snap ? formatBRL(snap.balance_cents) : fallbackBal > 0 ? <span className="text-zinc-500">{formatBRL(fallbackBal)}</span> : '—'}
                              </td>
                            );
                          })}
                        </tr>

                        {/* 2. Linha Valorização / Rendimento da Carteira */}
                        <tr className="bg-zinc-950/60 hover:bg-zinc-900/30 transition text-[11px]">
                          <td className="sticky left-0 z-10 bg-zinc-950 px-4 py-1.5 border-r border-white/[0.06] text-zinc-500 pl-8">
                            ↳ Valorização / Rendimento
                          </td>
                          {tableColumns.map((col) => {
                            if (col.kind === 'year') {
                              let yearYield = 0;
                              let hasAnySnap = false;
                              for (const m of col.months) {
                                const s = snapshotMap.get(`${acc.id}_${m}`);
                                if (s) {
                                  hasAnySnap = true;
                                  const w = withdrawalsByAccountMonth.byAccMonth.get(`${acc.id}_${m}`) ?? 0;
                                  yearYield += (s.delta_cents ?? 0) + w;
                                }
                              }
                              return (
                                <td
                                  key={col.key}
                                  className={`px-4 py-1.5 text-right tabular-nums font-semibold bg-amber-500/[0.03] border-l border-amber-500/15 ${
                                    yearYield > 0 ? 'text-emerald-400' : yearYield < 0 ? 'text-red-400' : 'text-zinc-600'
                                  }`}
                                >
                                  {hasAnySnap ? (yearYield > 0 ? `+${formatBRL(yearYield)}` : formatBRL(yearYield)) : '—'}
                                </td>
                              );
                            }
                            const snap = snapshotMap.get(`${acc.id}_${col.month}`);
                            const wCents = withdrawalsByAccountMonth.byAccMonth.get(`${acc.id}_${col.month}`) ?? 0;
                            const yieldVal = snap ? (snap.delta_cents ?? 0) + wCents : 0;
                            return (
                              <td
                                key={col.key}
                                className={`px-4 py-1.5 text-right tabular-nums font-semibold ${
                                  yieldVal > 0 ? 'text-emerald-400' : yieldVal < 0 ? 'text-red-400' : 'text-zinc-600'
                                }`}
                              >
                                {snap ? (yieldVal > 0 ? `+${formatBRL(yieldVal)}` : formatBRL(yieldVal)) : '—'}
                              </td>
                            );
                          })}
                        </tr>

                        {/* 3. Linha Saques Realizados na Carteira */}
                        <tr className="bg-zinc-950/80 hover:bg-zinc-900/30 transition text-[11px]">
                          <td className="sticky left-0 z-10 bg-zinc-950 px-4 py-1.5 border-r border-white/[0.06] text-amber-400/80 pl-8">
                            ↳ Saques realizados
                          </td>
                          {tableColumns.map((col) => {
                            if (col.kind === 'year') {
                              const yearWithdrawn = col.months.reduce(
                                (sum, m) => sum + (withdrawalsByAccountMonth.byAccMonth.get(`${acc.id}_${m}`) ?? 0),
                                0,
                              );
                              return (
                                <td
                                  key={col.key}
                                  className={`px-4 py-1.5 text-right tabular-nums font-bold bg-amber-500/[0.03] border-l border-amber-500/15 ${
                                    yearWithdrawn > 0 ? 'text-amber-300' : 'text-zinc-700'
                                  }`}
                                >
                                  {yearWithdrawn > 0 ? `-${formatBRL(yearWithdrawn)}` : '—'}
                                </td>
                              );
                            }
                            const wCents = withdrawalsByAccountMonth.byAccMonth.get(`${acc.id}_${col.month}`) ?? 0;
                            return (
                              <td
                                key={col.key}
                                className={`px-4 py-1.5 text-right tabular-nums font-bold ${
                                  wCents > 0 ? 'text-amber-300' : 'text-zinc-700'
                                }`}
                              >
                                {wCents > 0 ? `-${formatBRL(wCents)}` : '—'}
                              </td>
                            );
                          })}
                        </tr>
                      </Fragment>
                    ))}

                    {/* Linha TOTAL PATRIMÔNIO ÍNTEGRO */}
                    <tr className="border-t-2 border-white/[0.1] bg-zinc-900/80 font-extrabold text-white">
                      <td className="sticky left-0 z-10 bg-zinc-900 px-4 py-3.5 border-r border-white/[0.08]">
                        VALOR ÍNTEGRO TOTAL
                      </td>
                      {tableColumns.map((col) => {
                        if (col.kind === 'year') {
                          const bal = yearlySummaries[col.year]?.closingBalance ?? 0;
                          return (
                            <td
                              key={col.key}
                              className="px-4 py-3.5 text-right tabular-nums text-emerald-300 text-sm bg-amber-500/[0.06] border-l border-amber-500/20"
                            >
                              {bal ? formatBRL(bal) : '—'}
                            </td>
                          );
                        }
                        const s = monthlySummaries[col.month];
                        return (
                          <td key={col.key} className="px-4 py-3.5 text-right tabular-nums text-emerald-400 text-sm">
                            {s?.totalBalance ? formatBRL(s.totalBalance) : '—'}
                          </td>
                        );
                      })}
                    </tr>

                    {/* Linha Valorização Bruta */}
                    <tr className="bg-zinc-950 hover:bg-zinc-900/30 font-semibold text-zinc-300">
                      <td className="sticky left-0 z-10 bg-zinc-950 px-4 py-2 border-r border-white/[0.06] text-[11px] text-emerald-400">
                        Valorizou no Mês (Bruto)
                      </td>
                      {tableColumns.map((col) => {
                        const val =
                          col.kind === 'year'
                            ? yearlySummaries[col.year]?.totalYield ?? 0
                            : monthlySummaries[col.month]?.totalYield ?? 0;
                        return (
                          <td
                            key={col.key}
                            className={`px-4 py-2 text-right tabular-nums text-[11px] font-bold ${
                              col.kind === 'year' ? 'bg-amber-500/[0.03] border-l border-amber-500/15 ' : ''
                            }${val > 0 ? 'text-emerald-400' : 'text-zinc-600'}`}
                          >
                            {val > 0 ? `+${formatBRL(val)}` : '—'}
                          </td>
                        );
                      })}
                    </tr>

                    {/* Linha Total de Saques no Mês */}
                    <tr className="bg-zinc-950/90 hover:bg-zinc-900/30 font-semibold">
                      <td className="sticky left-0 z-10 bg-zinc-950 px-4 py-2 border-r border-white/[0.06] text-[11px] text-amber-300">
                        Total de Saques no Mês
                      </td>
                      {tableColumns.map((col) => {
                        const val =
                          col.kind === 'year'
                            ? yearlySummaries[col.year]?.totalWithdrawn ?? 0
                            : monthlySummaries[col.month]?.totalWithdrawn ?? 0;
                        return (
                          <td
                            key={col.key}
                            className={`px-4 py-2 text-right tabular-nums text-[11px] font-bold ${
                              col.kind === 'year' ? 'bg-amber-500/[0.03] border-l border-amber-500/15 ' : ''
                            }${val > 0 ? 'text-amber-300' : 'text-zinc-600'}`}
                          >
                            {val > 0 ? `-${formatBRL(val)}` : '—'}
                          </td>
                        );
                      })}
                    </tr>

                    {/* Linha Atribuído na Categoria Investimento */}
                    <tr className="bg-blue-950/20 hover:bg-blue-950/30 font-bold">
                      <td className="sticky left-0 z-10 bg-zinc-950 px-4 py-2.5 border-r border-white/[0.06] text-[11px] text-blue-300">
                        📈 Líquido na Categoria ({linkedCat ? linkedCat.name : 'Investimento'})
                      </td>
                      {tableColumns.map((col) => {
                        const val =
                          col.kind === 'year'
                            ? yearlySummaries[col.year]?.netCategoryValue ?? 0
                            : monthlySummaries[col.month]?.netCategoryValue ?? 0;
                        return (
                          <td
                            key={col.key}
                            className={`px-4 py-2.5 text-right tabular-nums text-[11px] font-extrabold ${
                              col.kind === 'year' ? 'bg-amber-500/[0.03] border-l border-amber-500/15 ' : ''
                            }${val > 0 ? 'text-blue-300' : 'text-zinc-600'}`}
                          >
                            {val > 0 ? formatBRL(val) : '—'}
                          </td>
                        );
                      })}
                    </tr>
                  </tbody>
                </table>
              </div>
            </CollapsibleContent>
          </Card>
        </>
      )}

      {/* Modal: Atualizar Saldo do Mês (Meio 1) */}
      <Modal
        isOpen={isUpdateModalOpen}
        onClose={() => setIsUpdateModalOpen(false)}
        maxWidth="max-w-lg"
      >
        <div className="flex items-center justify-between pb-3 border-b border-white/[0.08]">
          <div>
            <h3 className="text-lg font-bold text-white">Atualizar Saldos do Mês</h3>
            <p className="text-xs text-zinc-400">
              Informe o valor íntegro atual de cada corretora. Eventuais saques feitos no mês são preservados separadamente!
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => openMonthEditor(shiftMonth(targetMonth, -1))}
              className="h-8 w-8 rounded-lg bg-zinc-900 text-zinc-400 hover:text-white flex items-center justify-center text-sm border border-white/[0.08] transition"
              title="Mês anterior"
            >
              ‹
            </button>
            <input
              type="month"
              value={targetMonth}
              onClick={(e) => openNativePicker(e.currentTarget)}
              onChange={(e) => openMonthEditor(e.target.value)}
              className="bg-zinc-900 text-xs font-bold px-2.5 py-1.5 rounded-xl border border-white/[0.1] text-zinc-200 outline-none"
            />
            <button
              type="button"
              onClick={() => openMonthEditor(shiftMonth(targetMonth, 1))}
              className="h-8 w-8 rounded-lg bg-zinc-900 text-zinc-400 hover:text-white flex items-center justify-center text-sm border border-white/[0.08] transition"
              title="Próximo mês"
            >
              ›
            </button>
          </div>
        </div>

        <form onSubmit={handleSaveMonth} className="mt-4 space-y-4">
          <div className="max-h-[60vh] overflow-y-auto space-y-3 pr-1">
            {data.accounts.map((acc) => {
              const prevBal = getPreviousBalance(acc.id, targetMonth);
              const withdrawnInMonth = withdrawalsByAccountMonth.byAccMonth.get(`${acc.id}_${targetMonth}`) ?? 0;
              const defaultIntact = Math.max(0, prevBal - withdrawnInMonth);
              const rawVal = formBalances[acc.id] ?? '';
              const currentCents = rawVal.trim() ? (parseBRL(rawVal) ?? 0) : defaultIntact;
              const netDiff = currentCents - prevBal;
              const grossYield = netDiff + withdrawnInMonth;
              const pct = prevBal > 0 ? ((grossYield / prevBal) * 100).toFixed(1) : null;

              return (
                <div
                  key={acc.id}
                  className="rounded-xl border border-white/[0.07] bg-zinc-900/50 p-3.5 space-y-2.5"
                >
                  <div className="flex items-center justify-between flex-wrap gap-1">
                    <div className="flex items-center gap-2">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: acc.color }}
                      />
                      <span className="font-bold text-sm text-zinc-100">{acc.name}</span>
                    </div>
                    <span className="text-[11px] text-zinc-500">
                      Mês anterior:{' '}
                      <button
                        type="button"
                        onClick={() => setFormBalances((prev) => ({ ...prev, [acc.id]: centsToInput(defaultIntact) }))}
                        className="text-zinc-300 font-bold hover:text-emerald-400 hover:underline transition"
                        title="Preencher com saldo base"
                      >
                        {formatBRL(prevBal)}
                      </button>
                    </span>
                  </div>

                  {withdrawnInMonth > 0 && (
                    <div className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-300 flex items-center justify-between">
                      <span>↙ Saques realizados neste mês:</span>
                      <strong>-{formatBRL(withdrawnInMonth)}</strong>
                    </div>
                  )}

                  <div>
                    <label className="text-[10px] uppercase font-bold text-zinc-400 block mb-1">
                      Valor Íntegro Atual na Corretora (R$)
                    </label>
                    <div className="relative">
                      <input
                        placeholder={centsToInput(defaultIntact) || '0,00'}
                        inputMode="decimal"
                        value={formBalances[acc.id] ?? ''}
                        onFocus={(e) => {
                          const target = e.target;
                          setTimeout(() => target.select(), 50);
                        }}
                        onChange={(e) =>
                          setFormBalances((prev) => ({ ...prev, [acc.id]: formatCurrencyInput(e.target.value) }))
                        }
                        className="w-full rounded-xl border border-white/[0.08] bg-zinc-950 px-3.5 py-2 text-sm text-white font-bold tabular-nums outline-none focus:border-emerald-500/60 pr-8"
                      />
                      {formBalances[acc.id] && (
                        <button
                          type="button"
                          onClick={() => setFormBalances((prev) => ({ ...prev, [acc.id]: '' }))}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-white bg-zinc-800 hover:bg-zinc-700 rounded-md text-xs w-5 h-5 flex items-center justify-center transition"
                          title="Limpar campo"
                        >
                          ✕
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Valorização calculada automaticamente em tempo real */}
                  <div className="flex items-center justify-between pt-1 text-xs px-1">
                    <span className="text-[11px] text-zinc-500">Valorização calculada no mês:</span>
                    <span
                      className={`text-xs font-bold tabular-nums ${
                        grossYield > 0
                          ? 'text-emerald-400'
                          : grossYield < 0
                          ? 'text-rose-400'
                          : 'text-zinc-500'
                      }`}
                    >
                      {grossYield > 0 ? `+${formatBRL(grossYield)}` : formatBRL(grossYield)}
                      {pct !== null && ` (${grossYield > 0 ? '+' : ''}${pct}%)`}
                      {grossYield > 0 ? ' ↗' : grossYield < 0 ? ' ↘' : ''}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex items-center gap-2.5 pt-3 border-t border-white/[0.08]">
            <button
              type="button"
              onClick={() => setIsUpdateModalOpen(false)}
              className="flex-1 rounded-xl border border-white/[0.08] bg-zinc-900 py-2.5 text-xs font-bold text-zinc-400 hover:bg-zinc-800 hover:text-white transition"
            >
              Cancelar
            </button>
            <button
              disabled={saving}
              className="flex-1 rounded-xl bg-emerald-400 py-2.5 text-xs font-extrabold text-black hover:bg-emerald-300 transition disabled:opacity-60"
            >
              {saving ? 'Salvando…' : 'Salvar Alterações'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Saque / Resgate de Investimento (Meio 2) */}
      <Modal
        isOpen={isRedeemOpen}
        onClose={() => setIsRedeemOpen(false)}
        maxWidth="max-w-md"
      >
        <div className="flex items-center justify-between pb-3 border-b border-white/[0.08]">
          <div>
            <h3 className="text-lg font-bold text-white flex items-center gap-2">
              <IconArrowDownLeft className="h-5 w-5 text-amber-400" /> Registrar Saque de Investimento
            </h3>
            <p className="text-xs text-zinc-400 mt-0.5">
              Atualiza imediatamente o valor íntegro da carteira, credita na conta destino e desconta do saldo da categoria de investimento.
            </p>
          </div>
        </div>

        <form onSubmit={handleConfirmRedeem} className="mt-4 space-y-4">
          {/* Seleção de Carteira de Origem */}
          <div>
            <label className="text-xs font-bold uppercase tracking-wider text-zinc-400 block mb-1.5">
              Carteira de Origem (Saque)
            </label>
            <CustomSelect
              value={String(redeemAccountId ?? '')}
              onChange={(val) => setRedeemAccountId(Number(val))}
              options={data.accounts.map((acc) => {
                const bal = getAccountBalanceAtMonth(acc.id, redeemOpMonth) || getAccountLatestBalance(acc.id);
                return {
                  value: String(acc.id),
                  label: `${acc.name} — Valor íntegro: ${formatBRL(bal)}`,
                  badge: bal <= 0 ? 'Sem saldo' : undefined,
                };
              })}
              searchPlaceholder="Buscar corretora..."
            />
            <div className="mt-1 flex items-center justify-between text-xs text-zinc-400">
              <span>Valor íntegro disponível:</span>
              <span className="font-bold text-zinc-200">{formatBRL(selectedRedeemBal)}</span>
            </div>
          </div>

          {/* Seleção de Conta de Destino */}
          <div>
            <label className="text-xs font-bold uppercase tracking-wider text-zinc-400 block mb-1.5">
              Conta de Destino (Receber Dinheiro)
            </label>
            <CustomSelect
              value={redeemDestAccount}
              onChange={setRedeemDestAccount}
              options={
                userAccounts.length === 0
                  ? [{ value: 'nubank', label: 'NUBANK (Padrão)' }]
                  : userAccounts.map((uAcc) => ({
                      value: uAcc.slug,
                      label: uAcc.name,
                    }))
              }
              searchPlaceholder="Buscar conta..."
            />
          </div>

          {/* Valor do Resgate */}
          <div>
            <label className="text-xs font-bold uppercase tracking-wider text-zinc-400 block mb-1.5">
              Valor do Saque (R$)
            </label>
            <div className="relative">
              <input
                placeholder="0,00"
                inputMode="decimal"
                value={redeemAmount}
                onFocus={(e) => e.target.select()}
                onChange={(e) => setRedeemAmount(formatCurrencyInput(e.target.value))}
                className={`w-full rounded-xl border bg-zinc-900 px-3.5 py-2.5 text-base text-white font-black tabular-nums outline-none transition pr-8 ${
                  isRedeemOverLimit
                    ? 'border-red-500/60 focus:ring-2 focus:ring-red-500/20'
                    : 'border-white/[0.08] focus:border-amber-500/60'
                }`}
                required
              />
              {redeemAmount && (
                <button
                  type="button"
                  onClick={() => setRedeemAmount('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300 text-xs p-1"
                  title="Limpar campo"
                >
                  ✕
                </button>
              )}
            </div>

            {/* Chips de Atalho de Valor */}
            <div className="mt-2 flex flex-wrap gap-1.5">
              {[10000, 50000, 100000, 200000].map((quickCents) => (
                <button
                  key={quickCents}
                  type="button"
                  onClick={() => setRedeemAmount(centsToInput(quickCents))}
                  className="rounded-lg border border-white/[0.08] bg-zinc-900 px-2.5 py-1 text-[11px] font-bold text-zinc-300 hover:bg-zinc-800 transition"
                >
                  {formatBRL(quickCents)}
                </button>
              ))}
              {selectedRedeemBal > 0 && (
                <button
                  type="button"
                  onClick={() => setRedeemAmount(centsToInput(selectedRedeemBal))}
                  className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-bold text-amber-300 hover:bg-amber-500/20 transition"
                >
                  Sacar Tudo ({formatBRL(selectedRedeemBal)})
                </button>
              )}
            </div>
          </div>

          {/* Data e Motivo opcional */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-bold uppercase tracking-wider text-zinc-400 block mb-1.5">
                Data do Saque
              </label>
              <input
                type="date"
                value={redeemDate}
                onClick={(e) => openNativePicker(e.currentTarget)}
                onChange={(e) => setRedeemDate(e.target.value)}
                className="w-full rounded-xl border border-white/[0.08] bg-zinc-900 px-3.5 py-2 text-sm text-zinc-200 font-bold outline-none focus:border-amber-500/60"
                required
              />
            </div>
            <div>
              <label className="text-xs font-bold uppercase tracking-wider text-zinc-400 block mb-1.5">
                Motivo / Nota (Opcional)
              </label>
              <input
                type="text"
                placeholder="Ex: Reforma, emergência..."
                value={redeemNote}
                onChange={(e) => setRedeemNote(e.target.value)}
                className="w-full rounded-xl border border-white/[0.08] bg-zinc-900 px-3.5 py-2 text-sm text-zinc-200 outline-none focus:border-amber-500/60"
              />
            </div>
          </div>

          {/* Card de Pré-visualização do Impacto no Valor Íntegro e Categoria */}
          {parsedRedeemCents > 0 && (
            <div
              className={`rounded-xl border p-3 text-xs space-y-1.5 ${
                isRedeemOverLimit
                  ? 'border-red-500/30 bg-red-500/10 text-red-200'
                  : 'border-white/[0.08] bg-zinc-900/60 text-zinc-300'
              }`}
            >
              {isRedeemOverLimit ? (
                <p className="font-bold text-red-400">
                  ⚠️ O valor a sacar ({formatBRL(parsedRedeemCents)}) é maior que o valor íntegro disponível ({formatBRL(selectedRedeemBal)}).
                </p>
              ) : (
                <>
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-400">Novo valor íntegro ({selectedRedeemAcc?.name}):</span>
                    <span className="font-bold text-zinc-100">
                      {formatBRL(selectedRedeemBal)} ➔ <strong className="text-amber-300">{formatBRL(redeemRemainingCents)}</strong>
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-400">
                      Crédito em {userAccounts.find((a) => a.slug === redeemDestAccount)?.name ?? 'Conta'}:
                    </span>
                    <span className="font-bold text-emerald-400">
                      +{formatBRL(parsedRedeemCents)}
                    </span>
                  </div>
                  {linkedCat && (
                    <div className="flex items-center justify-between border-t border-white/[0.06] pt-1.5">
                      <span className="text-zinc-400">Saldo na categoria {linkedCat.name}:</span>
                      <span className="font-bold text-blue-300">
                        {formatBRL(monthlySummaries[redeemOpMonth]?.netCategoryValue ?? 0)} ➔{' '}
                        {formatBRL(
                          Math.max(0, (monthlySummaries[redeemOpMonth]?.netCategoryValue ?? 0) - parsedRedeemCents),
                        )}
                      </span>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          <div className="flex items-center gap-2.5 pt-3 border-t border-white/[0.08]">
            <button
              type="button"
              onClick={() => setIsRedeemOpen(false)}
              className="flex-1 rounded-xl border border-white/[0.08] bg-zinc-900 py-2.5 text-xs font-bold text-zinc-400 hover:bg-zinc-800 hover:text-white transition"
            >
              Cancelar
            </button>
            <button
              disabled={redeeming || parsedRedeemCents <= 0 || isRedeemOverLimit}
              className="flex-1 rounded-xl bg-amber-400 py-2.5 text-xs font-extrabold text-black hover:bg-amber-300 transition disabled:opacity-50"
            >
              {redeeming ? 'Processando…' : 'Confirmar Saque'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Configurar Categoria Vinculada na Home */}
      <Modal
        isOpen={isCategoryModalOpen}
        onClose={() => setIsCategoryModalOpen(false)}
        maxWidth="max-w-md"
      >
        <h3 className="text-lg font-bold text-white">Categoria de Investimento na Home</h3>
        <p className="text-xs text-zinc-400 mt-1 leading-relaxed">
          Escolha qual categoria recebe automaticamente a valorização líquida do mês (<strong>Valorização − Saques</strong>).
          Por exemplo: se valorizou R$ 4.000 e você sacou R$ 2.000, ficam R$ 2.000 na categoria.
        </p>

        <div className="mt-4 space-y-2 max-h-64 overflow-y-auto pr-1">
          {(data.categories ?? []).map((cat) => {
            const isSelected = linkedCat?.id === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                disabled={linkingCat}
                onClick={() => handleSelectLinkedCategory(String(cat.id))}
                className={`w-full flex items-center justify-between rounded-xl border px-3.5 py-2.5 text-left text-xs font-bold transition ${
                  isSelected
                    ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                    : 'border-white/[0.08] bg-zinc-900/70 text-zinc-200 hover:bg-zinc-800'
                }`}
              >
                <span className="flex items-center gap-2">
                  <span>{getCategoryIcon(cat.name, cat.icon)}</span>
                  <span>{cat.name}</span>
                </span>
                {isSelected && <span className="text-emerald-400">✓ Vinculada</span>}
              </button>
            );
          })}

          {!linkedCat && (
            <button
              type="button"
              disabled={linkingCat}
              onClick={() => handleSelectLinkedCategory('create_default')}
              className="w-full rounded-xl border border-dashed border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5 text-xs font-extrabold text-emerald-300 hover:bg-emerald-500/20 transition"
            >
              + Criar e Vincular Categoria "INVESTIMENTOS"
            </button>
          )}

          {linkedCat && (
            <button
              type="button"
              disabled={linkingCat}
              onClick={() => handleSelectLinkedCategory('none')}
              className="w-full rounded-xl border border-white/[0.06] bg-zinc-950 px-3.5 py-2 text-xs font-semibold text-zinc-500 hover:text-zinc-300 transition"
            >
              Não atribuir a nenhuma categoria
            </button>
          )}
        </div>
      </Modal>

      {/* Modal: Adicionar Nova Corretora */}
      <Modal
        isOpen={isAddAccountOpen}
        onClose={() => setIsAddAccountOpen(false)}
        maxWidth="max-w-sm"
      >
        <h3 className="text-lg font-bold text-white">Nova Corretora / Carteira</h3>
        <p className="text-xs text-zinc-400 mt-0.5">Ex: XP, BTG, Nubank Caixinha, Inter...</p>

        <form onSubmit={handleAddAccount} className="mt-4 space-y-3.5">
          <div>
            <label className="text-xs font-bold uppercase tracking-wider text-zinc-400 block mb-1">
              Nome da Instituição
            </label>
            <input
              value={newAccountName}
              onChange={(e) => setNewAccountName(e.target.value)}
              placeholder="EX: NUBANK RESERVA"
              className="w-full rounded-xl border border-white/[0.08] bg-zinc-900 px-3.5 py-2.5 text-sm text-white font-bold outline-none uppercase focus:border-emerald-500/60"
              required
            />
          </div>

          <div>
            <label className="text-xs font-bold uppercase tracking-wider text-zinc-400 block mb-1">
              Saldo Já Existente (Opcional)
            </label>
            <input
              value={newAccountInitial}
              inputMode="decimal"
              onChange={(e) => setNewAccountInitial(formatCurrencyInput(e.target.value))}
              placeholder="0,00"
              className="w-full rounded-xl border border-white/[0.08] bg-zinc-900 px-3.5 py-2.5 text-sm text-white font-bold tabular-nums outline-none focus:border-emerald-500/60"
            />
            <p className="text-[10px] text-zinc-500 mt-1">
              Se você já tinha dinheiro guardado antes deste mês, informe aqui para iniciar a base sem contar como valorização nova.
            </p>
          </div>

          <div>
            <label className="text-xs font-bold uppercase tracking-wider text-zinc-400 block mb-1">
              Cor de Identificação
            </label>
            <div className="flex items-center gap-3">
              <input
                type="color"
                value={newAccountColor}
                onChange={(e) => setNewAccountColor(e.target.value)}
                className="h-10 w-14 rounded-xl border border-white/[0.08] bg-zinc-900 cursor-pointer p-1"
              />
              <span className="text-xs font-mono font-bold text-zinc-300">{newAccountColor}</span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 pt-3">
            <button
              type="button"
              onClick={() => setIsAddAccountOpen(false)}
              className="flex-1 rounded-xl border border-white/[0.08] bg-zinc-900 py-2.5 text-xs font-bold text-zinc-400 hover:bg-zinc-800 hover:text-white"
            >
              Cancelar
            </button>
            <button className="flex-1 rounded-xl bg-emerald-400 py-2.5 text-xs font-extrabold text-black hover:bg-emerald-300">
              Criar Corretora
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Editar Corretora */}
      <Modal
        isOpen={Boolean(isEditAccountOpen && editingAccount)}
        onClose={() => setIsEditAccountOpen(false)}
        maxWidth="max-w-sm"
      >
        {editingAccount && (
          <div>
            <h3 className="text-lg font-bold text-white">Editar Corretora</h3>
            <p className="text-xs text-zinc-400 mt-0.5">Altere o nome, cor ou remova esta corretora.</p>

            <form onSubmit={handleSaveEditAccount} className="mt-4 space-y-3.5">
              <div>
                <label className="text-xs font-bold uppercase tracking-wider text-zinc-400 block mb-1">
                  Nome da Instituição
                </label>
                <input
                  value={editAccountName}
                  onChange={(e) => setEditAccountName(e.target.value)}
                  className="w-full rounded-xl border border-white/[0.08] bg-zinc-900 px-3.5 py-2.5 text-sm text-white font-bold outline-none uppercase focus:border-emerald-500/60"
                  required
                />
              </div>

              <div>
                <label className="text-xs font-bold uppercase tracking-wider text-zinc-400 block mb-1">
                  Cor de Identificação
                </label>
                <div className="flex items-center gap-3">
                  <input
                    type="color"
                    value={editAccountColor}
                    onChange={(e) => setEditAccountColor(e.target.value)}
                    className="h-10 w-14 rounded-xl border border-white/[0.08] bg-zinc-900 cursor-pointer p-1"
                  />
                  <span className="text-xs font-mono font-bold text-zinc-300">{editAccountColor}</span>
                </div>
              </div>

              <div className="flex items-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => handleDeleteAccount(editingAccount.id, editingAccount.name)}
                  className="flex items-center justify-center gap-1 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-bold text-red-300 hover:bg-red-500/20 transition"
                  title="Excluir corretora"
                >
                  <IconTrash className="h-4 w-4" /> Excluir
                </button>
                <button
                  type="button"
                  onClick={() => setIsEditAccountOpen(false)}
                  className="flex-1 rounded-xl border border-white/[0.08] bg-zinc-900 py-2 text-xs font-bold text-zinc-400 hover:bg-zinc-800 hover:text-white"
                >
                  Cancelar
                </button>
                <button className="flex-1 rounded-xl bg-emerald-400 py-2 text-xs font-extrabold text-black hover:bg-emerald-300">
                  Salvar
                </button>
              </div>
            </form>
          </div>
        )}
      </Modal>
    </div>
  );
}
