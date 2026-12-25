/** Flyout menu, back-to-top, toast notifications, edge-swipe gestures, and prompt dismissal. */
import { showModal } from './cards';

const DISMISS_MS = 14 * 24 * 60 * 60 * 1000; // 14-day prompt dismissal
const TOAST_AUTO_HIDE_MS = 5000;
const TOAST_FADE_MS = 240;

const memoryDismissals = new Set<string>();
let memoryShortcutsDisabled: boolean | null = null;

function getSiteSlug(): string {
  const raw = (import.meta.env.BASE_URL ?? '/').replace(/^\.\//, '').replace(/^\/+|\/+$/g, '');
  return raw || 'root';
}

/** Site-scoped localStorage key so sibling repos on the same origin stay isolated. */
export function getSiteStorageKey(key: string): string {
  return `xlam:${getSiteSlug()}:${key}`;
}

function storageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // storage blocked/private mode — in-memory state still works
  }
}

function storageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* in-memory fallback covers this session */
  }
}

function storageRemove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* non-fatal */
  }
}

function parseActiveTimestamp(raw: string): number | null {
  const at = Number(raw);
  if (!Number.isFinite(at)) return null;
  return Date.now() - at < DISMISS_MS ? at : null;
}

/** True while a prompt id is dismissed (memory for this session, scoped timestamp on disk). */
export function isPromptDismissed(id: string): boolean {
  if (memoryDismissals.has(id)) return true;
  const scopedKey = getSiteStorageKey(`${id}_dismissed`);
  const scopedRaw = storageGet(scopedKey);
  if (scopedRaw !== null) {
    if (parseActiveTimestamp(scopedRaw) !== null) return true;
    storageRemove(scopedKey);
    return false;
  }

  // Legacy unscoped fallback: migrate active timestamps and retire stale/boolean entries.
  const legacyKey = `${id}_dismissed`;
  const legacyRaw = storageGet(legacyKey);
  if (legacyRaw === null) return false;
  if (parseActiveTimestamp(legacyRaw) !== null) {
    storageSet(scopedKey, legacyRaw);
    storageRemove(legacyKey);
    return true;
  }
  storageRemove(legacyKey);
  return false;
}

/** Persist a dismissal without letting blocked storage break the UI. */
export function markPromptDismissed(id: string): void {
  memoryDismissals.add(id);
  storageSet(getSiteStorageKey(`${id}_dismissed`), String(Date.now()));
  storageRemove(`${id}_dismissed`);
}

/** True unless the user disabled single-character shortcuts (/ and ?) in Settings (WCAG 2.1.4). */
export function areShortcutsEnabled(): boolean {
  if (memoryShortcutsDisabled !== null) return !memoryShortcutsDisabled;
  return storageGet(getSiteStorageKey('shortcuts_disabled')) !== '1';
}

function setShortcutsEnabled(enabled: boolean): void {
  memoryShortcutsDisabled = !enabled;
  const key = getSiteStorageKey('shortcuts_disabled');
  if (enabled) {
    storageRemove(key);
  } else {
    storageSet(key, '1');
  }
}

/* ---------------------------------------------------------------------------
   Non-blocking status toast (replaces blocking window.alert calls)
--------------------------------------------------------------------------- */

let toastOpenRaf = 0;
let toastAutoTimer = 0;
let toastHideTimer = 0;
let toastAnnounceTimer = 0;

function clearToastTimers(): void {
  if (toastOpenRaf) {
    cancelAnimationFrame(toastOpenRaf);
    toastOpenRaf = 0;
  }
  if (toastAutoTimer) {
    window.clearTimeout(toastAutoTimer);
    toastAutoTimer = 0;
  }
  if (toastHideTimer) {
    window.clearTimeout(toastHideTimer);
    toastHideTimer = 0;
  }
  if (toastAnnounceTimer) {
    window.clearTimeout(toastAnnounceTimer);
    toastAnnounceTimer = 0;
  }
}

function announceToastStatus(message: string): void {
  const status = document.getElementById('toast-status');
  if (!status) return;
  status.textContent = '';
  toastAnnounceTimer = window.setTimeout(() => {
    toastAnnounceTimer = 0;
    status.textContent = message;
  }, 20);
}

function hideToast(): void {
  clearToastTimers();
  const toast = document.getElementById('app-toast');
  if (!toast) return;
  toast.classList.remove('visible');
  toastHideTimer = window.setTimeout(() => {
    toastHideTimer = 0;
    toast.classList.remove('visible');
    toast.hidden = true;
  }, TOAST_FADE_MS);
}

