import './styles.css';
import { startLogoGlitch } from './logo-glitch';
import { runBootSequence } from './boot';
import { renderCards, setupSearch } from './cards';
import { setupModals } from './modals';
import { setupChrome } from './chrome';
import { setupPwa, scheduleAutoPrompts } from './pwa';
import { startSmoke } from './smoke';
import { startConstellation } from './constellation';
import { setupReveal, setupCardEntry, setupCardTilt, setupRipple } from './reveal';
import { logError } from './logger';

const TEXT_CURSOR_SELECTOR = 'input, textarea, select, pre';
const INTERACTIVE_SELECTOR = 'a, button, [role="button"]';

function enableCustomCursor(): () => void {
  const cursor = document.getElementById('custom-cursor');
  if (!cursor) return () => {};

  const fineMql = window.matchMedia('(hover: hover) and (pointer: fine)');
  const reducedMql = window.matchMedia('(prefers-reduced-motion: reduce)');
  const forcedColorsMql = window.matchMedia('(forced-colors: active)');

  const isEligible = (): boolean =>
    fineMql.matches && !reducedMql.matches && !forcedColorsMql.matches;

  let enabled = false;
  let raf = 0;
  let x = 0;
  let y = 0;
  let visible = false;
  let hovering = false;

  const hideCursor = (): void => {
    visible = false;
    hovering = false;
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
    cursor.classList.remove('active', 'hovering');
  };

  const flush = (): void => {
    raf = 0;
    if (!enabled) return;
    // translate3d keeps cursor movement on the compositor thread
    cursor.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%)`;
    cursor.classList.toggle('active', visible);
    cursor.classList.toggle('hovering', visible && hovering);
  };

  const onPointerMove = (e: PointerEvent): void => {
    if (!enabled) return;
    if (e.pointerType === 'touch') {
      if (visible) hideCursor();
      return;
    }
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest(TEXT_CURSOR_SELECTOR)) {
      hideCursor();
      return;
    }
    x = e.clientX;
    y = e.clientY;
    visible = true;
    hovering = Boolean(target?.closest(INTERACTIVE_SELECTOR));
    if (!raf) raf = requestAnimationFrame(flush);
  };

  const attach = (): void => {
    if (enabled) return;
    enabled = true;
    document.body.classList.add('custom-cursor-enabled');
    document.addEventListener('pointermove', onPointerMove, { passive: true });
    document.documentElement.addEventListener('pointerleave', hideCursor, { passive: true });
    window.addEventListener('blur', hideCursor);
  };

  const detach = (): void => {
    if (!enabled) return;
    enabled = false;
    hideCursor();
    document.body.classList.remove('custom-cursor-enabled');
    document.removeEventListener('pointermove', onPointerMove);
    document.documentElement.removeEventListener('pointerleave', hideCursor);
    window.removeEventListener('blur', hideCursor);
  };

  const sync = (): void => {
    if (isEligible()) {
      attach();
    } else {
      detach();
    }
  };

  fineMql.addEventListener('change', sync);
  reducedMql.addEventListener('change', sync);
  forcedColorsMql.addEventListener('change', sync);
  sync();

  return () => {
    detach();
    fineMql.removeEventListener('change', sync);
    reducedMql.removeEventListener('change', sync);
    forcedColorsMql.removeEventListener('change', sync);
  };
}

/**
 * Run one setup step in isolation. A throw in any single system (missing
 * element, blocked storage, unavailable canvas context) must not cancel the
 * others — and must never leave the page stuck on the boot screens (F20).
 */
function safely(label: string, setup: () => void): void {
  try {
    setup();
  } catch (err) {
    logError('Main', '%s setup failed', label, err);
  }
}

function init(): void {
  const disposers: Array<() => void> = [];
  let mainReady = false;

  // Boot first so content is visible even if everything below throws.
  safely('boot', () => {
    runBootSequence(() => {
      mainReady = true;
    });
  });

  safely('cards', renderCards);
  safely('search', setupSearch);
  safely('modals', setupModals);
  safely('chrome', setupChrome);
  safely('pwa', setupPwa);

  if (mainReady) {
    safely('auto prompts', scheduleAutoPrompts);
  }

  const smokeCanvas = document.getElementById('smoke-canvas');
  if (smokeCanvas instanceof HTMLCanvasElement) {
    safely('smoke', () => {
      disposers.push(startSmoke(smokeCanvas));
    });
  }

  // Entry must be set up before reveal so the above-fold cards are excluded
  // from the .reveal-pending gate (M9).
  safely('card entry', setupCardEntry);
  safely('reveal', setupReveal);
  safely('tilt', setupCardTilt);
  safely('ripple', setupRipple);
  safely('logo glitch', () => {
    disposers.push(startLogoGlitch());
  });
  safely('custom cursor', () => {
    disposers.push(enableCustomCursor());
  });

  // Defer constellation canvas setup until after first paint so FCP/LCP
  // commit unblocked while stars still appear within the first ~16–50ms.
  const starCanvas = document.getElementById('star-constellation');
  if (starCanvas instanceof HTMLCanvasElement) {
    let disposed = false;
    let cancelDeferred: (() => void) | null = null;
    let stopConstellation: (() => void) | null = null;

    const mountConstellation = (): void => {
      cancelDeferred = null;
      if (disposed) return;
      safely('constellation', () => {
        stopConstellation = startConstellation(starCanvas);
      });
    };

    const rafId = requestAnimationFrame(() => {
      const timerId = window.setTimeout(mountConstellation, 0);
      cancelDeferred = () => window.clearTimeout(timerId);
    });
    cancelDeferred = () => cancelAnimationFrame(rafId);

    disposers.push(() => {
      disposed = true;
      cancelDeferred?.();
      cancelDeferred = null;
      stopConstellation?.();
      stopConstellation = null;
    });
  }

  // Dispose GPU/timer resources on unload while keeping bfcache restore intact.
  window.addEventListener('pagehide', (e) => {
    if (e.persisted) return;
    while (disposers.length > 0) {
      const dispose = disposers.pop();
      if (dispose) safely('dispose', dispose);
    }
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
