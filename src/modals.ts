import { getTopModal, hideModal, showModal } from './cards';
import { copyToClipboard } from './clipboard';
import { closeFlyout, syncOverlayOpen } from './chrome';

const EMPTY_PIXEL =
  'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';

const FOCUSABLE_SELECTOR = [
  'button:not([disabled]):not([hidden]):not([inert])',
  'a[href]:not([hidden]):not([inert])',
  'input:not([disabled]):not([hidden]):not([inert]):not([type="hidden"])',
  'select:not([disabled]):not([hidden]):not([inert])',
  'textarea:not([disabled]):not([hidden]):not([inert])',
  '[tabindex]:not([tabindex="-1"]):not([disabled]):not([hidden]):not([inert])',
].join(', ');

const SHEET_MAX_WIDTH_QUERY = '(max-width: 640px)';
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';
const SHEET_EXCLUDED_SELECTOR =
  '#script-link-display, #modal-code-content, .code-strip__pre, .image-gallery';
const SHEET_VELOCITY_WINDOW_MS = 80;
const SHEET_MIN_DT_MS = 4;
const SHEET_MAX_VELOCITY = 3.0;
const SHEET_DISMISS_DISTANCE_PX = 96;
const SHEET_FLICK_MIN_DISTANCE_PX = 24;
const SHEET_FLICK_MIN_VELOCITY = 0.5;
const SHEET_OPACITY_RANGE_PX = 320;

const manualCopyTimers = new WeakMap<HTMLButtonElement, number>();
let announceTimer = 0;

let lightboxOpenRaf = 0;
let lightboxHideTimer = 0;
let lightboxTrigger: HTMLElement | null = null;
let inertedUnderModal: HTMLElement | null = null;

function getImageOverlay(): HTMLElement | null {
  const el = document.getElementById('image-overlay');
  return el instanceof HTMLElement ? el : null;
}

function isLightboxOpen(): boolean {
  return getImageOverlay()?.dataset.open === '1';
}

function isVisibleFocusable(el: HTMLElement): boolean {
  if (el.closest('[hidden], [inert]')) return false;
  if (el.getClientRects().length === 0) return false;
  const style = getComputedStyle(el);
  return style.visibility !== 'hidden' && style.display !== 'none';
}

function getFocusables(dialog: HTMLElement): HTMLElement[] {
  return Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    isVisibleFocusable,
  );
}

function isRestorableFocusTarget(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  if (el.closest('[hidden], [inert]')) return false;
  if (el.closest('.modal-overlay:not([data-open="1"]):not(.visible)')) return false;
  return el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
}

function handleEscape(e: KeyboardEvent): void {
  // Strict top-down order: lightbox → top modal → flyout menu.
  if (isLightboxOpen()) {
    e.preventDefault();
    closeImageOverlay();
    return;
  }
  const top = getTopModal();
  if (top) {
    e.preventDefault();
    hideModal(top);
    return;
  }
  if (closeFlyout()) {
    e.preventDefault();
  }
}

function handleTabTrap(e: KeyboardEvent): void {
  const dialog = isLightboxOpen() ? getImageOverlay() : getTopModal();
  if (!dialog) return;
  const focusables = getFocusables(dialog);
  if (!focusables.length) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  if (e.shiftKey && (active === first || !dialog.contains(active))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (active === last || !dialog.contains(active))) {
    e.preventDefault();
    first.focus();
  }
}

/* ---------------------------------------------------------------------------
   Manual copy fallback inside #script-preview-modal
--------------------------------------------------------------------------- */

function announceCopyStatus(message: string): void {
  const status = document.getElementById('copy-status');
  if (!status) return;
  if (announceTimer) {
    window.clearTimeout(announceTimer);
    announceTimer = 0;
  }
  status.textContent = '';
  announceTimer = window.setTimeout(() => {
    announceTimer = 0;
    status.textContent = message;
  }, 20);
}

