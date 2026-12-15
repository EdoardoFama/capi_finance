import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { ACCOUNT_DEFINITIONS, api, type AccountBalance } from '../../api';
import { useToast } from '../../context';
import { formatBRL, formatCurrencyInput, parseBRL } from '../../format';
import { IconEdit, IconPlus, IconTrash } from '../ui';

export default function AccountCard({
  account,
  month,
  onUpdate,
  onEdit,
  onDelete,
}: {
  account: AccountBalance;
  month: string;
  onUpdate: (accountId: string, newInitialCents: number) => void;
  onEdit?: () => void;
  onDelete?: () => void;
}) {
  const info = {
    id: account.account_id,
    name: account.name,
    color:
      account.color ||
      ACCOUNT_DEFINITIONS.find((a) => a.id === account.account_id)?.color ||
      '#10b981',
  };

  const toast = useToast();
  const [val, setVal] = useState(
    account.initial_cents ? (account.initial_cents / 100).toFixed(2).replace('.', ',') : '',
  );
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setVal(account.initial_cents ? (account.initial_cents / 100).toFixed(2).replace('.', ',') : '');
  }, [account.initial_cents]);

  async function handleSave() {
    const parsed = parseBRL(val);
    const newCents = parsed ?? 0;
    if (newCents === account.initial_cents) return;

    setIsSaving(true);
    try {
      await api('/accounts/balance', {
        method: 'PUT',
        body: { month, account_id: account.account_id, initial_cents: newCents },
      });
      onUpdate(account.account_id, newCents);
      toast(`Saldo de ${info.name} atualizado!`);
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setIsSaving(false);
    }
  }

  const isNegative = account.current_cents < 0;
  const spentPct =
    account.initial_cents > 0
      ? Math.min(100, Math.round((account.spent_cents / account.initial_cents) * 100))
      : account.spent_cents > 0
      ? 100
      : 0;

  return (
    <div
      className="group relative flex flex-col justify-between overflow-hidden rounded-2xl border border-white/[0.08] bg-zinc-950/90 p-4 shadow-lg transition-all duration-200 hover:border-white/20 hover:shadow-xl"
      style={{
        backgroundImage: `radial-gradient(circle at 100% 0%, ${info.color}18, transparent 65%)`,
      }}
    >
      <div>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className="inline-block h-2.5 w-2.5 shrink-0 rounded-full ring-2 ring-white/10"
              style={{ backgroundColor: info.color }}
            />
            <span className="truncate text-xs font-extrabold tracking-wider text-zinc-200 uppercase">
              {info.name}
            </span>
          </div>
          <div className="flex items-center gap-1">
            {onEdit && (
              <button
                type="button"
                onClick={onEdit}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 transition"
                title={`Editar conta ${info.name}`}
              >
                <IconEdit className="h-3 w-3" />
              </button>
            )}
            {onDelete && (
              <button
                type="button"
                onClick={onDelete}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zinc-500 hover:bg-red-500/20 hover:text-red-400 transition"
                title={`Excluir conta ${info.name}`}
              >
                <IconTrash className="h-3 w-3" />
              </button>
            )}
            <Link
              to={`/lancar?conta=${account.account_id}`}
              title={`Lançar em ${info.name}`}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-white/[0.06] bg-zinc-900/80 text-zinc-400 transition hover:border-emerald-500/40 hover:bg-emerald-500/15 hover:text-emerald-300"
            >
              <IconPlus className="h-3 w-3" />
            </Link>
          </div>
        </div>

        <div className="mt-3.5">
          <p className="text-[10px] font-semibold text-zinc-500 uppercase tracking-wider">
            Saldo Disponível
          </p>
          <p
            className={`mt-0.5 text-2xl font-extrabold tracking-tight tabular-nums ${
              isNegative ? 'text-red-400' : 'text-white'
            }`}
          >
            {formatBRL(account.current_cents)}
          </p>
        </div>

        <div className="mt-3">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-900 ring-1 ring-inset ring-white/[0.05]">
            <div
              className={`h-full rounded-full transition-all duration-500 ${isNegative ? 'bg-red-500' : ''}`}
              style={{
                width: `${spentPct}%`,
                backgroundColor: isNegative ? undefined : info.color,
              }}
            />
          </div>
          <div className="mt-1.5 flex items-center justify-between text-[10px] font-medium text-zinc-500">
            <span>{spentPct}% usado</span>
            <span className="tabular-nums">
              {account.spent_cents > 0 ? `-${formatBRL(account.spent_cents)}` : 'Sem gastos'}
            </span>
          </div>
        </div>
      </div>

      <div className="mt-3.5 border-t border-white/[0.06] pt-2.5">
        <div className="flex items-center justify-between gap-2">
          <label className="text-[11px] font-medium text-zinc-400">Saldo base:</label>
          <div className="relative flex items-center rounded-lg border border-white/[0.08] bg-zinc-900/90 px-2 py-1 focus-within:border-emerald-400 focus-within:ring-1 focus-within:ring-emerald-400">
            <span className="text-[10px] font-semibold text-zinc-500 mr-1 select-none">R$</span>
            <input
              type="text"
              inputMode="decimal"
              placeholder="0,00"
              value={val}
              onChange={(e) => setVal(formatCurrencyInput(e.target.value))}
              onBlur={handleSave}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.currentTarget.blur();
                }
              }}
              disabled={isSaving}
              className="w-20 bg-transparent text-right text-xs font-bold text-zinc-100 tabular-nums outline-none disabled:opacity-50"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
