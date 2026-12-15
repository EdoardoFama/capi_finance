import type { FormEvent } from 'react';
import type { AccountBalance } from '../../api';
import { formatCurrencyInput } from '../../format';
import { IconTrash, Modal } from '../ui';

type UserAccountModalsProps = {
  isAddOpen: boolean;
  onCloseAdd: () => void;
  newAccName: string;
  setNewAccName: (v: string) => void;
  newAccBalance: string;
  setNewAccBalance: (v: string) => void;
  newAccColor: string;
  setNewAccColor: (v: string) => void;
  isCreatingAcc: boolean;
  onCreateAccount: (e: FormEvent) => void;
  isEditOpen: boolean;
  onCloseEdit: () => void;
  editingAccount: AccountBalance | null;
  editAccName: string;
  setEditAccName: (v: string) => void;
  editAccColor: string;
  setEditAccColor: (v: string) => void;
  isSavingEditAcc: boolean;
  onSaveEditAccount: (e: FormEvent) => void;
  onDeleteAccount: (acc: AccountBalance) => void;
};

export default function UserAccountModals({
  isAddOpen,
  onCloseAdd,
  newAccName,
  setNewAccName,
  newAccBalance,
  setNewAccBalance,
  newAccColor,
  setNewAccColor,
  isCreatingAcc,
  onCreateAccount,
  isEditOpen,
  onCloseEdit,
  editingAccount,
  editAccName,
  setEditAccName,
  editAccColor,
  setEditAccColor,
  isSavingEditAcc,
  onSaveEditAccount,
  onDeleteAccount,
}: UserAccountModalsProps) {
  return (
    <>
      <Modal isOpen={isAddOpen} onClose={onCloseAdd} maxWidth="max-w-sm">
        <h3 className="text-lg font-bold text-white">Nova Conta / Benefício</h3>
        <p className="text-xs text-zinc-400 mt-0.5">Ex: Nubank, Inter, Alelo, VR, Flash...</p>

        <form onSubmit={onCreateAccount} className="mt-4 space-y-3.5">
          <div>
            <label className="text-xs font-bold uppercase tracking-wider text-zinc-400 block mb-1">
              Nome da Conta / Cartão
            </label>
            <input
              value={newAccName}
              onChange={(e) => setNewAccName(e.target.value)}
              placeholder="EX: NUBANK, ALELO..."
              className="w-full rounded-xl border border-white/[0.08] bg-zinc-900 px-3.5 py-2.5 text-sm text-white font-bold outline-none uppercase focus:border-emerald-500/60"
              required
            />
          </div>

          <div>
            <label className="text-xs font-bold uppercase tracking-wider text-zinc-400 block mb-1">
              Saldo Inicial do Mês (Opcional)
            </label>
            <input
              placeholder="0,00"
              inputMode="decimal"
              value={newAccBalance}
              onChange={(e) => setNewAccBalance(formatCurrencyInput(e.target.value))}
              className="w-full rounded-xl border border-white/[0.08] bg-zinc-900 px-3.5 py-2.5 text-sm text-white font-bold tabular-nums outline-none focus:border-emerald-500/60"
            />
          </div>

          <div>
            <label className="text-xs font-bold uppercase tracking-wider text-zinc-400 block mb-1">
              Cor de Identificação
            </label>
            <div className="flex items-center gap-3">
              <input
                type="color"
                value={newAccColor}
                onChange={(e) => setNewAccColor(e.target.value)}
                className="h-10 w-14 rounded-xl border border-white/[0.08] bg-zinc-900 cursor-pointer p-1"
              />
              <span className="text-xs font-mono font-bold text-zinc-300">{newAccColor}</span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 pt-3">
            <button
              type="button"
              onClick={onCloseAdd}
              className="flex-1 rounded-xl border border-white/[0.08] bg-zinc-900 py-2.5 text-xs font-bold text-zinc-400 hover:bg-zinc-800 hover:text-white"
            >
              Cancelar
            </button>
            <button
              disabled={isCreatingAcc}
              className="flex-1 rounded-xl bg-emerald-400 py-2.5 text-xs font-extrabold text-black hover:bg-emerald-300 transition disabled:opacity-50"
            >
              {isCreatingAcc ? 'Criando…' : 'Criar Conta'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal isOpen={Boolean(isEditOpen && editingAccount)} onClose={onCloseEdit} maxWidth="max-w-sm">
        {editingAccount && (
          <div>
            <h3 className="text-lg font-bold text-white">Editar Conta / Benefício</h3>
            <p className="text-xs text-zinc-400 mt-0.5">Altere o nome, cor ou exclua esta conta.</p>

            <form onSubmit={onSaveEditAccount} className="mt-4 space-y-3.5">
              <div>
                <label className="text-xs font-bold uppercase tracking-wider text-zinc-400 block mb-1">
                  Nome da Conta
                </label>
                <input
                  value={editAccName}
                  onChange={(e) => setEditAccName(e.target.value)}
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
                    value={editAccColor}
                    onChange={(e) => setEditAccColor(e.target.value)}
                    className="h-10 w-14 rounded-xl border border-white/[0.08] bg-zinc-900 cursor-pointer p-1"
                  />
                  <span className="text-xs font-mono font-bold text-zinc-300">{editAccColor}</span>
                </div>
              </div>

              <div className="flex items-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => onDeleteAccount(editingAccount)}
                  className="flex items-center justify-center gap-1 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-bold text-red-300 hover:bg-red-500/20 transition"
                  title="Excluir conta"
                >
                  <IconTrash className="h-4 w-4" /> Excluir
                </button>
                <button
                  type="button"
                  onClick={onCloseEdit}
                  className="flex-1 rounded-xl border border-white/[0.08] bg-zinc-900 py-2 text-xs font-bold text-zinc-400 hover:bg-zinc-800 hover:text-white"
                >
                  Cancelar
                </button>
                <button
                  disabled={isSavingEditAcc}
                  className="flex-1 rounded-xl bg-emerald-400 py-2 text-xs font-extrabold text-black hover:bg-emerald-300 transition disabled:opacity-50"
                >
                  {isSavingEditAcc ? 'Salvando…' : 'Salvar'}
                </button>
              </div>
            </form>
          </div>
        )}
      </Modal>
    </>
  );
}
