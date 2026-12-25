/**
 * Lightweight interaction polish, all transform/opacity only:
 *  - above-the-fold cards (6 desktop / 3 mobile, zero layout read) play a brief
 *    opacity-1 translateY entrance via .card-entering settling within 220ms;
 *    below-fold cards use IntersectionObserver
 *  - desktop 3D card tilt + cursor-tracking phosphor sheen (--mx/--my, single
 *    rAF, read-before-write bounds, clamped, no lift)
 *  - button ripple on click (single delegated listener, CSS-animated)
 * Every piece honours live prefers-reduced-motion changes and fine-pointer checks.
 */
import { log, logWarn } from './logger';

const reducedMql = window.matchMedia('(prefers-reduced-motion: reduce)');
const fineMql = window.matchMedia('(hover: hover) and (pointer: fine)');

/**
 * Cards that were inside the viewport when the entry pipeline ran. They are
 * excluded from .reveal-pending in setupReveal() so above-fold cards never
 * flash hidden or cancel their entrance animation.
 */
const aboveFold = new WeakSet<HTMLElement>();

export function setupCardEntry(): void {
  log('Reveal', 'setting up card entry listeners');
  const cards = Array.from(document.querySelectorAll<HTMLElement>('.script-card'));

  if (reducedMql.matches) {
    cards.forEach((card) => {
      aboveFold.add(card);
      card.classList.add('entered');
    });
    return;
  }

  // Pick initial above-fold count via non-layout media query (zero forced reflow).
  const immediateCount = window.matchMedia('(min-width: 720px)').matches ? 6 : 3;
  const visibleEntries: HTMLElement[] = [];
  for (const card of cards) {
    if (card.hidden) continue;
    if (visibleEntries.length >= immediateCount) break;
    aboveFold.add(card);
    visibleEntries.push(card);
  }

  const activeSettles = new Set<() => void>();
  let onReducedChange: ((e: MediaQueryListEvent) => void) | null = null;

  for (const card of visibleEntries) {
    card.classList.add('card-entering', 'is-animating');
    let settled = false;
    let fallbackTimer = 0;

    const settle = (): void => {
      if (settled) return;
      settled = true;
      activeSettles.delete(settle);
      if (fallbackTimer) {
        window.clearTimeout(fallbackTimer);
        fallbackTimer = 0;
      }
      card.removeEventListener('animationend', onAnimDone);
      card.removeEventListener('animationcancel', onAnimDone);
      card.classList.remove('card-entering', 'is-animating');
      card.classList.add('entered');
      if (activeSettles.size === 0 && onReducedChange) {
        reducedMql.removeEventListener('change', onReducedChange);
        onReducedChange = null;
      }
    };

    const onAnimDone = (e: AnimationEvent): void => {
      if (e.target === card) settle();
    };

    activeSettles.add(settle);
    card.addEventListener('animationend', onAnimDone);
    card.addEventListener('animationcancel', onAnimDone);
    fallbackTimer = window.setTimeout(settle, 220);
  }

  if (activeSettles.size > 0) {
    onReducedChange = (e: MediaQueryListEvent): void => {
      if (!e.matches) return;
      for (const settle of activeSettles) settle();
    };
    reducedMql.addEventListener('change', onReducedChange);
  }
}

export function setupReveal(): void {
  const targets = Array.from(document.querySelectorAll<HTMLElement>('.script-card, footer'))
    .filter((el) => !aboveFold.has(el));

  if (reducedMql.matches) {
    log('Reveal', 'skipped: prefers-reduced-motion enabled');
    targets.forEach((el) => {
      if (el.classList.contains('script-card')) el.classList.add('entered');
    });
    return;
  }

  if (!('IntersectionObserver' in window)) {
    logWarn('Reveal', 'IntersectionObserver not available');
    targets.forEach((el) => {
      if (el.classList.contains('script-card')) el.classList.add('entered');
    });
    return;
  }

  log('Reveal', 'setting up scroll reveal');

  const settleRevealedCard = (el: HTMLElement): void => {
    let done = false;
    let timer = 0;
    const finish = (): void => {
      if (done) return;
      done = true;
      if (timer) {
        window.clearTimeout(timer);
        timer = 0;
      }
      el.removeEventListener('transitionend', onEnd);
      el.removeEventListener('transitioncancel', onEnd);
      el.classList.add('entered');
    };
    const onEnd = (e: TransitionEvent): void => {
      if (e.target === el && e.propertyName === 'transform') finish();
    };
    el.addEventListener('transitionend', onEnd);
    el.addEventListener('transitioncancel', onEnd);
    timer = window.setTimeout(finish, 500);
  };

  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const el = entry.target as HTMLElement;
        log('Reveal', 'element revealed: %s', el.tagName);
        el.classList.remove('reveal-pending');
        el.classList.add('revealed');
        io.unobserve(el);
        if (el.classList.contains('script-card')) {
          settleRevealedCard(el);
        }
      }
    },
    { rootMargin: '0px 0px -8% 0px', threshold: 0.05 },
  );

  targets.forEach((el) => {
    el.classList.add('reveal-pending');
    io.observe(el);
  });

  const onReducedChange = (e: MediaQueryListEvent): void => {
    if (!e.matches) return;
    io.disconnect();
    targets.forEach((el) => {
      el.classList.remove('reveal-pending', 'card-entering', 'is-animating');
      el.classList.add('revealed');
      if (el.classList.contains('script-card')) el.classList.add('entered');
    });
    reducedMql.removeEventListener('change', onReducedChange);
  };
  reducedMql.addEventListener('change', onReducedChange);

  log('Reveal', 'observing %d elements', targets.length);
}

