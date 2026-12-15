import type { Dispatch, FormEvent, SetStateAction } from 'react';
import {
  getCategoryIcon,
  type InvestmentAccount,
  type LinkedInvestmentCategory,
  type UserAccount,
} from '../../api';
import {
  centsToInput,
  formatBRL,
  formatCurrencyInput,
  parseBRL,
  shiftMonth,
} from '../../format';
import {
  CustomSelect,
  IconArrowDownLeft,
  IconTrash,
  Modal,
  openNativePicker,
} from '../ui';
import type { MonthlySummaryItem } from './EvolutionTable';

export type InvestmentsModalsProps = {
  accounts: InvestmentAccount[];
  categories: LinkedInvestmentCategory[];
  userAccounts: UserAccount[];
  linkedCat: LinkedInvestmentCategory | null;
  monthlySummaries: Record<string, MonthlySummaryItem>;
  withdrawalsByAccMonth: Map<string, number>;
  getPreviousBalance: (accountId: number, beforeMonth: string) => number;
  getAccountBalanceAtMonth: (accountId: number, month: string) => number;
  getAccountLatestBalance: (accountId: number) => number;

  // Modal Atualizar Saldos
  isUpdateModalOpen: boolean;
  setIsUpdateModalOpen: (v: boolean) => void;
  targetMonth: string;
  openMonthEditor: (monthStr: string) => void;
  formBalances: Record<number, string>;
  setFormBalances: Dispatch<SetStateAction<Record<number, string>>>;
  saving: boolean;
  handleSaveMonth: (e: FormEvent) => void;

  // Modal Sacar / Resgatar
  isRedeemOpen: boolean;
  setIsRedeemOpen: (v: boolean) => void;
  redeemAccountId: number | null;
  setRedeemAccountId: (id: number) => void;
  redeemDestAccount: string;
  setRedeemDestAccount: (v: string) => void;
  redeemAmount: string;
  setRedeemAmount: (v: string) => void;
  redeemDate: string;
  setRedeemDate: (v: string) => void;
  redeemNote: string;
  setRedeemNote: (v: string) => void;
  redeeming: boolean;
  redeemOpMonth: string;
  selectedRedeemAcc?: InvestmentAccount;
  selectedRedeemBal: number;
  parsedRedeemCents: number;
  isRedeemOverLimit: boolean;
  redeemRemainingCents: number;
  handleConfirmRedeem: (e: FormEvent) => void;

  // Modal Vincular Categoria
  isCategoryModalOpen: boolean;
  setIsCategoryModalOpen: (v: boolean) => void;
  linkingCat: boolean;
  handleSelectLinkedCategory: (val: string) => void;

  // Modal Nova Corretora
  isAddAccountOpen: boolean;
  setIsAddAccountOpen: (v: boolean) => void;
  newAccountName: string;
  setNewAccountName: (v: string) => void;
  newAccountInitial: string;
  setNewAccountInitial: (v: string) => void;
  newAccountColor: string;
  setNewAccountColor: (v: string) => void;
  handleAddAccount: (e: FormEvent) => void;

  // Modal Editar Corretora
  isEditAccountOpen: boolean;
  setIsEditAccountOpen: (v: boolean) => void;
  editingAccount: InvestmentAccount | null;
  editAccountName: string;
  setEditAccountName: (v: string) => void;
  editAccountColor: string;
  setEditAccountColor: (v: string) => void;
  handleSaveEditAccount: (e: FormEvent) => void;
  handleDeleteAccount: (id: number, name: string) => void;
};