function ensureToast(): { toast: HTMLDivElement; msgEl: HTMLSpanElement } {
  const existing = document.getElementById('app-toast');
  if (existing instanceof HTMLDivElement) {
    const existingMsg = existing.querySelector<HTMLSpanElement>('.app-toast__msg');
    if (existingMsg) return { toast: existing, msgEl: existingMsg };
  }

  const toast = existing instanceof HTMLDivElement ? existing : document.createElement('div');
  toast.id = 'app-toast';
  toast.className = 'app-toast';
  toast.hidden = true;

  const msgEl = document.createElement('span');
  msgEl.className = 'app-toast__msg';

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'app-toast__close';
  closeBtn.setAttribute('aria-label', 'Dismiss notification');
  closeBtn.textContent = '\u00d7';
  closeBtn.addEventListener('click', hideToast);

  toast.replaceChildren(msgEl, closeBtn);
  if (!toast.isConnected) {
    document.body.append(toast);
  }
  return { toast, msgEl };
}

/** Show a non-blocking status toast above page chrome and modals, auto-hiding after 5 s. */
export function showToast(
  message: string,
  tone: 'info' | 'success' | 'warn' = 'info',
): void {
  clearToastTimers();
  const { toast, msgEl } = ensureToast();
  toast.dataset.tone = tone;
  msgEl.textContent = message;
  toast.hidden = false;
  announceToastStatus(message);

  // Double-rAF commits toast.hidden = false before adding .visible with zero forced reflow.
  toastOpenRaf = requestAnimationFrame(() => {
    toastOpenRaf = requestAnimationFrame(() => {
      toastOpenRaf = 0;
      toast.classList.add('visible');
    });
  });

  toastAutoTimer = window.setTimeout(() => {
    toastAutoTimer = 0;
    hideToast();
  }, TOAST_AUTO_HIDE_MS);
}

/* ---------------------------------------------------------------------------
   Unified overlay state (single source of truth for flyout, modals, lightbox)
--------------------------------------------------------------------------- */

/** Keep body.overlay-open, body.modal-scroll-lock, and background inert state in sync
 *  across the flyout drawer, all modal dialogs, and the image lightbox. */
export function syncOverlayOpen(): void {
  const flyout = document.getElementById('flyout-menu');
  const flyoutOpen = flyout?.classList.contains('open') ?? false;
  const modalOpen =
    document.querySelector('.modal-overlay[data-open="1"], .modal-overlay.visible') !== null;
  const lightboxOpen =
    document.querySelector('#image-overlay[data-open="1"], #image-overlay.active') !== null;
  const modalOrLightboxOpen = modalOpen || lightboxOpen;
  const anyOpen = flyoutOpen || modalOrLightboxOpen;

  document.body.classList.toggle('overlay-open', anyOpen);
  document.body.classList.toggle('modal-scroll-lock', modalOrLightboxOpen);

  const backgroundNodes: Array<Element | null> = [
    document.querySelector('.site-header'),
    document.getElementById('main-content'),
    document.getElementById('menu-btn'),
    document.getElementById('prompt-stack'),
  ];
  for (const node of backgroundNodes) {
    if (node instanceof HTMLElement) {
      node.inert = modalOrLightboxOpen;
    }
  }
  if (flyout instanceof HTMLElement) {
    flyout.inert = !flyoutOpen || modalOrLightboxOpen;
  }
}

function setMenuState(flyout: HTMLElement, menuBtn: HTMLButtonElement, open: boolean): void {
  flyout.classList.toggle('open', open);
  flyout.inert = !open;
  menuBtn.setAttribute('aria-expanded', String(open));
  menuBtn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  syncOverlayOpen();
}

/** Close #flyout-menu if open, restore focus to #menu-btn, and return true if it was open. */
export function closeFlyout(): boolean {
  const flyout = document.getElementById('flyout-menu');
  const menuBtn = document.getElementById('menu-btn');
  if (!(flyout instanceof HTMLElement) || !(menuBtn instanceof HTMLButtonElement)) return false;
  if (!flyout.classList.contains('open')) return false;
  setMenuState(flyout, menuBtn, false);
  menuBtn.focus({ preventScroll: true });
  return true;
}

/* ---------------------------------------------------------------------------
   Back-to-top and touch swipe gestures
--------------------------------------------------------------------------- */

