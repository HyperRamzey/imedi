import { hideModal, showModal } from './cards';
import { copyToClipboard } from './clipboard';
import { syncOverlayOpen } from './chrome';

/** Wires up every modal overlay, the image lightbox, and shared close behaviour. */
export function setupModals(): void {
  document.querySelectorAll<HTMLElement>('.modal-overlay').forEach((overlay) => {
    overlay.querySelector<HTMLButtonElement>('.close-modal')?.addEventListener('click', () => hideModal(overlay));
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) hideModal(overlay);
    });
  });

  watchModalStack();

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    // Close only the topmost layer: the lightbox if it is up, otherwise the
    // most recently opened dialog. hideModal() rewinds ?s= for the detail
    // modal only, so a stacked preview cannot consume the detail's entry (F2).
    if (imageOverlay().classList.contains('active')) {
      closeImageOverlay();
      return;
    }
    const top = topModal();
    if (top) hideModal(top);
  });

  // Trap Tab focus inside the topmost layer, including the image lightbox (F3a).
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const dialog = imageOverlay().classList.contains('active') ? imageOverlay() : topModal();
    if (!dialog) return;
    const focusables = dialog.querySelectorAll<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
    );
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
  });

  // "Copy Again" inside the preview modal
  const manualCopyBtn = document.getElementById('manual-copy-btn') as HTMLButtonElement;
  const display = document.getElementById('script-link-display') as HTMLPreElement;
  manualCopyBtn.addEventListener('click', async () => {
    const text = display.textContent;
    if (text && (await copyToClipboard(text))) {
      manualCopyBtn.textContent = 'Copied';
      window.setTimeout(() => {
        manualCopyBtn.textContent = manualCopyBtn.dataset.label ?? 'Copy again';
      }, 2000);
    }
  });

  // Free pet placard
  const placard = document.getElementById('free-pet-placard') as HTMLButtonElement;
  const petModal = document.getElementById('pet-modal') as HTMLElement;
  placard.addEventListener('click', () => showModal(petModal));

  setupImageOverlay();
}

/* ---------------------------------------------------------------------------
   Modal stack: dialogs can stack (detail → preview, detail → changelog), so
   Escape and the Tab trap must target the most recently opened visible layer,
   not the first overlay in document order.
--------------------------------------------------------------------------- */

const modalStack: HTMLElement[] = [];

function overlays(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.modal-overlay'));
}

function refreshModalStack(): void {
  const visible = new Set(overlays().filter((el) => el.classList.contains('visible')));
  for (const el of visible) {
    if (!modalStack.includes(el)) modalStack.push(el);
  }
  for (let i = modalStack.length - 1; i >= 0; i -= 1) {
    if (!visible.has(modalStack[i])) modalStack.splice(i, 1);
  }
}

function topModal(): HTMLElement | null {
  refreshModalStack();
  return modalStack[modalStack.length - 1] ?? null;
}

function watchModalStack(): void {
  const observer = new MutationObserver(() => refreshModalStack());
  overlays().forEach((overlay) => {
    observer.observe(overlay, { attributes: true, attributeFilter: ['class', 'hidden'] });
  });
  refreshModalStack();
}

/* ---------------------------------------------------------------------------
   Image lightbox
--------------------------------------------------------------------------- */

const imageOverlay = (): HTMLElement => document.getElementById('image-overlay') as HTMLElement;

let hideTimer = 0;

/** Single owner of the page scroll lock, so the open and close paths cannot
 *  disagree after a rapid close → reopen (F7). */
function setScrollLock(locked: boolean): void {
  document.body.style.overflow = locked ? 'hidden' : '';
}

function closeImageOverlay(): void {
  const overlay = imageOverlay();
  if (!overlay.classList.contains('active')) return;
  overlay.classList.remove('active');
  setScrollLock(false);
  syncOverlayOpen();
  window.clearTimeout(hideTimer);
  hideTimer = window.setTimeout(() => {
    overlay.hidden = true;
  }, 300);
}

function openImageOverlay(src: string): void {
  const overlay = imageOverlay();
  const enlarged = document.getElementById('enlarged-image') as HTMLImageElement;
  // Cancel a pending hide from a previous close within the 300 ms fade;
  // otherwise the stale timer hides the newly opened image (F7).
  window.clearTimeout(hideTimer);
  enlarged.src = src;
  overlay.hidden = false;
  requestAnimationFrame(() => overlay.classList.add('active'));
  setScrollLock(true);
  syncOverlayOpen();
}

function setupImageOverlay(): void {
  const overlay = imageOverlay();

  // Delegated: gallery images are re-created every time the detail modal
  // opens, so a static querySelectorAll at init would never match them.
  document.addEventListener('click', (e) => {
    const container = (e.target as HTMLElement).closest<HTMLElement>('.gallery-img-container');
    const img = container?.querySelector<HTMLImageElement>('.gallery-img');
    if (!img) return;
    openImageOverlay(img.src);
  });

  overlay.querySelector('.close-overlay')?.addEventListener('click', closeImageOverlay);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeImageOverlay();
  });
}