function setManualCopyLabel(btn: HTMLButtonElement, label: string): void {
  const labelSpan = btn.querySelector<HTMLElement>('.btn__label');
  if (labelSpan) {
    labelSpan.textContent = label;
  } else {
    btn.textContent = label;
  }
}

function selectElementText(el: HTMLElement): void {
  try {
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = window.getSelection();
    if (selection) {
      selection.removeAllRanges();
      selection.addRange(range);
    }
    el.focus({ preventScroll: true });
  } catch {
    /* selection unavailable */
  }
}

function emitManualCopyFeedback(btn: HTMLButtonElement): void {
  // Read geometry BEFORE mutating classes to avoid forced synchronous layout.
  const r = btn.getBoundingClientRect();
  try {
    navigator.vibrate?.(10);
  } catch {
    /* vibration unavailable or blocked by permission policy */
  }
  window.dispatchEvent(
    new CustomEvent('xlam:copy-pulse', {
      detail: {
        x: r.left + r.width * 0.5,
        y: r.top + r.height * 0.5,
        source: 'manual',
      },
    }),
  );
}

function setupManualCopy(): void {
  const manualCopyBtn = document.getElementById('manual-copy-btn');
  const display = document.getElementById('script-link-display');
  if (!(manualCopyBtn instanceof HTMLButtonElement) || !(display instanceof HTMLElement)) return;

  if (!manualCopyBtn.querySelector('.btn__label')) {
    const span = document.createElement('span');
    span.className = 'btn__label';
    span.textContent = manualCopyBtn.textContent?.trim() || manualCopyBtn.dataset.label || 'Copy again';
    manualCopyBtn.replaceChildren(span);
  }

  manualCopyBtn.addEventListener('click', async () => {
    const text = display.textContent ?? '';
    if (!text) return;

    const prior = manualCopyTimers.get(manualCopyBtn);
    if (prior !== undefined) {
      window.clearTimeout(prior);
      manualCopyTimers.delete(manualCopyBtn);
    }
    manualCopyBtn.classList.remove('copied');

    const ok = await copyToClipboard(text);
    if (ok) {
      emitManualCopyFeedback(manualCopyBtn);
      manualCopyBtn.classList.add('copied');
      setManualCopyLabel(manualCopyBtn, 'Copied');
      announceCopyStatus('Script copied to clipboard.');
      const defaultLabel = manualCopyBtn.dataset.label ?? 'Copy again';
      manualCopyTimers.set(
        manualCopyBtn,
        window.setTimeout(() => {
          manualCopyBtn.classList.remove('copied');
          setManualCopyLabel(manualCopyBtn, defaultLabel);
          manualCopyTimers.delete(manualCopyBtn);
        }, 2000),
      );
    } else {
      selectElementText(display);
      announceCopyStatus('Selected — press Ctrl+C or tap Copy');
    }
  });
}

/* ---------------------------------------------------------------------------
   Image lightbox
--------------------------------------------------------------------------- */

function cancelLightboxPending(): void {
  if (lightboxOpenRaf) {
    cancelAnimationFrame(lightboxOpenRaf);
    lightboxOpenRaf = 0;
  }
  if (lightboxHideTimer) {
    window.clearTimeout(lightboxHideTimer);
    lightboxHideTimer = 0;
  }
}

function releaseInertedUnderModal(): void {
  if (!inertedUnderModal) return;
  const modal = inertedUnderModal;
  inertedUnderModal = null;
  if (modal === getTopModal() && modal.dataset.open === '1') {
    modal.inert = false;
  }
}