function setupBackToTop(): void {
  const backToTop = document.getElementById('back-to-top');
  if (!(backToTop instanceof HTMLButtonElement)) return;

  const syncVisibility = (): void => {
    const visible = window.scrollY > 300;
    backToTop.classList.toggle('visible', visible);
    backToTop.inert = !visible;
  };

  // Defer initial scrollY read to the next frame so startup triggers zero forced reflow.
  let ticking = true;
  requestAnimationFrame(() => {
    syncVisibility();
    ticking = false;
  });
  window.addEventListener(
    'scroll',
    () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        syncVisibility();
        ticking = false;
      });
    },
    { passive: true },
  );

  // Defer scroll behaviour to CSS so prefers-reduced-motion: reduce is respected.
  backToTop.addEventListener('click', () => window.scrollTo({ top: 0 }));
}

function findTouch(list: TouchList, id: number): Touch | null {
  for (let i = 0; i < list.length; i += 1) {
    const touch = list.item(i);
    if (touch && touch.identifier === id) return touch;
  }
  return null;
}

interface SwipeState {
  activeTouchId: number | null;
  startX: number | null;
  startY: number | null;
  axisLocked: 'none' | 'x';
  target: HTMLElement | 'menu' | null;
}

type AxisDecision = 'lock-x' | 'cancel' | 'wait';

function classifySwipeAxis(diffX: number, diffY: number): AxisDecision {
  const absX = Math.abs(diffX);
  const absY = Math.abs(diffY);
  if (diffX > 0 && absX > 10 && absX > absY * 1.5) return 'lock-x';
  if (absY > 10 && absY >= absX) return 'cancel';
  if (diffX < -10 && absX > absY * 1.5) return 'cancel';
  return 'wait';
}

function resolveSwipeTarget(
  touch: Touch,
  eventTarget: EventTarget | null,
  flyout: HTMLElement,
): HTMLElement | 'menu' | null {
  if (!(eventTarget instanceof Element)) return null;
  const prompt = eventTarget.closest<HTMLElement>('.auto-prompt');
  if (prompt && prompt.dataset.dismissing !== '1') return prompt;
  const inEdgeZone = touch.clientX >= 16 && touch.clientX < 44;
  if (
    inEdgeZone &&
    !document.body.classList.contains('overlay-open') &&
    !flyout.classList.contains('open')
  ) {
    return 'menu';
  }
  return null;
}

function applySwipeDrag(
  target: HTMLElement | 'menu',
  flyout: HTMLElement,
  diffX: number,
  e: TouchEvent,
): boolean {
  if (diffX <= 0) {
    (target === 'menu' ? flyout : target).style.transform = '';
    return true;
  }
  if (target === 'menu') {
    if (flyout.classList.contains('open') || document.body.classList.contains('overlay-open')) {
      return false;
    }
    if (!e.cancelable) return false;
    e.preventDefault();
    const progress = Math.min(diffX / 300, 1);
    flyout.style.transform = `translateX(${-105 + 105 * progress}%)`;
    return true;
  }
  if (!e.cancelable) return false;
  e.preventDefault();
  target.style.transform = `translateX(${diffX}px)`;
  return true;
}

