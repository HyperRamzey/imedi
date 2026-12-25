/**
 * Desktop-only lazy facade for the pointer smoke shader.
 *
 * Mobile / coarse-pointer devices hide the canvas and return immediately, so
 * smoke-engine-*.js is never fetched, parsed, or cached on phones. On desktop,
 * the engine loads on the first non-touch pointermove while respecting live
 * prefers-reduced-motion changes and clean disposal during in-flight loads.
 */
export function startSmoke(canvas: HTMLCanvasElement): () => void {
  const fineMql = window.matchMedia('(hover: hover) and (pointer: fine)');
  if (!fineMql.matches) {
    canvas.hidden = true;
    return () => {};
  }

  const reducedMql = window.matchMedia('(prefers-reduced-motion: reduce)');
  let disposed = false;
  let loading = false;
  let stopEngine: (() => void) | null = null;

  const boot = (e: PointerEvent): void => {
    if (
      disposed ||
      loading ||
      reducedMql.matches ||
      !fineMql.matches ||
      e.pointerType === 'touch' ||
      document.body.classList.contains('overlay-open')
    ) {
      return;
    }
    loading = true;
    document.removeEventListener('pointermove', boot);
    const initPt = { x: e.clientX, y: e.clientY };
    void import('./smoke-engine')
      .then(({ startSmokeEngine }) => {
        if (disposed) return;
        stopEngine = startSmokeEngine(canvas, initPt);
      })
      .catch(() => {
        if (!disposed) canvas.hidden = true;
      });
  };

  const sync = (): void => {
    if (disposed || loading) return;
    if (reducedMql.matches || !fineMql.matches) {
      canvas.hidden = true;
      document.removeEventListener('pointermove', boot);
    } else {
      canvas.hidden = false;
      document.addEventListener('pointermove', boot, { passive: true });
    }
  };

  reducedMql.addEventListener('change', sync);
  fineMql.addEventListener('change', sync);
  sync();

  return () => {
    disposed = true;
    document.removeEventListener('pointermove', boot);
    reducedMql.removeEventListener('change', sync);
    fineMql.removeEventListener('change', sync);
    stopEngine?.();
    stopEngine = null;
  };
}
