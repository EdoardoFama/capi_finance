import { useEffect, useMemo, useRef, useState } from 'react';
import {
  getStatementExistingSnapshot,
  importAccountStatement,
  type Category,
  type StatementExistingSnapshot,
  type UserAccount,
} from '../api';
import {
  centsToInput,
  formatBRL,
  formatCurrencyInput,
  monthLabel,
  parseBRL,
} from '../format';
import { useToast } from '../context';
import {
  parseAccountStatementFile,
  type ParsedAccountStatement,
  type ParsedStatementItem,
} from '../statement-parser';
import { IconUpload, Modal } from './ui';

type EditableStatementRow = ParsedStatementItem & {
  uid: string;
  selected: boolean;
  category_id: number | '';
  note: string;
  reference_month: string;
  matched_existing: boolean;
  protected_withdrawal: boolean;
};

const STATEMENT_HINT_SYNONYMS: Record<string, RegExp> = {
  gasolina: /gasolina|combust|posto/i,
  condomínio: /condom[ií]nio|aluguel|casa|moradia/i,
  energia: /energia|luz|el[eé]trica|enel|energisa/i,
  internet: /internet|fibra|brisanet|wifi/i,
  'dados móveis': /dados\s*m[oó]veis|celular|telefone|vivo|claro|tim/i,
  moto: /\bmoto\b|suhai/i,
  farmácia: /farm[aá]cia|sa[uú]de|rem[eé]dio|m[eé]dic/i,
  feira: /feira|mercado|supermercad|atacarejo|alimenta/i,
  lanche: /lanche|restaurante|alimenta|comida|ifood|delivery/i,
  carro: /\bcarro\b|uber|transporte|ve[íi]cul|mobilidade/i,
  cabelo: /cabelo|barbearia|sal[aã]o|est[eé]tica/i,
  assinaturas: /assinatura|streaming|servi[çc]o/i,
  lidia: /lidia|esposa|fam[ií]lia/i,
  compras: /compra|loja|outros|pessoal/i,
};

function matchCategoryByHint(categories: Category[], hint: string): number | '' {
  if (!categories.length) return '';
  const clean = (hint || '').trim().toLowerCase();
  if (clean) {
    const exact = categories.find((c) => c.name.trim().toLowerCase() === clean);
    if (exact) return exact.id;
    const rx = STATEMENT_HINT_SYNONYMS[clean];
    if (rx) {
      const syn = categories.find((c) => rx.test(c.name));
      if (syn) return syn.id;
    }
    const partial = categories.find((c) => c.name.toLowerCase().includes(clean));
    if (partial) return partial.id;
  }
  const fallback = categories.find((c) => c.name.trim().toUpperCase() === 'OUTROS') ?? categories[0];
  return fallback?.id ?? '';
}

