import { useEffect, useMemo, useRef, useState } from 'react';
import {
  importCreditCardInvoice,
  type AccountBalance,
  type Category,
  type CreditCardItem,
} from '../api';
import { formatBRL, monthLabel } from '../format';
import { useToast } from '../context';
import {
  parseInvoicePdfFile,
  type ParsedInvoiceItem,
  type ParsedInvoicePdf,
} from '../pdf-invoice-parser';
import { IconUpload, Modal, openNativePicker } from './ui';

type EditableRow = ParsedInvoiceItem & {
  uid: string;
  selected: boolean;
  category_id: number | '';
};

const HINT_SYNONYMS: Record<string, RegExp> = {
  mercado: /mercado|supermercad|feira|atacarejo|alimenta/i,
  alimentação: /alimenta|restaurante|lanche|comida|mercado|feira/i,
  saúde: /sa[úu]de|farm[áa]cia|academia|m[ée]dic|bem[- ]estar/i,
  transporte: /transporte|combust|carro|posto|uber|mobilidade|ve[íi]cul/i,
  assinaturas: /assinatura|streaming|internet|tv|lazer|servi[çc]o/i,
  educação: /educa[çc]|curso|estudo|faculdade|livro/i,
  doações: /doa[çc]|igreja|contribui|caridade|outros/i,
  compras: /compra|loja|casa|vestu[áa]rio|lazer|pessoal/i,
};

function matchCategoryId(categories: Category[], hint: string): number | '' {
  if (!categories.length) return '';
  const clean = hint.trim().toLowerCase();
  const exact = categories.find((c) => c.name.trim().toLowerCase() === clean);
  if (exact) return exact.id;
  const rx = HINT_SYNONYMS[clean];
  if (rx) {
    const syn = categories.find((c) => rx.test(c.name));
    if (syn) return syn.id;
  }
  const fallback = categories.find((c) => c.name.trim().toUpperCase() === 'OUTROS') ?? categories[0];
  return fallback?.id ?? '';
}

function matchExistingCard(cards: CreditCardItem[], parsed: ParsedInvoicePdf): CreditCardItem | null {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

  const bankTerms: Record<ParsedInvoicePdf['bank'], string[]> = {
    nubank: ['nubank', 'nu '],
    mercado_pago: ['mercado pago', 'mercadopago', 'mercado livre'],
    bradesco: ['bradesco'],
    other: [],
  };
  const terms = bankTerms[parsed.bank] ?? [];
  for (const term of terms) {
    const found = cards.find(
      (c) => norm(c.name).includes(term) || norm(c.account_id).includes(term.replace(/\s+/g, '_')),
    );
    if (found) return found;
  }
  return null;
}

type Props = {
  isOpen: boolean;
  onClose: () => void;
  cards: CreditCardItem[];
  accounts: AccountBalance[];
  categories: Category[];
  activeCardId: number | null;
  onImported: (cardId: number, invoiceMonth: string) => void;
};