function setupSwipes(flyout: HTMLElement, setMenu: (open: boolean) => void): void {
  const state: SwipeState = {
    activeTouchId: null,
    startX: null,
    startY: null,
    axisLocked: 'none',
    target: null,
  };

  function clearSwipe(restoreTransform: boolean): void {
    document.removeEventListener('touchmove', onTouchMove);
    const activeEl = state.target === 'menu' ? flyout : state.target;
    if (activeEl) {
      activeEl.classList.remove('swiping');
      if (restoreTransform) activeEl.style.transform = '';
    }
    state.activeTouchId = null;
    state.startX = null;
    state.startY = null;
    state.axisLocked = 'none';
    state.target = null;
  }

  // The non-passive touchmove listener is attached only while a tracked single-finger
  // swipe is active and detached immediately on vertical scroll, multi-touch, or release.
  function onTouchMove(e: TouchEvent): void {
    if (
      state.activeTouchId === null ||
      state.startX === null ||
      state.startY === null ||
      !state.target
    ) {
      return;
    }
    const touch = e.touches.length === 1 ? findTouch(e.touches, state.activeTouchId) : null;
    if (!touch) {
      clearSwipe(true);
      return;
    }

    const diffX = touch.clientX - state.startX;
    const diffY = touch.clientY - state.startY;
    if (state.axisLocked === 'none') {
      const decision = classifySwipeAxis(diffX, diffY);
      if (decision === 'cancel') clearSwipe(true);
      if (decision !== 'lock-x') return;
      state.axisLocked = 'x';
    }

    if (!applySwipeDrag(state.target, flyout, diffX, e)) {
      clearSwipe(true);
    }
  }

  document.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length !== 1) {
        if (state.activeTouchId !== null) clearSwipe(true);
        return;
      }
      const touch = e.touches[0];
      const target = resolveSwipeTarget(touch, e.target, flyout);
      if (!target) return;

      (target === 'menu' ? flyout : target).classList.add('swiping');
      state.target = target;
      state.activeTouchId = touch.identifier;
      state.startX = touch.clientX;
      state.startY = touch.clientY;
      state.axisLocked = 'none';
      document.addEventListener('touchmove', onTouchMove, { passive: false });
    },
    { passive: true },
  );

  document.addEventListener(
    'touchcancel',
    () => {
      if (state.activeTouchId !== null) clearSwipe(true);
    },
    { passive: true },
  );

  document.addEventListener(
    'touchend',
    (e) => {
      if (state.activeTouchId === null || state.startX === null || !state.target) return;
      const touch = findTouch(e.changedTouches, state.activeTouchId);
      if (!touch) return;

      const target = state.target;
      const passedThreshold = state.axisLocked === 'x' && touch.clientX - state.startX > 100;
      if (target !== 'menu' && passedThreshold) {
        clearSwipe(false);
        dismissPromptEl(target);
        return;
      }
      clearSwipe(true);
      if (target === 'menu' && passedThreshold && !document.body.classList.contains('overlay-open')) {
        setMenu(true);
      }
    },
    { passive: true },
  );
}

function setupShortcutsToggle(): void {
  const toggle = document.getElementById('shortcuts-toggle');
  if (!(toggle instanceof HTMLButtonElement)) return;

  toggle.setAttribute('aria-pressed', String(areShortcutsEnabled()));
  toggle.addEventListener('click', () => {
    const enabled = !areShortcutsEnabled();
    setShortcutsEnabled(enabled);
    toggle.setAttribute('aria-pressed', String(enabled));
    showToast(
      enabled ? 'Keyboard shortcuts enabled (/ and ?)' : 'Keyboard shortcuts disabled',
      'info',
    );
  });
}

/* ---------------------------------------------------------------------------
   Entry point & prompt dismissal
--------------------------------------------------------------------------- */

export function setupChrome(): void {
  const menuBtn = document.getElementById('menu-btn');
  const flyout = document.getElementById('flyout-menu');
  const faqLink = document.getElementById('faq-link');
  const executorModal = document.getElementById('executor-modal');

  if (menuBtn instanceof HTMLButtonElement && flyout instanceof HTMLElement) {
    const setMenu = (open: boolean): void => setMenuState(flyout, menuBtn, open);

    // Ensure closed drawer starts non-focusable and non-interactive for AT.
    setMenu(flyout.classList.contains('open'));

    menuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      setMenu(!flyout.classList.contains('open'));
    });

    const closeOnOutsideTarget = (target: EventTarget | null): void => {
      if (!flyout.classList.contains('open')) return;
      if (target instanceof Node && (flyout.contains(target) || menuBtn.contains(target))) return;
      setMenu(false);
    };

    document.addEventListener('click', (e) => closeOnOutsideTarget(e.target));
    document.addEventListener(
      'touchstart',
      (e) => closeOnOutsideTarget(e.target),
      { passive: true },
    );

    if (faqLink instanceof HTMLElement && executorModal instanceof HTMLElement) {
      faqLink.addEventListener('click', (e) => {
        e.preventDefault();
        // Close the drawer first so showModal captures #menu-btn as the focus origin.
        setMenu(false);
        menuBtn.focus({ preventScroll: true });
        showModal(executorModal);
      });
    }

    setupSwipes(flyout, setMenu);
  }

  setupShortcutsToggle();
  setupBackToTop();
}

export function dismissPromptEl(el: HTMLElement): void {
  if (el.dataset.dismissing === '1') return;
  el.dataset.dismissing = '1';
  el.style.pointerEvents = 'none';
  el.querySelectorAll<HTMLButtonElement>('button').forEach((btn) => {
    btn.disabled = true;
  });
  el.classList.remove('show');
  el.style.transform = 'translateY(100px)';
  el.style.opacity = '0';
  // Schedule removal before touching storage: a blocked localStorage must not
  // leave an invisible, still-interactive prompt node behind.
  window.setTimeout(() => el.remove(), 300);
  if (el.id) markPromptDismissed(el.id);
}