function closeImageOverlay(): void {
  const overlay = getImageOverlay();
  if (!overlay) return;
  if (overlay.dataset.open !== '1' && !overlay.classList.contains('active')) return;

  cancelLightboxPending();
  overlay.removeAttribute('data-open');
  overlay.classList.remove('active');
  releaseInertedUnderModal();
  syncOverlayOpen();

  const trigger = lightboxTrigger;
  lightboxTrigger = null;
  if (trigger && isRestorableFocusTarget(trigger)) {
    trigger.focus({ preventScroll: true });
  } else {
    const fallback = getTopModal()?.querySelector<HTMLElement>('.close-modal');
    if (fallback && isRestorableFocusTarget(fallback)) {
      fallback.focus({ preventScroll: true });
    }
  }

  lightboxHideTimer = window.setTimeout(() => {
    lightboxHideTimer = 0;
    overlay.classList.remove('active');
    overlay.hidden = true;
    const enlarged = document.getElementById('enlarged-image');
    if (enlarged instanceof HTMLImageElement) {
      enlarged.onerror = null;
      enlarged.src = EMPTY_PIXEL;
      enlarged.alt = 'Enlarged preview';
    }
    syncOverlayOpen();
  }, 300);
}

function openImageOverlay(src: string, alt: string, trigger: HTMLElement | null): void {
  const overlay = getImageOverlay();
  const enlarged = document.getElementById('enlarged-image');
  if (!overlay || !(enlarged instanceof HTMLImageElement)) return;

  cancelLightboxPending();
  lightboxTrigger = trigger;

  const under = getTopModal();
  if (inertedUnderModal && inertedUnderModal !== under) {
    releaseInertedUnderModal();
  }
  if (under) {
    under.inert = true;
    inertedUnderModal = under;
  }

  enlarged.onerror = () => {
    enlarged.onerror = null;
    enlarged.alt = 'Preview image could not be loaded';
    enlarged.src = EMPTY_PIXEL;
  };
  enlarged.alt = alt || 'Enlarged preview';
  enlarged.src = src;

  overlay.dataset.open = '1';
  overlay.hidden = false;
  syncOverlayOpen();

  lightboxOpenRaf = requestAnimationFrame(() => {
    lightboxOpenRaf = 0;
    if (overlay.dataset.open !== '1') return;
    overlay.classList.add('active');
    syncOverlayOpen();
    overlay.querySelector<HTMLElement>('.close-overlay')?.focus({ preventScroll: true });
  });
}

function setupImageOverlay(): void {
  const overlay = getImageOverlay();
  if (!overlay) return;

  // Delegated: gallery images are re-created every time the detail modal opens.
  document.addEventListener('click', (e) => {
    if (!(e.target instanceof Element)) return;
    const container = e.target.closest<HTMLElement>('.gallery-img-container');
    const img = container?.querySelector<HTMLImageElement>('.gallery-img');
    if (!container || !img) return;
    const src = img.dataset.fullSrc || img.currentSrc || img.src;
    if (!src) return;
    const alt =
      img.alt ||
      container.getAttribute('aria-label')?.replace(/^Enlarge\s+/i, '') ||
      'Enlarged preview';
    openImageOverlay(src, alt, container);
  });

  overlay.querySelector('.close-overlay')?.addEventListener('click', closeImageOverlay);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeImageOverlay();
  });

  window.addEventListener('xlam:detail-closed', closeImageOverlay);
}

/* ---------------------------------------------------------------------------
   Mobile bottom-sheet drag-down-to-dismiss (<= 640px)
--------------------------------------------------------------------------- */

interface DragSample {
  y: number;
  t: number;
}

function findTouch(list: TouchList, id: number): Touch | null {
  for (let i = 0; i < list.length; i += 1) {
    const touch = list.item(i);
    if (touch && touch.identifier === id) return touch;
  }
  return null;
}

function hasScrolledVerticalAncestor(target: Element, stopAt: HTMLElement): boolean {
  let node: Element | null = target;
  while (node) {
    if (node.scrollHeight > node.clientHeight + 1 && node.scrollTop > 0) {
      return true;
    }
    if (node === stopAt) break;
    node = node.parentElement;
  }
  return false;
}

function computeReleaseVelocity(samples: DragSample[], now: number): number {
  const cutoff = now - SHEET_VELOCITY_WINDOW_MS;
  let firstIdx = 0;
  while (firstIdx < samples.length && samples[firstIdx].t < cutoff) {
    firstIdx += 1;
  }
  if (samples.length - firstIdx < 2) return 0;
  const first = samples[firstIdx];
  const last = samples[samples.length - 1];
  const dt = last.t - first.t;
  if (dt < SHEET_MIN_DT_MS) return 0;
  const v = (last.y - first.y) / dt;
  return Math.max(0, Math.min(SHEET_MAX_VELOCITY, v));
}

