import { applyDancingText } from './dancing';

/** Skips BIOS / XP login / loading bar — goes straight to main content. */
export function runBootSequence(onMainReady: () => void): void {
  const main = document.getElementById('main-content');
  const menuBtn = document.getElementById('menu-btn');

  document.getElementById('bios-screen')?.remove();
  document.getElementById('xp-login-screen')?.remove();
  document.getElementById('loading-bar')?.remove();

  document.body.dataset.stage = 'main';
  // Safe to run when the markup already ships <main> visible (the new
  // first-paint baseline): assigning hidden = false is idempotent.
  if (main) {
    main.hidden = false;
    applyDancingText(main);
  }
  if (menuBtn instanceof HTMLElement) menuBtn.hidden = false;
  onMainReady();
}
