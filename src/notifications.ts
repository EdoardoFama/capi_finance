import { currentMonth, formatBRL } from './format';
import { api, type DashboardCategory, type Reminder } from './api';

export function isNotificationSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function isWebPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export async function requestNotificationPermission(): Promise<boolean> {
  if (!isNotificationSupported()) return false;
  if (Notification.permission === 'granted') return true;
  if (Notification.permission !== 'denied') {
    const res = await Notification.requestPermission();
    return res === 'granted';
  }
  return false;
}

export function sendLocalNotification(title: string, options?: NotificationOptions) {
  if (!isNotificationSupported() || Notification.permission !== 'granted') return;
  const payload: NotificationOptions = {
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    ...options,
  };
  // Chrome Android exige ServiceWorkerRegistration.showNotification (new Notification lança Illegal constructor)
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.ready
      .then((reg) => reg.showNotification(title, payload))
      .catch(() => {
        try {
          new Notification(title, payload);
        } catch (err) {
          console.error('Erro ao disparar notificação:', err);
        }
      });
    return;
  }
  try {
    const n = new Notification(title, payload);
    n.onclick = () => {
      window.focus();
      n.close();
    };
  } catch (err) {
    console.error('Erro ao disparar notificação:', err);
  }
}

export async function subscribeToWebPush(): Promise<{ ok: boolean; error?: string }> {
  if (!isWebPushSupported()) {
    return { ok: false, error: 'Este navegador não suporta Web Push (no iOS, instale pela Tela de Início).' };
  }
  if (Notification.permission !== 'granted') {
    return { ok: false, error: 'Permissão de notificações não concedida.' };
  }
  try {
    const reg = await navigator.serviceWorker
      .register('/sw.js')
      .then(() => navigator.serviceWorker.ready);

    const { public_key, enabled } = await api<{ public_key: string | null; enabled: boolean }>(
      '/push/vapid-public-key',
    );
    if (!enabled || !public_key) {
      return { ok: false, error: 'Web Push indisponível no servidor.' };
    }

    const expectedKey = urlBase64ToUint8Array(public_key);
    let sub = await reg.pushManager.getSubscription();
    if (sub && sub.options?.applicationServerKey) {
      const currentKey = new Uint8Array(sub.options.applicationServerKey);
      const mismatch =
        currentKey.length !== expectedKey.length ||
        currentKey.some((b, idx) => b !== expectedKey[idx]);
      if (mismatch) {
        await sub.unsubscribe().catch(() => {});
        sub = null;
      }
    }

    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: expectedKey,
      });
    }

    const json = sub.toJSON();
    if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
      return { ok: false, error: 'Falha ao obter chaves da assinatura Push do dispositivo.' };
    }

    await api('/push/subscribe', {
      method: 'POST',
      body: {
        endpoint: json.endpoint,
        keys: {
          p256dh: json.keys.p256dh,
          auth: json.keys.auth,
        },
      },
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message || 'Erro ao registrar Web Push' };
  }
}

export async function getWebPushStatus(): Promise<{
  subscribed: boolean;
  count: number;
  vapid_enabled: boolean;
}> {
  return api('/push/status');
}

export async function sendTestWebPush(): Promise<{
  ok: boolean;
  sent: number;
  failed: number;
  last_error?: string;
}> {
  return api('/push/test', { method: 'POST' });
}

/** Agenda notificações no navegador para lembretes de hoje que ainda não venceram */
const scheduledTimers = new Map<number, number>();
let eveningTimerId: number | null = null;

export function scheduleRemindersNotifications(reminders: Reminder[]) {
  if (!isNotificationSupported() || Notification.permission !== 'granted') return;

  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  // Limpa agendamentos anteriores
  scheduledTimers.forEach((timerId) => window.clearTimeout(timerId));
  scheduledTimers.clear();

  reminders.forEach((r) => {
    if (r.is_completed || !r.notify) return;
    if (r.date !== todayStr) return;

    // Se tem horário definido (ex: "09:30")
    if (r.time && /^\d{2}:\d{2}$/.test(r.time)) {
      const [h, m] = r.time.split(':').map(Number);
      const target = new Date();
      target.setHours(h, m, 0, 0);

      const delay = target.getTime() - Date.now();
      if (delay > 0) {
        const timerId = window.setTimeout(() => {
          sendLocalNotification(`⏰ Lembrete: ${r.title}`, {
            body: `${r.amount_cents ? formatBRL(r.amount_cents) + ' • ' : ''}Horário: ${r.time} • Capi Finance`,
            tag: `reminder-${r.id}`,
          });
        }, delay);
        scheduledTimers.set(r.id, timerId);
      }
    }
  });

  scheduleEveningReminder();
}

/** Item 99: Lembrete Noturno às 21:00 ("Já conferiu seus gastos de hoje?") */
export function scheduleEveningReminder() {
  if (!isNotificationSupported() || Notification.permission !== 'granted') return;
  try {
    if (localStorage.getItem('capi:evening_reminder') === '0') return;
    if (eveningTimerId) window.clearTimeout(eveningTimerId);

    const target = new Date();
    target.setHours(21, 0, 0, 0);
    const delay = target.getTime() - Date.now();
    if (delay > 0 && delay < 18 * 3600 * 1000) {
      eveningTimerId = window.setTimeout(() => {
        sendLocalNotification('🌙 Fechamento do Dia — Capi Finance', {
          body: 'Já conferiu ou lançou seus gastos de hoje? Mantenha seu orçamento em dia!',
          tag: 'evening-reminder',
        });
      }, delay);
    }
  } catch {}
}