type SheetAxisDecision = 'lock' | 'abort' | 'wait';

function classifySheetDragAxis(dx: number, dy: number): SheetAxisDecision {
  if (dy > 10 && dy > Math.abs(dx) * 1.5) return 'lock';
  if (Math.abs(dx) > 10 || dy < -10) return 'abort';
  return 'wait';
}

function canStartSheetDrag(e: TouchEvent, overlay: HTMLElement, sheet: HTMLElement): boolean {
  if (!window.matchMedia(SHEET_MAX_WIDTH_QUERY).matches) return false;
  if (window.matchMedia(REDUCED_MOTION_QUERY).matches) return false;
  if (e.touches.length !== 1) return false;
  if (overlay !== getTopModal()) return false;
  if (!(e.target instanceof Element)) return false;

  const target = e.target;
  const startedOnHandle =
    Boolean(target.closest('.modal-sheet-handle, .modal-header')) &&
    !target.closest('.close-modal');

  if (!startedOnHandle && target.closest(SHEET_EXCLUDED_SELECTOR)) return false;
  if (!startedOnHandle && hasScrolledVerticalAncestor(target, sheet)) return false;
  return true;
}

function applySheetDragFrame(
  overlay: HTMLElement,
  sheet: HTMLElement,
  dy: number,
  samples: DragSample[],
): number {
  const offsetY = Math.max(0, dy);
  sheet.style.transform = `translate3d(0, ${offsetY}px, 0)`;
  overlay.style.opacity = String(Math.max(0.2, 1 - offsetY / SHEET_OPACITY_RANGE_PX));

  const now = performance.now();
  samples.push({ y: offsetY, t: now });
  const cutoff = now - SHEET_VELOCITY_WINDOW_MS;
  while (samples.length > 2 && samples[0].t < cutoff) {
    samples.shift();
  }
  return offsetY;
}

function shouldDismissSheet(offsetY: number, velocity: number): boolean {
  return (
    offsetY > SHEET_DISMISS_DISTANCE_PX ||
    (offsetY >= SHEET_FLICK_MIN_DISTANCE_PX && velocity > SHEET_FLICK_MIN_VELOCITY)
  );
}

function clearSheetInlineStyles(overlay: HTMLElement, sheet: HTMLElement): void {
  sheet.classList.remove('sheet-dragging');
  sheet.style.transform = '';
  overlay.style.opacity = '';
}

interface DismissCleanupHandle {
  cancel: () => void;
}

function scheduleDismissStyleCleanup(
  overlay: HTMLElement,
  sheet: HTMLElement,
): DismissCleanupHandle {
  let timer = 0;
  let observer: MutationObserver | null = null;

  const cancel = (): void => {
    if (timer) {
      window.clearTimeout(timer);
      timer = 0;
    }
    if (observer) {
      observer.disconnect();
      observer = null;
    }
  };

  observer = new MutationObserver(() => {
    if (overlay.dataset.open === '1') {
      cancel();
      clearSheetInlineStyles(overlay, sheet);
    }
  });
  observer.observe(overlay, { attributes: true, attributeFilter: ['data-open'] });

  timer = window.setTimeout(() => {
    cancel();
    if (overlay.dataset.open !== '1') {
      sheet.style.transform = '';
      overlay.style.opacity = '';
    }
  }, 320);

  return { cancel };
}

