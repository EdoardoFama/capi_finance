import { Fragment, useCallback, useMemo, useRef, useState } from 'react';
import type {
  InvestmentAccount,
  InvestmentSnapshot,
  LinkedInvestmentCategory,
} from '../../api';
import { formatBRL } from '../../format';
import {
  Card,
  CollapseButton,
  CollapsibleContent,
  IconEdit,
  IconTrash,
  useCollapsible,
} from '../ui';

const MONTH_NAMES = [
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
];

function formatMonthHeader(ym: string) {
  if (!ym || !ym.includes('-')) return ym;
  const [y, m] = ym.split('-').map(Number);
  return `${MONTH_NAMES[(m || 1) - 1].slice(0, 3).toUpperCase()}/${String(y).slice(2)}`;
}

export type MonthlySummaryItem = {
  totalBalance: number;
  totalYield: number;
  totalWithdrawn: number;
  totalDelta: number;
  netCategoryValue: number;
};

type EvolutionTableProps = {
  accounts: InvestmentAccount[];
  months: string[];
  referenceMonth: string;
  snapshotMap: Map<string, InvestmentSnapshot>;
  withdrawalsByAccMonth: Map<string, number>;
  monthlySummaries: Record<string, MonthlySummaryItem>;
  linkedCat: LinkedInvestmentCategory | null;
  getPreviousBalance: (accountId: number, beforeMonth: string) => number;
  getAccountBalanceAtMonth: (accountId: number, month: string) => number;
  onOpenMonthEditor: (month: string) => void;
  onOpenRedeemModal: (accountId: number) => void;
  onOpenEditAccountModal: (acc: InvestmentAccount) => void;
  onDeleteAccount: (accountId: number, accountName: string) => void;
};

export default function EvolutionTable({
  accounts,
  months,
  referenceMonth,
  snapshotMap,
  withdrawalsByAccMonth,
  monthlySummaries,
  linkedCat,
  getPreviousBalance,
  getAccountBalanceAtMonth,
  onOpenMonthEditor,
  onOpenRedeemModal,
  onOpenEditAccountModal,
  onDeleteAccount,
}: EvolutionTableProps) {
  const tableCollapse = useCollapsible('invest_table', true);
  const tableScrollRef = useRef<HTMLDivElement | null>(null);
  const referenceYear = referenceMonth.slice(0, 4);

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

  return (
    <Card className="!p-0 overflow-hidden">
      <div
        className={`flex flex-wrap items-center justify-between gap-2 px-4 py-3.5 ${
          tableCollapse.isOpen ? 'border-b border-white/[0.06]' : ''
        } bg-zinc-900/40 cursor-pointer select-none group`}
        onClick={tableCollapse.toggle}
      >
        <div className="flex items-center gap-2.5">
          <CollapseButton isOpen={tableCollapse.isOpen} onToggle={tableCollapse.toggle} />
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
          <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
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
                          {grp.isCollapsed
                            ? `(${grp.months.length}m agrupados)`
                            : `(${grp.months.length}m)`}
                        </span>
                      </span>
                    </th>
                  ))}
                </tr>
              )}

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
                      onClick={() => onOpenMonthEditor(col.month)}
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
              {accounts.map((acc) => (
                <Fragment key={acc.id}>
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
                          onClick={() => onOpenRedeemModal(acc.id)}
                          className="rounded-md border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-300 hover:bg-amber-500/20 transition"
                          title={`Sacar saldo de ${acc.name}`}
                        >
                          Sacar
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenEditAccountModal(acc)}
                          className="rounded-md p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 transition"
                          title={`Editar ${acc.name}`}
                        >
                          <IconEdit className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteAccount(acc.id, acc.name)}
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
                          {snap ? (
                            formatBRL(snap.balance_cents)
                          ) : fallbackBal > 0 ? (
                            <span className="text-zinc-500">{formatBRL(fallbackBal)}</span>
                          ) : (
                            '—'
                          )}
                        </td>
                      );
                    })}
                  </tr>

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
                            const w = withdrawalsByAccMonth.get(`${acc.id}_${m}`) ?? 0;
                            yearYield += (s.delta_cents ?? 0) + w;
                          }
                        }
                        return (
                          <td
                            key={col.key}
                            className={`px-4 py-1.5 text-right tabular-nums font-semibold bg-amber-500/[0.03] border-l border-amber-500/15 ${
                              yearYield > 0
                                ? 'text-emerald-400'
                                : yearYield < 0
                                ? 'text-red-400'
                                : 'text-zinc-600'
                            }`}
                          >
                            {hasAnySnap
                              ? yearYield > 0
                                ? `+${formatBRL(yearYield)}`
                                : formatBRL(yearYield)
                              : '—'}
                          </td>
                        );
                      }
                      const snap = snapshotMap.get(`${acc.id}_${col.month}`);
                      const wCents = withdrawalsByAccMonth.get(`${acc.id}_${col.month}`) ?? 0;
                      const yieldVal = snap ? (snap.delta_cents ?? 0) + wCents : 0;
                      return (
                        <td
                          key={col.key}
                          className={`px-4 py-1.5 text-right tabular-nums font-semibold ${
                            yieldVal > 0
                              ? 'text-emerald-400'
                              : yieldVal < 0
                              ? 'text-red-400'
                              : 'text-zinc-600'
                          }`}
                        >
                          {snap
                            ? yieldVal > 0
                              ? `+${formatBRL(yieldVal)}`
                              : formatBRL(yieldVal)
                            : '—'}
                        </td>
                      );
                    })}
                  </tr>

                  <tr className="bg-zinc-950/80 hover:bg-zinc-900/30 transition text-[11px]">
                    <td className="sticky left-0 z-10 bg-zinc-950 px-4 py-1.5 border-r border-white/[0.06] text-amber-400/80 pl-8">
                      ↳ Saques realizados
                    </td>
                    {tableColumns.map((col) => {
                      if (col.kind === 'year') {
                        const yearWithdrawn = col.months.reduce(
                          (sum, m) => sum + (withdrawalsByAccMonth.get(`${acc.id}_${m}`) ?? 0),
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
                      const wCents = withdrawalsByAccMonth.get(`${acc.id}_${col.month}`) ?? 0;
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
                    <td
                      key={col.key}
                      className="px-4 py-3.5 text-right tabular-nums text-emerald-400 text-sm"
                    >
                      {s?.totalBalance ? formatBRL(s.totalBalance) : '—'}
                    </td>
                  );
                })}
              </tr>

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
  );
}