const CEILING_STORAGE_PREFIX = 'capi:ceiling_levels:v2:';
const PENDING_MUTATION_MONTH_KEY = 'capi:ceiling_pending_mutation_month';

type CeilingLevel = 0 | 80 | 100;

/** Marca que um lançamento acabou de ser enviado para determinado mês (ex.: lançamento no próximo mês) */
export function markPendingCeilingCheck(month: string) {
  try {
    sessionStorage.setItem(PENDING_MUTATION_MONTH_KEY, month);
  } catch {}
}

/**
 * Item 25: Alerta Push quando Categoria atingir 80% ou 100% do Teto.
 * Persiste o nível de cada categoria em localStorage para NUNCA reenviar alertas antigos
 * ao abrir o app — dispara somente quando houver uma transição real (novidade: 0 -> 80, 0 -> 100 ou 80 -> 100).
 */
export function notifyCeilingAlerts(
  categories: DashboardCategory[],
  month: string,
  opts?: { isAfterMutation?: boolean },
) {
  try {
    // Nunca dispara alertas ao navegar por meses passados no seletor de mês
    if (month < currentMonth()) return;

    const storageKey = `${CEILING_STORAGE_PREFIX}${month}`;
    const rawStored = localStorage.getItem(storageKey);

    let pendingMonth: string | null = null;
    try {
      pendingMonth = sessionStorage.getItem(PENDING_MUTATION_MONTH_KEY);
      if (pendingMonth === month) {
        sessionStorage.removeItem(PENDING_MUTATION_MONTH_KEY);
      }
    } catch {}

    const isAfterMutation = Boolean(opts?.isAfterMutation || pendingMonth === month);
    const hasBaseline = rawStored !== null;
    const prevLevels: Record<string, CeilingLevel> = hasBaseline ? JSON.parse(rawStored!) : {};
    const nextLevels: Record<string, CeilingLevel> = { ...prevLevels };

    const canNotify = isNotificationSupported() && Notification.permission === 'granted';

    categories.forEach((c) => {
      // Ignora categorias sem meta ou a categoria de investimento (onde bater meta é positivo)
      if (c.budget_cents <= 0 || c.is_investment_category) {
        nextLevels[String(c.id)] = 0;
        return;
      }

      const pct = Math.round((c.spent_cents / c.budget_cents) * 100);
      const currentLevel: CeilingLevel = pct >= 100 ? 100 : pct >= 80 ? 80 : 0;
      const prevLevel: CeilingLevel = prevLevels[String(c.id)] ?? 0;

      // Atualiza sempre o nível salvo (inclusive se o gasto caiu ou o teto aumentou, permitindo novo aviso futuro)
      nextLevels[String(c.id)] = currentLevel;

      // Se é a primeira leitura deste mês neste dispositivo (sem baseline anterior) e não veio
      // de um lançamento recém-feito agora, apenas grava o estado atual sem reenviar alertas velhos.
      if (!hasBaseline && !isAfterMutation) return;

      // Não notifica categorias já marcadas como quitadas
      if (c.is_checked) return;

      // Só dispara quando o nível SUBIU em relação ao último estado conhecido (novidade real)
      if (canNotify && currentLevel > prevLevel) {
        if (currentLevel === 100) {
          sendLocalNotification(`🚨 Teto Estourado: ${c.name}`, {
            body: `A categoria ${c.name} atingiu ${pct}% da meta (${formatBRL(c.spent_cents)} / ${formatBRL(c.budget_cents)}).`,
            tag: `capi-ceiling-100-${month}-${c.id}`,
          });
        } else if (currentLevel === 80) {
          sendLocalNotification(`⚠️ Atenção ao Teto: ${c.name} (${pct}%)`, {
            body: `Você já consumiu ${formatBRL(c.spent_cents)} de ${formatBRL(c.budget_cents)}. Resta ${formatBRL(c.budget_cents - c.spent_cents)}.`,
            tag: `capi-ceiling-80-${month}-${c.id}`,
          });
        }
      }
    });

    localStorage.setItem(storageKey, JSON.stringify(nextLevels));
  } catch {}
}

/** Item 33: Gera link direto para adicionar lembrete ao Google Calendar */
export function buildGoogleCalendarUrl(r: Reminder): string {
  const cleanDate = r.date.replace(/-/g, '');
  let datesParam = `${cleanDate}/${cleanDate}`;
  if (r.time && /^\d{2}:\d{2}$/.test(r.time)) {
    const [hh, mm] = r.time.split(':');
    const endH = String(Math.min(23, Number(hh) + 1)).padStart(2, '0');
    datesParam = `${cleanDate}T${hh}${mm}00/${cleanDate}T${endH}${mm}00`;
  }
  const title = `Capi Finance: ${r.title}${r.amount_cents ? ` (${formatBRL(r.amount_cents)})` : ''}`;
  const details = `Lembrete financeiro agendado no Capi Finance.${r.category_name ? `\nCategoria: ${r.category_name}` : ''}${r.amount_cents ? `\nValor previsto: ${formatBRL(r.amount_cents)}` : ''}`;

  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: title,
    dates: datesParam,
    details,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}
