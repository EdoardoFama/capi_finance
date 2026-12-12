import { useState, type FormEvent } from 'react';
import { api, type Inflow, type UserAccount } from '../api';
import { formatCurrencyInput, monthLabel, parseBRL, shiftMonth } from '../format';
import { useToast } from '../context';
import { AutocompleteInput, Modal, openNativePicker } from './ui';
import { useExpenseSuggestions } from '../suggestions';

type Props = {
  inflow: Inflow | null;
  accounts: UserAccount[];
  isOpen: boolean;
  onClose: () => void;
  onSaved: () => void;
};

export default function EditInflowModal({ inflow, accounts, isOpen, onClose, onSaved }: Props) {
  const toast = useToast();

  if (!isOpen || !inflow) return null;

  return <EditInflowForm inflow={inflow} accounts={accounts} onClose={onClose} onSaved={onSaved} toast={toast} />;
}

function EditInflowForm({
  inflow,
  accounts,
  onClose,
  onSaved,
  toast,
}: {
  inflow: Inflow;
  accounts: UserAccount[];
  onClose: () => void;
  onSaved: () => void;
  toast: ReturnType<typeof useToast>;
}) {
  const [description, setDescription] = useState(inflow.description || '');
  const [note, setNote] = useState(inflow.note || '');
  const [amount, setAmount] = useState((inflow.amount_cents / 100).toFixed(2).replace('.', ','));
  const [receivedOn, setReceivedOn] = useState(inflow.received_on);
  const [referenceMonth, setReferenceMonth] = useState(
    inflow.reference_month || inflow.received_on.slice(0, 7),
  );
  const [accountId, setAccountId] = useState<string>(inflow.account_id || 'nubank');
  const [saving, setSaving] = useState(false);
  const {
    descriptions: savedDescriptions,
    inflowDescriptions: savedInflowDescriptions,
    rememberExpense,
    rememberInflow,
    forget: forgetSuggestion,
  } = useExpenseSuggestions();

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const cents = parseBRL(amount);
    if (!cents || cents <= 0) return toast('Informe um valor válido', 'error');
    if (!receivedOn) return toast('Informe a data', 'error');

    setSaving(true);
    try {
      await api(`/inflows/${inflow.id}`, {
        method: 'PUT',
        body: {
          description: description.trim(),
          note: note.trim(),
          amount_cents: cents,
          received_on: receivedOn,
          reference_month: referenceMonth,
          account_id: accountId,
        },
      });
      rememberInflow(description.trim());
      if (note.trim()) rememberExpense({ description: note.trim() });
      toast('Entrada atualizada com sucesso!');
      onSaved();
      onClose();
    } catch (err) {
      toast((err as Error).message || 'Falha ao atualizar entrada', 'error');
    } finally {
      setSaving(false);
    }
  }

  const baseYM = receivedOn ? receivedOn.slice(0, 7) : referenceMonth;
  const nextYM = shiftMonth(baseYM, 1);

  return (
    <Modal isOpen={true} onClose={onClose} maxWidth="max-w-lg" className="overflow-y-auto max-h-[90vh]">
      <div className="flex items-center justify-between border-b border-zinc-900 pb-3">
        <h3 className="text-lg font-bold text-white">Editar Entrada</h3>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1 text-zinc-500 hover:bg-zinc-900 hover:text-white"
        >
          ✕
        </button>
      </div>

      <form onSubmit={handleSubmit} className="mt-4 space-y-4">
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-zinc-400 mb-1">
            Descrição / Origem
          </label>
          <AutocompleteInput
            value={description}
            onValueChange={setDescription}
            suggestions={savedInflowDescriptions}
            onRemoveSuggestion={(val) => forgetSuggestion('inflowDescriptions', val)}
            placeholder="Ex: Salário, Pix recebido..."
            maxLength={120}
            className="!px-3 !py-2 !text-sm !border-zinc-800"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-zinc-400 mb-1">
            Observação / Detalhe (Opcional)
          </label>
          <AutocompleteInput
            value={note}
            onValueChange={setNote}
            suggestions={savedDescriptions}
            onRemoveSuggestion={(val) => forgetSuggestion('descriptions', val)}
            placeholder="Ex: Detalhe sobre o recebimento..."
            maxLength={300}
            className="!px-3 !py-2 !text-sm !border-zinc-800"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-zinc-400 mb-1">
              Valor (R$)
            </label>
            <input
              type="text"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(formatCurrencyInput(e.target.value))}
              placeholder="0,00"
              required
              className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-600 outline-none focus:border-emerald-500/60 tabular-nums"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-zinc-400 mb-1">
              Data do Recebimento
            </label>
            <input
              type="date"
              value={receivedOn}
              onClick={(e) => openNativePicker(e.currentTarget)}
              onChange={(e) => setReceivedOn(e.target.value)}
              required
              className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-emerald-500/60"
            />
          </div>
        </div>

        {/* Mês de Referência */}
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label className="block text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Mês de Referência (Orçamento / Saldo)
            </label>
            <input
              type="month"
              value={referenceMonth}
              onClick={(e) => openNativePicker(e.currentTarget)}
              onChange={(e) => e.target.value && setReferenceMonth(e.target.value)}
              className="rounded-lg border border-zinc-700 bg-zinc-950 px-2 py-1 text-xs text-zinc-100 outline-none focus:border-emerald-500/60"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setReferenceMonth(baseYM)}
              className={`rounded-lg border px-2.5 py-1.5 text-xs font-bold capitalize transition ${
                referenceMonth === baseYM
                  ? 'border-emerald-500/60 bg-emerald-500/20 text-emerald-300'
                  : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Mês da data • {monthLabel(baseYM)}
            </button>
            <button
              type="button"
              onClick={() => setReferenceMonth(nextYM)}
              className={`rounded-lg border px-2.5 py-1.5 text-xs font-bold capitalize transition ${
                referenceMonth === nextYM
                  ? 'border-purple-500/60 bg-purple-500/20 text-purple-300'
                  : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Próximo mês • {monthLabel(nextYM)}
            </button>
          </div>
        </div>

        {accounts.length > 0 && (
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-zinc-400 mb-1.5">
              Carteira de Destino
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {accounts.map((acc) => (
                <button
                  key={acc.slug}
                  type="button"
                  onClick={() => setAccountId(acc.slug)}
                  className={`rounded-xl border p-2 text-center text-xs font-semibold transition ${
                    accountId === acc.slug
                      ? 'border-emerald-500 bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500'
                      : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {acc.name}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2 border-t border-zinc-900">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded-xl border border-zinc-800 px-4 py-2 text-sm font-semibold text-zinc-400 hover:bg-zinc-900 hover:text-white transition"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={saving}
            className="rounded-xl bg-emerald-400 px-5 py-2 text-sm font-bold text-black hover:bg-emerald-300 transition disabled:opacity-50"
          >
            {saving ? 'Salvando...' : 'Salvar Alterações'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
