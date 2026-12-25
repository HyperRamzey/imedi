/**
 * Splits .dancing-text elements into per-word animated spans on fine-pointer
 * devices while keeping a visually-hidden verbatim sentence for screen readers
 * (avoiding prohibited aria-label on <p> and keeping word-boundary wrapping).
 * Pauses offscreen via IntersectionObserver and honours live reduced-motion
 * and fine-pointer changes.
 */

const fineMql = window.matchMedia('(hover: hover) and (pointer: fine)');
const reducedMql = window.matchMedia('(prefers-reduced-motion: reduce)');
const tracked = new Set<HTMLElement>();
let listenersBound = false;
let visibilityObserver: IntersectionObserver | null = null;

function ensureVisibilityObserver(): IntersectionObserver | null {
  if (visibilityObserver) return visibilityObserver;
  if (!('IntersectionObserver' in window)) return null;
  visibilityObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const el = entry.target as HTMLElement;
        el.classList.toggle('dancing-paused', !entry.isIntersecting);
      }
    },
    { threshold: 0 },
  );
  return visibilityObserver;
}

function danceElement(el: HTMLElement): void {
  if (el.dataset.danced === '1') return;
  const text = (el.dataset.originalText ?? el.textContent ?? '').trim();
  if (!text) return;

  el.dataset.originalText = text;
  el.dataset.danced = '1';

  const sr = document.createElement('span');
  sr.className = 'visually-hidden';
  sr.textContent = text;

  const visual = document.createElement('span');
  visual.className = 'dancing-visual';
  visual.setAttribute('aria-hidden', 'true');

  const words = text.split(/\s+/);
  words.forEach((word, index) => {
    if (index > 0) visual.append(' ');
    const span = document.createElement('span');
    span.className = 'dance-word';
    span.textContent = word;
    for (let i = 1; i <= 3; i++) {
      span.style.setProperty(`--dx${i}`, `${((Math.random() - 0.5) * 2.4).toFixed(2)}px`);
      span.style.setProperty(`--dy${i}`, `${((Math.random() - 0.5) * 2.4).toFixed(2)}px`);
    }
    span.style.animationDelay = `${(Math.random() * 2).toFixed(2)}s`;
    visual.append(span);
  });

  el.replaceChildren(sr, visual);
  ensureVisibilityObserver()?.observe(el);
}

function restoreElement(el: HTMLElement): void {
  visibilityObserver?.unobserve(el);
  el.classList.remove('dancing-paused');
  const original = el.dataset.originalText;
  if (original !== undefined) {
    el.textContent = original;
  }
  el.removeAttribute('data-danced');
}

function syncReducedMotion(): void {
  for (const el of tracked) {
    if (!el.isConnected) {
      tracked.delete(el);
      visibilityObserver?.unobserve(el);
      continue;
    }
    if (reducedMql.matches || !fineMql.matches) {
      restoreElement(el);
    } else {
      danceElement(el);
    }
  }
}

export function applyDancingText(root: ParentNode = document): void {
  if (!fineMql.matches) return;

  if (!listenersBound) {
    listenersBound = true;
    reducedMql.addEventListener('change', syncReducedMotion);
    fineMql.addEventListener('change', syncReducedMotion);
  }

  root.querySelectorAll<HTMLElement>('.dancing-text').forEach((el) => {
    const text = (el.dataset.originalText ?? el.textContent ?? '').trim();
    if (!text) return;
    el.dataset.originalText = text;
    tracked.add(el);
    if (!reducedMql.matches) {
      danceElement(el);
    }
  });
}
