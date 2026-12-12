import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  api,
  copyPreviousBudget,
  createSavingsGoal,
  deleteSavingsGoal,
  getCategoryIcon,
  getSavingsGoals,
  playSuccessSound,
  reorderCategories,
  replicateBudget,
  updateSavingsGoal,
  type Category,
  type Income,
  type SavingsGoal,
} from '../api';
import { useToast, useConfirm, useViewMode, useMonth } from '../context';
import { centsToInput, formatBRL, formatCurrencyInput, monthLabel, parseBRL } from '../format';
import { Card, CollapseButton, CollapsibleContent, IconPlus, IconTrash, Input, MonthPicker, PageTitle, ProgressBar, Spinner, useCollapsible } from '../components/ui';
import DistributionChart from '../components/DistributionChart';

/* =========================================================
   LINHA DE GANHO (Nome + Valor na mesma linha + Excluir)
   ========================================================= */
function IncomeRow({
  item,
  onSave,
  onDelete,
}: {
  item: Income;
  onSave: (id: number, patch: { name?: string; amount_cents?: number }) => Promise<void>;
  onDelete: (id: number, name: string) => void;
}) {
  const [name, setName] = useState(item.name);
  const [amount, setAmount] = useState(centsToInput(item.amount_cents));

  useEffect(() => {
    setName(item.name);
    setAmount(centsToInput(item.amount_cents));
  }, [item]);

  async function commitName() {
    const trimmed = name.trim();
    if (!trimmed || trimmed === item.name) {
      setName(item.name);
      return;
    }
    await onSave(item.id, { name: trimmed }).catch(() => setName(item.name));
  }

  async function commitAmount() {
    const parsed = parseBRL(amount);
    if (parsed === null || parsed === item.amount_cents) {
      setAmount(centsToInput(item.amount_cents));
      return;
    }
    await onSave(item.id, { amount_cents: parsed }).catch(() => setAmount(centsToInput(item.amount_cents)));
  }

  return (
    <div className="flex items-center gap-2.5 py-2.5 px-2 rounded-xl transition hover:bg-zinc-900/40">
      <div className="flex-1 min-w-0">
        <Input
          value={name}
          placeholder="Nome da fonte de renda"
          onChange={(e) => setName(e.target.value)}
          onBlur={commitName}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          className="font-semibold"
        />
        {item.current_month_amount_cents !== null && item.current_month_amount_cents !== undefined && (
          <span className="inline-block mt-0.5 text-[10px] font-bold text-emerald-400">
            ✓ Valor deste mês
          </span>
        )}
      </div>

      <div className="w-36 sm:w-44 shrink-0 flex items-center rounded-xl border border-white/[0.08] bg-zinc-900/90 px-3 py-2 focus-within:border-emerald-500/60 focus-within:ring-2 focus-within:ring-emerald-500/20">
        <span className="text-xs font-bold text-zinc-500 mr-1.5 select-none">R$</span>
        <input
          value={amount}
          placeholder="0,00"
          inputMode="decimal"
          onChange={(e) => setAmount(formatCurrencyInput(e.target.value))}
          onBlur={commitAmount}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          className="w-full bg-transparent text-right font-extrabold text-emerald-400 tabular-nums outline-none placeholder:text-zinc-700"
        />
      </div>

      <button
        onClick={() => onDelete(item.id, item.name)}
        className="rounded-xl p-2 text-zinc-600 hover:bg-red-500/10 hover:text-red-400 transition"
        title="Excluir ganho"
        aria-label="Excluir"
      >
        <IconTrash className="h-5 w-5" />
      </button>
    </div>
  );
}

/* =========================================================
   LINHA DE CATEGORIA / GASTO PREVISTO
   ========================================================= */