function setupBottomSheetDrag(overlay: HTMLElement): void {
  const content = overlay.querySelector<HTMLElement>(':scope > .modal-content');
  if (!content) return;
  const sheet: HTMLElement = content;

  let activeTouchId: number | null = null;
  let startX = 0;
  let startY = 0;
  let startTime = 0;
  let axisLocked = false;
  let lastOffsetY = 0;
  let samples: DragSample[] = [];
  let dismissCleanup: DismissCleanupHandle | null = null;

  function cancelPendingCleanup(): void {
    dismissCleanup?.cancel();
    dismissCleanup = null;
  }

  function resetTracking(): void {
    window.removeEventListener('touchmove', onTouchMove);
    window.removeEventListener('touchend', onTouchEnd);
    window.removeEventListener('touchcancel', onTouchCancel);
    activeTouchId = null;
    axisLocked = false;
    lastOffsetY = 0;
    samples = [];
  }

  function springBack(): void {
    resetTracking();
    clearSheetInlineStyles(overlay, sheet);
  }

  function abortOrSpringBack(): void {
    if (axisLocked) springBack();
    else resetTracking();
  }

  function onTouchMove(e: TouchEvent): void {
    if (activeTouchId === null) {
      resetTracking();
      return;
    }
    const touch = e.touches.length === 1 ? findTouch(e.touches, activeTouchId) : null;
    if (!touch || overlay !== getTopModal()) {
      abortOrSpringBack();
      return;
    }

    const dx = touch.clientX - startX;
    const dy = touch.clientY - startY;

    if (!axisLocked) {
      const decision = classifySheetDragAxis(dx, dy);
      if (decision === 'abort') resetTracking();
      if (decision !== 'lock') return;
      axisLocked = true;
      sheet.classList.add('sheet-dragging');
      samples = [{ y: 0, t: startTime }];
    }

    if (!e.cancelable) {
      abortOrSpringBack();
      return;
    }
    e.preventDefault();
    lastOffsetY = applySheetDragFrame(overlay, sheet, dy, samples);
  }

  function onTouchCancel(): void {
    abortOrSpringBack();
  }

  function onTouchEnd(e: TouchEvent): void {
    if (activeTouchId === null) return;
    if (!findTouch(e.changedTouches, activeTouchId)) return;
    if (!axisLocked) {
      resetTracking();
      return;
    }

    const releaseOffsetY = lastOffsetY;
    const velocity = computeReleaseVelocity(samples, performance.now());
    if (!shouldDismissSheet(releaseOffsetY, velocity)) {
      springBack();
      return;
    }

    resetTracking();
    sheet.classList.remove('sheet-dragging');
    sheet.style.transform = 'translate3d(0, 100%, 0)';
    overlay.style.opacity = '';
    hideModal(overlay);
    cancelPendingCleanup();
    dismissCleanup = scheduleDismissStyleCleanup(overlay, sheet);
  }

  sheet.addEventListener(
    'touchstart',
    (e) => {
      if (activeTouchId !== null) {
        abortOrSpringBack();
        return;
      }
      if (!canStartSheetDrag(e, overlay, sheet)) return;

      cancelPendingCleanup();
      const touch = e.touches[0];
      activeTouchId = touch.identifier;
      startX = touch.clientX;
      startY = touch.clientY;
      startTime = performance.now();
      axisLocked = false;
      lastOffsetY = 0;
      samples = [];

      window.addEventListener('touchmove', onTouchMove, { passive: false });
      window.addEventListener('touchend', onTouchEnd, { passive: true });
      window.addEventListener('touchcancel', onTouchCancel, { passive: true });
    },
    { passive: true },
  );
}

/** Wires up every modal overlay, the image lightbox, and shared close behaviour. */
export function setupModals(): void {
  document.querySelectorAll<HTMLElement>('.modal-overlay').forEach((overlay) => {
    overlay
      .querySelector<HTMLButtonElement>('.close-modal')
      ?.addEventListener('click', () => hideModal(overlay));
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) hideModal(overlay);
    });
    setupBottomSheetDrag(overlay);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') handleEscape(e);
    else if (e.key === 'Tab') handleTabTrap(e);
  });

  setupManualCopy();

  const placard = document.getElementById('free-pet-placard');
  const petModal = document.getElementById('pet-modal');
  if (placard instanceof HTMLElement && petModal instanceof HTMLElement) {
    placard.addEventListener('click', () => showModal(petModal));
  }

  setupImageOverlay();
}
