import { dismissPromptEl, isPromptDismissed, showToast } from './chrome';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

interface NavigatorWithPlatformHints extends Navigator {
  standalone?: boolean;
  userAgentData?: { platform?: string };
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let installPromptScheduled = false;
let pwaInitialized = false;

const BASE_URL = import.meta.env.BASE_URL;
const ICON_URL = `${BASE_URL}icons/icon-192.png`;
const SW_UPDATE_THROTTLE_MS = 60_000;

/* One serialized prompt queue: at most one auto-prompt is on screen at a time
   (they stack in #prompt-stack, so two at once would cover the first card). */
const promptQueue: string[] = [];
const promptedThisSession = new Set<string>();
let activePrompt: HTMLElement | null = null;
let activePromptRaf: number | null = null;
let promptObserver: MutationObserver | null = null;

function isStandalone(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as NavigatorWithPlatformHints).standalone === true
  );
}

function isIOS(): boolean {
  const ua = navigator.userAgent;
  if (/iP(hone|ad|od)/.test(ua)) return true;
  const platform = (navigator as NavigatorWithPlatformHints).userAgentData?.platform ?? '';
  const looksLikeMac = platform === 'macOS' || /Macintosh/.test(ua);
  return looksLikeMac && navigator.maxTouchPoints > 1;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function getCurrentBuildId(): string | null {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="x-build"]');
  const content = meta?.content?.trim() ?? '';
  if (!content || content.startsWith('__')) return null;
  return content;
}

async function fetchLatestBuildId(): Promise<string | null> {
  if (navigator.onLine === false) return null;
  try {
    const versionUrl = new URL(`${BASE_URL}version.json`, window.location.href);
    if (versionUrl.origin !== window.location.origin) return null;
    versionUrl.searchParams.set('_', Date.now().toString(36));
    const response = await fetch(
      new Request(`${versionUrl.pathname}${versionUrl.search}`, {
        cache: 'no-store',
        credentials: 'same-origin',
      }),
    );
    if (!response.ok) return null;
    const data = (await response.json()) as { build?: unknown };
    return isNonEmptyString(data.build) ? data.build : null;
  } catch {
    return null;
  }
}

/* The page-scoped Notification constructor throws in most mobile browsers;
   the service worker registration is the only reliable path there. */
async function notify(title: string, body: string, tag: string): Promise<void> {
  const options: NotificationOptions = {
    body,
    tag,
    icon: ICON_URL,
  };
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    if (registration) {
      await registration.showNotification(title, options);
      return;
    }
  } catch {
    /* fall back to the desktop constructor below */
  }
  try {
    if (Notification.permission === 'granted') new Notification(title, options);
  } catch {
    /* non-fatal: mobile browsers require the service-worker path */
  }
}

let updateTimer: number | null = null;
let lastNotifiedBuild: string | null = null;

async function checkForSiteUpdate(): Promise<void> {
  if (document.visibilityState !== 'visible') return;
  const currentBuild = getCurrentBuildId();
  if (!currentBuild) return;
  const latestBuild = await fetchLatestBuildId();
  if (!latestBuild || latestBuild === currentBuild || latestBuild === lastNotifiedBuild) return;
  lastNotifiedBuild = latestBuild;
  await notify(
    'xlam HUB Updated',
    'A new version of xlam HUB is available — refresh to load the latest scripts.',
    'update-notification',
  );
}

/* In-session build poll only — this timer stops when the page closes and is not
   Web Push. Only notifies when version.json reports a newer build id. */
function startUpdateReminder(): void {
  if (updateTimer !== null) return;
  updateTimer = window.setInterval(() => {
    void checkForSiteUpdate();
  }, 3_600_000);
}