export default function InvestmentsModals(p: InvestmentsModalsProps) {
  return (
    <>
      {/* Modal: Atualizar Saldo do Mês (Meio 1) */}
      <Modal
        isOpen={p.isUpdateModalOpen}
        onClose={() => p.setIsUpdateModalOpen(false)}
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
              onClick={() => p.openMonthEditor(shiftMonth(p.targetMonth, -1))}
              className="h-8 w-8 rounded-lg bg-zinc-900 text-zinc-400 hover:text-white flex items-center justify-center text-sm border border-white/[0.08] transition"
              title="Mês anterior"
            >
              ‹
            </button>
            <input
              type="month"
              value={p.targetMonth}
              onClick={(e) => openNativePicker(e.currentTarget)}
              onChange={(e) => p.openMonthEditor(e.target.value)}
              className="bg-zinc-900 text-xs font-bold px-2.5 py-1.5 rounded-xl border border-white/[0.1] text-zinc-200 outline-none"
            />
            <button
              type="button"
              onClick={() => p.openMonthEditor(shiftMonth(p.targetMonth, 1))}
              className="h-8 w-8 rounded-lg bg-zinc-900 text-zinc-400 hover:text-white flex items-center justify-center text-sm border border-white/[0.08] transition"
              title="Próximo mês"
            >
              ›
            </button>
          </div>
        </div>

        <form onSubmit={p.handleSaveMonth} className="mt-4 space-y-4">
          <div className="max-h-[60vh] overflow-y-auto space-y-3 pr-1">
            {p.accounts.map((acc) => {
              const prevBal = p.getPreviousBalance(acc.id, p.targetMonth);
              const withdrawnInMonth = p.withdrawalsByAccMonth.get(`${acc.id}_${p.targetMonth}`) ?? 0;
              const defaultIntact = Math.max(0, prevBal - withdrawnInMonth);
              const rawVal = p.formBalances[acc.id] ?? '';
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
                        onClick={() =>
                          p.setFormBalances((prev) => ({
                            ...prev,
                            [acc.id]: centsToInput(defaultIntact),
                          }))
                        }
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
                        value={p.formBalances[acc.id] ?? ''}
                        onFocus={(e) => {
                          const target = e.target;
                          setTimeout(() => target.select(), 50);
                        }}
                        onChange={(e) =>
                          p.setFormBalances((prev) => ({
                            ...prev,
                            [acc.id]: formatCurrencyInput(e.target.value),
                          }))
                        }
                        className="w-full rounded-xl border border-white/[0.08] bg-zinc-950 px-3.5 py-2 text-sm text-white font-bold tabular-nums outline-none focus:border-emerald-500/60 pr-8"
                      />
                      {p.formBalances[acc.id] && (
                        <button
                          type="button"
                          onClick={() => p.setFormBalances((prev) => ({ ...prev, [acc.id]: '' }))}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-white bg-zinc-800 hover:bg-zinc-700 rounded-md text-xs w-5 h-5 flex items-center justify-center transition"
                          title="Limpar campo"
                        >
                          ✕
                        </button>
                      )}
                    </div>
                  </div>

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
              onClick={() => p.setIsUpdateModalOpen(false)}
              className="flex-1 rounded-xl border border-white/[0.08] bg-zinc-900 py-2.5 text-xs font-bold text-zinc-400 hover:bg-zinc-800 hover:text-white transition"
            >
              Cancelar
            </button>
            <button
              disabled={p.saving}
              className="flex-1 rounded-xl bg-emerald-400 py-2.5 text-xs font-extrabold text-black hover:bg-emerald-300 transition disabled:opacity-60"
            >
              {p.saving ? 'Salvando…' : 'Salvar Alterações'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Saque / Resgate de Investimento (Meio 2) */}
      <Modal
        isOpen={p.isRedeemOpen}
        onClose={() => p.setIsRedeemOpen(false)}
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

        <form onSubmit={p.handleConfirmRedeem} className="mt-4 space-y-4">
          <div>
            <label className="text-xs font-bold uppercase tracking-wider text-zinc-400 block mb-1.5">
              Carteira de Origem (Saque)
            </label>
            <CustomSelect
              value={String(p.redeemAccountId ?? '')}
              onChange={(val) => p.setRedeemAccountId(Number(val))}
              options={p.accounts.map((acc) => {
                const bal =
                  p.getAccountBalanceAtMonth(acc.id, p.redeemOpMonth) ||
                  p.getAccountLatestBalance(acc.id);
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
              <span className="font-bold text-zinc-200">{formatBRL(p.selectedRedeemBal)}</span>
            </div>
          </div>

          <div>
            <label className="text-xs font-bold uppercase tracking-wider text-zinc-400 block mb-1.5">
              Conta de Destino (Receber Dinheiro)
            </label>
            <CustomSelect
              value={p.redeemDestAccount}
              onChange={p.setRedeemDestAccount}
              options={
                p.userAccounts.length === 0
                  ? [{ value: 'nubank', label: 'NUBANK (Padrão)' }]
                  : p.userAccounts.map((uAcc) => ({
                      value: uAcc.slug,
                      label: uAcc.name,
                    }))
              }
              searchPlaceholder="Buscar conta..."
            />
          </div>

          <div>
            <label className="text-xs font-bold uppercase tracking-wider text-zinc-400 block mb-1.5">
              Valor do Saque (R$)
            </label>
            <div className="relative">
              <input
                placeholder="0,00"
                inputMode="decimal"
                value={p.redeemAmount}
                onFocus={(e) => e.target.select()}
                onChange={(e) => p.setRedeemAmount(formatCurrencyInput(e.target.value))}
                className={`w-full rounded-xl border bg-zinc-900 px-3.5 py-2.5 text-base text-white font-black tabular-nums outline-none transition pr-8 ${
                  p.isRedeemOverLimit
                    ? 'border-red-500/60 focus:ring-2 focus:ring-red-500/20'
                    : 'border-white/[0.08] focus:border-amber-500/60'
                }`}
                required
              />
              {p.redeemAmount && (
                <button
                  type="button"
                  onClick={() => p.setRedeemAmount('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300 text-xs p-1"
                  title="Limpar campo"
                >
                  ✕
                </button>
              )}
            </div>

            <div className="mt-2 flex flex-wrap gap-1.5">
              {[10000, 50000, 100000, 200000].map((quickCents) => (
                <button
                  key={quickCents}
                  type="button"
                  onClick={() => p.setRedeemAmount(centsToInput(quickCents))}
                  className="rounded-lg border border-white/[0.08] bg-zinc-900 px-2.5 py-1 text-[11px] font-bold text-zinc-300 hover:bg-zinc-800 transition"
                >
                  {formatBRL(quickCents)}
                </button>
              ))}
              {p.selectedRedeemBal > 0 && (
                <button
                  type="button"
                  onClick={() => p.setRedeemAmount(centsToInput(p.selectedRedeemBal))}
                  className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-bold text-amber-300 hover:bg-amber-500/20 transition"
                >
                  Sacar Tudo ({formatBRL(p.selectedRedeemBal)})
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-bold uppercase tracking-wider text-zinc-400 block mb-1.5">
                Data do Saque
              </label>
              <input
                type="date"
                value={p.redeemDate}
                onClick={(e) => openNativePicker(e.currentTarget)}
                onChange={(e) => p.setRedeemDate(e.target.value)}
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
                value={p.redeemNote}
                onChange={(e) => p.setRedeemNote(e.target.value)}
                className="w-full rounded-xl border border-white/[0.08] bg-zinc-900 px-3.5 py-2 text-sm text-zinc-200 outline-none focus:border-amber-500/60"
              />
            </div>
          </div>

          {p.parsedRedeemCents > 0 && (
            <div
              className={`rounded-xl border p-3 text-xs space-y-1.5 ${
                p.isRedeemOverLimit
                  ? 'border-red-500/30 bg-red-500/10 text-red-200'
                  : 'border-white/[0.08] bg-zinc-900/60 text-zinc-300'
              }`}
            >
              {p.isRedeemOverLimit ? (
                <p className="font-bold text-red-400">
                  ⚠️ O valor a sacar ({formatBRL(p.parsedRedeemCents)}) é maior que o valor íntegro disponível ({formatBRL(p.selectedRedeemBal)}).
                </p>
              ) : (
                <>
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-400">Novo valor íntegro ({p.selectedRedeemAcc?.name}):</span>
                    <span className="font-bold text-zinc-100">
                      {formatBRL(p.selectedRedeemBal)} ➔ <strong className="text-amber-300">{formatBRL(p.redeemRemainingCents)}</strong>
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-400">
                      Crédito em {p.userAccounts.find((a) => a.slug === p.redeemDestAccount)?.name ?? 'Conta'}:
                    </span>
                    <span className="font-bold text-emerald-400">
                      +{formatBRL(p.parsedRedeemCents)}
                    </span>
                  </div>
                  {p.linkedCat && (
                    <div className="flex items-center justify-between border-t border-white/[0.06] pt-1.5">
                      <span className="text-zinc-400">Saldo na categoria {p.linkedCat.name}:</span>
                      <span className="font-bold text-blue-300">
                        {formatBRL(p.monthlySummaries[p.redeemOpMonth]?.netCategoryValue ?? 0)} ➔{' '}
                        {formatBRL(
                          Math.max(
                            0,
                            (p.monthlySummaries[p.redeemOpMonth]?.netCategoryValue ?? 0) - p.parsedRedeemCents,
                          ),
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
              onClick={() => p.setIsRedeemOpen(false)}
              className="flex-1 rounded-xl border border-white/[0.08] bg-zinc-900 py-2.5 text-xs font-bold text-zinc-400 hover:bg-zinc-800 hover:text-white transition"
            >
              Cancelar
            </button>
            <button
              disabled={p.redeeming || p.parsedRedeemCents <= 0 || p.isRedeemOverLimit}
              className="flex-1 rounded-xl bg-amber-400 py-2.5 text-xs font-extrabold text-black hover:bg-amber-300 transition disabled:opacity-50"
            >
              {p.redeeming ? 'Processando…' : 'Confirmar Saque'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Configurar Categoria Vinculada na Home */}
      <Modal
        isOpen={p.isCategoryModalOpen}
        onClose={() => p.setIsCategoryModalOpen(false)}
        maxWidth="max-w-md"
      >
        <h3 className="text-lg font-bold text-white">Categoria de Investimento na Home</h3>
        <p className="text-xs text-zinc-400 mt-1 leading-relaxed">
          Escolha qual categoria recebe automaticamente a valorização líquida do mês (<strong>Valorização − Saques</strong>).
          Por exemplo: se valorizou R$ 4.000 e você sacou R$ 2.000, ficam R$ 2.000 na categoria.
        </p>

        <div className="mt-4 space-y-2 max-h-64 overflow-y-auto pr-1">
          {p.categories.map((cat) => {
            const isSelected = p.linkedCat?.id === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                disabled={p.linkingCat}
                onClick={() => p.handleSelectLinkedCategory(String(cat.id))}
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

          {!p.linkedCat && (
            <button
              type="button"
              disabled={p.linkingCat}
              onClick={() => p.handleSelectLinkedCategory('create_default')}
              className="w-full rounded-xl border border-dashed border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5 text-xs font-extrabold text-emerald-300 hover:bg-emerald-500/20 transition"
            >
              + Criar e Vincular Categoria "INVESTIMENTOS"
            </button>
          )}

          {p.linkedCat && (
            <button
              type="button"
              disabled={p.linkingCat}
              onClick={() => p.handleSelectLinkedCategory('none')}
              className="w-full rounded-xl border border-white/[0.06] bg-zinc-950 px-3.5 py-2 text-xs font-semibold text-zinc-500 hover:text-zinc-300 transition"
            >
              Não atribuir a nenhuma categoria
            </button>
          )}
        </div>
      </Modal>

      {/* Modal: Adicionar Nova Corretora */}
      <Modal
        isOpen={p.isAddAccountOpen}
        onClose={() => p.setIsAddAccountOpen(false)}
        maxWidth="max-w-sm"
      >
        <h3 className="text-lg font-bold text-white">Nova Corretora / Carteira</h3>
        <p className="text-xs text-zinc-400 mt-0.5">Ex: XP, BTG, Nubank Caixinha, Inter...</p>

        <form onSubmit={p.handleAddAccount} className="mt-4 space-y-3.5">
          <div>
            <label className="text-xs font-bold uppercase tracking-wider text-zinc-400 block mb-1">
              Nome da Instituição
            </label>
            <input
              value={p.newAccountName}
              onChange={(e) => p.setNewAccountName(e.target.value)}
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
              value={p.newAccountInitial}
              inputMode="decimal"
              onChange={(e) => p.setNewAccountInitial(formatCurrencyInput(e.target.value))}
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
                value={p.newAccountColor}
                onChange={(e) => p.setNewAccountColor(e.target.value)}
                className="h-10 w-14 rounded-xl border border-white/[0.08] bg-zinc-900 cursor-pointer p-1"
              />
              <span className="text-xs font-mono font-bold text-zinc-300">{p.newAccountColor}</span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 pt-3">
            <button
              type="button"
              onClick={() => p.setIsAddAccountOpen(false)}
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
        isOpen={Boolean(p.isEditAccountOpen && p.editingAccount)}
        onClose={() => p.setIsEditAccountOpen(false)}
        maxWidth="max-w-sm"
      >
        {p.editingAccount && (
          <div>
            <h3 className="text-lg font-bold text-white">Editar Corretora</h3>
            <p className="text-xs text-zinc-400 mt-0.5">Altere o nome, cor ou remova esta corretora.</p>

            <form onSubmit={p.handleSaveEditAccount} className="mt-4 space-y-3.5">
              <div>
                <label className="text-xs font-bold uppercase tracking-wider text-zinc-400 block mb-1">
                  Nome da Instituição
                </label>
                <input
                  value={p.editAccountName}
                  onChange={(e) => p.setEditAccountName(e.target.value)}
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
                    value={p.editAccountColor}
                    onChange={(e) => p.setEditAccountColor(e.target.value)}
                    className="h-10 w-14 rounded-xl border border-white/[0.08] bg-zinc-900 cursor-pointer p-1"
                  />
                  <span className="text-xs font-mono font-bold text-zinc-300">{p.editAccountColor}</span>
                </div>
              </div>

              <div className="flex items-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => p.handleDeleteAccount(p.editingAccount!.id, p.editingAccount!.name)}
                  className="flex items-center justify-center gap-1 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-bold text-red-300 hover:bg-red-500/20 transition"
                  title="Excluir corretora"
                >
                  <IconTrash className="h-4 w-4" /> Excluir
                </button>
                <button
                  type="button"
                  onClick={() => p.setIsEditAccountOpen(false)}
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
    </>
  );
}
