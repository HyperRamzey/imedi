import { dismissPromptEl, isPromptDismissed } from './chrome';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let installPromptScheduled = false;

const BASE_URL = import.meta.env.BASE_URL;
const ICON_URL = `${BASE_URL}icons/icon-192.png`;

/* One serialized prompt queue: at most one auto-prompt is on screen at a time
   (they stack in #prompt-stack, so two at once would cover the first card). */
const promptQueue: string[] = [];
const promptedThisSession = new Set<string>();
let activePrompt: HTMLElement | null = null;
let promptObserver: MutationObserver | null = null;

function isStandalone(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

function isIOS(): boolean {
  return (
    /iP(hone|ad|od)/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

/* The page-scoped Notification constructor throws in most mobile browsers;
   the service worker registration is the only reliable path there. */
async function notify(title: string, body: string, tag: string): Promise<void> {
  const options: NotificationOptions = {
    body,
    tag,
    icon: ICON_URL,
    badge: ICON_URL,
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
/* In-session reminder only — this timer stops when the page closes and is not
   Web Push. Closing the app means no notification (correct the old claim). */
function startUpdateReminder(): void {
  if (updateTimer !== null) return;
  updateTimer = window.setInterval(() => {
    void notify(
      'xlam HUB Update Check',
      'New scripts and updates may be available — take a look while this page is open.',
      'update-notification',
    );
  }, 3_600_000);
}

async function requestNotifications(): Promise<void> {
  if (!('Notification' in window)) {
    alert('❌ This browser does not support notifications.');
    return;
  }
  if (isIOS() && !isStandalone()) {
    alert(
      '📲 Add xlam HUB to your Home Screen first:\n\n1. Tap the Share button in Safari\n2. Choose “Add to Home Screen”\n3. Open the installed app, then enable notifications.',
    );
    return;
  }
  if (Notification.permission === 'granted') {
    await notify(
      'xlam HUB',
      "Notifications are enabled! You'll get updates while this page is open.",
      'status-notification',
    );
    startUpdateReminder();
    return;
  }
  if (Notification.permission === 'denied') {
    alert(
      '🔔 Notifications are blocked. To enable:\n\n1. Click the lock/info icon in the address bar\n2. Allow notifications for this site\n3. Refresh the page',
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
      startUpdateReminder();
    } else {
      alert('❌ Notification permission was denied or dismissed.');
    }
  } catch {
    alert('❌ Error requesting notification permission.');
  }
}

function installButton(): HTMLButtonElement | null {
  return document.getElementById('install-pwa') as HTMLButtonElement | null;
}

function installPWA(): void {
  const prompt = deferredPrompt;
  if (!prompt) {
    alert('Install option not available yet. You can add this site to your home screen from the browser menu.');
    return;
  }
  void prompt.prompt();
  void prompt.userChoice.finally(() => {
    deferredPrompt = null;
    const button = installButton();
    if (button) button.hidden = true;
  });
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

function ensurePromptObserver(): void {
  if (promptObserver) return;
  const stack = document.getElementById('prompt-stack');
  if (!stack) return;
  promptObserver = new MutationObserver(() => {
    // dismissPromptEl removes the node after its 300 ms fade; only then is the
    // next queued prompt allowed on screen.
    if (activePrompt && !activePrompt.isConnected) {
      activePrompt = null;
      drainPromptQueue();
    }
  });
  promptObserver.observe(stack, { childList: true });
}

function enqueuePrompt(id: string): void {
  if (isPromptDismissed(id) || promptedThisSession.has(id)) return;
  if (!document.getElementById(id)) return;
  promptedThisSession.add(id);
  promptQueue.push(id);
  ensurePromptObserver();
  drainPromptQueue();
}

function drainPromptQueue(): void {
  if (activePrompt?.isConnected) return;
  activePrompt = null;
  const id = promptQueue.shift();
  if (!id) return;
  const el = document.getElementById(id);
  if (!el) {
    drainPromptQueue();
    return;
  }
  activePrompt = el;
  el.hidden = false;
  requestAnimationFrame(() => el.classList.add('show'));
}

export function setupPwa(): void {
  const installBtn = installButton();
  const notifBtn = document.getElementById('notifications-toggle') as HTMLButtonElement | null;

  if (isStandalone() && installBtn) installBtn.hidden = true;

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    if (isStandalone()) return;
    deferredPrompt = e as BeforeInstallPromptEvent;
    if (installBtn) installBtn.hidden = false;
    scheduleInstallPrompt(6000);
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    const button = installButton();
    if (button) button.hidden = true;
    const prompt = document.getElementById('install-prompt');
    if (prompt?.isConnected) dismissPromptEl(prompt);
  });

  installBtn?.addEventListener('click', installPWA);
  notifBtn?.addEventListener('click', () => void requestNotifications());

  // Auto-prompt buttons
  document.querySelectorAll<HTMLElement>('.auto-prompt').forEach((prompt) => {
    prompt.querySelectorAll<HTMLButtonElement>('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.action;
        if (action === 'enable-notifications') void requestNotifications();
        else if (action === 'install-pwa') installPWA();
        dismissPromptEl(prompt);
      });
    });
  });

  // Service worker for offline support (production builds only).
  // `updateViaCache: 'none'` keeps the sw.js update check out of the HTTP
  // cache; an explicit update() on load and hourly is not subject to the
  // browser's 24 h update throttle. A controllerchange caused by an update
  // reloads once so open tabs cannot mix old HTML with new hashed assets —
  // but never on the first install, when there was no controller before.
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloading) return;
      reloading = true;
      window.location.reload();
    });
    navigator.serviceWorker
      .register(`${BASE_URL}sw.js`, { updateViaCache: 'none' })
      .then((registration) => {
        window.addEventListener('load', () => {
          void registration.update().catch(() => {});
        }, { once: true });
        window.setInterval(() => {
          if (document.visibilityState === 'visible') {
            void registration.update().catch(() => {});
          }
        }, 3_600_000);
      })
      .catch(() => {});
  }
}

export function scheduleAutoPrompts(): void {
  // Permission can outlive the last visit: resume the in-page reminder without
  // waiting for another click (F12).
  if ('Notification' in window && Notification.permission === 'granted') {
    startUpdateReminder();
  }
  if (isStandalone()) return;

  if ('Notification' in window && Notification.permission === 'default' && !(isIOS() && !isStandalone())) {
    window.setTimeout(() => {
      if ('Notification' in window && Notification.permission === 'default') {
        enqueuePrompt('notification-prompt');
      }
    }, 3000);
  }
  if (deferredPrompt) {
    window.setTimeout(() => {
      if (deferredPrompt) enqueuePrompt('install-prompt');
    }, 6000);
  }
}