async function requestNotifications(): Promise<void> {
  if (isIOS() && !isStandalone()) {
    showToast(
      'Add xlam HUB to your Home Screen first: tap the Share button in your browser, choose "Add to Home Screen", then open the installed app to enable notifications.',
      'info',
    );
    return;
  }
  if (!('Notification' in window)) {
    showToast('This browser does not support notifications.', 'warn');
    return;
  }
  if (Notification.permission === 'granted') {
    await notify(
      'xlam HUB',
      "Notifications are enabled! You'll get updates while this page is open.",
      'status-notification',
    );
    showToast('Notifications are already enabled while this page is open.', 'success');
    startUpdateReminder();
    return;
  }
  if (Notification.permission === 'denied') {
    showToast(
      'Notifications are blocked. Allow notifications for this site in your browser site settings, then refresh.',
      'warn',
    );
    return;
  }
  try {
    const permission = await Notification.requestPermission();
    if (permission === 'granted') {
      await notify(
        'xlam HUB - Notifications Enabled!',
        "You'll now get updates about new scripts and features while this page is open.",
        'welcome-notification',
      );
      showToast('Notifications enabled while this page is open.', 'success');
      startUpdateReminder();
    } else if (permission === 'denied') {
      showToast('Notification permission was blocked in browser settings.', 'warn');
    }
  } catch {
    showToast('Could not request notification permission.', 'warn');
  }
}

function installButton(): HTMLButtonElement | null {
  const el = document.querySelector('#install-pwa');
  return el instanceof HTMLButtonElement ? el : null;
}

function installPWA(): void {
  const prompt = deferredPrompt;
  if (!prompt) {
    showToast(
      'Install option not available yet. Use your browser menu to add xlam HUB to your home screen.',
      'info',
    );
    return;
  }
  deferredPrompt = null;
  const button = installButton();
  if (button) button.hidden = true;
  void prompt.prompt().catch(() => {});
  void prompt.userChoice.catch(() => {});
}

/* Install UI is only offered when the browser actually held a
   beforeinstallprompt event and the app is not already installed. */
function scheduleInstallPrompt(delay: number): void {
  if (installPromptScheduled || isStandalone()) return;
  installPromptScheduled = true;
  window.setTimeout(() => {
    installPromptScheduled = false;
    if (deferredPrompt && !isStandalone()) enqueuePrompt('install-prompt');
  }, delay);
}

function cancelPendingPromptOpen(): void {
  if (activePromptRaf !== null) {
    cancelAnimationFrame(activePromptRaf);
    activePromptRaf = null;
  }
}

function ensurePromptObserver(): void {
  if (promptObserver) return;
  const stack = document.querySelector('#prompt-stack');
  if (!stack) return;
  promptObserver = new MutationObserver(() => {
    // dismissPromptEl removes the node after its 300 ms fade; only then is the
    // next queued prompt allowed on screen.
    if (activePrompt && !activePrompt.isConnected) {
      cancelPendingPromptOpen();
      activePrompt = null;
      drainPromptQueue();
    }
  });
  promptObserver.observe(stack, { childList: true });
}

function enqueuePrompt(id: string): void {
  if (isPromptDismissed(id) || promptedThisSession.has(id)) return;
  if (!document.querySelector(`#${CSS.escape(id)}`)) return;
  promptedThisSession.add(id);
  promptQueue.push(id);
  ensurePromptObserver();
  drainPromptQueue();
}

function drainPromptQueue(): void {
  if (activePrompt?.isConnected) return;
  cancelPendingPromptOpen();
  activePrompt = null;
  const id = promptQueue.shift();
  if (!id) return;
  const el = document.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
  if (!el) {
    drainPromptQueue();
    return;
  }
  activePrompt = el;
  el.hidden = false;
  activePromptRaf = requestAnimationFrame(() => {
    if (
      activePrompt !== el ||
      !el.isConnected ||
      el.hidden ||
      el.dataset.dismissing === '1' ||
      isPromptDismissed(el.id)
    ) {
      activePromptRaf = null;
      return;
    }
    activePromptRaf = requestAnimationFrame(() => {
      activePromptRaf = null;
      if (
        activePrompt !== el ||
        !el.isConnected ||
        el.hidden ||
        el.dataset.dismissing === '1' ||
        isPromptDismissed(el.id)
      ) {
        return;
      }
      el.classList.add('show');
    });
  });
}

function bindPromptButtons(): void {
  document.querySelectorAll<HTMLElement>('.auto-prompt').forEach((prompt) => {
    prompt.querySelectorAll<HTMLButtonElement>('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.action;
        if (action === 'enable-notifications') void requestNotifications();
        else if (action === 'install-pwa') installPWA();
        if (prompt === activePrompt) cancelPendingPromptOpen();
        dismissPromptEl(prompt);
      });
    });
  });
}