export function setupCardTilt(): void {
  if (!fineMql.matches) {
    log('Reveal', 'skipped: not a fine-pointer device');
    return;
  }
  log('Reveal', 'setting up 3D card tilt');
  const MAX_TILT = 5; // degrees
  let raf = 0;
  let card: HTMLElement | null = null;
  let mx = 0;
  let my = 0;
  let rectLeft = 0;
  let rectTop = 0;
  let rectWidth = 1;
  let rectHeight = 1;
  let lastMx = Number.NaN;
  let lastMy = Number.NaN;

  function clear(): void {
    if (card) {
      card.style.transform = '';
      card.classList.remove('tilting');
    }
    card = null;
    lastMx = Number.NaN;
    lastMy = Number.NaN;
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  }

  function acquire(el: HTMLElement): void {
    if (card === el) return;
    // Read cached bounds of the untilted incoming card BEFORE any style writes
    // (strict read-before-write prevents forced synchronous layout).
    const r = el.getBoundingClientRect();
    if (card) {
      card.style.transform = '';
      card.classList.remove('tilting');
    }
    card = el;
    rectLeft = r.left;
    rectTop = r.top;
    rectWidth = r.width || 1;
    rectHeight = r.height || 1;
    lastMx = Number.NaN;
    lastMy = Number.NaN;
    card.classList.add('tilting');
  }

  function schedule(): void {
    if (!raf) raf = requestAnimationFrame(apply);
  }

  function apply(): void {
    raf = 0;
    if (
      !card ||
      !card.isConnected ||
      card.hidden ||
      reducedMql.matches ||
      !fineMql.matches ||
      document.body.classList.contains('overlay-open')
    ) {
      clear();
      return;
    }
    if (
      mx < rectLeft ||
      mx > rectLeft + rectWidth ||
      my < rectTop ||
      my > rectTop + rectHeight
    ) {
      clear();
      return;
    }
    const px = Math.max(-0.5, Math.min(0.5, (mx - rectLeft) / rectWidth - 0.5));
    const py = Math.max(-0.5, Math.min(0.5, (my - rectTop) / rectHeight - 0.5));
    const rx = (-py * MAX_TILT).toFixed(2);
    const ry = (px * MAX_TILT).toFixed(2);
    card.style.transform = `perspective(900px) rotateX(${rx}deg) rotateY(${ry}deg)`;

    const lx = Math.round(mx - rectLeft);
    const ly = Math.round(my - rectTop);
    if (lx !== lastMx || ly !== lastMy) {
      lastMx = lx;
      lastMy = ly;
      card.style.setProperty('--mx', `${lx}px`);
      card.style.setProperty('--my', `${ly}px`);
    }
  }

  // Measure cleanly on pointerenter before any tilt transform is active.
  document.querySelectorAll<HTMLElement>('.script-card').forEach((el) => {
    el.addEventListener('pointerenter', (e) => {
      if (e.pointerType === 'touch' || reducedMql.matches || !fineMql.matches) return;
      if (el.hidden || document.body.classList.contains('overlay-open')) return;
      acquire(el);
      mx = e.clientX;
      my = e.clientY;
      schedule();
    }, { passive: true });
  });

  document.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch' || reducedMql.matches || !fineMql.matches) return;
    if (document.body.classList.contains('overlay-open')) {
      if (card) clear();
      return;
    }
    const el = e.target instanceof Element
      ? e.target.closest<HTMLElement>('.script-card')
      : null;
    if (!el || el.hidden) {
      if (card) clear();
      return;
    }
    if (el !== card) {
      acquire(el);
    }
    mx = e.clientX;
    my = e.clientY;
    schedule();
  }, { passive: true });

  document.addEventListener('pointerout', (e) => {
    if (card && !(e.relatedTarget instanceof Node && card.contains(e.relatedTarget))) {
      clear();
    }
  }, { passive: true });

  window.addEventListener('resize', () => {
    if (card) clear();
  }, { passive: true });

  window.addEventListener('scroll', () => {
    if (card) clear();
  }, { passive: true });

  window.addEventListener('blur', clear);

  reducedMql.addEventListener('change', (e) => {
    if (e.matches) clear();
  });

  fineMql.addEventListener('change', (e) => {
    if (!e.matches) clear();
  });
}

export function setupRipple(): void {
  log('Reveal', 'setting up button ripple');
  document.addEventListener('click', (e) => {
    if (reducedMql.matches) return;
    if (!(e.target instanceof Element)) return;
    const btn = e.target.closest<HTMLElement>('.btn, .copy-btn, .placard');
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    const d = Math.max(r.width, r.height) * 2;
    const cx = e.detail === 0 ? r.width / 2 : e.clientX - r.left;
    const cy = e.detail === 0 ? r.height / 2 : e.clientY - r.top;

    const ripple = document.createElement('span');
    ripple.className = 'ripple';
    ripple.setAttribute('aria-hidden', 'true');
    ripple.style.width = ripple.style.height = `${d}px`;
    ripple.style.left = `${cx - d / 2}px`;
    ripple.style.top = `${cy - d / 2}px`;
    btn.append(ripple);

    let cleaned = false;
    let timer = 0;
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      if (timer) {
        window.clearTimeout(timer);
        timer = 0;
      }
      ripple.removeEventListener('animationend', cleanup);
      ripple.removeEventListener('animationcancel', cleanup);
      ripple.remove();
    };
    ripple.addEventListener('animationend', cleanup, { once: true });
    ripple.addEventListener('animationcancel', cleanup, { once: true });
    timer = window.setTimeout(cleanup, 700);
  }, { passive: true });
}
