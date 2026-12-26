import { useEffect, useState } from 'react';

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export type IosBrowser =
  | 'safari'
  | 'chrome'
  | 'edge'
  | 'firefox'
  | 'opera'
  | 'in_app'
  | 'other';

export interface IosVersion {
  major: number;
  minor: number;
}

export interface PwaEnvironment {
  isIos: boolean;
  isIpad: boolean;
  isAndroid: boolean;
  isMobile: boolean;
  iosBrowser: IosBrowser | null;
  iosVersion: IosVersion | null;
  /** iOS 16.4+ liberou "Adicionar à Tela de Início" em navegadores de terceiros (Chrome, Edge, Firefox). */
  supportsThirdPartyIosInstall: boolean;
}

const IN_APP_BROWSER_RE =
  /fban|fbav|fb_iab|instagram|whatsapp|line\/|twitter|tiktok|musical_ly|linkedinapp|snapchat|telegram|micromessenger|gsa\//i;

/**
 * Detecta plataforma e navegador para orientar a instalação de PWA corretamente,
 * incluindo Chrome no iOS (CriOS), iPadOS 13+ (User-Agent de Macintosh) e navegadores internos.
 */
export function detectPwaEnvironment(
  userAgent: string,
  maxTouchPoints = 0,
  platform = '',
): PwaEnvironment {
  const ua = userAgent || '';

  const isDirectIos = /iphone|ipad|ipod/i.test(ua);
  // iPadOS 13+ e "Solicitar Versão para Computador" no iPhone enviam UA de Macintosh com touch
  const isTouchMac =
    (/macintosh/i.test(ua) || platform === 'MacIntel') && maxTouchPoints > 1;
  const isIos = isDirectIos || isTouchMac;
  const isIpad = /ipad/i.test(ua) || isTouchMac;
  const isAndroid = !isIos && /android/i.test(ua);
  const isMobile = isIos || isAndroid || /mobile/i.test(ua);

  let iosVersion: IosVersion | null = null;
  if (isIos) {
    const versionMatch = ua.match(/OS (\d+)[_.](\d+)/i);
    if (versionMatch) {
      iosVersion = {
        major: Number(versionMatch[1]),
        minor: Number(versionMatch[2]),
      };
    }
  }

  let iosBrowser: IosBrowser | null = null;
  if (isIos) {
    if (IN_APP_BROWSER_RE.test(ua)) {
      iosBrowser = 'in_app';
    } else if (/crios/i.test(ua)) {
      iosBrowser = 'chrome';
    } else if (/edgios/i.test(ua)) {
      iosBrowser = 'edge';
    } else if (/fxios/i.test(ua)) {
      iosBrowser = 'firefox';
    } else if (/opios/i.test(ua)) {
      iosBrowser = 'opera';
    } else if (/safari/i.test(ua) && /applewebkit/i.test(ua)) {
      iosBrowser = 'safari';
    } else if (/applewebkit/i.test(ua) && !/safari/i.test(ua)) {
      // WKWebView embutida (ex.: apps que abrem links sem identificar o nome no UA)
      iosBrowser = 'in_app';
    } else {
      iosBrowser = 'other';
    }
  }

  // Se a versão do iOS não estiver exposta no UA (ex.: modo desktop), assumimos 16.4+ e mostramos fallback para Safari
  const supportsThirdPartyIosInstall =
    isIos &&
    (iosVersion === null ||
      iosVersion.major > 16 ||
      (iosVersion.major === 16 && iosVersion.minor >= 4));

  return {
    isIos,
    isIpad,
    isAndroid,
    isMobile,
    iosBrowser,
    iosVersion,
    supportsThirdPartyIosInstall,
  };
}

// ---------- Captura global de beforeinstallprompt / appinstalled ----------
// Captura desde o carregamento inicial (antes mesmo do Layout montar após o Login)
let capturedDeferredPrompt: BeforeInstallPromptEvent | null = null;
let capturedInstalled = false;
const listeners = new Set<() => void>();
let globalListenersAttached = false;

function notifyListeners() {
  listeners.forEach((fn) => fn());
}

export function initPwaInstallListeners() {
  if (typeof window === 'undefined' || globalListenersAttached) return;
  globalListenersAttached = true;

  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    capturedDeferredPrompt = e as BeforeInstallPromptEvent;
    notifyListeners();
  });

  window.addEventListener('appinstalled', () => {
    capturedDeferredPrompt = null;
    capturedInstalled = true;
    notifyListeners();
  });
}

export function clearDeferredPrompt() {
  capturedDeferredPrompt = null;
  notifyListeners();
}

function getIsStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    capturedInstalled ||
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: fullscreen)').matches ||
    Boolean((window.navigator as unknown as { standalone?: boolean }).standalone)
  );
}

export function usePwaInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(
    () => capturedDeferredPrompt,
  );
  const [isStandalone, setIsStandalone] = useState<boolean>(() => getIsStandalone());
  const [env, setEnv] = useState<PwaEnvironment>(() => {
    if (typeof window === 'undefined') {
      return detectPwaEnvironment('');
    }
    return detectPwaEnvironment(
      window.navigator.userAgent,
      window.navigator.maxTouchPoints || 0,
      window.navigator.platform || '',
    );
  });

  useEffect(() => {
    initPwaInstallListeners();

    const sync = () => {
      setDeferredPrompt(capturedDeferredPrompt);
      setIsStandalone(getIsStandalone());
    };

    sync();
    setEnv(
      detectPwaEnvironment(
        window.navigator.userAgent,
        window.navigator.maxTouchPoints || 0,
        window.navigator.platform || '',
      ),
    );

    listeners.add(sync);

    const mediaQuery = window.matchMedia('(display-mode: standalone)');
    const handleDisplayModeChange = () => setIsStandalone(getIsStandalone());
    mediaQuery.addEventListener?.('change', handleDisplayModeChange);

    return () => {
      listeners.delete(sync);
      mediaQuery.removeEventListener?.('change', handleDisplayModeChange);
    };
  }, []);

  return {
    deferredPrompt,
    isStandalone,
    ...env,
  };
}
