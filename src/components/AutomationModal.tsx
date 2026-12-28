import { useState, useEffect, type FormEvent } from 'react';
import {
  api,
  deleteWebhookRule,
  getCategoryIcon,
  getWebhookLogs,
  getWebhookRules,
  getWebhookToken,
  regenerateWebhookToken,
  reprocessWebhookLog,
  saveWebhookRule,
  type Category,
  type WebhookLog,
  type WebhookRule,
  type WebhookTokenResponse,
} from '../api';
import { useConfirm, useToast } from '../context';
import { CustomSelect, IconTrash } from './ui';

interface Props {
  isOpen: boolean;
  onClose: () => void;
}

export default function AutomationModal({ isOpen, onClose }: Props) {
  const confirm = useConfirm();
  const toast = useToast();
  const [tab, setTab] = useState<'setup' | 'rules' | 'logs'>('setup');
  const [platform, setPlatform] = useState<'android' | 'ios'>(() =>
    typeof navigator !== 'undefined' && /iPhone|iPad|iPod/i.test(navigator.userAgent) ? 'ios' : 'android',
  );
  const [data, setData] = useState<WebhookTokenResponse | null>(null);
  const [logs, setLogs] = useState<WebhookLog[]>([]);
  const [rules, setRules] = useState<WebhookRule[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [loadingRules, setLoadingRules] = useState(false);
  const [reprocessingId, setReprocessingId] = useState<number | null>(null);
  const [rulePattern, setRulePattern] = useState('');
  const [ruleTargetTitle, setRuleTargetTitle] = useState('');
  const [ruleCategoryId, setRuleCategoryId] = useState('');
  const [ruleDefaultDesc, setRuleDefaultDesc] = useState('');
  const [savingRule, setSavingRule] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copiedPayload, setCopiedPayload] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  function loadLogs() {
    setLoadingLogs(true);
    getWebhookLogs()
      .then((res) => setLogs(res))
      .catch(() => {})
      .finally(() => setLoadingLogs(false));
  }

  function loadRules() {
    setLoadingRules(true);
    Promise.all([
      getWebhookRules(),
      categories.length === 0 ? api<Category[]>('/categories').catch(() => []) : Promise.resolve(categories),
    ])
      .then(([r, cats]) => {
        setRules(r);
        if (cats.length > 0 && categories.length === 0) setCategories(cats);
      })
      .catch(() => {})
      .finally(() => setLoadingRules(false));
  }

  useEffect(() => {
    if (isOpen) {
      setLoading(true);
      setTestResult(null);
      getWebhookToken()
        .then((res) => setData(res))
        .catch((err) => console.error(err))
        .finally(() => setLoading(false));
      loadLogs();
      loadRules();
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const activeWebhookUrl =
    platform === 'ios'
      ? data?.apple_pay_webhook_url || data?.webhook_url || ''
      : data?.webhook_url || '';

  async function handleCopy() {
    if (!activeWebhookUrl) return;
    await navigator.clipboard.writeText(activeWebhookUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  }

  async function handleCopyPayload() {
    const jsonTemplate =
      platform === 'ios'
        ? JSON.stringify(
            {
              merchant: 'BURGER KING',
              amount: '49,90',
              card: 'Bradesco',
              payment_method: 'credit',
              date: '2026-12-27',
            },
            null,
            2,
          )
        : JSON.stringify(
            {
              title: '[not_title]',
              text: '[notification]',
            },
            null,
            2,
          );
    await navigator.clipboard.writeText(jsonTemplate);
    setCopiedPayload(true);
    setTimeout(() => setCopiedPayload(false), 2500);
  }

  async function handleRegenerate() {
    const ok = await confirm({
      title: 'Regenerar Chave de Webhook?',
      message:
        'Se você já tiver configurado o MacroDroid no celular, precisará atualizar a URL com a nova chave.',
      confirmText: 'Regenerar',
      cancelText: 'Cancelar',
      variant: 'warning',
    });
    if (!ok) return;

    setLoading(true);
    try {
      const res = await regenerateWebhookToken();
      setData(res);
      setTestResult(null);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }

  async function handleTest() {
    if (!activeWebhookUrl) return;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await fetch(activeWebhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ test: true }),
      });
      const json = await res.json();
      if (res.ok && json.ok) {
        setTestResult('✅ Conexão validada com sucesso! Endpoint pronto para receber eventos.');
      } else {
        setTestResult(`❌ Erro no teste: ${json.error || 'Falha na resposta'}`);
      }
    } catch {
      setTestResult('❌ Erro de conexão com o servidor.');
    } finally {
      setTesting(false);
    }
  }

  async function handleSaveRule(e: FormEvent) {
    e.preventDefault();
    if (!rulePattern.trim() || !ruleTargetTitle.trim()) return;
    setSavingRule(true);
    try {
      await saveWebhookRule({
        pattern: rulePattern.trim(),
        target_title: ruleTargetTitle.trim(),
        category_id: ruleCategoryId ? Number(ruleCategoryId) : null,
        default_description: ruleDefaultDesc.trim(),
      });
      toast('Regra automática salva! ✨');
      setRulePattern('');
      setRuleTargetTitle('');
      setRuleCategoryId('');
      setRuleDefaultDesc('');
      loadRules();
    } catch (err) {
      toast((err as Error).message || 'Erro ao salvar regra', 'error');
    } finally {
      setSavingRule(false);
    }
  }

  async function handleDeleteRule(rule: WebhookRule) {
    try {
      await deleteWebhookRule(rule.id);
      toast(`Regra "${rule.pattern}" removida.`);
      loadRules();
    } catch (err) {
      toast((err as Error).message || 'Erro ao remover regra', 'error');
    }
  }

  async function handleReprocess(logId: number) {
    setReprocessingId(logId);
    try {
      const res = await reprocessWebhookLog(logId);
      toast(res.summary || 'Notificação reprocessada com sucesso!');
      loadLogs();
    } catch (err) {
      toast((err as Error).message || 'Erro ao reprocessar log', 'error');
    } finally {
      setReprocessingId(null);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in">
      <div className="relative w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-3xl border border-white/10 bg-zinc-950 p-6 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between pb-4 border-b border-white/10">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-gradient-to-br from-purple-500/20 to-purple-900/40 border border-purple-500/30 text-purple-300 text-lg shadow-inner">
              ⚡
            </div>
            <div>
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                Automação Inteligente Nubank
                <span className="rounded-full bg-purple-500/15 border border-purple-500/30 px-2 py-0.5 text-[10px] font-semibold text-purple-300">
                  v2.0 Smart
                </span>
              </h2>
              <p className="text-xs text-zinc-400">
                Aprendizado de categorias, detecção de estorno, filtro de conta própria e idempotência
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-xl text-zinc-400 hover:bg-zinc-900 hover:text-white transition"
          >
            ✕
          </button>
        </div>

        {/* Abas */}
        <div className="mt-4 grid grid-cols-3 gap-1 rounded-xl border border-white/10 bg-zinc-900/70 p-1 text-[11px] sm:text-xs">
          <button
            type="button"
            onClick={() => setTab('setup')}
            className={`rounded-lg py-1.5 font-bold transition ${
              tab === 'setup' ? 'bg-purple-600 text-white shadow' : 'text-zinc-400 hover:text-white'
            }`}
          >
            ⚙️ Setup
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('rules');
              loadRules();
            }}
            className={`rounded-lg py-1.5 font-bold transition flex items-center justify-center gap-1 ${
              tab === 'rules' ? 'bg-purple-600 text-white shadow' : 'text-zinc-400 hover:text-white'
            }`}
          >
            <span>✨ Regras</span>
            <span className="rounded-full bg-black/40 px-1.5 py-0.2 text-[10px]">{rules.length}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('logs');
              loadLogs();
            }}
            className={`rounded-lg py-1.5 font-bold transition flex items-center justify-center gap-1 ${
              tab === 'logs' ? 'bg-purple-600 text-white shadow' : 'text-zinc-400 hover:text-white'
            }`}
          >
            <span>📋 Logs</span>
            <span className="rounded-full bg-black/40 px-1.5 py-0.2 text-[10px]">{logs.length}</span>
          </button>
        </div>

        {tab === 'rules' ? (
          <div className="mt-5 space-y-4">
            <form
              onSubmit={handleSaveRule}
              className="rounded-2xl border border-purple-500/25 bg-zinc-900/60 p-4 space-y-3"
            >
              <div>
                <h3 className="text-xs font-extrabold text-white">Nova Regra Automática</h3>
                <p className="text-[11px] text-zinc-400">
                  Quando a notificação contiver o texto abaixo, o Capi já renomeia e categoriza sozinho.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="text-[10px] font-bold uppercase text-zinc-400 block mb-1">
                    Se contiver (Nubank)
                  </label>
                  <input
                    value={rulePattern}
                    onChange={(e) => setRulePattern(e.target.value)}
                    placeholder="Ex: PAGUE MENOS"
                    className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs font-bold text-white uppercase outline-none focus:border-purple-400"
                    required
                  />
                </div>
                <div>
                  <label className="text-[10px] font-bold uppercase text-zinc-400 block mb-1">
                    Renomear para
                  </label>
                  <input
                    value={ruleTargetTitle}
                    onChange={(e) => setRuleTargetTitle(e.target.value)}
                    placeholder="Ex: Pague Menos"
                    className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs font-bold text-white outline-none focus:border-purple-400"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="text-[10px] font-bold uppercase text-zinc-400 block mb-1">
                    Categoria Automática
                  </label>
                  <CustomSelect
                    value={ruleCategoryId}
                    onChange={setRuleCategoryId}
                    options={[
                      { value: '', label: 'Detectar automaticamente' },
                      ...categories.map((c) => ({
                        value: String(c.id),
                        label: `${getCategoryIcon(c.name, c.icon)} ${c.name}`,
                      })),
                    ]}
                    searchPlaceholder="Buscar categoria..."
                  />
                </div>
                <div>
                  <label className="text-[10px] font-bold uppercase text-zinc-400 block mb-1">
                    Observação Padrão (Opcional)
                  </label>
                  <input
                    value={ruleDefaultDesc}
                    onChange={(e) => setRuleDefaultDesc(e.target.value)}
                    placeholder="Ex: Farmácia"
                    className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-200 outline-none focus:border-purple-400"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={savingRule}
                className="w-full rounded-xl bg-emerald-400 py-2 text-xs font-extrabold text-black hover:bg-emerald-300 transition disabled:opacity-50"
              >
                {savingRule ? 'Salvando…' : '+ Salvar Regra'}
              </button>
            </form>

            <div className="space-y-2">
              <div className="flex items-center justify-between px-1">
                <span className="text-[11px] font-bold text-zinc-400">
                  Regras Ativas ({rules.length})
                </span>
                <span className="text-[10px] text-zinc-500">
                  Também criadas ao revisar compras na Home
                </span>
              </div>

              {loadingRules ? (
                <p className="py-6 text-center text-xs text-zinc-500">Carregando regras...</p>
              ) : rules.length === 0 ? (
                <div className="rounded-xl border border-white/[0.06] bg-zinc-900/40 p-6 text-center text-xs text-zinc-500">
                  Nenhuma regra cadastrada ainda. Crie uma acima (ex: <strong>PAGUE MENOS → Pague Menos</strong>) ou revise uma compra na Home!
                </div>
              ) : (
                <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                  {rules.map((r) => (
                    <div
                      key={r.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-white/[0.07] bg-zinc-900/50 px-3.5 py-2.5"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap text-xs">
                          <span className="rounded-md bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-300">
                            {r.pattern}
                          </span>
                          <span className="text-zinc-500">→</span>
                          <span className="font-extrabold text-white">{r.target_title}</span>
                          {r.category_name && (
                            <span className="rounded-md bg-emerald-500/15 border border-emerald-500/30 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">
                              {r.category_name}
                            </span>
                          )}
                          {r.is_auto === 1 && (
                            <span className="rounded-md bg-purple-500/15 px-1.5 py-0.5 text-[9px] font-bold text-purple-300">
                              Auto
                            </span>
                          )}
                        </div>
                        <p className="text-[10px] text-zinc-500 mt-0.5">
                          {r.default_description ? `Obs: ${r.default_description} • ` : ''}
                          Aplicada {r.match_count}x
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDeleteRule(r)}
                        className="rounded-lg p-1.5 text-zinc-500 hover:bg-red-500/20 hover:text-red-400 transition shrink-0"
                        title="Excluir regra"
                      >
                        <IconTrash className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : tab === 'setup' ? (
          <div className="mt-5 space-y-5">
            {/* Seletor de Plataforma */}
            <div className="grid grid-cols-2 gap-1 rounded-xl border border-white/10 bg-zinc-900/70 p-1 text-xs">
              <button
                type="button"
                onClick={() => setPlatform('android')}
                className={`rounded-lg py-1.5 font-bold transition ${
                  platform === 'android'
                    ? 'bg-emerald-500 text-black shadow'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                🤖 Android (MacroDroid)
              </button>
              <button
                type="button"
                onClick={() => setPlatform('ios')}
                className={`rounded-lg py-1.5 font-bold transition ${
                  platform === 'ios'
                    ? 'bg-white text-black shadow'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                🍎 iPhone (Apple Pay)
              </button>
            </div>

            {/* Webhook URL Box */}
            <div className="rounded-2xl border border-white/10 bg-zinc-900/60 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-zinc-300">
                  {platform === 'ios'
                    ? 'Sua URL de Webhook para Apple Pay (iPhone):'
                    : 'Sua URL de Webhook Exclusiva:'}
                </span>
                <button
                  onClick={handleRegenerate}
                  disabled={loading}
                  className="text-[11px] text-zinc-400 hover:text-zinc-200 underline transition"
                >
                  Regenerar Token
                </button>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={loading ? 'Carregando token...' : activeWebhookUrl}
                  className="flex-1 rounded-xl border border-white/10 bg-black/60 px-3 py-2 text-xs font-mono text-zinc-300 focus:outline-none"
                />
                <button
                  onClick={handleCopy}
                  disabled={loading || !activeWebhookUrl}
                  className={`shrink-0 rounded-xl px-3 py-2 text-xs font-bold transition flex items-center gap-1.5 ${
                    copied
                      ? 'bg-emerald-500 text-black'
                      : 'bg-purple-600 hover:bg-purple-500 text-white shadow-lg shadow-purple-600/20 active:scale-95'
                  }`}
                >
                  {copied ? '✓ Copiado!' : 'Copiar URL'}
                </button>
              </div>

              <div className="flex items-center justify-between pt-1">
                <button
                  onClick={handleTest}
                  disabled={testing || !activeWebhookUrl}
                  className="text-xs font-semibold text-purple-400 hover:text-purple-300 transition flex items-center gap-1.5"
                >
                  {testing ? 'Testando conexão...' : '⚡ Testar Conexão com Endpoint'}
                </button>
                {testResult && (
                  <span className="text-[11px] font-medium text-zinc-300">{testResult}</span>
                )}
              </div>
            </div>

            {/* Inteligência Ativa */}
            <div className="grid grid-cols-2 gap-2 text-[11px]">
              <div className="rounded-xl border border-emerald-500/20 bg-emerald-950/20 p-2.5">
                <p className="font-bold text-emerald-300">🧠 Auto-Categorização</p>
                <p className="text-zinc-400 mt-0.5">
                  Aprende automaticamente com as categorias que você escolheu antes para o mesmo estabelecimento.
                </p>
              </div>
              <div className="rounded-xl border border-cyan-500/20 bg-cyan-950/20 p-2.5">
                <p className="font-bold text-cyan-300">↩️ Estorno Automático</p>
                <p className="text-zinc-400 mt-0.5">
                  Detecta reembolsos e compras estornadas, revertendo o gasto sem duplicar saldo.
                </p>
              </div>
              <div className="rounded-xl border border-amber-500/20 bg-amber-950/20 p-2.5">
                <p className="font-bold text-amber-300">💳 Detecção de Cartão</p>
                <p className="text-zinc-400 mt-0.5">
                  No Apple Pay, vincula automaticamente o gasto ao cartão certo (Bradesco, Nubank, Mercado Pago).
                </p>
              </div>
              <div className="rounded-xl border border-purple-500/20 bg-purple-950/20 p-2.5">
                <p className="font-bold text-purple-300">🛡️ Chave de Idempotência</p>
                <p className="text-zinc-400 mt-0.5">
                  Bloqueia envios repetidos se a internet oscilar no momento da notificação.
                </p>
              </div>
            </div>

            {/* Passo a Passo */}
            {platform === 'android' ? (
              <div className="space-y-2.5 text-xs text-zinc-300">
                <div className="flex items-start gap-3 rounded-xl border border-white/5 bg-zinc-900/40 p-3">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-purple-500/20 text-purple-300 font-bold text-[11px]">
                    1
                  </span>
                  <div className="w-full">
                    <div className="flex items-center justify-between">
                      <p className="font-semibold text-white">Corpo JSON no MacroDroid (POST):</p>
                      <button
                        onClick={handleCopyPayload}
                        className="text-[10px] text-purple-400 hover:text-purple-300 underline font-semibold"
                      >
                        {copiedPayload ? '✓ Copiado!' : 'Copiar JSON'}
                      </button>
                    </div>
                    <pre className="mt-1.5 rounded-lg bg-black p-2 font-mono text-[10px] text-emerald-300">
{`{
  "title": "[not_title]",
  "text": "[notification]"
}`}
                    </pre>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-2.5 text-xs text-zinc-300">
                <div className="flex items-start gap-3 rounded-xl border border-white/5 bg-zinc-900/40 p-3">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white/15 text-white font-bold text-[11px]">
                    1
                  </span>
                  <div className="space-y-1">
                    <p className="font-semibold text-white">Criar Automação de Transação no app Atalhos:</p>
                    <p className="text-[11px] text-zinc-400">
                      Abra <strong>Atalhos → Automação → + → Transação</strong>, escolha o cartão da Carteira (ex: Bradesco), marque <strong>Executar Imediatamente</strong> e crie uma automação em branco com apenas a ação <strong>Obter conteúdo de URL</strong>.
                    </p>
                  </div>
                </div>

                <div className="flex items-start gap-3 rounded-xl border border-white/5 bg-zinc-900/40 p-3">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white/15 text-white font-bold text-[11px]">
                    2
                  </span>
                  <div className="w-full space-y-2">
                    <div className="flex items-center justify-between">
                      <p className="font-semibold text-white">Campos JSON (Método POST • Corpo JSON):</p>
                      <button
                        onClick={handleCopyPayload}
                        className="text-[10px] text-purple-400 hover:text-purple-300 underline font-semibold"
                      >
                        {copiedPayload ? '✓ Copiado!' : 'Copiar Exemplo'}
                      </button>
                    </div>
                    <div className="rounded-lg bg-black/80 p-2.5 font-mono text-[10px] space-y-1 text-zinc-300">
                      <div><span className="text-emerald-400">merchant</span> → Entrada do Atalho (<span className="text-amber-300">Comerciante</span>)</div>
                      <div><span className="text-emerald-400">amount</span> → Entrada do Atalho (<span className="text-amber-300">Valor</span>)</div>
                      <div><span className="text-emerald-400">card</span> → Entrada do Atalho (<span className="text-amber-300">Cartão ou Passe</span>)</div>
                      <div><span className="text-emerald-400">payment_method</span> → <span className="text-cyan-300">credit</span> (ou <span className="text-cyan-300">debit</span>)</div>
                      <div><span className="text-emerald-400">date</span> → <span className="text-amber-300">Data Atual</span> (opcional)</div>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="mt-4 space-y-3">
            <div className="flex items-center justify-between">
              <p className="text-xs text-zinc-400">
                Últimas notificações recebidas pelo servidor (com opção de reprocessar):
              </p>
              <button
                type="button"
                onClick={loadLogs}
                className="text-xs font-bold text-purple-400 hover:text-purple-300"
              >
                ↻ Atualizar
              </button>
            </div>

            {loadingLogs ? (
              <p className="py-8 text-center text-xs text-zinc-500">Carregando histórico de webhooks...</p>
            ) : logs.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-white/10 p-6 text-center text-xs text-zinc-500">
                Nenhuma notificação registrada ainda nos logs recentes.
              </div>
            ) : (
              <div className="space-y-2 max-h-96 overflow-y-auto pr-1">
                {logs.map((log) => (
                  <div
                    key={log.id}
                    className="rounded-2xl border border-white/[0.08] bg-zinc-900/60 p-3 text-xs space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold border ${
                          log.status === 'processed'
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                            : log.status === 'duplicate'
                            ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                            : log.status === 'error'
                            ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                            : 'bg-zinc-800 text-zinc-400 border-white/10'
                        }`}
                      >
                        {log.status === 'processed'
                          ? '✓ Processado'
                          : log.status === 'duplicate'
                          ? '🛡️ Idempotência (Duplicado)'
                          : log.status === 'error'
                          ? '✕ Erro'
                          : 'Ignorado'}
                      </span>
                      <span className="text-[10px] text-zinc-500 tabular-nums">{log.created_at}</span>
                    </div>

                    <p className="font-bold text-zinc-200">{log.title || '(Sem título)'}</p>
                    <p className="text-[11px] text-zinc-400 break-words">{log.body}</p>

                    <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-white/[0.05]">
                      <span
                        className={`text-[11px] font-medium truncate ${
                          log.status === 'error' ? 'text-rose-400' : 'text-emerald-400/90'
                        }`}
                      >
                        {log.result_summary}
                      </span>
                      <button
                        type="button"
                        disabled={reprocessingId === log.id}
                        onClick={() => handleReprocess(log.id)}
                        className="shrink-0 rounded-lg border border-purple-500/30 bg-purple-500/15 px-2.5 py-1 text-[10px] font-bold text-purple-300 hover:bg-purple-500/25 transition disabled:opacity-50"
                      >
                        {reprocessingId === log.id ? 'Reprocessando...' : '↻ Reprocessar'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Footer */}
        <div className="mt-6 flex justify-end pt-4 border-t border-white/10">
          <button
            onClick={onClose}
            className="rounded-xl bg-zinc-800 hover:bg-zinc-700 px-5 py-2 text-xs font-bold text-white transition"
          >
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
}
