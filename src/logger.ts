/**
 * Dev-only console logger.
 *
 * Every function gates on `import.meta.env.DEV` (replaced with literal `false`
 * in production builds) and is marked pure in `vite.config.ts`, so production
 * bundles strip debug strings and call sites completely.
 */

function now(): string {
  const d = new Date();
  return d.toTimeString().slice(0, 8);
}

export function log(label: string, ...args: unknown[]): void {
  if (!import.meta.env.DEV) return;
  console.log('[xlam]', now(), label, ...args);
}

export function logWarn(label: string, ...args: unknown[]): void {
  if (!import.meta.env.DEV) return;
  console.warn('[xlam]', now(), label, ...args);
}

export function logError(label: string, ...args: unknown[]): void {
  if (!import.meta.env.DEV) return;
  console.error('[xlam]', now(), label, ...args);
}
