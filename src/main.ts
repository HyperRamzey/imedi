import './styles.css';
import './logo-glitch';
import { runBootSequence } from './boot';
import { renderCards, setupSearch } from './cards';
import { setupModals } from './modals';
import { setupChrome } from './chrome';
import { setupPwa, scheduleAutoPrompts } from './pwa';
import { startSmoke } from './smoke';
import { startConstellation } from './constellation';
import { setupReveal, setupCardEntry, setupCardTilt, setupRipple } from './reveal';
import { logError } from './logger';

const isTouch = window.matchMedia('(hover: none) and (pointer: coarse)').matches;

function enableCustomCursor(): void {
  if (isTouch) return;
  const cursor = document.getElementById('custom-cursor');
  if (!cursor) return;
  document.body.classList.add('custom-cursor-enabled');
  cursor.classList.add('active');
  document.addEventListener('mousemove', (e) => {
    // translate3d keeps cursor movement on the compositor thread
    cursor.style.transform = `translate3d(${e.clientX}px, ${e.clientY}px, 0) translate(-50%, -50%)`;
  }, { passive: true });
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
  // Boot first so content is visible even if everything below throws.
  safely('boot', () => {
    runBootSequence(() => safely('auto prompts', scheduleAutoPrompts));
  });

  safely('cards', renderCards);
  safely('search', setupSearch);
  safely('modals', setupModals);
  safely('chrome', setupChrome);
  safely('pwa', setupPwa);

  const smokeCanvas = document.getElementById('smoke-canvas');
  if (smokeCanvas instanceof HTMLCanvasElement) {
    safely('smoke', () => startSmoke(smokeCanvas));
  }
  const starCanvas = document.getElementById('star-constellation');
  if (starCanvas instanceof HTMLCanvasElement) {
    safely('constellation', () => startConstellation(starCanvas));
  }

  // Entry must be set up before reveal so the above-fold cards are excluded
  // from the .reveal-pending gate (M9).
  safely('card entry', setupCardEntry);
  safely('reveal', setupReveal);
  safely('tilt', setupCardTilt);
  safely('ripple', setupRipple);
  safely('custom cursor', enableCustomCursor);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