function CategoryRow({
  item,
  totalIncome,
  isSimple,
  onSave,
  onDelete,
  onMove,
}: {
  item: Category;
  totalIncome: number;
  isSimple?: boolean;
  onSave: (id: number, patch: { name?: string; budget_cents?: number; note?: string; is_fixed?: number; icon?: string }) => Promise<void>;
  onDelete: (id: number, name: string) => void;
  onMove?: (dir: -1 | 1) => void;
}) {
  const [name, setName] = useState(item.name);
  const [budget, setBudget] = useState(centsToInput(item.budget_cents));
  const [note, setNote] = useState(item.note);
  const [icon, setIcon] = useState(item.icon || '');
  const [pickingIcon, setPickingIcon] = useState(false);
  const isFixed = item.is_fixed === undefined ? 1 : Number(item.is_fixed);

  useEffect(() => {
    setName(item.name);
    setBudget(centsToInput(item.budget_cents));
    setNote(item.note);
    setIcon(item.icon || '');
  }, [item]);

  async function commitName() {
    const trimmed = name.trim();
    if (!trimmed || trimmed === item.name) {
      setName(item.name);
      return;
    }
    await onSave(item.id, { name: trimmed }).catch(() => setName(item.name));
  }

  async function commitBudget() {
    const parsed = parseBRL(budget);
    if (parsed === null || parsed === item.budget_cents) {
      setBudget(centsToInput(item.budget_cents));
      return;
    }
    await onSave(item.id, { budget_cents: parsed }).catch(() => setBudget(centsToInput(item.budget_cents)));
  }

  async function commitNote() {
    const trimmed = note.trim();
    if (trimmed === item.note) return;
    await onSave(item.id, { note: trimmed }).catch(() => setNote(item.note));
  }

  async function toggleFixed() {
    const next = isFixed === 1 ? 0 : 1;
    await onSave(item.id, { is_fixed: next });
  }

  const incomeShare =
    totalIncome > 0 && item.budget_cents > 0
      ? ((item.budget_cents / totalIncome) * 100).toFixed(1)
      : null;

  return (
    <div className="py-3 space-y-2 transition hover:bg-zinc-900/35 px-2.5 rounded-2xl">
      <div className="flex items-center gap-2">
        {/* Item 27: Botões de Reordenação */}
        {!isSimple && onMove && (
          <div className="flex flex-col gap-0.5 shrink-0">
            <button
              type="button"
              onClick={() => onMove(-1)}
              className="rounded bg-zinc-900 px-1.5 py-0.5 text-[9px] text-zinc-400 hover:bg-zinc-800 hover:text-white"
              title="Mover para cima"
            >
              ▲
            </button>
            <button
              type="button"
              onClick={() => onMove(1)}
              className="rounded bg-zinc-900 px-1.5 py-0.5 text-[9px] text-zinc-400 hover:bg-zinc-800 hover:text-white"
              title="Mover para baixo"
            >
              ▼
            </button>
          </div>
        )}

        {/* Item 28: Ícone da Categoria */}
        <button
          type="button"
          onClick={() => !isSimple && setPickingIcon((p) => !p)}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/[0.08] bg-zinc-900 text-base hover:border-emerald-500/40 transition"
          title="Ícone desta categoria"
        >
          {getCategoryIcon(name, icon)}
        </button>

        {/* Botão de Alternar Fixa / Variável */}
        {!isSimple && (
          <button
            type="button"
            onClick={toggleFixed}
            className={`shrink-0 rounded-xl px-2.5 py-2 text-xs font-extrabold border transition ${
              isFixed === 1
                ? 'bg-blue-500/15 text-blue-300 border-blue-500/35 hover:bg-blue-500/25'
                : 'bg-purple-500/15 text-purple-300 border-purple-500/35 hover:bg-purple-500/25'
            }`}
            title={
              isFixed === 1
                ? 'Categoria Fixa (com teto). Clique para mudar para Variável.'
                : 'Categoria Variável (Por Fora). Clique para mudar para Fixa.'
            }
          >
            {isFixed === 1 ? 'Fixa' : 'Variável'}
          </button>
        )}

        {/* Campo Nome da Categoria */}
        <div className="flex-1 min-w-0">
          <Input
            value={name}
            placeholder="Nome da categoria"
            onChange={(e) => setName(e.target.value)}
            onBlur={commitName}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            className="font-bold"
          />
        </div>

        {/* Campo Teto Mensal R$ */}
        <div
          className={`w-36 sm:w-44 shrink-0 flex items-center rounded-xl border px-3 py-2 focus-within:ring-2 ${
            isFixed === 1
              ? 'border-white/[0.08] bg-zinc-900/90 focus-within:border-blue-500/60 focus-within:ring-blue-500/20'
              : 'border-purple-500/25 bg-purple-950/15 focus-within:border-purple-500/60 focus-within:ring-purple-500/20'
          }`}
        >
          <span className="text-xs font-bold text-zinc-500 mr-1.5 select-none">R$</span>
          <input
            value={budget}
            placeholder="0,00"
            inputMode="decimal"
            onChange={(e) => setBudget(formatCurrencyInput(e.target.value))}
            onBlur={commitBudget}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            className={`w-full bg-transparent text-right font-extrabold tabular-nums outline-none placeholder:text-zinc-700 ${
              isFixed === 1 ? 'text-zinc-100' : 'text-purple-300'
            }`}
          />
        </div>

        {/* Botão Excluir */}
        <button
          onClick={() => onDelete(item.id, item.name)}
          className="rounded-xl p-2 text-zinc-600 hover:bg-red-500/10 hover:text-red-400 transition"
          title="Excluir categoria"
          aria-label="Excluir"
        >
          <IconTrash className="h-5 w-5" />
        </button>
      </div>

      {/* Linha auxiliar: Observação e indicador de % da renda ou Por Fora */}
      {!isSimple && (
        <div className="flex items-center gap-2 pl-2 sm:pl-14 pr-10">
          <input
            value={note}
            placeholder={
              isFixed === 1
                ? 'Adicionar nota / descrição (ex: XBOX - 20 + GEMINI IA - 36)...'
                : 'Observação da categoria variável...'
            }
            onChange={(e) => setNote(e.target.value)}
            onBlur={commitNote}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            className="w-full rounded-lg bg-zinc-900/50 px-3 py-1.5 text-xs text-zinc-300 placeholder:text-zinc-600 outline-none border border-transparent focus:border-white/15 focus:bg-zinc-900"
          />
          {isFixed === 1 && (
            <span
              className={`shrink-0 rounded-md border px-2 py-0.5 text-[10px] font-bold tabular-nums ${
                item.current_month_budget_cents !== null && item.current_month_budget_cents !== undefined
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : 'border-white/[0.06] bg-zinc-900 text-zinc-500'
              }`}
              title={
                item.current_month_budget_cents !== null && item.current_month_budget_cents !== undefined
                  ? 'Meta personalizada definida especificamente para este mês'
                  : 'Valor herdado da base vigente (edite o valor acima para personalizar este mês)'
              }
            >
              {item.current_month_budget_cents !== null && item.current_month_budget_cents !== undefined
                ? 'Meta do mês'
                : 'Base vigente'}
            </span>
          )}
          {isFixed === 1 && incomeShare && (
            <span className="shrink-0 rounded-md bg-zinc-900 border border-white/[0.06] px-2 py-0.5 text-[10px] font-bold text-zinc-400 tabular-nums">
              {incomeShare}% da renda
            </span>
          )}
          {isFixed === 0 && (
            <span className="shrink-0 text-[10px] font-bold text-purple-300 bg-purple-500/15 px-2 py-0.5 rounded-md border border-purple-500/25">
              Por Fora
            </span>
          )}
        </div>
      )}

      {/* Item 28: Seletor de Ícones Personalizados */}
      {pickingIcon && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-white/10 bg-zinc-900 p-2.5 ml-2 sm:ml-14">
          <span className="text-[10px] font-bold text-zinc-400 mr-1">Ícone:</span>
          {['🏢', '⚡', '🌐', '📱', '🔥', '🛒', '💊', '⛽', '🚗', '📈', '💜', '🍔', '🎬', '💈', '👕', '🎮', '📚', '🐾', '✈️', '🏷️'].map((emo) => (
            <button
              key={emo}
              type="button"
              onClick={async () => {
                setIcon(emo);
                setPickingIcon(false);
                await onSave(item.id, { icon: emo });
              }}
              className="rounded-lg bg-zinc-800 p-1.5 text-sm hover:bg-emerald-500/20 hover:scale-110 transition"
            >
              {emo}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/* =========================================================
   FORMULÁRIO PARA ADICIONAR NOVO GANHO
   ========================================================= */
function AddIncomeRow({ onAdd }: { onAdd: (name: string, amountCents: number) => Promise<void> }) {
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  async function submit(e: FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return toast('Informe o nome do ganho', 'error');
    const cents = parseBRL(amount || '0');
    if (cents === null) return toast('Valor inválido', 'error');

    setBusy(true);
    try {
      await onAdd(trimmed, cents);
      setName('');
      setAmount('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex items-center gap-2.5 border-t border-dashed border-white/[0.08] pt-3.5 mt-2">
      <div className="flex-1 min-w-0">
        <Input
          value={name}
          placeholder="Adicionar nova fonte de renda..."
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="w-36 sm:w-44 shrink-0 flex items-center rounded-xl border border-white/[0.08] bg-zinc-900/90 px-3 py-2">
        <span className="text-xs font-bold text-zinc-500 mr-1.5">R$</span>
        <input
          value={amount}
          placeholder="0,00"
          inputMode="decimal"
          onChange={(e) => setAmount(formatCurrencyInput(e.target.value))}
          className="w-full bg-transparent text-right font-extrabold text-emerald-400 tabular-nums outline-none placeholder:text-zinc-700"
        />
      </div>
      <button
        disabled={busy}
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-400 text-black shadow-md shadow-emerald-500/20 hover:bg-emerald-300 transition disabled:opacity-60"
        aria-label="Adicionar ganho"
        title="Adicionar ganho"
      >
        <IconPlus className="h-5 w-5 stroke-[2.4]" />
      </button>
    </form>
  );
}

/* =========================================================
   FORMULÁRIO PARA ADICIONAR NOVA CATEGORIA
   ========================================================= */
function AddCategoryRow({
  onAdd,
}: {
  onAdd: (name: string, budgetCents: number, note: string, isFixed: number) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [budget, setBudget] = useState('');
  const [note, setNote] = useState('');
  const [isFixed, setIsFixed] = useState(1);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  async function submit(e: FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return toast('Informe o nome da categoria', 'error');
    const cents = isFixed === 1 ? parseBRL(budget || '0') : 0;
    if (cents === null) return toast('Valor inválido', 'error');

    setBusy(true);
    try {
      await onAdd(trimmed, cents, note.trim(), isFixed);
      setName('');
      setBudget('');
      setNote('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3 rounded-2xl border border-dashed border-white/[0.1] bg-zinc-900/30 p-3.5 mt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-bold uppercase tracking-wider text-zinc-400">
          Criar Nova Categoria
        </span>
        <div className="inline-flex rounded-xl border border-white/[0.08] bg-zinc-950 p-1">
          <button
            type="button"
            onClick={() => setIsFixed(1)}
            className={`rounded-lg px-3 py-1 text-xs font-bold transition ${
              isFixed === 1
                ? 'bg-blue-500/20 text-blue-300 border border-blue-500/30'
                : 'text-zinc-400 hover:text-white'
            }`}
          >
            Fixa (Com Teto)
          </button>
          <button
            type="button"
            onClick={() => setIsFixed(0)}
            className={`rounded-lg px-3 py-1 text-xs font-bold transition ${
              isFixed === 0
                ? 'bg-purple-500/20 text-purple-300 border border-purple-500/30'
                : 'text-zinc-400 hover:text-white'
            }`}
          >
            Variável (Por Fora)
          </button>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <div className="flex-1 min-w-0">
          <Input
            value={name}
            placeholder={isFixed === 1 ? 'Ex: ACADEMIA, CONDOMÍNIO...' : 'Ex: LAZER, PRESENTES...'}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        {isFixed === 1 ? (
          <div className="w-36 sm:w-44 shrink-0 flex items-center rounded-xl border border-white/[0.08] bg-zinc-900 px-3 py-2">
            <span className="text-xs font-bold text-zinc-500 mr-1.5">R$</span>
            <input
              value={budget}
              placeholder="0,00"
              inputMode="decimal"
              onChange={(e) => setBudget(formatCurrencyInput(e.target.value))}
              className="w-full bg-transparent text-right font-extrabold text-zinc-100 tabular-nums outline-none placeholder:text-zinc-700"
            />
          </div>
        ) : (
          <div className="w-36 sm:w-44 shrink-0 flex items-center justify-center rounded-xl border border-dashed border-purple-500/30 bg-purple-500/10 px-3 py-2.5">
            <span className="text-xs font-bold text-purple-300">Usa o Por Fora</span>
          </div>
        )}
        <button
          disabled={busy}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-400 text-black shadow-md shadow-emerald-500/20 hover:bg-emerald-300 transition disabled:opacity-60"
          aria-label="Adicionar categoria"
          title="Adicionar categoria"
        >
          <IconPlus className="h-5 w-5 stroke-[2.4]" />
        </button>
      </div>
      <div>
        <input
          value={note}
          placeholder="Nota ou descrição (opcional)..."
          onChange={(e) => setNote(e.target.value)}
          className="w-full rounded-xl bg-zinc-900/60 px-3 py-2 text-xs text-zinc-300 placeholder:text-zinc-600 outline-none border border-white/[0.05] focus:border-white/15"
        />
      </div>
    </form>
  );
}

/* =========================================================
   TELA PRINCIPAL: ORÇAMENTO PESSOAL
   ========================================================= */
export default function Budget() {
  const { month } = useMonth();
  const { isSimple } = useViewMode();
  const toast = useToast();
  const confirm = useConfirm();
  const [incomes, setIncomes] = useState<Income[] | null>(null);
  const [cats, setCats] = useState<Category[] | null>(null);
  const [goals, setGoals] = useState<SavingsGoal[]>([]);
  const [catFilter, setCatFilter] = useState<'all' | 'fixed' | 'variable'>('all');
  const [replicating, setReplicating] = useState(false);
  const [showReplicateModal, setShowReplicateModal] = useState(false);
  const [replicateMonthsCount, setReplicateMonthsCount] = useState(1);

  // Estados para criar Cofre / Meta de Reserva (Item 23)
  const [goalName, setGoalName] = useState('');
  const [goalTarget, setGoalTarget] = useState('');
  const [goalCurrent, setGoalCurrent] = useState('');
  const [goalIcon, setGoalIcon] = useState('🎯');
  const [depositInputs, setDepositInputs] = useState<Record<number, string>>({});

  const summaryCollapse = useCollapsible('budget_summary', true);
  const goalsCollapse = useCollapsible('budget_goals', true);
  const incomesCollapse = useCollapsible('budget_incomes', true);
  const catsCollapse = useCollapsible('budget_categories', true);

  const budgetDistributionItems = useMemo(() => {
    return (cats ?? []).map((c) => ({
      name: c.name,
      amount_cents: c.budget_cents,
    }));
  }, [cats]);

  const load = useCallback(async () => {
    try {
      const [i, c, g] = await Promise.all([
        api<Income[]>(`/incomes?month=${month}`),
        api<Category[]>(`/categories?month=${month}`),
        getSavingsGoals(),
      ]);
      setIncomes(i);
      setCats(c);
      setGoals(g);
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  }, [month, toast]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleCopyPrevious() {
    const ok = await confirm({
      title: 'Copiar do Mês Anterior?',
      message: `Deseja puxar todas as metas e rendas vigentes do mês anterior para ${monthLabel(month)}?`,
      confirmText: 'Copiar Metas',
      cancelText: 'Cancelar',
    });
    if (!ok) return;

    try {
      setReplicating(true);
      await copyPreviousBudget(month);
      toast(`Metas copiadas para ${monthLabel(month)} com sucesso! 📋`);
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setReplicating(false);
    }
  }

  async function handleReplicateSubmit() {
    try {
      setReplicating(true);
      const res = await replicateBudget(month, replicateMonthsCount);
      toast(`Orçamento de ${monthLabel(month)} replicado com sucesso para ${res.replicated_months.length} mês(es) à frente! 🚀`);
      setShowReplicateModal(false);
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setReplicating(false);
    }
  }

  // Item 27: Reordenar categorias
  async function handleMoveCategory(catId: number, dir: -1 | 1) {
    if (!cats) return;
    const idx = cats.findIndex((c) => c.id === catId);
    if (idx < 0) return;
    const targetIdx = idx + dir;
    if (targetIdx < 0 || targetIdx >= cats.length) return;
    const next = [...cats];
    const [moved] = next.splice(idx, 1);
    next.splice(targetIdx, 0, moved);
    setCats(next);
    try {
      await reorderCategories(next.map((c) => c.id));
    } catch {
      toast('Erro ao salvar ordem das categorias', 'error');
    }
  }

  // Item 23: Criar novo Cofre / Meta
  async function handleCreateGoal(e: FormEvent) {
    e.preventDefault();
    if (!goalName.trim()) return toast('Informe o nome da meta/cofre', 'error');
    const targetCents = parseBRL(goalTarget || '0') ?? 0;
    const currentCents = parseBRL(goalCurrent || '0') ?? 0;
    try {
      const created = await createSavingsGoal({
        name: goalName.trim(),
        icon: goalIcon,
        target_cents: targetCents,
        current_cents: currentCents,
      });
      setGoals((prev) => [...prev, created]);
      setGoalName('');
      setGoalTarget('');
      setGoalCurrent('');
      playSuccessSound('coin');
      toast('Cofre / Meta criada com sucesso! 🎯');
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  }

  async function handleAddGoalAmount(goal: SavingsGoal, centsToAdd: number) {
    if (!centsToAdd || centsToAdd <= 0) return toast('Informe um valor válido', 'error');
    try {
      const upd = await updateSavingsGoal(goal.id, { add_cents: centsToAdd });
      setGoals((prev) => prev.map((g) => (g.id === goal.id ? upd : g)));
      setDepositInputs((prev) => ({ ...prev, [goal.id]: '' }));
      playSuccessSound('coin');
      toast(`+${formatBRL(centsToAdd)} guardado em "${goal.name}"!`);
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  }

  const run = async <R,>(fn: () => Promise<R>, ok?: string) => {
    try {
      const r = await fn();
      if (ok) toast(ok);
      return r;
    } catch (e) {
      toast((e as Error).message, 'error');
      throw e;
    }
  };

  if (!incomes || !cats) return <Spinner />;

  const totalIncome = incomes.reduce((s, x) => s + x.amount_cents, 0);
  const fixedCats = cats.filter((c) => c.is_fixed === undefined || c.is_fixed === 1);
  const variableCats = cats.filter((c) => c.is_fixed === 0);

  const fixedBudget = fixedCats.reduce((s, x) => s + x.budget_cents, 0);
  const leftover = totalIncome - fixedBudget;
  const committedPct = totalIncome > 0 ? Math.round((fixedBudget / totalIncome) * 100) : 0;

  const displayedCats =
    catFilter === 'fixed' ? fixedCats : catFilter === 'variable' ? variableCats : cats;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PageTitle
          title="Planejamento & Orçamento"
          subtitle={`Configure suas metas e fontes de renda por mês • ${monthLabel(month)}`}
        />
      </div>

      {/* Barra de Seleção de Mês e Replicação */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.08] bg-zinc-950/70 p-3 sm:p-4 shadow-lg">
        <div className="flex items-center gap-3">
          <MonthPicker />
          <span className="hidden md:inline-block text-xs font-semibold text-zinc-400">
            Ajuste suas metas e rendas mês a mês
          </span>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={handleCopyPrevious}
            disabled={replicating}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.1] bg-zinc-900 px-3 py-2 text-xs font-bold text-zinc-200 hover:bg-zinc-800 transition disabled:opacity-50"
            title="Copiar metas e valores do mês anterior para este mês"
          >
            <span>📋 Copiar do Mês Anterior</span>
          </button>
          <button
            type="button"
            onClick={() => setShowReplicateModal(true)}
            disabled={replicating}
            className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/15 px-3 py-2 text-xs font-bold text-emerald-300 hover:bg-emerald-500/25 transition disabled:opacity-50"
            title="Replicar metas e ganhos deste mês para meses futuros"
          >
            <span>🚀 Replicar para Próximos Meses</span>
          </button>
        </div>
      </div>

      {/* Cards Executivos de Resumo */}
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
              Visão Geral do Planejamento
            </h3>
          </div>
          <span className="text-xs text-zinc-500 font-medium">
            {summaryCollapse.isOpen ? 'Recolher resumo' : 'Expandir resumo'}
          </span>
        </div>

        <CollapsibleContent isOpen={summaryCollapse.isOpen}>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Card className="border-emerald-500/20 bg-gradient-to-br from-zinc-950 to-emerald-950/20">
              <p className="text-[11px] font-bold tracking-wider text-emerald-400/90 uppercase">
                Renda Mensal Prevista
              </p>
              <p className="mt-1 text-2xl font-black text-white tabular-nums">
                {formatBRL(totalIncome)}
              </p>
              <p className="mt-1 text-[11px] text-zinc-500">
                {incomes.length} {incomes.length === 1 ? 'fonte cadastrada' : 'fontes cadastradas'}
              </p>
            </Card>

            <Card className="border-blue-500/20 bg-gradient-to-br from-zinc-950 to-blue-950/20">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-bold tracking-wider text-blue-300 uppercase">
                  Total Fixos Orçados
                </p>
                <span className="rounded-md bg-blue-500/20 px-1.5 py-0.5 text-[10px] font-bold text-blue-300">
                  {committedPct}% da renda
                </span>
              </div>
              <p className="mt-1 text-2xl font-black text-white tabular-nums">
                {formatBRL(fixedBudget)}
              </p>
              <p className="mt-1 text-[11px] text-zinc-500">
                Soma de {fixedCats.length} categorias fixas
              </p>
            </Card>

            <Card
              className={
                leftover < 0
                  ? 'border-red-500/30 bg-gradient-to-br from-zinc-950 to-red-950/20'
                  : 'border-purple-500/25 bg-gradient-to-br from-zinc-950 to-purple-950/25'
              }
            >
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-bold tracking-wider text-purple-300 uppercase">
                  Margem "Por Fora"
                </p>
                <span className="rounded-md bg-purple-500/20 px-1.5 py-0.5 text-[10px] font-bold text-purple-300">
                  {Math.max(0, 100 - committedPct)}% livre
                </span>
              </div>
              <p
                className={`mt-1 text-2xl font-black tabular-nums ${
                  leftover < 0 ? 'text-red-400' : 'text-purple-300'
                }`}
              >
                {formatBRL(leftover)}
              </p>
              <p className="mt-1 text-[11px] text-zinc-500">
                Ganhos − Fixos (para gastos variáveis)
              </p>
            </Card>
          </div>
        </CollapsibleContent>
      </div>

      {/* WORKSPACE DO ORÇAMENTO: RENDAS & GRÁFICO À ESQUERDA + CATEGORIAS & METAS À DIREITA NO DESKTOP */}
      <div className="space-y-5 xl:space-y-0 xl:grid xl:grid-cols-12 xl:gap-6 xl:items-start">
      <div className="xl:col-span-5 xl:sticky xl:top-6 flex flex-col gap-5">
      {/* Dashboard de Distribuição do Orçamento */}
      {!isSimple && (
        <div className="order-1 xl:order-2">
          <DistributionChart
            title="Distribuição do Orçamento Fixo"
            subtitle="Peso percentual de cada categoria planejada dentro do seu custo fixo mensal"
            items={budgetDistributionItems}
            storageKey="budget_distribution"
          />
        </div>
      )}

      {/* Seção Ganhos */}
      <Card className="order-2 xl:order-1">
        <div
          className={`flex items-center justify-between ${
            incomesCollapse.isOpen ? 'mb-3 border-b border-white/[0.06] pb-3' : ''
          } cursor-pointer select-none group`}
          onClick={incomesCollapse.toggle}
        >
          <div className="flex items-center gap-2.5">
            <CollapseButton
              isOpen={incomesCollapse.isOpen}
              onToggle={incomesCollapse.toggle}
            />
            <div>
              <h2 className="font-bold text-base text-white group-hover:text-emerald-300 transition">
                Fontes de Renda
              </h2>
              <p className="text-xs text-zinc-500">Salário, adiantamentos e rendimentos recorrentes</p>
            </div>
          </div>
          <span className="rounded-xl bg-emerald-500/15 border border-emerald-500/30 px-3 py-1 text-sm font-extrabold text-emerald-300 tabular-nums">
            {formatBRL(totalIncome)}
          </span>
        </div>
        <CollapsibleContent isOpen={incomesCollapse.isOpen}>
            <div className="divide-y divide-white/[0.05]">
              {incomes.map((it) => (
                <IncomeRow
                  key={it.id}
                  item={it}
                  onSave={async (id, patch) => {
                    const upd = await run(
                      () => api<Income>(`/incomes/${id}`, { method: 'PUT', body: { ...patch, month } }),
                      'Ganho atualizado',
                    );
                    setIncomes((l) => l!.map((x) => (x.id === id ? upd : x)));
                  }}
                  onDelete={async (id, name) => {
                    const ok = await confirm({
                      title: 'Excluir Ganho Previsto?',
                      message: `Deseja realmente excluir a fonte de renda "${name}"?`,
                      confirmText: 'Excluir Ganho',
                      cancelText: 'Cancelar',
                      variant: 'danger',
                    });
                    if (!ok) return;
                    await run(() => api(`/incomes/${id}`, { method: 'DELETE' }), 'Ganho excluído');
                    setIncomes((l) => l!.filter((x) => x.id !== id));
                  }}
                />
              ))}
            </div>
            <AddIncomeRow
              onAdd={async (name, amountCents) => {
                const created = await run(
                  () => api<Income>('/incomes', { method: 'POST', body: { name, amount_cents: amountCents, month } }),
                  'Ganho adicionado',
                );
                setIncomes((l) => [...l!, created]);
              }}
            />
        </CollapsibleContent>
      </Card>
      </div>

      <div className="xl:col-span-7 space-y-5">
      {/* Seção Categorias */}
      <Card>
        <div
          className={`flex flex-wrap items-center justify-between gap-3 ${
            catsCollapse.isOpen ? 'mb-3 border-b border-white/[0.06] pb-3.5' : ''
          }`}
        >
          <div
            className="flex items-center gap-2.5 cursor-pointer select-none group"
            onClick={catsCollapse.toggle}
          >
            <CollapseButton
              isOpen={catsCollapse.isOpen}
              onToggle={catsCollapse.toggle}
            />
            <div>
              <h2 className="font-bold text-base text-white group-hover:text-emerald-300 transition">
                Categorias de Gastos
              </h2>
              <p className="text-xs text-zinc-500">
                Alterne entre <strong>Fixa</strong> e <strong>Variável</strong> ou edite valores e notas diretamente
              </p>
            </div>
          </div>

          {/* Abas de Filtro para visualização */}
          {!isSimple && catsCollapse.isOpen && (
            <div className="flex items-center rounded-xl border border-white/[0.08] bg-zinc-900 p-1 text-xs">
              <button
                type="button"
                onClick={() => setCatFilter('all')}
                className={`rounded-lg px-2.5 py-1 font-bold transition ${
                  catFilter === 'all' ? 'bg-zinc-800 text-white shadow-sm' : 'text-zinc-400 hover:text-white'
                }`}
              >
                Todas ({cats.length})
              </button>
              <button
                type="button"
                onClick={() => setCatFilter('fixed')}
                className={`rounded-lg px-2.5 py-1 font-bold transition ${
                  catFilter === 'fixed' ? 'bg-blue-500/20 text-blue-300 shadow-sm' : 'text-zinc-400 hover:text-white'
                }`}
              >
                Fixas ({fixedCats.length})
              </button>
              <button
                type="button"
                onClick={() => setCatFilter('variable')}
                className={`rounded-lg px-2.5 py-1 font-bold transition ${
                  catFilter === 'variable' ? 'bg-purple-500/20 text-purple-300 shadow-sm' : 'text-zinc-400 hover:text-white'
                }`}
              >
                Variáveis ({variableCats.length})
              </button>
            </div>
          )}
        </div>

        <CollapsibleContent isOpen={catsCollapse.isOpen}>
            <div className="divide-y divide-white/[0.05]">
              {displayedCats.map((c) => (
                <CategoryRow
                  key={c.id}
                  item={c}
                  totalIncome={totalIncome}
                  isSimple={isSimple}
                  onMove={(dir) => handleMoveCategory(c.id, dir)}
                  onSave={async (id, patch) => {
                    const isTypeChange = patch.is_fixed !== undefined;
                    const message = isTypeChange
                      ? `Categoria alterada para ${patch.is_fixed === 1 ? 'Fixa' : 'Variável (Por Fora)'}`
                      : 'Categoria salva';
                    const upd = await run(
                      () => api<Category>(`/categories/${id}`, { method: 'PUT', body: { ...patch, month } }),
                      message,
                    );
                    setCats((l) => l!.map((x) => (x.id === id ? upd : x)));
                  }}
                  onDelete={async (id, name) => {
                    const ok = await confirm({
                      title: 'Excluir Categoria?',
                      message: `Deseja realmente excluir a categoria "${name}"?`,
                      confirmText: 'Excluir Categoria',
                      cancelText: 'Cancelar',
                      variant: 'danger',
                    });
                    if (!ok) return;
                    await run(() => api(`/categories/${id}`, { method: 'DELETE' }), 'Categoria excluída');
                    setCats((l) => l!.filter((x) => x.id !== id));
                  }}
                />
              ))}
            </div>

            <AddCategoryRow
              onAdd={async (name, budgetCents, note, isFixed) => {
                const created = await run(
                  () =>
                    api<Category>('/categories', {
                      method: 'POST',
                      body: { name, budget_cents: budgetCents, note, is_fixed: isFixed, month },
                    }),
                  'Categoria adicionada',
                );
                setCats((l) => [...l!, created]);
              }}
            />
        </CollapsibleContent>
      </Card>

      {/* ================= ITENS 22 & 23: COFRES, METAS DE RESERVA & SONHOS ================= */}
      {!isSimple && (
      <Card>
        <div
          className={`flex items-center justify-between ${
            goalsCollapse.isOpen ? 'mb-3 border-b border-white/[0.06] pb-3.5' : ''
          } cursor-pointer select-none group`}
          onClick={goalsCollapse.toggle}
        >
          <div className="flex items-center gap-2.5">
            <CollapseButton
              isOpen={goalsCollapse.isOpen}
              onToggle={goalsCollapse.toggle}
            />
            <div>
              <h2 className="font-bold text-base text-white group-hover:text-emerald-300 transition flex items-center gap-2">
                <span>🎯</span> Cofres & Metas de Reserva ("Sobra vira Meta")
              </h2>
              <p className="text-xs text-zinc-500">
                Crie cofres para sonhos, reserva de emergência ou transfira a economia de categorias quitadas
              </p>
            </div>
          </div>
          <span className="rounded-xl bg-emerald-500/15 border border-emerald-500/30 px-3 py-1 text-xs font-extrabold text-emerald-300 tabular-nums">
            {formatBRL(goals.reduce((s, g) => s + g.current_cents, 0))} guardado
          </span>
        </div>

        <CollapsibleContent isOpen={goalsCollapse.isOpen}>
          <div className="space-y-4">
            {goals.length === 0 ? (
              <p className="py-4 text-center text-xs text-zinc-500 border border-dashed border-white/10 rounded-xl">
                Nenhum cofre/meta criado ainda. Crie seu primeiro abaixo!
              </p>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                {goals.map((g) => {
                  const pct = g.target_cents > 0 ? Math.min(100, Math.round((g.current_cents / g.target_cents) * 100)) : 100;
                  return (
                    <div
                      key={g.id}
                      className="rounded-2xl border border-white/[0.08] bg-zinc-900/50 p-4 space-y-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-lg">
                            {g.icon || '🎯'}
                          </span>
                          <div>
                            <h3 className="text-sm font-extrabold text-white">{g.name}</h3>
                            <p className="text-xs text-zinc-400 tabular-nums">
                              <strong className="text-emerald-300">{formatBRL(g.current_cents)}</strong> de{' '}
                              {formatBRL(g.target_cents)} ({pct}%)
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            const ok = await confirm({
                              title: 'Excluir Cofre/Meta?',
                              message: `Deseja excluir a meta "${g.name}"?`,
                              confirmText: 'Excluir',
                              cancelText: 'Cancelar',
                              variant: 'danger',
                            });
                            if (!ok) return;
                            await deleteSavingsGoal(g.id);
                            setGoals((prev) => prev.filter((x) => x.id !== g.id));
                            toast('Meta removida');
                          }}
                          className="rounded-lg p-1.5 text-zinc-500 hover:bg-red-500/10 hover:text-red-400"
                        >
                          <IconTrash className="h-4 w-4" />
                        </button>
                      </div>

                      <ProgressBar spent={g.current_cents} budget={g.target_cents || 1} className="h-2" />

                      <div className="flex items-center gap-2 pt-1">
                        <input
                          type="text"
                          inputMode="decimal"
                          placeholder="Guardar + R$ 0,00"
                          value={depositInputs[g.id] || ''}
                          onChange={(e) =>
                            setDepositInputs((prev) => ({
                              ...prev,
                              [g.id]: formatCurrencyInput(e.target.value),
                            }))
                          }
                          className="flex-1 rounded-xl border border-white/10 bg-black/50 px-3 py-1.5 text-xs text-white placeholder:text-zinc-600 outline-none focus:border-emerald-400 tabular-nums"
                        />
                        <button
                          type="button"
                          onClick={() => handleAddGoalAmount(g, parseBRL(depositInputs[g.id] || '0') ?? 0)}
                          className="rounded-xl bg-emerald-400 px-3 py-1.5 text-xs font-extrabold text-black hover:bg-emerald-300"
                        >
                          + Guardar
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <form
              onSubmit={handleCreateGoal}
              className="rounded-2xl border border-dashed border-white/15 bg-zinc-900/30 p-3.5 space-y-3"
            >
              <span className="text-xs font-bold uppercase tracking-wider text-zinc-400 block">
                Criar Novo Cofre / Meta de Sonho
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                <div className="flex items-center gap-1.5 sm:col-span-2">
                  <select
                    value={goalIcon}
                    onChange={(e) => setGoalIcon(e.target.value)}
                    className="rounded-xl border border-white/10 bg-zinc-900 px-2.5 py-2 text-sm"
                  >
                    {['🎯', '✈️', '🏠', '🚗', '🛡️', '💻', '💍', '📈'].map((ic) => (
                      <option key={ic} value={ic}>
                        {ic}
                      </option>
                    ))}
                  </select>
                  <Input
                    placeholder="Ex: Viagem, Reserva de Emergência..."
                    value={goalName}
                    onChange={(e) => setGoalName(e.target.value)}
                  />
                </div>
                <Input
                  placeholder="Meta Total R$ (ex: 5.000,00)"
                  inputMode="decimal"
                  value={goalTarget}
                  onChange={(e) => setGoalTarget(formatCurrencyInput(e.target.value))}
                />
                <div className="flex items-center gap-2">
                  <Input
                    placeholder="Já tenho R$ (opcional)"
                    inputMode="decimal"
                    value={goalCurrent}
                    onChange={(e) => setGoalCurrent(formatCurrencyInput(e.target.value))}
                  />
                  <button
                    type="submit"
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-400 text-black font-bold hover:bg-emerald-300"
                    title="Criar Cofre"
                  >
                    <IconPlus className="h-5 w-5" />
                  </button>
                </div>
              </div>
            </form>
          </div>
        </CollapsibleContent>
      </Card>
      )}
      </div>
      </div>
      {/* Modal para Replicar Orçamento */}
      {showReplicateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="w-full max-w-md rounded-3xl border border-emerald-500/30 bg-zinc-950 p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-white flex items-center gap-2">
                <span>🚀 Replicar Orçamento</span>
              </h3>
              <button
                type="button"
                onClick={() => setShowReplicateModal(false)}
                className="text-zinc-500 hover:text-zinc-300"
              >
                ✕
              </button>
            </div>

            <p className="text-xs text-zinc-400 leading-relaxed">
              Deseja replicar todas as metas de categorias e fontes de renda de <strong className="text-white">{monthLabel(month)}</strong> para os meses seguintes? Isso permite projetar o seu planejamento futuro.
            </p>

            <div className="space-y-2">
              <label className="text-xs font-bold text-zinc-300">Quantidade de meses à frente:</label>
              <div className="grid grid-cols-4 gap-2">
                {[
                  { count: 1, label: '+1 mês' },
                  { count: 3, label: '+3 meses' },
                  { count: 6, label: '+6 meses' },
                  { count: 12, label: '+1 ano' },
                ].map((opt) => (
                  <button
                    key={opt.count}
                    type="button"
                    onClick={() => setReplicateMonthsCount(opt.count)}
                    className={`rounded-xl border py-2 text-xs font-bold transition ${
                      replicateMonthsCount === opt.count
                        ? 'border-emerald-500 bg-emerald-500/20 text-emerald-300'
                        : 'border-white/10 bg-zinc-900 text-zinc-400 hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowReplicateModal(false)}
                className="rounded-xl border border-white/10 bg-zinc-900 px-4 py-2 text-xs font-bold text-zinc-400 hover:text-white"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleReplicateSubmit}
                disabled={replicating}
                className="rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 px-5 py-2 text-xs font-bold text-black hover:brightness-110 shadow-lg shadow-emerald-500/20 transition disabled:opacity-50"
              >
                {replicating ? 'Replicando...' : `Confirmar (${replicateMonthsCount} ${replicateMonthsCount === 1 ? 'mês' : 'meses'})`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
