/**
 * Randomly triggers the glitch effect on the logo text.
 * Every 2–5 seconds there's a 50% chance of a short glitch burst (~0.6s).
 *
 * Desktop-only (the glitch animates clip-path/text-shadow, a paint-heavy
 * burst on phones), bails under prefers-reduced-motion, and never schedules
 * while the tab is hidden (M8).
 */

(function init(): void {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (window.matchMedia('(hover: none), (pointer: coarse)').matches) return;

  const found = document.querySelector<HTMLElement>('.lamhub-text');
  if (!found) return;
  const el: HTMLElement = found;

  const GLITCH_DUR = 600; // ms the glitch class stays on
  let timer = 0;
  let hideTimer = 0;

  function schedule(): void {
    timer = window.setTimeout(() => {
      timer = 0;
      // Visibility handler reschedules when the tab comes back.
      if (document.hidden) return;
      // 50% chance
      if (Math.random() < 0.5) {
        el.classList.add('glitching');
        window.clearTimeout(hideTimer);
        hideTimer = window.setTimeout(() => el.classList.remove('glitching'), GLITCH_DUR);
      }
      schedule(); // always reschedule
    }, 2000 + Math.random() * 3000);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      window.clearTimeout(timer);
      timer = 0;
    } else if (!timer) {
      schedule();
    }
  });

  schedule();
})();
