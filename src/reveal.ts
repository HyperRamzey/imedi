/**
 * Lightweight interaction polish, all transform/opacity only:
 *  - above-the-fold cards play the CSS entrance with a per-card stagger;
 *    cards that start below the fold use the IntersectionObserver reveal
 *    (one-shot, no scroll listener)
 *  - desktop 3D card tilt following the pointer (rAF-throttled, cached rects)
 *  - button ripple on click (single delegated listener, CSS-animated)
 * Every piece bails out under prefers-reduced-motion or on touch devices
 * where it doesn't make sense.
 */
import { log, logWarn } from './logger';

const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const fine = window.matchMedia('(hover: hover) and (pointer: fine)').matches;

/**
 * Cards that were inside the viewport when the entry pipeline ran. They play
 * the CSS entrance animation; the reveal system must not add .reveal-pending
 * to them (its `animation: none` cancelled the entrance before first paint —
 * M9). Populated before any class/inline-style change in setupCardEntry().
 */
const aboveFold = new WeakSet<HTMLElement>();

/** Top/left of an element in document coordinates, ignoring transforms (M6). */
function documentOffset(el: HTMLElement): { top: number; left: number } {
  let top = 0;
  let left = 0;
  let node: HTMLElement | null = el;
  while (node) {
    top += node.offsetTop;
    left += node.offsetLeft;
    node = node.offsetParent as HTMLElement | null;
  }
  return { top, left };
}

export function setupCardEntry(): void {
  log('Reveal', 'setting up card entry listeners');
  const cards = Array.from(document.querySelectorAll<HTMLElement>('.script-card'));

  cards.forEach((card, i) => {
    // Keep the stagger index in DOM order without depending on the renderer.
    card.style.setProperty('--card-i', String(i));
  });
  if (reduced) {
    // The reduced-motion media query disables the entrance animation while the
    // base card style still has opacity: 0. .entered restores static cards.
    cards.forEach((card) => card.classList.add('entered'));
    return;
  }

  // Measure everything first, before classes or inline styles change.
  const vh = window.innerHeight;
  const scrollY = window.scrollY;
  for (const card of cards) {
    const { top } = documentOffset(card);
    const viewportTop = top - scrollY;
    if (viewportTop < vh && viewportTop + card.offsetHeight > 0) aboveFold.add(card);
  }

  cards.forEach((card) => {
    if (!aboveFold.has(card)) return;

    card.classList.add('is-animating');
    let settled = false;
    const settle = (): void => {
      if (settled) return;
      settled = true;
      // .entered stops the fill-forwards animation from overriding the inline
      // transform (tilt); removing .is-animating releases the will-change hint.
      card.classList.add('entered');
      card.classList.remove('is-animating');
    };
    card.addEventListener('animationend', (e) => {
      if (e.target === card) settle();
    });
    // Safety net: if the CSS entrance is missing or cancelled, don't leave the
    // card stuck in .is-animating (and don't leave its transform locked).
    window.setTimeout(settle, 3000);
  });
}

export function setupReveal(): void {
  if (reduced) {
    log('Reveal', 'skipped: prefers-reduced-motion enabled');
    return;
  }
  if (!('IntersectionObserver' in window)) {
    logWarn('Reveal', 'IntersectionObserver not available');
    return;
  }
  log('Reveal', 'setting up scroll reveal');
  const targets = Array.from(document.querySelectorAll<HTMLElement>('.script-card, footer'))
    // Above-fold cards are already animating; .reveal-pending would cancel it.
    .filter((el) => !aboveFold.has(el));
  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        log('Reveal', 'element revealed: %s', entry.target.tagName);
        entry.target.classList.add('revealed');
        io.unobserve(entry.target);
      }
    },
    { rootMargin: '0px 0px -8% 0px', threshold: 0.05 },
  );
  targets.forEach((el) => {
    el.classList.add('reveal-pending');
    io.observe(el);
  });
  log('Reveal', 'observing %d elements', targets.length);
}

export function setupCardTilt(): void {
  if (!fine) {
    log('Reveal', 'skipped: not a fine-pointer device');
    return;
  }
  if (reduced) {
    log('Reveal', 'skipped: prefers-reduced-motion enabled');
    return;
  }
  log('Reveal', 'setting up 3D card tilt');
  const MAX_TILT = 5; // degrees
  let raf = 0;
  let card: HTMLElement | null = null;
  let mx = 0, my = 0;
  // Cached document-space box, measured only when the hovered card changes
  // (or after a resize/scroll), never with getBoundingClientRect() in the
  // pointer loop. offset* ignore the transform, so the origin stays stable.
  let left = 0, top = 0, width = 1, height = 1;
  let remeasure = false;

  function measure(el: HTMLElement): void {
    const pos = documentOffset(el);
    left = pos.left;
    top = pos.top;
    width = el.offsetWidth || 1;
    height = el.offsetHeight || 1;
  }

  function schedule(): void {
    if (!raf) raf = requestAnimationFrame(apply);
  }

  function apply(): void {
    raf = 0;
    if (!card) return;
    if (remeasure) {
      remeasure = false;
      measure(card);
    }
    const px = (mx + window.scrollX - left) / width - 0.5;
    const py = (my + window.scrollY - top) / height - 0.5;
    card.style.transform =
      `translateZ(0) perspective(1000px) rotateX(${(-py * MAX_TILT).toFixed(2)}deg) rotateY(${(px * MAX_TILT).toFixed(2)}deg) translateY(-6px)`;
  }

  function clear(): void {
    if (card) {
      card.style.transform = '';
      card.classList.remove('tilting');
    }
    card = null;
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  }

  document.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    const el = e.target instanceof Element
      ? e.target.closest<HTMLElement>('.script-card')
      : null;
    if (el !== card) {
      if (card) {
        card.style.transform = '';
        card.classList.remove('tilting');
      }
      card = el;
      if (card) {
        // .tilting disables the base transition while we write transforms
        // every frame; leaving it off lets the card settle smoothly on exit.
        card.classList.add('tilting');
        measure(card);
      }
    }
    if (!card) return;
    mx = e.clientX;
    my = e.clientY;
    schedule();
  }, { passive: true });

  document.addEventListener('pointerout', (e) => {
    if (card && !card.contains(e.relatedTarget as Node)) clear();
  }, { passive: true });

  window.addEventListener('resize', () => {
    if (card) {
      remeasure = true;
      schedule();
    }
  }, { passive: true });
  window.addEventListener('scroll', () => {
    if (card) {
      remeasure = true;
      schedule();
    }
  }, { passive: true });
}

export function setupRipple(): void {
  if (reduced) {
    log('Reveal', 'skipped: prefers-reduced-motion enabled');
    return;
  }
  log('Reveal', 'setting up button ripple');
  document.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('.btn, .placard, .xp-login-btn');
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    const d = Math.max(r.width, r.height) * 2;
    const ripple = document.createElement('span');
    ripple.className = 'ripple';
    ripple.style.width = ripple.style.height = `${d}px`;
    ripple.style.left = `${e.clientX - r.left - d / 2}px`;
    ripple.style.top = `${e.clientY - r.top - d / 2}px`;
    btn.appendChild(ripple);
    ripple.addEventListener('animationend', () => ripple.remove(), { once: true });
  }, { passive: true });
}
