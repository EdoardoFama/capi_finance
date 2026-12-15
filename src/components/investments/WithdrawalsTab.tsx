import type {
  InvestmentAccount,
  InvestmentSnapshot,
  InvestmentWithdrawal,
  UserAccount,
} from '../../api';
import { dayLabel, formatBRL, monthLabel } from '../../format';
import { Card, CustomSelect, IconArrowDownLeft } from '../ui';

const MONTH_NAMES = [
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
];

function formatMonthHeader(ym: string) {
  if (!ym || !ym.includes('-')) return ym;
  const [y, m] = ym.split('-').map(Number);
  return `${MONTH_NAMES[(m || 1) - 1].slice(0, 3).toUpperCase()}/${String(y).slice(2)}`;
}

type WithdrawalsTabProps = {
  accounts: InvestmentAccount[];
  userAccounts: UserAccount[];
  referenceMonth: string;
  snapshotMap: Map<string, InvestmentSnapshot>;
  withdrawalsByAccountMonth: {
    byAccMonth: Map<string, number>;
    totalByAcc: Map<number, { amount_cents: number; count: number }>;
  };
  withdrawalWalletFilter: string;
  setWithdrawalWalletFilter: (v: string) => void;
  filteredWithdrawals: InvestmentWithdrawal[];
  getAccountBalanceAtMonth: (accountId: number, month: string) => number;
  onOpenRedeemModal: (accountId?: number) => void;
  onReverseWithdrawal: (w: InvestmentWithdrawal) => void;
};

export default function WithdrawalsTab({
  accounts,
  userAccounts,
  referenceMonth,
  snapshotMap,
  withdrawalsByAccountMonth,
  withdrawalWalletFilter,
  setWithdrawalWalletFilter,
  filteredWithdrawals,
  getAccountBalanceAtMonth,
  onOpenRedeemModal,
  onReverseWithdrawal,
}: WithdrawalsTabProps) {
  return (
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
            onClick={() => onOpenRedeemModal()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-extrabold text-black hover:bg-amber-300 transition shadow-lg shadow-amber-500/15"
          >
            <IconArrowDownLeft className="h-4 w-4" /> Novo Saque
          </button>
        </div>

        {accounts.length === 0 ? (
          <Card className="p-6 text-center text-sm text-zinc-400">
            Cadastre uma corretora primeiro para registrar saques.
          </Card>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-2 2xl:grid-cols-3 gap-3.5">
            {accounts.map((acc) => {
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
                    monthWithdrawn > 0
                      ? 'border-amber-500/35 bg-gradient-to-br from-zinc-950 to-amber-950/15'
                      : ''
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
                    onClick={() => onOpenRedeemModal(acc.id)}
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
                ...accounts.map((a) => ({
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
                        <span className="font-extrabold text-sm text-white">{w.account_name}</span>
                        <span className="rounded-md bg-zinc-900 border border-white/[0.07] px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                          ➔ {destName}
                        </span>
                        <span className="text-[11px] text-zinc-500 capitalize">
                          {dayLabel(w.withdrawn_on)} ({formatMonthHeader(w.month)})
                        </span>
                      </div>
                      {w.note && <p className="text-xs text-zinc-400 truncate mt-0.5">{w.note}</p>}
                    </div>
                  </div>

                  <div className="flex items-center gap-3 ml-auto">
                    <span className="font-black text-sm sm:text-base text-amber-300 tabular-nums">
                      -{formatBRL(w.amount_cents)}
                    </span>
                    <button
                      type="button"
                      onClick={() => onReverseWithdrawal(w)}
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
  );
}