export default function ImportInvoiceModal({
  isOpen,
  onClose,
  cards,
  accounts,
  categories,
  activeCardId,
  onImported,
}: Props) {
  const toast = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [parsing, setParsing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [fileName, setFileName] = useState('');
  const [parsed, setParsed] = useState<ParsedInvoicePdf | null>(null);
  const [rows, setRows] = useState<EditableRow[]>([]);
  const [invoiceMonth, setInvoiceMonth] = useState('');
  const [targetMode, setTargetMode] = useState<'existing' | 'create'>('existing');
  const [selectedCardId, setSelectedCardId] = useState<number | ''>(activeCardId ?? '');
  const [newCardName, setNewCardName] = useState('');
  const [newCardColor, setNewCardColor] = useState('#820ad1');
  const [newCardClosing, setNewCardClosing] = useState('21');
  const [newCardDue, setNewCardDue] = useState('27');
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [projectFuture, setProjectFuture] = useState(true);
  const [parseError, setParseError] = useState('');

  useEffect(() => {
    if (!isOpen) {
      setParsed(null);
      setRows([]);
      setFileName('');
      setParseError('');
      setParsing(false);
      setImporting(false);
    } else if (activeCardId) {
      setSelectedCardId(activeCardId);
    }
  }, [isOpen, activeCardId]);

  async function handleFileSelect(file: File | null | undefined) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
      setParseError('Selecione um arquivo PDF de fatura de cartão.');
      return;
    }

    setParsing(true);
    setParseError('');
    setFileName(file.name);
    try {
      const result = await parseInvoicePdfFile(file);
      if (result.items.length === 0) {
        setParseError(
          'Não encontramos lançamentos de compras neste PDF. Verifique se é a fatura completa (Nubank, Mercado Pago, Bradesco ou similar).',
        );
        setParsed(null);
        setRows([]);
        return;
      }

      setParsed(result);
      setInvoiceMonth(result.invoice_month);
      setNewCardName(result.suggested_card_name);
      setNewCardColor(result.suggested_color);
      setNewCardClosing(String(result.closing_day));
      setNewCardDue(String(result.due_day));

      const matched = matchExistingCard(cards, result);
      if (matched) {
        setTargetMode('existing');
        setSelectedCardId(matched.id);
      } else if (result.bank !== 'other') {
        setTargetMode('create');
        setSelectedCardId(cards[0]?.id ?? '');
      } else {
        setTargetMode('existing');
        setSelectedCardId(activeCardId ?? cards[0]?.id ?? '');
      }

      setRows(
        result.items.map((item, idx) => ({
          ...item,
          uid: `${idx}-${item.spent_on}-${item.amount_cents}`,
          selected: true,
          category_id: matchCategoryId(categories, item.category_hint),
        })),
      );
    } catch (err) {
      setParseError(
        (err as Error).message || 'Não foi possível ler o PDF. Verifique se o arquivo não possui senha.',
      );
    } finally {
      setParsing(false);
    }
  }

  const selectedRows = useMemo(() => rows.filter((r) => r.selected), [rows]);
  const selectedTotalCents = useMemo(
    () => selectedRows.reduce((s, r) => s + r.amount_cents, 0),
    [selectedRows],
  );
  const futureInstallmentsToProject = useMemo(
    () =>
      selectedRows.reduce(
        (s, r) =>
          s + (r.installment_total > r.installment_current ? r.installment_total - r.installment_current : 0),
        0,
      ),
    [selectedRows],
  );
  const allSelected = rows.length > 0 && selectedRows.length === rows.length;

  function toggleAll() {
    const next = !allSelected;
    setRows((prev) => prev.map((r) => ({ ...r, selected: next })));
  }

  function updateRow(uid: string, patch: Partial<EditableRow>) {
    setRows((prev) => prev.map((r) => (r.uid === uid ? { ...r, ...patch } : r)));
  }

  async function handleConfirmImport() {
    if (!parsed || selectedRows.length === 0) return;
    if (!/^\d{4}-\d{2}$/.test(invoiceMonth)) {
      toast('Informe um mês válido para a fatura', 'error');
      return;
    }

    setImporting(true);
    try {
      const matchedAccount = accounts.find(
        (a) =>
          a.name.trim().toUpperCase() === parsed.suggested_account_name.toUpperCase() ||
          a.account_id === parsed.bank,
      );

      const res = await importCreditCardInvoice({
        card_id: targetMode === 'existing' && selectedCardId ? Number(selectedCardId) : undefined,
        create_card:
          targetMode === 'create'
            ? {
                name: newCardName.trim() || parsed.suggested_card_name,
                color: newCardColor,
                account_id: matchedAccount?.account_id,
                account_name: matchedAccount ? undefined : parsed.suggested_account_name,
                closing_day: Math.max(1, Math.min(31, Number(newCardClosing) || parsed.closing_day)),
                due_day: Math.max(1, Math.min(31, Number(newCardDue) || parsed.due_day)),
                limit_cents: parsed.limit_cents,
              }
            : undefined,
        invoice_month: invoiceMonth,
        skip_duplicates: skipDuplicates,
        project_future_installments: projectFuture,
        items: selectedRows.map((r) => ({
          spent_on: r.spent_on,
          title: r.title.trim() || r.raw_title,
          raw_title: r.raw_title,
          amount_cents: r.amount_cents,
          installment_current: r.installment_current,
          installment_total: r.installment_total,
          category_id: r.category_id === '' ? null : Number(r.category_id),
          category_hint: r.category_hint,
          description: r.description,
        })),
      });

      const msgParts = [`${res.imported_count} lançamento(s) importado(s) em ${res.card.name} (${monthLabel(res.invoice_month)})`];
      if (res.projected_count && res.projected_count > 0) {
        msgParts.push(`+${res.projected_count} parcela(s) futura(s) projetada(s)`);
      }
      if (res.skipped_count > 0) {
        msgParts.push(`${res.skipped_count} já existente(s) ignorado(s)`);
      }
      toast(msgParts.join(' • '));
      onImported(res.card.id, res.invoice_month);
      onClose();
    } catch (err) {
      toast((err as Error).message || 'Falha ao importar fatura', 'error');
    } finally {
      setImporting(false);
    }
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      maxWidth="max-w-3xl"
      className="overflow-y-auto max-h-[92vh]"
    >
      <div className="flex items-center justify-between border-b border-white/[0.08] pb-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-10 w-10 items-center justify-center rounded-2xl border border-emerald-500/35 bg-emerald-500/15 text-emerald-300">
            <IconUpload className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-base sm:text-lg font-extrabold text-white">
              Importar Fatura em PDF
            </h3>
            <p className="text-xs text-zinc-400">
              Lê automaticamente faturas Nubank, Mercado Pago, Bradesco e similares direto no navegador.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-900 hover:text-white"
        >
          ✕
        </button>
      </div>

      {/* Área de Upload do PDF */}
      <input
        ref={fileInputRef}
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        onChange={(e) => {
          handleFileSelect(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {!parsed && (
        <div className="mt-5 space-y-4">
          <button
            type="button"
            disabled={parsing}
            onClick={() => fileInputRef.current?.click()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              handleFileSelect(e.dataTransfer.files?.[0]);
            }}
            className="w-full flex flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-emerald-500/35 bg-emerald-500/[0.04] px-6 py-10 text-center transition hover:border-emerald-400/70 hover:bg-emerald-500/[0.08] disabled:opacity-50"
          >
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-emerald-500/30 bg-emerald-500/15 text-emerald-300">
              <IconUpload className="h-7 w-7" />
            </div>
            <div>
              <p className="text-sm font-extrabold text-white">
                {parsing ? `Lendo ${fileName}…` : 'Clique para escolher o PDF da fatura'}
              </p>
              <p className="text-xs text-zinc-400 mt-1">
                ou arraste e solte aqui • Suporta Nubank, Mercado Pago, Bradesco e outros bancos
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-1.5 pt-1">
              <span className="rounded-full border border-purple-500/30 bg-purple-500/15 px-2.5 py-0.5 text-[10px] font-bold text-purple-300">
                Nubank
              </span>
              <span className="rounded-full border border-sky-500/30 bg-sky-500/15 px-2.5 py-0.5 text-[10px] font-bold text-sky-300">
                Mercado Pago
              </span>
              <span className="rounded-full border border-rose-500/30 bg-rose-500/15 px-2.5 py-0.5 text-[10px] font-bold text-rose-300">
                Bradesco
              </span>
              <span className="rounded-full border border-white/10 bg-zinc-900 px-2.5 py-0.5 text-[10px] font-bold text-zinc-300">
                + Outros PDFs
              </span>
            </div>
          </button>

          {parseError && (
            <div className="rounded-xl border border-rose-500/35 bg-rose-950/30 p-3 text-xs font-medium text-rose-200">
              ⚠️ {parseError}
            </div>
          )}
        </div>
      )}

      {/* Preview e Revisão Inteligente */}
      {parsed && (
        <div className="mt-4 space-y-4">
          {/* Resumo detectado do PDF */}
          <div className="rounded-2xl border border-white/10 bg-zinc-900/70 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className="h-3 w-3 rounded-full shrink-0"
                  style={{ backgroundColor: parsed.suggested_color }}
                />
                <span className="text-sm font-extrabold text-white">{parsed.bank_label}</span>
                <span className="text-xs text-zinc-500 truncate max-w-[200px]">• {fileName}</span>
              </div>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="text-xs font-bold text-emerald-400 hover:underline"
              >
                Trocar PDF
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              {/* Mês da Fatura */}
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-zinc-400 mb-1">
                  Mês da Fatura (Destino)
                </label>
                <input
                  type="month"
                  value={invoiceMonth}
                  onClick={(e) => openNativePicker(e.currentTarget)}
                  onChange={(e) => e.target.value && setInvoiceMonth(e.target.value)}
                  className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs font-bold text-white outline-none focus:border-emerald-500/60"
                />
              </div>

              {/* Cartão de Destino */}
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-zinc-400 mb-1">
                  Cartão de Crédito
                </label>
                <select
                  value={targetMode === 'create' ? '__create__' : String(selectedCardId)}
                  onChange={(e) => {
                    if (e.target.value === '__create__') {
                      setTargetMode('create');
                    } else {
                      setTargetMode('existing');
                      setSelectedCardId(Number(e.target.value));
                    }
                  }}
                  className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs font-bold text-white outline-none focus:border-emerald-500/60"
                >
                  {cards.map((c) => (
                    <option key={c.id} value={String(c.id)}>
                      💳 {c.name} (Fecha {c.closing_day} • Vence {c.due_day})
                    </option>
                  ))}
                  <option value="__create__">
                    ➕ Criar novo cartão "{parsed.suggested_card_name}" automaticamente
                  </option>
                </select>
              </div>
            </div>

            {/* Configuração rápida caso esteja criando um cartão novo */}
            {targetMode === 'create' && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 rounded-xl border border-emerald-500/25 bg-emerald-950/20 p-3">
                <div className="col-span-2">
                  <label className="block text-[10px] font-bold uppercase text-emerald-300 mb-1">
                    Nome do Novo Cartão
                  </label>
                  <input
                    value={newCardName}
                    onChange={(e) => setNewCardName(e.target.value)}
                    className="w-full rounded-lg border border-white/10 bg-zinc-950 px-2.5 py-1.5 text-xs font-bold text-white"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase text-emerald-300 mb-1">
                    Fecha Dia
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={31}
                    value={newCardClosing}
                    onChange={(e) => setNewCardClosing(e.target.value)}
                    className="w-full rounded-lg border border-white/10 bg-zinc-950 px-2.5 py-1.5 text-xs font-bold text-white"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase text-emerald-300 mb-1">
                    Vence Dia
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={31}
                    value={newCardDue}
                    onChange={(e) => setNewCardDue(e.target.value)}
                    className="w-full rounded-lg border border-white/10 bg-zinc-950 px-2.5 py-1.5 text-xs font-bold text-white"
                  />
                </div>
              </div>
            )}

            {/* Conferência de Totais */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-zinc-400">
                  Selecionados:{' '}
                  <strong className="text-white">
                    {selectedRows.length}/{rows.length}
                  </strong>
                </span>
                <span className="text-zinc-400">
                  Soma:{' '}
                  <strong className="text-emerald-300 tabular-nums">
                    {formatBRL(selectedTotalCents)}
                  </strong>
                </span>
                {parsed.declared_total_cents > 0 && (
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold border ${
                      Math.abs(parsed.declared_total_cents - parsed.items_total_cents) === 0
                        ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300'
                        : 'border-amber-500/35 bg-amber-500/15 text-amber-300'
                    }`}
                  >
                    {Math.abs(parsed.declared_total_cents - parsed.items_total_cents) === 0
                      ? `✓ Bate 100% com o PDF (${formatBRL(parsed.declared_total_cents)})`
                      : `Total no PDF: ${formatBRL(parsed.declared_total_cents)}`}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3">
                {futureInstallmentsToProject > 0 && (
                  <label className="flex items-center gap-1.5 text-[11px] font-semibold text-purple-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={projectFuture}
                      onChange={(e) => setProjectFuture(e.target.checked)}
                      className="h-3.5 w-3.5 accent-purple-400"
                    />
                    <span>Projetar +{futureInstallmentsToProject} parcela(s) futura(s)</span>
                  </label>
                )}
                <label className="flex items-center gap-1.5 text-[11px] text-zinc-400 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={skipDuplicates}
                    onChange={(e) => setSkipDuplicates(e.target.checked)}
                    className="h-3.5 w-3.5 accent-emerald-400"
                  />
                  <span>Ignorar duplicados já importados</span>
                </label>
              </div>
            </div>
          </div>

          {/* Lista de lançamentos extraídos */}
          <div className="rounded-2xl border border-white/[0.08] bg-zinc-950 overflow-hidden">
            <div className="flex items-center justify-between bg-zinc-900/80 px-3.5 py-2 border-b border-white/[0.06] text-[11px] font-bold text-zinc-400">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={toggleAll}
                  className="h-3.5 w-3.5 accent-emerald-400"
                />
                <span>Lançamentos extraídos do PDF</span>
              </label>
              <span>Valor</span>
            </div>

            <div className="max-h-72 overflow-y-auto divide-y divide-white/[0.05]">
              {rows.map((row) => (
                <div
                  key={row.uid}
                  className={`flex flex-col sm:flex-row sm:items-center gap-2 px-3.5 py-2.5 text-xs transition ${
                    row.selected ? 'bg-transparent' : 'opacity-45 bg-zinc-900/30'
                  }`}
                >
                  <div className="flex items-center gap-2 flex-1 min-w-0">
                    <input
                      type="checkbox"
                      checked={row.selected}
                      onChange={(e) => updateRow(row.uid, { selected: e.target.checked })}
                      className="h-3.5 w-3.5 shrink-0 accent-emerald-400"
                    />
                    <span className="text-[10px] font-mono text-zinc-500 shrink-0 tabular-nums">
                      {row.spent_on.slice(8, 10)}/{row.spent_on.slice(5, 7)}
                    </span>
                    <input
                      value={row.title}
                      onChange={(e) => updateRow(row.uid, { title: e.target.value })}
                      className="min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-1.5 py-0.5 font-bold text-zinc-100 outline-none focus:border-white/15 focus:bg-zinc-900"
                    />
                    {row.installment_total > 1 && (
                      <span className="shrink-0 rounded-md border border-purple-500/30 bg-purple-500/15 px-1.5 py-0.5 text-[10px] font-bold text-purple-300">
                        {row.installment_current}/{row.installment_total}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-2 pl-6 sm:pl-0">
                    <select
                      value={row.category_id}
                      onChange={(e) =>
                        updateRow(row.uid, {
                          category_id: e.target.value ? Number(e.target.value) : '',
                        })
                      }
                      className="rounded-lg border border-white/10 bg-zinc-900 px-2 py-1 text-[11px] font-semibold text-zinc-200 outline-none focus:border-emerald-500/60 max-w-[140px]"
                    >
                      {categories.map((cat) => (
                        <option key={cat.id} value={cat.id}>
                          {cat.name}
                        </option>
                      ))}
                    </select>
                    <span className="font-extrabold text-white tabular-nums min-w-[72px] text-right">
                      {formatBRL(row.amount_cents)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Botões finais */}
          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-white/[0.08]">
            <button
              type="button"
              onClick={onClose}
              disabled={importing}
              className="rounded-xl border border-white/[0.08] bg-zinc-900 px-4 py-2.5 text-xs font-bold text-zinc-400 hover:text-white transition"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={handleConfirmImport}
              disabled={importing || selectedRows.length === 0}
              className="flex items-center gap-2 rounded-xl bg-gradient-to-r from-emerald-400 to-teal-400 px-5 py-2.5 text-xs sm:text-sm font-extrabold text-black shadow-lg shadow-emerald-500/20 transition hover:brightness-110 disabled:opacity-40"
            >
              <IconUpload className="h-4 w-4" />
              {importing
                ? 'Importando fatura…'
                : `Importar ${selectedRows.length} lançamento(s) (${formatBRL(selectedTotalCents)})`}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
