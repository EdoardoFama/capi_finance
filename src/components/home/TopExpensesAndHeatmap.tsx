import { Link } from 'react-router';
import { getCategoryIcon, type Expense } from '../../api';
import { formatBRL } from '../../format';
import { Card } from '../ui';

export default function TopExpensesAndHeatmap({
  month,
  topExpenses,
  dailyHeatmap,
}: {
  month: string;
  topExpenses?: Expense[];
  dailyHeatmap?: { date: string; total_cents: number; count: number }[];
}) {
  const [y, m] = month.split('-').map(Number);
  const daysCount = new Date(y, m, 0).getDate();
  const map = new Map<string, { total: number; count: number }>();
  (dailyHeatmap ?? []).forEach((h) => map.set(h.date, { total: h.total_cents, count: h.count }));
  const maxDayTotal = Math.max(...(dailyHeatmap ?? []).map((h) => h.total_cents), 1);

  return (
    <div className="order-4 xl:order-none grid grid-cols-1 lg:grid-cols-12 xl:grid-cols-1 gap-4 pt-2 xl:pt-0">
      {/* Top 5 Maiores Gastos do Mês */}
      <Card className="lg:col-span-6 xl:col-span-1 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-extrabold text-white flex items-center gap-2">
              <span>🏆</span> Top 5 Maiores Gastos do Mês
            </h3>
            <p className="text-[11px] text-zinc-400">
              Os maiores desembolsos individuais registrados no período
            </p>
          </div>
          <Link to="/extrato" className="text-xs font-bold text-emerald-400 hover:underline">
            Ver todos →
          </Link>
        </div>

        {!topExpenses || topExpenses.length === 0 ? (
          <p className="py-6 text-center text-xs text-zinc-500">Nenhum gasto lançado neste mês.</p>
        ) : (
          <div className="space-y-2">
            {topExpenses.map((exp, idx) => (
              <Link
                key={exp.id}
                to={`/extrato?busca=${encodeURIComponent(exp.title || exp.category_name)}`}
                className="flex items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-zinc-900/50 p-2.5 hover:border-white/15 transition"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-zinc-800 text-[11px] font-black text-emerald-300">
                    #{idx + 1}
                  </span>
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-white truncate">
                      {exp.title || exp.category_name}
                    </p>
                    <p className="text-[10px] text-zinc-500 truncate">
                      {getCategoryIcon(exp.category_name)} {exp.category_name} •{' '}
                      {exp.spent_on.split('-')[2]}/{exp.spent_on.split('-')[1]}
                    </p>
                  </div>
                </div>
                <span className="text-xs font-extrabold text-rose-300 tabular-nums shrink-0">
                  {formatBRL(exp.amount_cents)}
                </span>
              </Link>
            ))}
          </div>
        )}
      </Card>

      {/* Heatmap de Gastos Diários */}
      <Card className="lg:col-span-6 xl:col-span-1 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-extrabold text-white flex items-center gap-2">
              <span>🔥</span> Mapa de Calor de Gastos (Heatmap)
            </h3>
            <p className="text-[11px] text-zinc-400">
              Intensidade diária de gastos ao longo dos dias do mês
            </p>
          </div>
          <Link to="/calendario" className="text-xs font-bold text-emerald-400 hover:underline">
            Calendário →
          </Link>
        </div>

        <div className="space-y-3 pt-1">
          <div className="grid grid-cols-7 gap-1.5">
            {Array.from({ length: daysCount }).map((_, idx) => {
              const d = idx + 1;
              const dateStr = `${month}-${String(d).padStart(2, '0')}`;
              const info = map.get(dateStr);
              const total = info?.total ?? 0;
              const ratio = total > 0 ? total / maxDayTotal : 0;

              const cellColor =
                total === 0
                  ? 'bg-zinc-900/70 border-white/[0.04] text-zinc-600'
                  : ratio > 0.75
                  ? 'bg-rose-500/80 border-rose-400 text-white font-extrabold shadow-sm shadow-rose-500/30'
                  : ratio > 0.4
                  ? 'bg-amber-500/60 border-amber-400/60 text-white font-bold'
                  : 'bg-emerald-500/35 border-emerald-500/40 text-emerald-200 font-semibold';

              return (
                <Link
                  key={dateStr}
                  to="/calendario"
                  title={`Dia ${d}: ${total > 0 ? `${formatBRL(total)} (${info?.count} gastos)` : 'Zero gastos!'}`}
                  className={`flex flex-col items-center justify-center rounded-lg border py-1.5 text-[10px] tabular-nums transition hover:scale-105 ${cellColor}`}
                >
                  <span>{d}</span>
                </Link>
              );
            })}
          </div>

          <div className="flex items-center justify-between text-[10px] text-zinc-500 pt-1 border-t border-white/[0.05]">
            <span>Dias sem gastos ficam neutros</span>
            <div className="flex items-center gap-1.5">
              <span>Menor</span>
              <span className="h-2.5 w-2.5 rounded bg-zinc-900 border border-white/10" />
              <span className="h-2.5 w-2.5 rounded bg-emerald-500/40" />
              <span className="h-2.5 w-2.5 rounded bg-amber-500/60" />
              <span className="h-2.5 w-2.5 rounded bg-rose-500/80" />
              <span>Maior</span>
            </div>
          </div>
        </div>
      </Card>
    </div>
  );
}