function normalizeForMatch(s: string): string {
  return (s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function formatDateBR(iso: string): string {
  if (!iso || iso.length < 10) return iso;
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
}

type Props = {
  isOpen: boolean;
  onClose: () => void;
  accounts: UserAccount[];
  categories: Category[];
  onImported: (referenceMonth: string) => void;
};

export default function ImportStatementModal({
  isOpen,
  onClose,
  accounts,
  categories,
  onImported,
}: Props) {
  const toast = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [parsing, setParsing] = useState(false);
  const [loadingExisting, setLoadingExisting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [fileName, setFileName] = useState('');
  const [parseError, setParseError] = useState('');

  const [parsed, setParsed] = useState<ParsedAccountStatement | null>(null);
  const [selectedAccountSlug, setSelectedAccountSlug] = useState<string>('');
  const [replaceExisting, setReplaceExisting] = useState<boolean>(true);
  const [updateBalance, setUpdateBalance] = useState<boolean>(true);
  const [balanceInput, setBalanceInput] = useState<string>('');
  const [balanceEditedManually, setBalanceEditedManually] = useState<boolean>(false);

  const [existingSnap, setExistingSnap] = useState<StatementExistingSnapshot | null>(null);
  const [rows, setRows] = useState<EditableStatementRow[]>([]);
  const [rowTab, setRowTab] = useState<'all' | 'expense' | 'inflow'>('all');

  useEffect(() => {
    if (!isOpen) {
      setParsed(null);
      setRows([]);
      setExistingSnap(null);
      setFileName('');
      setParseError('');
      setParsing(false);
      setLoadingExisting(false);
      setImporting(false);
      setRowTab('all');
    } else if (!selectedAccountSlug && accounts.length > 0) {
      const nu = accounts.find(
        (a) => a.slug === 'nubank' || a.name.toUpperCase().includes('NUBANK'),
      );
      setSelectedAccountSlug(nu?.slug ?? accounts[0].slug);
    }
  }, [isOpen, accounts, selectedAccountSlug]);

  function buildRowsWithSnapshot(
    stmt: ParsedAccountStatement,
    snap: StatementExistingSnapshot | null,
  ): EditableStatementRow[] {
    const catIds = new Set(categories.map((c) => c.id));

    const expBuckets = new Map<string, StatementExistingSnapshot['expenses']>();
    const infBuckets = new Map<string, StatementExistingSnapshot['inflows']>();
    const protectedInfCounts = new Map<string, number>();

    if (snap) {
      for (const e of snap.expenses) {
        const key = `${e.spent_on}|${e.amount_cents}`;
        const list = expBuckets.get(key) ?? [];
        list.push(e);
        expBuckets.set(key, list);
      }
      for (const inf of snap.inflows) {
        const key = `${inf.received_on}|${inf.amount_cents}`;
        if (Number(inf.is_investment_withdrawal) === 1) {
          protectedInfCounts.set(key, (protectedInfCounts.get(key) ?? 0) + 1);
        } else {
          const list = infBuckets.get(key) ?? [];
          list.push(inf);
          infBuckets.set(key, list);
        }
      }
    }

    const sortedRules = [...(snap?.rules ?? [])].sort(
      (a, b) => normalizeForMatch(b.pattern).length - normalizeForMatch(a.pattern).length,
    );
    const learnedMap = new Map<string, { title: string; category_id: number }>();
    for (const l of snap?.learned ?? []) {
      if (l.merchant_key) {
        learnedMap.set(normalizeForMatch(l.merchant_key), {
          title: l.title,
          category_id: l.category_id,
        });
      }
    }

    return stmt.items.map((item, idx) => {
      const key = `${item.date}|${item.amount_cents}`;
      const uid = `${idx}-${item.kind}-${item.date}-${item.amount_cents}`;

      if (item.kind === 'inflow') {
        const protQty = protectedInfCounts.get(key) ?? 0;
        if (protQty > 0) {
          protectedInfCounts.set(key, protQty - 1);
          return {
            ...item,
            uid,
            selected: false,
            category_id: '',
            note: '',
            reference_month: item.date.slice(0, 7),
            matched_existing: true,
            protected_withdrawal: true,
            auto_skip_reason: 'Resgate de investimento já registrado',
          };
        }

        const matchedInf = infBuckets.get(key)?.shift();
        if (matchedInf) {
          return {
            ...item,
            uid,
            selected: !item.auto_skip_reason,
            title: matchedInf.description || item.title,
            note: matchedInf.note || '',
            category_id: '',
            reference_month: matchedInf.reference_month || item.date.slice(0, 7),
            matched_existing: true,
            protected_withdrawal: false,
          };
        }

        return {
          ...item,
          uid,
          selected: !item.auto_skip_reason,
          note: '',
          category_id: '',
          reference_month: item.date.slice(0, 7),
          matched_existing: false,
          protected_withdrawal: false,
        };
      }

      // Expense (debit / pix)
      const matchedExp = expBuckets.get(key)?.shift();
      if (matchedExp) {
        return {
          ...item,
          uid,
          selected: !item.auto_skip_reason,
          title: matchedExp.title || item.title,
          description: matchedExp.description ?? item.description,
          payment_method:
            matchedExp.payment_method === 'pix' ? 'pix' : item.payment_method,
          category_id: catIds.has(matchedExp.category_id)
            ? matchedExp.category_id
            : matchCategoryByHint(categories, item.category_hint),
          note: '',
          reference_month: matchedExp.reference_month || item.date.slice(0, 7),
          matched_existing: true,
          protected_withdrawal: false,
        };
      }

      // Aplica regras inteligentes -> histórico aprendido -> sugestão por categoria
      const normRaw = normalizeForMatch(item.raw_counterparty);
      const normTitle = normalizeForMatch(item.title);
      const rule = sortedRules.find((r) => {
        const p = normalizeForMatch(r.pattern);
        return p.length >= 2 && (normRaw.includes(p) || normTitle.includes(p));
      });

      const learned =
        learnedMap.get(normRaw) || learnedMap.get(normTitle) || undefined;

      const resolvedTitle =
        rule?.target_title || learned?.title || item.title;
      const resolvedDesc =
        rule?.default_description || item.description;
      const resolvedCat: number | '' =
        rule?.category_id && catIds.has(rule.category_id)
          ? rule.category_id
          : learned && catIds.has(learned.category_id)
            ? learned.category_id
            : matchCategoryByHint(categories, item.category_hint);

      return {
        ...item,
        uid,
        selected: !item.auto_skip_reason,
        title: resolvedTitle,
        description: resolvedDesc,
        category_id: resolvedCat,
        note: '',
        reference_month: item.date.slice(0, 7),
        matched_existing: false,
        protected_withdrawal: false,
      };
    });
  }

  async function refreshExistingSnapshot(
    stmt: ParsedAccountStatement,
    accountSlug: string,
  ) {
    if (!accountSlug || !stmt.period_start || !stmt.period_end) {
      setExistingSnap(null);
      setRows(buildRowsWithSnapshot(stmt, null));
      return;
    }

    setLoadingExisting(true);
    try {
      const snap = await getStatementExistingSnapshot({
        account_id: accountSlug,
        start: stmt.period_start,
        end: stmt.period_end,
      });
      setExistingSnap(snap);
      setRows(buildRowsWithSnapshot(stmt, snap));
    } catch {
      setExistingSnap(null);
      setRows(buildRowsWithSnapshot(stmt, null));
    } finally {
      setLoadingExisting(false);
    }
  }

  async function handleFileSelect(file: File | null | undefined) {
    if (!file) return;
    setParsing(true);
    setParseError('');
    setFileName(file.name);
    try {
      const result = await parseAccountStatementFile(file);
      setParsed(result);

      const matchedAcc =
        accounts.find(
          (a) =>
            a.slug === result.suggested_account_slug ||
            a.name.trim().toUpperCase() === result.suggested_account_name,
        ) ?? accounts[0];
      const accSlug = matchedAcc?.slug ?? selectedAccountSlug;
      setSelectedAccountSlug(accSlug);
      setReplaceExisting(true);

      if (result.closing_balance_cents !== null && result.closing_balance_cents >= 0) {
        setUpdateBalance(true);
        setBalanceInput(centsToInput(result.closing_balance_cents));
        setBalanceEditedManually(false);
      } else {
        setUpdateBalance(false);
        setBalanceInput('');
        setBalanceEditedManually(false);
      }

      await refreshExistingSnapshot(result, accSlug);
    } catch (err) {
      setParsed(null);
      setRows([]);
      setExistingSnap(null);
      setParseError(
        (err as Error).message ||
          'Não foi possível ler o arquivo. Envie o PDF ou CSV oficial do Extrato da Conta Nubank.',
      );
    } finally {
      setParsing(false);
    }
  }

  async function handleAccountChange(newSlug: string) {
    setSelectedAccountSlug(newSlug);
    if (parsed) {
      await refreshExistingSnapshot(parsed, newSlug);
    }
  }

  const selectedRows = useMemo(() => rows.filter((r) => r.selected), [rows]);
  const selectedExpenses = useMemo(
    () => selectedRows.filter((r) => r.kind === 'expense'),
    [selectedRows],
  );
  const selectedInflows = useMemo(
    () => selectedRows.filter((r) => r.kind === 'inflow'),
    [selectedRows],
  );

  const selectedExpensesCents = useMemo(
    () => selectedExpenses.reduce((s, r) => s + r.amount_cents, 0),
    [selectedExpenses],
  );
  const selectedInflowsCents = useMemo(
    () => selectedInflows.reduce((s, r) => s + r.amount_cents, 0),
    [selectedInflows],
  );

  const visibleRows = useMemo(() => {
    if (rowTab === 'all') return rows;
    return rows.filter((r) => r.kind === rowTab);
  }, [rows, rowTab]);

  const allVisibleSelected =
    visibleRows.length > 0 && visibleRows.every((r) => r.selected);

  function toggleAllVisible() {
    const next = !allVisibleSelected;
    const visibleIds = new Set(visibleRows.map((r) => r.uid));
    setRows((prev) =>
      prev.map((r) =>
        visibleIds.has(r.uid) && !r.protected_withdrawal ? { ...r, selected: next } : r,
      ),
    );
  }

  function updateRow(uid: string, patch: Partial<EditableStatementRow>) {
    setRows((prev) => prev.map((r) => (r.uid === uid ? { ...r, ...patch } : r)));
  }

  const pdfTotalsMatch = useMemo(() => {
    if (!parsed || parsed.source_format !== 'pdf') return false;
    const expOk =
      parsed.declared_expenses_cents === null ||
      parsed.declared_expenses_cents === parsed.parsed_expenses_cents;
    const infOk =
      parsed.declared_inflows_cents === null ||
      parsed.declared_inflows_cents === parsed.parsed_inflows_cents;
    return expOk && infOk;
  }, [parsed]);

  const existingToReplaceCount = useMemo(() => {
    if (!existingSnap) return { expenses: 0, inflows: 0 };
    return {
      expenses: existingSnap.expenses.length,
      inflows: existingSnap.inflows.filter((i) => Number(i.is_investment_withdrawal) !== 1)
        .length,
    };
  }, [existingSnap]);

  const matchedCount = useMemo(
    () => rows.filter((r) => r.matched_existing && r.selected).length,
    [rows],
  );
  const newCount = useMemo(
    () => rows.filter((r) => !r.matched_existing && r.selected).length,
    [rows],
  );

  async function handleConfirmImport() {
    if (!parsed || selectedRows.length === 0) return;
    if (!selectedAccountSlug) {
      toast('Selecione a conta de destino para importar o extrato', 'error');
      return;
    }

    let closingCents: number | undefined;
    if (updateBalance) {
      const parsedBal = parseBRL(balanceInput);
      if (parsedBal === null || parsedBal < 0) {
        toast('Informe um valor válido para o saldo da conta', 'error');
        return;
      }
      closingCents = parsedBal;
    }

    setImporting(true);
    try {
      const res = await importAccountStatement({
        account_id: selectedAccountSlug,
        period_start: parsed.period_start,
        period_end: parsed.period_end,
        replace_existing: replaceExisting,
        preserve_customizations: true,
        update_balance: updateBalance,
        closing_balance_cents: closingCents,
        balance_month: parsed.period_end.slice(0, 7),
        balance_anchor: balanceEditedManually ? 'now' : 'period_end',
        items: selectedRows.map((r) => ({
          date: r.date,
          kind: r.kind,
          payment_method: r.payment_method,
          title: r.title.trim() || r.raw_counterparty || 'Movimentação',
          raw_counterparty: r.raw_counterparty,
          description: r.kind === 'expense' ? r.description : r.title.trim(),
          note: r.kind === 'inflow' ? r.note : undefined,
          amount_cents: r.amount_cents,
          category_id:
            r.kind === 'expense' && r.category_id !== '' ? Number(r.category_id) : null,
          category_hint: r.category_hint,
          reference_month: r.reference_month,
        })),
      });

      const parts: string[] = [];
      if (replaceExisting && (res.deleted_expenses > 0 || res.deleted_inflows > 0)) {
        parts.push(
          `Período substituído (${res.imported_expenses} saída(s) e ${res.imported_inflows} entrada(s) sincronizadas)`,
        );
      } else {
        parts.push(
          `${res.imported_expenses} saída(s) e ${res.imported_inflows} entrada(s) importadas`,
        );
      }
      if (res.updated_balance_cents !== null) {
        parts.push(`Saldo atualizado para ${formatBRL(res.updated_balance_cents)}`);
      }
      toast(parts.join(' • '));
      onImported(parsed.reference_month);
      onClose();
    } catch (err) {
      toast((err as Error).message || 'Falha ao importar extrato', 'error');
    } finally {
      setImporting(false);
    }
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      maxWidth="max-w-4xl"
      className="overflow-y-auto max-h-[92vh]"
    >
      <div className="flex items-center justify-between border-b border-white/[0.08] pb-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-10 w-10 items-center justify-center rounded-2xl border border-purple-500/40 bg-purple-500/15 text-purple-300">
            <IconUpload className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-base sm:text-lg font-extrabold text-white">
              Importar Extrato da Conta (PDF ou CSV)
            </h3>
            <p className="text-xs text-zinc-400">
              Sincroniza saídas (Débito, Pix, Boletos), entradas e saldo final da conta Nubank sem mexer no Cartão de Crédito.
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

      <input
        ref={fileInputRef}
        type="file"
        accept="application/pdf,.pdf,text/csv,.csv"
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
            className="w-full flex flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-purple-500/40 bg-purple-500/[0.05] px-6 py-10 text-center transition hover:border-purple-400/75 hover:bg-purple-500/[0.09] disabled:opacity-50"
          >
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-purple-500/35 bg-purple-500/15 text-purple-300">
              <IconUpload className="h-7 w-7" />
            </div>
            <div>
              <p className="text-sm font-extrabold text-white">
                {parsing
                  ? `Lendo ${fileName}…`
                  : 'Clique para escolher o PDF ou CSV do Extrato da Conta Nubank'}
              </p>
              <p className="text-xs text-zinc-400 mt-1">
                ou arraste e solte aqui • Substitui o período existente, preserva suas descrições/categorias e atualiza o saldo
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-1.5 pt-1">
              <span className="rounded-full border border-purple-500/35 bg-purple-500/15 px-2.5 py-0.5 text-[10px] font-bold text-purple-300">
                Extrato PDF Nubank (com Saldo Final)
              </span>
              <span className="rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-0.5 text-[10px] font-bold text-emerald-300">
                Extrato CSV Nubank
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

      {parsed && (
        <div className="mt-4 space-y-4">
          {/* Painel de Resumo & Configuração da Reconciliação */}
          <div className="rounded-2xl border border-white/10 bg-zinc-900/70 p-4 space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <span className="h-3 w-3 rounded-full shrink-0 bg-purple-500" />
                <span className="text-sm font-extrabold text-white">
                  Extrato {parsed.bank_label} ({parsed.source_format.toUpperCase()})
                </span>
                <span className="rounded-lg border border-white/10 bg-zinc-950 px-2 py-0.5 text-[11px] font-bold text-zinc-300 tabular-nums">
                  {formatDateBR(parsed.period_start)} a {formatDateBR(parsed.period_end)}
                </span>
                {pdfTotalsMatch && (
                  <span className="rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-0.5 text-[10px] font-bold text-emerald-300">
                    ✓ Valores conferem 100% com o PDF
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="text-xs font-bold text-emerald-400 hover:underline"
              >
                Trocar arquivo
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {/* Conta de Destino */}
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-zinc-400 mb-1">
                  Conta / Carteira
                </label>
                <select
                  value={selectedAccountSlug}
                  onChange={(e) => handleAccountChange(e.target.value)}
                  className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs font-bold text-white outline-none focus:border-emerald-500/60"
                >
                  {accounts.map((acc) => (
                    <option key={acc.slug} value={acc.slug}>
                      🏦 {acc.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Modo de Sincronização */}
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-zinc-400 mb-1">
                  Modo de Importação
                </label>
                <select
                  value={replaceExisting ? 'replace' : 'append'}
                  onChange={(e) => setReplaceExisting(e.target.value === 'replace')}
                  className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs font-bold text-white outline-none focus:border-emerald-500/60"
                >
                  <option value="replace">
                    🔄 Substituir período e sincronizar (Recomendado)
                  </option>
                  <option value="append">
                    ➕ Apenas adicionar faltantes sem excluir
                  </option>
                </select>
              </div>

              {/* Saldo Final da Conta */}
              <div>
                <label className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-zinc-400 mb-1">
                  <span>Saldo Final em Conta (R$)</span>
                  <input
                    type="checkbox"
                    checked={updateBalance}
                    onChange={(e) => setUpdateBalance(e.target.checked)}
                    className="h-3.5 w-3.5 accent-emerald-400 cursor-pointer"
                    title="Atualizar o saldo da conta ao importar"
                  />
                </label>
                <div className="relative">
                  <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs font-bold text-zinc-500">
                    R$
                  </span>
                  <input
                    type="text"
                    inputMode="decimal"
                    disabled={!updateBalance}
                    placeholder="Ex: 2.922,04"
                    value={balanceInput}
                    onChange={(e) => {
                      setBalanceInput(formatCurrencyInput(e.target.value));
                      setBalanceEditedManually(true);
                    }}
                    className="w-full rounded-xl border border-white/10 bg-zinc-950 pl-8 pr-3 py-2 text-xs font-extrabold text-emerald-300 tabular-nums outline-none focus:border-emerald-500/60 disabled:opacity-45"
                  />
                </div>
              </div>
            </div>

            {/* Banner Explicativo da Substituição Inteligente */}
            <div className="rounded-xl border border-purple-500/25 bg-purple-950/20 px-3.5 py-2.5 text-[11px] text-zinc-300 flex flex-wrap items-center justify-between gap-2">
              <div>
                {loadingExisting ? (
                  <span className="text-zinc-400">Verificando lançamentos já cadastrados no período…</span>
                ) : replaceExisting ? (
                  <span>
                    <strong className="text-purple-300">Substituição limpa ativa:</strong> remove{' '}
                    <strong className="text-white">
                      {existingToReplaceCount.expenses} saída(s)
                    </strong>{' '}
                    e{' '}
                    <strong className="text-white">
                      {existingToReplaceCount.inflows} entrada(s)
                    </strong>{' '}
                    atuais desta conta entre {formatDateBR(parsed.period_start)} e{' '}
                    {formatDateBR(parsed.period_end)}, preservando automaticamente as categorias e
                    observações dos <strong className="text-emerald-300">{matchedCount}</strong>{' '}
                    itens já editados e adicionando{' '}
                    <strong className="text-amber-300">{newCount}</strong> novo(s).{' '}
                    <span className="text-zinc-400">(Cartão de crédito e outras contas não são alterados.)</span>
                  </span>
                ) : (
                  <span>
                    <strong className="text-emerald-300">Modo incremental:</strong> mantém todos os
                    registros atuais e insere apenas os{' '}
                    <strong className="text-amber-300">{newCount}</strong> lançamento(s) que ainda
                    não existem na conta.
                  </span>
                )}
              </div>
            </div>

            {/* Resumo Numérico */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-zinc-400">
                  Marcados:{' '}
                  <strong className="text-white">
                    {selectedRows.length}/{rows.length}
                  </strong>
                </span>
                <span className="text-zinc-400">
                  Saídas ({selectedExpenses.length}):{' '}
                  <strong className="text-rose-300 tabular-nums">
                    -{formatBRL(selectedExpensesCents)}
                  </strong>
                </span>
                <span className="text-zinc-400">
                  Entradas ({selectedInflows.length}):{' '}
                  <strong className="text-emerald-300 tabular-nums">
                    +{formatBRL(selectedInflowsCents)}
                  </strong>
                </span>
                {updateBalance && parseBRL(balanceInput) !== null && (
                  <span className="rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-0.5 text-[10px] font-bold text-emerald-300 tabular-nums">
                    Novo Saldo ({monthLabel(parsed.period_end.slice(0, 7))}):{' '}
                    {formatBRL(parseBRL(balanceInput) ?? 0)}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Abas de Filtro Rápido */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              {(
                [
                  ['all', `Todos (${rows.length})`],
                  ['expense', `Saídas (${rows.filter((r) => r.kind === 'expense').length})`],
                  ['inflow', `Entradas (${rows.filter((r) => r.kind === 'inflow').length})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setRowTab(key)}
                  className={`rounded-xl px-3 py-1.5 text-xs font-bold border transition ${
                    rowTab === key
                      ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-300'
                      : 'border-white/[0.08] bg-zinc-900 text-zinc-400 hover:text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Tabela Editável das Movimentações */}
          <div className="rounded-2xl border border-white/[0.08] bg-zinc-950 overflow-hidden">
            <div className="flex items-center justify-between bg-zinc-900/80 px-3.5 py-2 border-b border-white/[0.06] text-[11px] font-bold text-zinc-400">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allVisibleSelected}
                  onChange={toggleAllVisible}
                  className="h-3.5 w-3.5 accent-emerald-400"
                />
                <span>Movimentações do extrato</span>
              </label>
              <span>Categoria / Valor</span>
            </div>

            <div className="max-h-80 overflow-y-auto divide-y divide-white/[0.05]">
              {visibleRows.map((row) => (
                <div
                  key={row.uid}
                  className={`flex flex-col sm:flex-row sm:items-center gap-2 px-3.5 py-2.5 text-xs transition ${
                    row.selected ? 'bg-transparent' : 'opacity-45 bg-zinc-900/30'
                  }`}
                >
                  <div className="flex items-start sm:items-center gap-2 flex-1 min-w-0">
                    <input
                      type="checkbox"
                      checked={row.selected}
                      disabled={row.protected_withdrawal}
                      onChange={(e) => updateRow(row.uid, { selected: e.target.checked })}
                      className="mt-1 sm:mt-0 h-3.5 w-3.5 shrink-0 accent-emerald-400"
                    />
                    <span className="mt-0.5 sm:mt-0 text-[10px] font-mono text-zinc-500 shrink-0 tabular-nums">
                      {row.date.slice(8, 10)}/{row.date.slice(5, 7)}
                    </span>

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-extrabold border ${
                            row.kind === 'inflow'
                              ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
                              : row.payment_method === 'pix'
                                ? 'border-purple-500/30 bg-purple-500/15 text-purple-300'
                                : 'border-sky-500/30 bg-sky-500/15 text-sky-300'
                          }`}
                        >
                          {row.kind === 'inflow'
                            ? 'ENTRADA'
                            : row.payment_method === 'pix'
                              ? 'PIX'
                              : 'DÉBITO'}
                        </span>

                        {row.matched_existing ? (
                          <span className="shrink-0 rounded-md border border-zinc-700 bg-zinc-800/80 px-1.5 py-0.5 text-[10px] font-bold text-zinc-300">
                            ✓ Preservado
                          </span>
                        ) : (
                          <span className="shrink-0 rounded-md border border-amber-500/30 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                            ✨ Novo
                          </span>
                        )}

                        {row.auto_skip_reason && (
                          <span className="shrink-0 rounded-md border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-400">
                            {row.auto_skip_reason}
                          </span>
                        )}

                        <input
                          value={row.title}
                          onChange={(e) => updateRow(row.uid, { title: e.target.value })}
                          className="min-w-[140px] flex-1 rounded-lg border border-transparent bg-transparent px-1.5 py-0.5 font-bold text-zinc-100 outline-none focus:border-white/15 focus:bg-zinc-900"
                        />
                      </div>

                      <input
                        value={row.kind === 'expense' ? row.description : row.note}
                        placeholder="Observação (opcional)"
                        onChange={(e) =>
                          updateRow(
                            row.uid,
                            row.kind === 'expense'
                              ? { description: e.target.value }
                              : { note: e.target.value },
                          )
                        }
                        className="w-full rounded-lg border border-transparent bg-transparent px-1.5 py-0.5 text-[11px] text-zinc-400 outline-none focus:border-white/10 focus:bg-zinc-900"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-2 pl-6 sm:pl-0 shrink-0">
                    {row.kind === 'expense' && (
                      <select
                        value={row.category_id}
                        onChange={(e) =>
                          updateRow(row.uid, {
                            category_id: e.target.value ? Number(e.target.value) : '',
                          })
                        }
                        className="rounded-lg border border-white/10 bg-zinc-900 px-2 py-1 text-[11px] font-semibold text-zinc-200 outline-none focus:border-emerald-500/60 max-w-[145px]"
                      >
                        {categories.map((cat) => (
                          <option key={cat.id} value={cat.id}>
                            {cat.name}
                          </option>
                        ))}
                      </select>
                    )}

                    <span
                      className={`font-extrabold tabular-nums min-w-[82px] text-right ${
                        row.kind === 'inflow' ? 'text-emerald-300' : 'text-white'
                      }`}
                    >
                      {row.kind === 'inflow' ? '+' : '-'}
                      {formatBRL(row.amount_cents)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Ações Finais */}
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
                ? 'Sincronizando extrato…'
                : replaceExisting
                  ? `Substituir e Sincronizar (${selectedRows.length})`
                  : `Importar ${selectedRows.length} movimentação(ões)`}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
