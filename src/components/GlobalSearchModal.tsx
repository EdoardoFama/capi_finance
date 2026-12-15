import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router';
import { globalSearch, type GlobalSearchResult } from '../api';
import { useMonth } from '../context';
import { dayLabel, formatBRL, monthLabel } from '../format';
import { IconSearch } from './ui';

type FilterTab = 'all' | 'expenses' | 'inflows' | 'reminders' | 'categories';

export default function GlobalSearchModal({
  isOpen,
  onClose,
}: {
  isOpen: boolean;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const { setMonth } = useMonth();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<FilterTab>('all');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<GlobalSearchResult | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setTimeout(() => inputRef.current?.focus(), 40);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setResult(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await globalSearch(trimmed);
        if (!cancelled) setResult(res);
      } catch {
        if (!cancelled) setResult(null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 220);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, isOpen]);

  if (!isOpen) return null;

  const expCount = result?.expenses.length ?? 0;
  const infCount = result?.inflows.length ?? 0;
  const remCount = result?.reminders.length ?? 0;
  const catCount = result?.categories.length ?? 0;
  const totalShown = expCount + infCount + remCount + catCount;

  function goToMonthRoute(targetMonth: string | undefined, path: string) {
    if (targetMonth && /^\d{4}-\d{2}$/.test(targetMonth)) {
      setMonth(targetMonth);
    }
    onClose();
    navigate(path);
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[120] flex items-start justify-center bg-black/75 backdrop-blur-md p-3 sm:p-6 pt-[8vh] sm:pt-[10vh]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl rounded-2xl border border-white/[0.12] bg-zinc-950/95 shadow-2xl shadow-black/80 overflow-hidden flex flex-col max-h-[80vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Campo de Busca */}
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-white/[0.08] bg-zinc-900/60">
          <IconSearch className="h-5 w-5 text-emerald-400 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar estabelecimento, descrição, categoria ou valor (ex: Assaí, 150,00)..."
            className="flex-1 bg-transparent text-sm sm:text-base font-medium text-white placeholder:text-zinc-500 outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              className="rounded-lg bg-zinc-800 px-2 py-1 text-xs font-bold text-zinc-400 hover:text-white transition"
            >
              Limpar
            </button>
          )}
          <kbd className="hidden sm:inline-flex items-center rounded-lg border border-white/10 bg-zinc-900 px-2 py-1 text-[10px] font-bold text-zinc-400">
            ESC
          </kbd>
        </div>

        {/* Filtros + Resumo */}
        {result && query.trim() && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-white/[0.06] bg-zinc-950">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'all', label: `Tudo (${totalShown})` },
                  { id: 'expenses', label: `Gastos (${result.expenses_total_count})` },
                  { id: 'inflows', label: `Entradas (${infCount})` },
                  { id: 'reminders', label: `Lembretes (${remCount})` },
                  { id: 'categories', label: `Categorias (${catCount})` },
                ] as { id: FilterTab; label: string }[]
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
                    tab === t.id
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                      : 'bg-zinc-900/70 text-zinc-400 border border-white/[0.06] hover:text-white'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
            {result.expenses_total_count > 0 && (
              <span className="text-[11px] font-extrabold text-rose-300 tabular-nums">
                Total em gastos: {formatBRL(result.expenses_total_cents)}
              </span>
            )}
          </div>
        )}

        {/* Resultados */}
        <div className="flex-1 overflow-y-auto p-3 space-y-4">
          {!query.trim() ? (
            <div className="py-10 text-center space-y-2">
              <p className="text-sm font-bold text-zinc-300">
                Pesquise em todos os seus meses de uma só vez
              </p>
              <p className="text-xs text-zinc-500 max-w-md mx-auto">
                Digite um estabelecimento (ex: <span className="text-zinc-300">Assaí</span>,{' '}
                <span className="text-zinc-300">Amazon</span>), uma observação, uma categoria ou um valor exato (ex:{' '}
                <span className="text-zinc-300">410</span> ou <span className="text-zinc-300">18,90</span>).
              </p>
            </div>
          ) : loading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-zinc-400">
              <span className="h-4 w-4 animate-spin rounded-full border-2 border-zinc-700 border-t-emerald-400" />
              Buscando em todo o histórico...
            </div>
          ) : totalShown === 0 ? (
            <div className="py-10 text-center text-sm text-zinc-500">
              Nenhum resultado encontrado para <strong className="text-zinc-300">"{query}"</strong>.
            </div>
          ) : (
            <>
              {/* GASTOS */}
              {(tab === 'all' || tab === 'expenses') && expCount > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between px-2">
                    <span className="text-[10px] font-extrabold uppercase tracking-wider text-zinc-500">
                      Gastos ({result!.expenses_total_count} encontrado{result!.expenses_total_count > 1 ? 's' : ''})
                    </span>
                    {result!.expenses_total_count > expCount && (
                      <span className="text-[10px] text-zinc-500">Mostrando os {expCount} mais recentes</span>
                    )}
                  </div>
                  {result!.expenses.map((exp) => (
                    <button
                      key={`exp-${exp.id}`}
                      type="button"
                      onClick={() =>
                        goToMonthRoute(
                          exp.reference_month,
                          exp.payment_method === 'credit' ? '/cartao' : '/extrato',
                        )
                      }
                      className="w-full flex items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-zinc-900/40 px-3.5 py-2.5 text-left hover:bg-zinc-900 hover:border-emerald-500/30 transition"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs sm:text-sm font-bold text-white truncate">
                            {exp.title}
                          </span>
                          <span className="rounded-md bg-zinc-800 px-1.5 py-0.5 text-[10px] font-bold text-zinc-300">
                            {exp.category_name}
                          </span>
                          {exp.installment_total > 1 && (
                            <span className="rounded-md bg-purple-500/15 border border-purple-500/30 px-1.5 py-0.5 text-[10px] font-bold text-purple-300">
                              {exp.installment_current}/{exp.installment_total}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 text-[11px] text-zinc-500 mt-0.5 flex-wrap">
                          <span className="capitalize">{dayLabel(exp.spent_on)}</span>
                          <span>•</span>
                          <span className="capitalize text-emerald-400/80">
                            Ref: {monthLabel(exp.reference_month)}
                          </span>
                          {exp.description && (
                            <>
                              <span>•</span>
                              <span className="truncate max-w-52 text-zinc-400">{exp.description}</span>
                            </>
                          )}
                        </div>
                      </div>
                      <span className="text-xs sm:text-sm font-black text-rose-300 tabular-nums shrink-0">
                        -{formatBRL(exp.amount_cents)}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {/* ENTRADAS */}
              {(tab === 'all' || tab === 'inflows') && infCount > 0 && (
                <div className="space-y-1.5">
                  <span className="px-2 text-[10px] font-extrabold uppercase tracking-wider text-zinc-500 block">
                    Entradas ({infCount})
                  </span>
                  {result!.inflows.map((inf) => (
                    <button
                      key={`inf-${inf.id}`}
                      type="button"
                      onClick={() => goToMonthRoute(inf.reference_month, '/extrato')}
                      className="w-full flex items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-zinc-900/40 px-3.5 py-2.5 text-left hover:bg-zinc-900 hover:border-emerald-500/30 transition"
                    >
                      <div className="min-w-0">
                        <p className="text-xs sm:text-sm font-bold text-white truncate">
                          {inf.description || 'Entrada'}
                        </p>
                        <p className="text-[11px] text-zinc-500 mt-0.5 truncate">
                          <span className="capitalize">{dayLabel(inf.received_on)}</span> •{' '}
                          <span className="uppercase">{inf.account_id}</span>
                          {inf.note ? ` • ${inf.note}` : ''}
                        </p>
                      </div>
                      <span className="text-xs sm:text-sm font-black text-emerald-400 tabular-nums shrink-0">
                        +{formatBRL(inf.amount_cents)}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {/* LEMBRETES */}
              {(tab === 'all' || tab === 'reminders') && remCount > 0 && (
                <div className="space-y-1.5">
                  <span className="px-2 text-[10px] font-extrabold uppercase tracking-wider text-zinc-500 block">
                    Lembretes ({remCount})
                  </span>
                  {result!.reminders.map((rem) => (
                    <button
                      key={`rem-${rem.id}`}
                      type="button"
                      onClick={() => goToMonthRoute(rem.date.slice(0, 7), '/calendario')}
                      className="w-full flex items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-zinc-900/40 px-3.5 py-2.5 text-left hover:bg-zinc-900 hover:border-amber-500/30 transition"
                    >
                      <div className="min-w-0">
                        <p className="text-xs sm:text-sm font-bold text-white truncate">
                          ⏰ {rem.title}
                        </p>
                        <p className="text-[11px] text-zinc-500 mt-0.5">
                          <span className="capitalize">{dayLabel(rem.date)}</span>
                          {rem.time ? ` às ${rem.time}` : ''}
                          {rem.category_name ? ` • ${rem.category_name}` : ''}
                        </p>
                      </div>
                      {rem.amount_cents ? (
                        <span className="text-xs font-extrabold text-amber-300 tabular-nums shrink-0">
                          {formatBRL(rem.amount_cents)}
                        </span>
                      ) : (
                        <span className="text-[10px] font-bold text-zinc-500 shrink-0">Sem valor</span>
                      )}
                    </button>
                  ))}
                </div>
              )}

              {/* CATEGORIAS */}
              {(tab === 'all' || tab === 'categories') && catCount > 0 && (
                <div className="space-y-1.5">
                  <span className="px-2 text-[10px] font-extrabold uppercase tracking-wider text-zinc-500 block">
                    Categorias ({catCount})
                  </span>
                  {result!.categories.map((cat) => (
                    <button
                      key={`cat-${cat.id}`}
                      type="button"
                      onClick={() => {
                        onClose();
                        navigate('/orcamento');
                      }}
                      className="w-full flex items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-zinc-900/40 px-3.5 py-2.5 text-left hover:bg-zinc-900 hover:border-emerald-500/30 transition"
                    >
                      <div className="min-w-0">
                        <p className="text-xs sm:text-sm font-bold text-white truncate">
                          {cat.icon ? `${cat.icon} ` : ''}{cat.name}
                        </p>
                        {cat.note && <p className="text-[11px] text-zinc-500 truncate">{cat.note}</p>}
                      </div>
                      <span className="text-xs font-bold text-emerald-300 tabular-nums shrink-0">
                        Teto: {formatBRL(cat.budget_cents)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
