/**
 * Diegetic glitch effect on the header wordmark and bottle indicator:
 *  - immediate 380ms burst on xlam:copy-pulse (script copied)
 *  - hover-reactive burst on .site-header__brand pointerenter (1200ms cooldown)
 *  - subtle idle burst every 10–20s (45% chance)
 *
 * Fine-pointer only (the glitch animates clip-path/text-shadow, a paint-heavy
 * burst on phones), honours live prefers-reduced-motion changes, and pauses
 * cleanly whenever the tab is hidden or an overlay is open.
 */

const BURST_MS = 380;
const HOVER_COOLDOWN_MS = 1200;
const IDLE_MIN_MS = 10_000;
const IDLE_SPAN_MS = 10_000;
const IDLE_CHANCE = 0.45;

export function startLogoGlitch(): () => void {
  const fineMql = window.matchMedia('(hover: hover) and (pointer: fine)');
  if (!fineMql.matches) return () => {};

  const found = document.querySelector<HTMLElement>('.lamhub-text');
  if (!found) return () => {};
  const el: HTMLElement = found;
  const bottle = document.getElementById('logo-bottle');
  const brand = document.querySelector<HTMLElement>('.site-header__brand');

  const reducedMql = window.matchMedia('(prefers-reduced-motion: reduce)');
  let timer = 0;
  let hideTimer = 0;
  let lastBurstAt = -HOVER_COOLDOWN_MS;
  let disposed = false;

  function isPaused(): boolean {
    return (
      disposed ||
      reducedMql.matches ||
      !fineMql.matches ||
      document.hidden ||
      document.body.classList.contains('overlay-open')
    );
  }

  function stop(): void {
    if (timer) {
      window.clearTimeout(timer);
      timer = 0;
    }
    if (hideTimer) {
      window.clearTimeout(hideTimer);
      hideTimer = 0;
    }
    el.classList.remove('glitching');
    bottle?.classList.remove('brand-surge');
  }

  function triggerBurst(force = false): void {
    if (isPaused()) return;
    const now = performance.now();
    if (!force && now - lastBurstAt < HOVER_COOLDOWN_MS) return;
    lastBurstAt = now;
    el.classList.add('glitching');
    bottle?.classList.add('brand-surge');
    if (hideTimer) window.clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => {
      hideTimer = 0;
      el.classList.remove('glitching');
      bottle?.classList.remove('brand-surge');
    }, BURST_MS);
  }

  function schedule(): void {
    if (timer || isPaused()) return;
    timer = window.setTimeout(() => {
      timer = 0;
      if (isPaused()) {
        stop();
        return;
      }
      if (Math.random() < IDLE_CHANCE) {
        triggerBurst(false);
      }
      schedule();
    }, IDLE_MIN_MS + Math.random() * IDLE_SPAN_MS);
  }

  function sync(): void {
    if (isPaused()) {
      stop();
    } else {
      schedule();
    }
  }

  const onCopyPulse = (): void => {
    triggerBurst(true);
  };

  const onBrandEnter = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') return;
    triggerBurst(false);
  };

  const overlayObserver = new MutationObserver(sync);
  overlayObserver.observe(document.body, {
    attributes: true,
    attributeFilter: ['class'],
  });

  window.addEventListener('xlam:copy-pulse', onCopyPulse);
  brand?.addEventListener('pointerenter', onBrandEnter, { passive: true });
  document.addEventListener('visibilitychange', sync);
  reducedMql.addEventListener('change', sync);
  fineMql.addEventListener('change', sync);

  sync();

  return () => {
    disposed = true;
    stop();
    overlayObserver.disconnect();
    window.removeEventListener('xlam:copy-pulse', onCopyPulse);
    brand?.removeEventListener('pointerenter', onBrandEnter);
    document.removeEventListener('visibilitychange', sync);
    reducedMql.removeEventListener('change', sync);
    fineMql.removeEventListener('change', sync);
  };
}
