import { useState } from 'react';
import {
  getCategoryIcon,
  reviewAllExpenses,
  reviewExpense,
  type DashboardCategory,
  type PendingReviewExpense,
} from '../../api';
import { useToast } from '../../context';
import { dayLabel, formatBRL } from '../../format';
import { Card, CustomSelect, IconCheck } from '../ui';

const QUICK_INSTALLMENTS = [1, 2, 3, 4, 6, 10, 12];

type PendingReviewCardProps = {
  items: PendingReviewExpense[];
  categories: DashboardCategory[];
  onReviewed: () => void;
};

export default function PendingReviewCard({
  items,
  categories,
  onReviewed,
}: PendingReviewCardProps) {
  const toast = useToast();
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [categoryId, setCategoryId] = useState<string>('');
  const [installments, setInstallments] = useState<number>(1);
  const [learnRule, setLearnRule] = useState<boolean>(true);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [confirmingAll, setConfirmingAll] = useState(false);

  if (items.length === 0) return null;

  function openItem(exp: PendingReviewExpense) {
    if (expandedId === exp.id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(exp.id);
    setTitle(exp.title);
    setDescription(exp.description || '');
    setCategoryId(String(exp.category_id));
    setInstallments(exp.installment_total > 1 ? exp.installment_total : 1);
    setLearnRule(true);
  }

  async function handleQuickConfirm(exp: PendingReviewExpense) {
    setBusyId(exp.id);
    try {
      await reviewExpense(exp.id, {});
      toast(`"${exp.title}" confirmado!`);
      if (expandedId === exp.id) setExpandedId(null);
      onReviewed();
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusyId(null);
    }
  }

  async function handleSaveReview(exp: PendingReviewExpense) {
    setBusyId(exp.id);
    try {
      const changedNameOrCat =
        title.trim().toLowerCase() !== (exp.raw_merchant || exp.title).trim().toLowerCase() ||
        Number(categoryId) !== exp.category_id;

      const res = await reviewExpense(exp.id, {
        title: title.trim() || exp.title,
        description: description.trim(),
        category_id: Number(categoryId) || exp.category_id,
        installments: exp.payment_method === 'credit' && exp.installment_total <= 1 ? installments : 1,
        learn_rule: learnRule && changedNameOrCat,
      });

      const parts: string[] = ['Compra revisada!'];
      if (res.installments_created > 1) {
        parts.push(`Parcelada em ${res.installments_created}x.`);
      }
      if (res.learned_pattern) {
        parts.push(`Regra salva para "${res.learned_pattern}".`);
      }
      toast(parts.join(' '));
      setExpandedId(null);
      onReviewed();
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusyId(null);
    }
  }

  async function handleConfirmAll() {
    setConfirmingAll(true);
    try {
      const res = await reviewAllExpenses();
      toast(`${res.reviewed} compra(s) confirmada(s)!`);
      setExpandedId(null);
      onReviewed();
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setConfirmingAll(false);
    }
  }

  return (
    <Card className="border-amber-500/35 bg-gradient-to-br from-amber-950/25 via-zinc-950 to-zinc-950 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-500/20 border border-amber-500/35 text-sm">
            ⚡
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm font-extrabold text-white">Compras para Revisar</h2>
              <span className="rounded-full bg-amber-400 px-2 py-0.5 text-[10px] font-black text-black tabular-nums">
                {items.length} {items.length === 1 ? 'nova' : 'novas'}
              </span>
            </div>
            <p className="text-[11px] text-zinc-400">
              Vindas automaticamente do Nubank — ajuste parcelas (2x/3x), nome, categoria ou observação em 1 toque
            </p>
          </div>
        </div>

        {items.length > 1 && (
          <button
            type="button"
            disabled={confirmingAll}
            onClick={handleConfirmAll}
            className="rounded-xl border border-emerald-500/35 bg-emerald-500/15 px-3 py-1.5 text-[11px] font-extrabold text-emerald-300 hover:bg-emerald-500/25 transition disabled:opacity-50"
          >
            {confirmingAll ? 'Confirmando…' : '✓ Confirmar todas'}
          </button>
        )}
      </div>

      <div className="space-y-2">
        {items.map((exp) => {
          const isOpen = expandedId === exp.id;
          const isCreditSingle = exp.payment_method === 'credit' && exp.installment_total <= 1;
          const isBusy = busyId === exp.id;

          return (
            <div
              key={exp.id}
              className={`rounded-xl border transition ${
                isOpen
                  ? 'border-amber-500/45 bg-zinc-900/80'
                  : 'border-white/[0.08] bg-zinc-900/45 hover:border-white/15'
              }`}
            >
              {/* Cabeçalho compacto do item */}
              <div
                className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 cursor-pointer"
                onClick={() => openItem(exp)}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs sm:text-sm font-extrabold text-white truncate">
                      {exp.title}
                    </span>
                    <span className="rounded-md bg-zinc-800 border border-white/[0.06] px-1.5 py-0.5 text-[10px] font-bold text-zinc-300">
                      {getCategoryIcon(exp.category_name)} {exp.category_name}
                    </span>
                    <span
                      className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold ${
                        exp.payment_method === 'credit'
                          ? 'bg-purple-500/15 text-purple-300 border border-purple-500/30'
                          : 'bg-zinc-800 text-zinc-400'
                      }`}
                    >
                      {exp.payment_method === 'credit'
                        ? exp.installment_total > 1
                          ? `Crédito ${exp.installment_current}/${exp.installment_total}`
                          : 'Crédito'
                        : exp.payment_method === 'pix'
                        ? 'Pix'
                        : 'Débito'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-[11px] text-zinc-500 mt-0.5 flex-wrap">
                    <span className="capitalize">{dayLabel(exp.spent_on)}</span>
                    {exp.raw_merchant && exp.raw_merchant !== exp.title && (
                      <>
                        <span>•</span>
                        <span className="text-zinc-500 truncate">Nubank: {exp.raw_merchant}</span>
                      </>
                    )}
                  </div>
                </div>

                <div
                  className="flex items-center gap-2 ml-auto shrink-0"
                  onClick={(e) => e.stopPropagation()}
                >
                  <span className="text-sm font-black text-rose-300 tabular-nums">
                    {formatBRL(exp.amount_cents)}
                  </span>
                  <button
                    type="button"
                    onClick={() => openItem(exp)}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold transition ${
                      isOpen
                        ? 'border-amber-500/40 bg-amber-500/20 text-amber-200'
                        : 'border-white/10 bg-zinc-800 text-zinc-200 hover:bg-zinc-700'
                    }`}
                  >
                    {isOpen ? 'Fechar' : 'Revisar'}
                  </button>
                  {!isOpen && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleQuickConfirm(exp)}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-400 px-2.5 py-1 text-[11px] font-extrabold text-black hover:bg-emerald-300 transition disabled:opacity-50"
                      title="Confirmar sem alterações"
                    >
                      <IconCheck className="h-3.5 w-3.5 stroke-[3]" /> OK
                    </button>
                  )}
                </div>
              </div>

              {/* Painel expandido de revisão rápida */}
              {isOpen && (
                <div className="border-t border-white/[0.07] px-3.5 py-3 space-y-3 bg-zinc-950/60 rounded-b-xl">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="text-[10px] font-bold uppercase tracking-wider text-zinc-400 block mb-1">
                        Nome do Estabelecimento
                      </label>
                      <input
                        type="text"
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        className="w-full rounded-xl border border-white/[0.08] bg-zinc-900 px-3 py-2 text-xs font-bold text-white outline-none focus:border-emerald-500/60"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-bold uppercase tracking-wider text-zinc-400 block mb-1">
                        Categoria
                      </label>
                      <CustomSelect
                        value={categoryId}
                        onChange={setCategoryId}
                        options={categories.map((c) => ({
                          value: String(c.id),
                          label: `${getCategoryIcon(c.name, c.icon)} ${c.name}`,
                        }))}
                        searchPlaceholder="Buscar categoria..."
                      />
                    </div>
                  </div>

                  <div>
                    <label className="text-[10px] font-bold uppercase tracking-wider text-zinc-400 block mb-1">
                      Observação (Opcional)
                    </label>
                    <input
                      type="text"
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder="Ex: Compra do mês, presente, remédio..."
                      className="w-full rounded-xl border border-white/[0.08] bg-zinc-900 px-3 py-2 text-xs text-zinc-200 placeholder:text-zinc-600 outline-none focus:border-emerald-500/60"
                    />
                  </div>

                  {/* Seletor rápido de parcelamento (somente crédito à vista) */}
                  {isCreditSingle && (
                    <div>
                      <div className="flex items-center justify-between mb-1.5">
                        <label className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                          Foi parcelado no cartão?
                        </label>
                        {installments > 1 && (
                          <span className="text-[11px] font-extrabold text-purple-300 tabular-nums">
                            {installments}x de {formatBRL(Math.floor(exp.amount_cents / installments))}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {QUICK_INSTALLMENTS.map((n) => (
                          <button
                            key={n}
                            type="button"
                            onClick={() => setInstallments(n)}
                            className={`rounded-lg border px-2.5 py-1 text-[11px] font-extrabold transition ${
                              installments === n
                                ? 'border-purple-400 bg-purple-500/25 text-purple-200'
                                : 'border-white/[0.08] bg-zinc-900 text-zinc-400 hover:text-white'
                            }`}
                          >
                            {n === 1 ? 'À vista (1x)' : `${n}x`}
                          </button>
                        ))}
                        <input
                          type="number"
                          min={1}
                          max={48}
                          value={installments}
                          onChange={(e) =>
                            setInstallments(Math.max(1, Math.min(48, Number(e.target.value) || 1)))
                          }
                          className="w-16 rounded-lg border border-white/[0.08] bg-zinc-900 px-2 py-1 text-center text-[11px] font-bold text-white outline-none focus:border-purple-400"
                          title="Outro número de parcelas (até 48x)"
                        />
                      </div>
                    </div>
                  )}

                  {/* Aprendizado automático de regra */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-white/[0.06]">
                    <label className="flex items-center gap-2 text-[11px] text-zinc-300 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={learnRule}
                        onChange={(e) => setLearnRule(e.target.checked)}
                        className="rounded border-white/20 bg-zinc-900 accent-emerald-400"
                      />
                      <span>
                        ✨ Aprender regra automática para{' '}
                        <strong className="text-emerald-300">
                          {exp.raw_merchant || exp.title}
                        </strong>
                      </span>
                    </label>

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleSaveReview(exp)}
                      className="rounded-xl bg-emerald-400 px-4 py-2 text-xs font-extrabold text-black hover:bg-emerald-300 transition disabled:opacity-50"
                    >
                      {isBusy ? 'Salvando…' : '✓ Confirmar Revisão'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </Card>
  );
}
