import { useEffect, useState, type FormEvent } from 'react';
import {
  createCreditCard,
  deleteCreditCard,
  updateCreditCard,
  type AccountBalance,
  type CreditCardItem,
} from '../api';
import { centsToInput, formatCurrencyInput, parseBRL } from '../format';
import { useConfirm, useToast } from '../context';
import { IconTrash, Modal } from './ui';

const CARD_COLOR_PRESETS = [
  { label: 'Nubank', color: '#820ad1' },
  { label: 'Bradesco', color: '#cc092f' },
  { label: 'Itaú', color: '#ec7000' },
  { label: 'Inter', color: '#ff7a00' },
  { label: 'Santander', color: '#dc2626' },
  { label: 'BB', color: '#eab308' },
  { label: 'Caixa', color: '#0284c7' },
  { label: 'C6 / Black', color: '#52525b' },
  { label: 'Esmeralda', color: '#10b981' },
];

type Props = {
  isOpen: boolean;
  onClose: () => void;
  editingCard: CreditCardItem | null;
  accounts: AccountBalance[];
  totalCardsCount: number;
  onSaved: (selectCardId?: number) => void;
};

export default function CreditCardFormModal({
  isOpen,
  onClose,
  editingCard,
  accounts,
  totalCardsCount,
  onSaved,
}: Props) {
  const toast = useToast();
  const confirm = useConfirm();

  const [name, setName] = useState('');
  const [accountId, setAccountId] = useState('nubank');
  const [color, setColor] = useState('#820ad1');
  const [closingDay, setClosingDay] = useState('21');
  const [dueDay, setDueDay] = useState('27');
  const [limitInput, setLimitInput] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    if (editingCard) {
      setName(editingCard.name);
      setAccountId(editingCard.account_id);
      setColor(editingCard.color || '#820ad1');
      setClosingDay(String(editingCard.closing_day || 21));
      setDueDay(String(editingCard.due_day || 27));
      setLimitInput(editingCard.limit_cents > 0 ? centsToInput(editingCard.limit_cents) : '');
    } else {
      const defaultAcc = accounts[0]?.account_id || 'nubank';
      setName('');
      setAccountId(defaultAcc);
      setColor(accounts[0]?.color || '#cc092f');
      setClosingDay('21');
      setDueDay('27');
      setLimitInput('');
    }
  }, [isOpen, editingCard, accounts]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) return toast('Informe o nome do cartão', 'error');

    const closeN = Number(closingDay);
    const dueN = Number(dueDay);
    if (!Number.isInteger(closeN) || closeN < 1 || closeN > 31) {
      return toast('Dia de fechamento inválido (use de 1 a 31)', 'error');
    }
    if (!Number.isInteger(dueN) || dueN < 1 || dueN > 31) {
      return toast('Dia de vencimento inválido (use de 1 a 31)', 'error');
    }

    const limitCents = limitInput.trim() ? (parseBRL(limitInput) ?? 0) : 0;

    setSaving(true);
    try {
      if (editingCard) {
        const updated = await updateCreditCard(editingCard.id, {
          name: cleanName,
          color,
          account_id: accountId,
          closing_day: closeN,
          due_day: dueN,
          limit_cents: limitCents,
        });
        toast(`Cartão "${updated.name}" atualizado!`);
        onSaved(updated.id);
      } else {
        const created = await createCreditCard({
          name: cleanName,
          color,
          account_id: accountId,
          closing_day: closeN,
          due_day: dueN,
          limit_cents: limitCents,
        });
        toast(`Cartão "${created.name}" criado com sucesso!`);
        onSaved(created.id);
      }
      onClose();
    } catch (err) {
      toast((err as Error).message || 'Erro ao salvar cartão', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!editingCard) return;
    const ok = await confirm({
      title: `Excluir cartão "${editingCard.name}"?`,
      message:
        'As compras já lançadas neste cartão serão transferidas para o seu cartão principal para não perder o histórico.',
      confirmText: 'Excluir Cartão',
      cancelText: 'Cancelar',
      variant: 'danger',
    });
    if (!ok) return;

    setSaving(true);
    try {
      const res = await deleteCreditCard(editingCard.id);
      toast(`Cartão "${editingCard.name}" excluído.`);
      onSaved(res.fallback_card_id);
      onClose();
    } catch (err) {
      toast((err as Error).message || 'Erro ao excluir cartão', 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal isOpen={isOpen} onClose={onClose} maxWidth="max-w-md" className="overflow-y-auto max-h-[90vh]">
      <div className="flex items-center justify-between border-b border-white/[0.08] pb-3">
        <div>
          <h3 className="text-lg font-extrabold text-white">
            {editingCard ? 'Editar Cartão de Crédito' : 'Novo Cartão de Crédito'}
          </h3>
          <p className="text-xs text-zinc-400 mt-0.5">
            Cada cartão possui sua própria fatura, dia de fechamento e conta vinculada.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-900 hover:text-white"
        >
          ✕
        </button>
      </div>

      <form onSubmit={handleSubmit} className="mt-4 space-y-4">
        {/* Nome do Cartão */}
        <div>
          <label className="text-xs font-bold uppercase tracking-wider text-zinc-400 block mb-1">
            Nome do Cartão
          </label>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Ex: Nubank, Bradesco Visa, Itaú..."
            maxLength={60}
            required
            className="w-full rounded-xl border border-white/[0.08] bg-zinc-900 px-3.5 py-2.5 text-sm font-bold text-white outline-none focus:border-emerald-500/60"
          />
        </div>

        {/* Conta vinculada para pagar fatura */}
        <div>
          <label className="text-xs font-bold uppercase tracking-wider text-zinc-400 block mb-1.5">
            Conta Vinculada (para pagamento da fatura)
          </label>
          {accounts.length > 0 ? (
            <div className="grid grid-cols-2 gap-2">
              {accounts.map((acc) => {
                const active = accountId === acc.account_id;
                return (
                  <button
                    key={acc.account_id}
                    type="button"
                    onClick={() => {
                      setAccountId(acc.account_id);
                      if (!editingCard && !name.trim()) {
                        setName(acc.name);
                      }
                      if (!editingCard && acc.color) {
                        setColor(acc.color);
                      }
                    }}
                    className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs font-bold transition ${
                      active
                        ? 'border-emerald-500/70 bg-emerald-500/15 text-white ring-1 ring-emerald-500/40'
                        : 'border-white/[0.08] bg-zinc-900/70 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: acc.color || '#10b981' }}
                    />
                    <span className="truncate">{acc.name}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="text-xs text-zinc-500">Nenhuma conta cadastrada ainda.</p>
          )}
        </div>

        {/* Fechamento & Vencimento */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-xs font-bold uppercase tracking-wider text-zinc-400 block mb-1">
              Dia de Fechamento
            </label>
            <input
              type="number"
              min={1}
              max={31}
              value={closingDay}
              onChange={(e) => setClosingDay(e.target.value)}
              required
              className="w-full rounded-xl border border-white/[0.08] bg-zinc-900 px-3 py-2.5 text-sm font-bold text-white tabular-nums outline-none focus:border-emerald-500/60"
            />
            <p className="text-[10px] text-zinc-500 mt-1">Ex: dia 21 (virada da fatura)</p>
          </div>
          <div>
            <label className="text-xs font-bold uppercase tracking-wider text-zinc-400 block mb-1">
              Dia de Vencimento
            </label>
            <input
              type="number"
              min={1}
              max={31}
              value={dueDay}
              onChange={(e) => setDueDay(e.target.value)}
              required
              className="w-full rounded-xl border border-white/[0.08] bg-zinc-900 px-3 py-2.5 text-sm font-bold text-white tabular-nums outline-none focus:border-emerald-500/60"
            />
            <p className="text-[10px] text-zinc-500 mt-1">Ex: dia 27 (data de pagamento)</p>
          </div>
        </div>

        {/* Limite (opcional) */}
        <div>
          <label className="text-xs font-bold uppercase tracking-wider text-zinc-400 block mb-1">
            Limite do Cartão (Opcional)
          </label>
          <div className="flex items-center gap-2 rounded-xl border border-white/[0.08] bg-zinc-900 px-3 py-2 focus-within:border-emerald-500/60">
            <span className="text-xs font-bold text-zinc-400">R$</span>
            <input
              type="text"
              inputMode="decimal"
              value={limitInput}
              onChange={(e) => setLimitInput(formatCurrencyInput(e.target.value))}
              placeholder="0,00"
              className="w-full bg-transparent text-sm font-bold text-white tabular-nums outline-none placeholder:text-zinc-600"
            />
          </div>
        </div>

        {/* Cor de identificação */}
        <div className="space-y-2">
          <label className="text-xs font-bold uppercase tracking-wider text-zinc-400 block">
            Cor do Cartão
          </label>
          <div className="flex flex-wrap items-center gap-1.5">
            {CARD_COLOR_PRESETS.map((preset) => (
              <button
                key={preset.color}
                type="button"
                onClick={() => setColor(preset.color)}
                className={`flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[10px] font-bold transition ${
                  color.toLowerCase() === preset.color.toLowerCase()
                    ? 'border-white bg-zinc-800 text-white'
                    : 'border-white/10 bg-zinc-900/70 text-zinc-400 hover:text-white'
                }`}
              >
                <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: preset.color }} />
                {preset.label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-3 pt-1">
            <input
              type="color"
              value={color}
              onChange={(e) => setColor(e.target.value)}
              className="h-9 w-12 rounded-xl border border-white/[0.08] bg-zinc-900 cursor-pointer p-1"
            />
            <span className="text-xs font-mono font-bold text-zinc-300">{color}</span>
          </div>
        </div>

        {/* Ações */}
        <div className="flex items-center gap-2 pt-3 border-t border-white/[0.08]">
          {editingCard && totalCardsCount > 1 && (
            <button
              type="button"
              onClick={handleDelete}
              disabled={saving}
              className="flex items-center gap-1 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2.5 text-xs font-bold text-red-300 hover:bg-red-500/20 transition disabled:opacity-50"
              title="Excluir este cartão"
            >
              <IconTrash className="h-4 w-4" /> Excluir
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="flex-1 rounded-xl border border-white/[0.08] bg-zinc-900 py-2.5 text-xs font-bold text-zinc-400 hover:bg-zinc-800 hover:text-white transition"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={saving}
            className="flex-1 rounded-xl bg-emerald-400 py-2.5 text-xs font-extrabold text-black hover:bg-emerald-300 transition disabled:opacity-50"
          >
            {saving ? 'Salvando…' : editingCard ? 'Salvar Cartão' : 'Criar Cartão'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