function isOwnServiceWorker(ownSwPath: string): boolean {
  const controller = navigator.serviceWorker.controller;
  if (!controller) return false;
  try {
    return new URL(controller.scriptURL, window.location.href).pathname === ownSwPath;
  } catch {
    return false;
  }
}

function bindSwUpdateChecks(registration: ServiceWorkerRegistration): void {
  let lastCheck = 0;
  const triggerUpdate = (): void => {
    const now = Date.now();
    if (now - lastCheck < SW_UPDATE_THROTTLE_MS) return;
    lastCheck = now;
    void registration.update().catch(() => {});
  };

  if (document.readyState === 'complete') {
    triggerUpdate();
  } else {
    window.addEventListener('load', triggerUpdate, { once: true });
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') triggerUpdate();
  });

  window.setInterval(() => {
    if (document.visibilityState === 'visible') triggerUpdate();
  }, 3_600_000);
}

// Service worker for offline support (production builds only).
// Only reloads on controllerchange when this site already had its own
// controlling worker AND version.json confirms a newer build than <meta name="x-build">,
// avoiding both first-visit sibling reloads and post-deploy double-reloads.
function registerServiceWorker(): void {
  if (!('serviceWorker' in navigator) || !import.meta.env.PROD) return;

  const ownSwPath = new URL(`${BASE_URL}sw.js`, window.location.href).pathname;
  let hasOwnController = isOwnServiceWorker(ownSwPath);
  let reloading = false;

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    const nowOwn = isOwnServiceWorker(ownSwPath);
    if (!hasOwnController) {
      hasOwnController = nowOwn;
      return;
    }
    hasOwnController = nowOwn;
    if (!nowOwn || reloading) return;
    const currentBuild = getCurrentBuildId();
    if (!currentBuild) return;
    void fetchLatestBuildId().then((latestBuild) => {
      if (!latestBuild || latestBuild === currentBuild || reloading) return;
      reloading = true;
      window.location.reload();
    });
  });

  navigator.serviceWorker
    .register(`${BASE_URL}sw.js`, { updateViaCache: 'none' })
    .then(bindSwUpdateChecks)
    .catch(() => {});
}

// Capture beforeinstallprompt immediately at module load so early Chromium
// events fired before setupPwa() runs are never missed.
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  if (isStandalone()) return;
  deferredPrompt = e as BeforeInstallPromptEvent;
  if (pwaInitialized) {
    const button = installButton();
    if (button) button.hidden = false;
    scheduleInstallPrompt(6000);
  }
});

export function setupPwa(): void {
  pwaInitialized = true;
  const installBtn = installButton();
  const notifEl = document.querySelector('#notifications-toggle');
  const notifBtn = notifEl instanceof HTMLButtonElement ? notifEl : null;

  if (isStandalone()) {
    if (installBtn) installBtn.hidden = true;
  } else if (deferredPrompt) {
    if (installBtn) installBtn.hidden = false;
    scheduleInstallPrompt(6000);
  }

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    const button = installButton();
    if (button) button.hidden = true;
    const prompt = document.querySelector<HTMLElement>('#install-prompt');
    if (prompt?.isConnected) {
      if (prompt === activePrompt) cancelPendingPromptOpen();
      dismissPromptEl(prompt);
    }
  });

  installBtn?.addEventListener('click', installPWA);
  notifBtn?.addEventListener('click', () => void requestNotifications());
  bindPromptButtons();
  registerServiceWorker();
}

export function scheduleAutoPrompts(): void {
  // Permission can outlive the last visit: resume the in-page build poll without
  // waiting for another click.
  if ('Notification' in window && Notification.permission === 'granted') {
    startUpdateReminder();
  }
  if (isStandalone()) return;

  if ('Notification' in window && Notification.permission === 'default' && !isIOS()) {
    window.setTimeout(() => {
      if ('Notification' in window && Notification.permission === 'default') {
        enqueuePrompt('notification-prompt');
      }
    }, 3000);
  }
}
