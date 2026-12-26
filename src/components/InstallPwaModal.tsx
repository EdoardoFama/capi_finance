import { useEffect, useState } from 'react';
import {
  clearDeferredPrompt,
  usePwaInstall,
  type BeforeInstallPromptEvent,
  type IosBrowser,
  type IosVersion,
} from '../pwa';

export { usePwaInstall };

/** Ícone oficial de Compartilhar do iOS (quadrado com seta para cima) */
function IosShareIcon({ className = 'inline-block h-4 w-4 align-[-3px]' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M12 3v12" />
      <path d="m8 7 4-4 4 4" />
      <path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />
    </svg>
  );
}

/** Ícone de Adicionar à Tela de Início do iOS (quadrado com +) */
function IosAddSquareIcon({ className = 'inline-block h-4 w-4 align-[-3px]' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <rect x="3" y="3" width="18" height="18" rx="4" />
      <path d="M12 8v8" />
      <path d="M8 12h8" />
    </svg>
  );
}

async function copyAppUrl(): Promise<boolean> {
  const url = typeof window !== 'undefined' ? window.location.origin : '';
  if (!url) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(url);
      return true;
    }
  } catch {
    // Fallback abaixo para iOS WebViews mais antigos
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = url;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export default function InstallPwaModal({
  isOpen,
  onClose,
  deferredPrompt,
  isIos,
  isIpad = false,
  isAndroid = false,
  iosBrowser = null,
  iosVersion = null,
  supportsThirdPartyIosInstall = true,
}: {
  isOpen: boolean;
  onClose: () => void;
  deferredPrompt: BeforeInstallPromptEvent | null;
  isIos: boolean;
  isIpad?: boolean;
  isAndroid?: boolean;
  iosBrowser?: IosBrowser | null;
  iosVersion?: IosVersion | null;
  supportsThirdPartyIosInstall?: boolean;
}) {
  const [installing, setInstalling] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setCopied(false);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  async function handleNativeInstall() {
    if (!deferredPrompt) return;
    setInstalling(true);
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === 'accepted') {
        clearDeferredPrompt();
        onClose();
      }
    } catch {
      // Ignora erro caso o navegador bloqueie o prompt
    } finally {
      setInstalling(false);
    }
  }

  async function handleCopyLink() {
    const ok = await copyAppUrl();
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 3000);
    }
  }

  const deviceLabel = isIpad ? 'iPad' : 'iPhone';
  const showCopyForSafari =
    isIos && iosBrowser !== 'safari' && iosBrowser !== null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-150"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="install-pwa-title"
    >
      <div
        className="relative w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-3xl border border-white/10 bg-zinc-950 p-6 shadow-2xl shadow-black/80"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="pointer-events-none absolute -right-10 -top-10 h-36 w-36 rounded-full bg-emerald-500/20 blur-3xl" />

        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-emerald-500/30 bg-emerald-500/15 p-1 shadow-inner">
              <img src="/logo.png" alt="Capi Finance" className="h-9 w-9 object-contain" />
            </div>
            <div>
              <h3 id="install-pwa-title" className="text-base font-extrabold text-white">
                Instalar Capi Finance
              </h3>
              <p className="text-xs text-zinc-400">Tenha o app na tela inicial do aparelho</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-zinc-900 hover:text-white"
            aria-label="Fechar"
          >
            ✕
          </button>
        </div>

        <div className="mt-4 space-y-3 text-xs text-zinc-300">
          <div className="flex items-start gap-2.5 rounded-xl border border-white/[0.06] bg-zinc-900/60 p-3">
            <span className="text-emerald-400 text-base font-bold">⚡</span>
            <div>
              <p className="font-bold text-white">Tela cheia e acesso em 1 toque</p>
              <p className="text-zinc-400 mt-0.5">
                Abre direto pelo ícone na tela de início, sem barras do navegador.
              </p>
            </div>
          </div>

          {/* ================= CASO 1: PROMPT NATIVO (ANDROID / DESKTOP CHROMIUM) ================= */}
          {!isIos && deferredPrompt && (
            <p className="text-zinc-300 leading-relaxed">
              Seu navegador suporta instalação direta. Toque no botão abaixo para adicionar o{' '}
              <strong className="text-white">Capi Finance</strong> agora mesmo.
            </p>
          )}

          {/* ================= CASO 2: CHROME NO iOS (iPhone / iPad) ================= */}
          {isIos && iosBrowser === 'chrome' && (
            <div className="space-y-3">
              {supportsThirdPartyIosInstall ? (
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-3.5 space-y-2.5">
                  <p className="font-bold text-emerald-300">
                    Como instalar pelo Chrome no {deviceLabel}:
                  </p>
                  <p className="text-[11px] text-zinc-400 leading-relaxed">
                    No iOS, a Apple não mostra o botão automático “Instalar” do Chrome. Faça assim:
                  </p>
                  <ol className="list-decimal list-inside space-y-1.5 text-zinc-200 leading-relaxed">
                    <li>
                      Toque no botão{' '}
                      <span className="inline-flex items-center gap-1 rounded-md bg-white/10 px-1.5 py-0.5 font-bold text-white">
                        Compartilhar <IosShareIcon className="h-3.5 w-3.5 text-emerald-300" />
                      </span>{' '}
                      na <strong className="text-white">barra de endereço no topo direito</strong> do Chrome.
                    </li>
                    <li>
                      Role as opções para baixo e toque em{' '}
                      <span className="inline-flex items-center gap-1 rounded-md bg-white/10 px-1.5 py-0.5 font-bold text-white">
                        Adicionar à Tela de Início{' '}
                        <IosAddSquareIcon className="h-3.5 w-3.5 text-emerald-300" />
                      </span>
                      .
                    </li>
                    <li>
                      Confirme tocando em <span className="font-bold text-emerald-400">“Adicionar”</span> no topo direito.
                    </li>
                  </ol>
                </div>
              ) : (
                <div className="rounded-xl border border-amber-500/30 bg-amber-950/20 p-3.5 space-y-2">
                  <p className="font-bold text-amber-300">
                    No iOS {iosVersion ? `${iosVersion.major}.${iosVersion.minor}` : 'antigo'}, o Chrome não libera instalação
                  </p>
                  <p className="text-[11px] text-zinc-300 leading-relaxed">
                    A Apple só liberou “Adicionar à Tela de Início” no Chrome a partir do iOS 16.4.
                    Copie o link abaixo, abra no <strong className="text-white">Safari</strong> e toque em{' '}
                    <span className="font-bold text-white">Compartilhar</span> →{' '}
                    <span className="font-bold text-white">“Adicionar à Tela de Início”</span>.
                  </p>
                </div>
              )}

              {supportsThirdPartyIosInstall && (
                <div className="rounded-xl border border-white/[0.08] bg-zinc-900/50 p-3 space-y-1.5">
                  <p className="font-bold text-zinc-200">Não apareceu “Adicionar à Tela de Início”?</p>
                  <p className="text-[11px] text-zinc-400 leading-relaxed">
                    Role até o final do menu de Compartilhar (ou toque em <strong className="text-zinc-200">Mais</strong>). Se seu {deviceLabel} estiver em um iOS anterior ao 16.4, copie o link abaixo e abra no <strong className="text-white">Safari</strong>.
                  </p>
                </div>
              )}
            </div>
          )}

          {/* ================= CASO 3: NAVEGADOR INTERNO NO iOS (WHATSAPP / INSTAGRAM / ETC) ================= */}
          {isIos && iosBrowser === 'in_app' && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-950/20 p-3.5 space-y-2.5">
              <p className="font-bold text-amber-300">
                Abra no Safari para instalar no {deviceLabel}
              </p>
              <p className="text-[11px] text-zinc-300 leading-relaxed">
                Este link foi aberto dentro de outro aplicativo (como WhatsApp ou Instagram), onde o iOS bloqueia a instalação na tela inicial.
              </p>
              <ol className="list-decimal list-inside space-y-1.5 text-zinc-200 leading-relaxed">
                <li>
                  Toque em <strong className="text-white">“Copiar link”</strong> abaixo (ou no ícone de bússola/Safari no canto da tela).
                </li>
                <li>
                  Abra o aplicativo <strong className="text-white">Safari</strong> e cole o endereço.
                </li>
                <li>
                  Toque em{' '}
                  <span className="inline-flex items-center gap-1 rounded-md bg-white/10 px-1.5 py-0.5 font-bold text-white">
                    Compartilhar <IosShareIcon className="h-3.5 w-3.5 text-emerald-300" />
                  </span>{' '}
                  → <span className="font-bold text-white">“Adicionar à Tela de Início”</span>.
                </li>
              </ol>
            </div>
          )}

          {/* ================= CASO 4: SAFARI NO iOS ================= */}
          {isIos && iosBrowser === 'safari' && (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-3.5 space-y-2.5">
              <p className="font-bold text-emerald-300">
                Como instalar no {deviceLabel} (Safari):
              </p>
              <ol className="list-decimal list-inside space-y-1.5 text-zinc-200 leading-relaxed">
                <li>
                  Toque no botão{' '}
                  <span className="inline-flex items-center gap-1 rounded-md bg-white/10 px-1.5 py-0.5 font-bold text-white">
                    Compartilhar <IosShareIcon className="h-3.5 w-3.5 text-emerald-300" />
                  </span>{' '}
                  {isIpad ? 'no topo direito do Safari.' : 'na barra inferior do Safari.'}
                </li>
                <li>
                  Role para baixo e selecione{' '}
                  <span className="inline-flex items-center gap-1 rounded-md bg-white/10 px-1.5 py-0.5 font-bold text-white">
                    Adicionar à Tela de Início{' '}
                    <IosAddSquareIcon className="h-3.5 w-3.5 text-emerald-300" />
                  </span>
                  .
                </li>
                <li>
                  Confirme tocando em <span className="font-bold text-emerald-400">“Adicionar”</span> no topo direito.
                </li>
              </ol>
            </div>
          )}

          {/* ================= CASO 5: OUTROS NAVEGADORES NO iOS (FIREFOX / EDGE / OPERA) ================= */}
          {isIos &&
            iosBrowser !== 'chrome' &&
            iosBrowser !== 'safari' &&
            iosBrowser !== 'in_app' && (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-3.5 space-y-2.5">
                <p className="font-bold text-emerald-300">
                  Como instalar no {deviceLabel}:
                </p>
                <ol className="list-decimal list-inside space-y-1.5 text-zinc-200 leading-relaxed">
                  <li>
                    Toque no botão{' '}
                    <span className="inline-flex items-center gap-1 rounded-md bg-white/10 px-1.5 py-0.5 font-bold text-white">
                      Compartilhar <IosShareIcon className="h-3.5 w-3.5 text-emerald-300" />
                    </span>{' '}
                    ou no menu do navegador.
                  </li>
                  <li>
                    Selecione <span className="font-bold text-white">“Adicionar à Tela de Início”</span> e confirme em{' '}
                    <span className="font-bold text-emerald-400">“Adicionar”</span>.
                  </li>
                </ol>
                <p className="text-[11px] text-zinc-400 leading-relaxed">
                  Se a opção não aparecer neste navegador, copie o link abaixo e abra no <strong className="text-white">Safari</strong>.
                </p>
              </div>
            )}

          {/* ================= CASO 6: ANDROID SEM PROMPT NATIVO ================= */}
          {!isIos && !deferredPrompt && isAndroid && (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-3.5 space-y-2">
              <p className="font-bold text-emerald-300">Como instalar no Android:</p>
              <ol className="list-decimal list-inside space-y-1.5 text-zinc-200 leading-relaxed">
                <li>
                  Toque no menu <span className="font-bold text-white">⋮ (três pontinhos)</span> no canto superior direito do navegador.
                </li>
                <li>
                  Toque em <span className="font-bold text-white">“Instalar aplicativo”</span> ou{' '}
                  <span className="font-bold text-white">“Adicionar à tela inicial”</span>.
                </li>
                <li>
                  Confirme tocando em <span className="font-bold text-emerald-400">“Instalar”</span>.
                </li>
              </ol>
            </div>
          )}

          {/* ================= CASO 7: DESKTOP SEM PROMPT NATIVO ================= */}
          {!isIos && !deferredPrompt && !isAndroid && (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-3.5 space-y-2">
              <p className="font-bold text-emerald-300">Como instalar no computador:</p>
              <ol className="list-decimal list-inside space-y-1.5 text-zinc-200 leading-relaxed">
                <li>
                  No Chrome ou Edge, clique no ícone de <strong className="text-white">Instalar</strong> no canto direito da barra de endereço (ou no menu <strong className="text-white">⋮ → Instalar Capi Finance</strong>).
                </li>
                <li>
                  No Safari (Mac), clique em <strong className="text-white">Arquivo → Adicionar ao Dock</strong>.
                </li>
              </ol>
            </div>
          )}

          {/* Botão auxiliar: Copiar link para abrir no Safari */}
          {showCopyForSafari && (
            <button
              type="button"
              onClick={handleCopyLink}
              className="w-full flex items-center justify-center gap-2 rounded-xl border border-white/10 bg-zinc-900/90 px-4 py-2.5 text-xs font-bold text-zinc-100 transition hover:border-emerald-500/40 hover:bg-zinc-800 active:scale-[0.99]"
            >
              <span>{copied ? '✅' : '📋'}</span>
              <span>
                {copied
                  ? 'Link copiado! Agora cole na barra do Safari'
                  : 'Copiar link para abrir no Safari'}
              </span>
            </button>
          )}
        </div>

        <div className="mt-5 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-white/[0.08] bg-zinc-900/60 px-4 py-2.5 text-xs font-medium text-zinc-400 transition hover:bg-zinc-900 hover:text-white"
          >
            {isIos || !deferredPrompt ? 'Entendi' : 'Fechar'}
          </button>

          {!isIos && deferredPrompt && (
            <button
              type="button"
              disabled={installing}
              onClick={handleNativeInstall}
              className="rounded-xl bg-gradient-to-r from-emerald-400 to-teal-400 px-4 py-2.5 text-xs font-bold text-black transition hover:brightness-110 shadow-lg shadow-emerald-500/20 active:scale-95 disabled:opacity-50"
            >
              {installing ? 'Instalando…' : 'Instalar Agora'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
