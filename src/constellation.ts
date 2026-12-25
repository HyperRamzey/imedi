/**
 * Starry night with living constellations.
 *
 * The field streams steadily across the screen: stars drift left with a small
 * per-star speed variance, fade in at the right edge, and are recycled when
 * they leave the left or bottom edge. Copying a script dispatches
 * `xlam:copy-pulse`, launching a dual-ring phosphor shockwave with link
 * energize, star crest flash, and frame-rate-independent radial star impulse.
 * Background clicks emit an ambient single-ring link cut.
 *
 * Physics is CPU-side (≤110 bodies). Desktop dynamically loads the WebGPU
 * interleaved-VBO renderer (`constellation-webgpu.ts`) with Canvas2D fallback
 * and adds K=3 pointer-magnetic bridges; mobile runs Canvas2D directly so it
 * never downloads WebGPU code or WGSL shaders. Honours live
 * prefers-reduced-motion, caps mobile at 30fps, and pauses completely on
 * hidden tabs or open overlays.
 */
import type {
  ConstellationShooting,
  ConstellationStar,
  PointerState,
  PulseMode,
  PulseState,
  WebGPUConstellationBackend,
  WebGPUFrameState,
} from './constellation-webgpu';
import { log, logError } from './logger';

export type { PulseMode };

interface CopyPulseDetail {
  x: number;
  y: number;
  source?: 'card' | 'modal' | 'manual';
}

const LINK_RADIUS = 105;        // px @ dpr 1, scaled by dpr at runtime
const DRIFT_X = -0.62;          // css px per 60 fps frame
const DRIFT_Y = 0.16;
const SPAWN_MARGIN = 16;        // css px past the edge before a star counts as gone
const EDGE_FADE = 48;           // css px of fade-in/out at every edge
const BLAST_RADIUS = 150;       // ambient tap link-cut radius (css px)
const AMBIENT_PULSE_MS = 450;   // ambient single-ring duration
const COPY_PULSE_MS = 720;      // primary copy shockwave duration
const R2_DELAY_MS = 110;        // trailing harmonic ring delay
const R2_DUR_MS = 610;          // trailing harmonic ring duration
const R1_MAX_DESKTOP = 290;
const R1_MAX_MOBILE = 230;
const R2_MAX_DESKTOP = 215;
const R2_MAX_MOBILE = 170;
const IMPULSE_DRAG = 6.5;       // s^-1 exact exponential damping
const PTR_LINK_RADIUS = 145;    // desktop K=3 pointer bridge radius (css px)
const MAX_BACKING_PIXELS = 4_200_000;
const DEFAULT_MAX_TEX_DIM = 8192;

// Cartridge Index palette: soft paper, phosphor teal, cool ice
const COLORS: readonly (readonly [number, number, number])[] = [
  [242, 240, 231],
  [45, 226, 230],
  [168, 224, 240],
];

let activePulseTrigger: ((x: number, y: number, mode: PulseMode) => void) | null = null;

/** Programmatically launch a constellation shockwave at viewport CSS coords (x, y). */
export function triggerConstellationPulse(x: number, y: number, mode: PulseMode = 'copy'): void {
  activePulseTrigger?.(x, y, mode);
}

function createHaloSprite(): HTMLCanvasElement | null {
  const sprite = document.createElement('canvas');
  sprite.width = 64;
  sprite.height = 64;
  const sctx = sprite.getContext('2d');
  if (!sctx) return null;
  const grad = sctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(45, 226, 230, 0.085)');
  grad.addColorStop(0.5, 'rgba(45, 226, 230, 0.021)');
  grad.addColorStop(1, 'rgba(45, 226, 230, 0)');
  sctx.fillStyle = grad;
  sctx.fillRect(0, 0, 64, 64);
  return sprite;
}

export function startConstellation(canvas: HTMLCanvasElement): () => void {
  const reducedMql = window.matchMedia('(prefers-reduced-motion: reduce)');
  const fine = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  const coarse = !fine;
  let reduced = reducedMql.matches;

  const count = coarse ? 40 : 110;
  const targetInterval = coarse ? 1000 / 30 : 1000 / 60;
  const paceThreshold = targetInterval - 2.5;
  let dpr = coarse ? 1 : Math.min(window.devicePixelRatio || 1, 2);
  let linkR = LINK_RADIUS * dpr;
  let linkR2 = linkR * linkR;

  log('Constellation', 'init — reduced: %s, coarse: %s, dpr: %s, stars: %d', reduced, coarse, dpr, count);

  let stars: ConstellationStar[] = [];
  let shooting: ConstellationShooting | null = null;
  let nextShootAt = performance.now() + 6000 + Math.random() * 8000;

  let pulseId = 0;
  let pulseAt = 0;
  let pulseMode: PulseMode = 'ambient';
  let pulseX = 0;
  let pulseY = 0;
  let prevR1 = 0;

  let ptrX = 0;
  let ptrY = 0;
  let ptrInside = false;
  let ptrLastMove = 0;
  let ptrPresence = 0;
  const ptrNearIdx = new Int32Array([-1, -1, -1]);
  const ptrNearProx = new Float32Array(3);

  const pulseState: PulseState = {
    active: false,
    mode: 'ambient',
    x: 0,
    y: 0,
    u1: 0,
    r1: 0,
    a1: 0,
    r2: 0,
    a2: 0,
    r1MaxCss: BLAST_RADIUS,
  };
  const pointerState: PointerState = {
    x: 0,
    y: 0,
    presence: 0,
    nearIdx: ptrNearIdx,
    nearProx: ptrNearProx,
  };
  const gpuFrameState: WebGPUFrameState = {
    timeSec: 0,
    dpr,
    linkR2,
    blastRadiusPx: BLAST_RADIUS * dpr,
    stars,
    shooting: null,
    pulse: pulseState,
    pointer: pointerState,
    colors: COLORS,
  };

  let raf = 0;
  let running = false;
  let disposed = false;
  let contextLost = false;
  let overlayOpen = document.body.classList.contains('overlay-open');
  let last = 0;
  let prevStepT = 0;
  let renderReady = false;
  let gpuDead = false;
  let gpuMaxTexDim = DEFAULT_MAX_TEX_DIM;
  let gpuBackend: WebGPUConstellationBackend | null = null;
  let recoverCanvasFn: ((c: HTMLCanvasElement) => HTMLCanvasElement) | null = null;
  let contextCanvas: HTMLCanvasElement | null = null;

  type RenderFn = (t: number) => void;
  let render: RenderFn = () => {};
  let stopRender: (() => void) | null = null;

  function randomizeLook(s: ConstellationStar): void {
    s.phase = Math.random() * Math.PI * 2;
    s.speed = 0.4 + Math.random() * 0.9;
    s.wander = Math.random() * Math.PI * 2;
    s.drift = 0.6 + Math.random() * 0.8;
    s.size = (Math.random() > 0.8 ? 2 : 1.4) * dpr;
    const roll = Math.random();
    if (roll > 0.84) {
      s.hue = 1;
    } else if (roll > 0.68) {
      s.hue = 2;
    } else {
      s.hue = 0;
    }
  }

  function respawn(s: ConstellationStar): void {
    s.x = canvas.width + Math.random() * SPAWN_MARGIN * dpr;
    s.y = Math.random() * canvas.height;
    s.ivx = 0;
    s.ivy = 0;
    s.lastPulseId = 0;
    randomizeLook(s);
  }

  function seed(): void {
    stars = Array.from({ length: count }, () => {
      const star: ConstellationStar = {
        x: Math.random() * canvas.width,
        y: Math.random() * canvas.height,
        phase: 0,
        speed: 0,
        wander: 0,
        drift: 1,
        fade: 1,
        size: 1.4 * dpr,
        hue: 0,
        ivx: 0,
        ivy: 0,
        lastPulseId: 0,
      };
      randomizeLook(star);
      return star;
    });
    gpuFrameState.stars = stars;
  }

  function edgeFade(s: ConstellationStar): number {
    const m = SPAWN_MARGIN * dpr;
    const e = EDGE_FADE * dpr;
    return Math.max(
      0,
      Math.min(
        1,
        (s.x + m) / e,
        (canvas.width + m - s.x) / e,
        (s.y + m) / e,
        (canvas.height + m - s.y) / e,
      ),
    );
  }

  function updatePulseState(t: number): void {
    if (pulseAt <= 0) {
      pulseState.active = false;
      return;
    }
    const elapsed = Math.max(0, t - pulseAt);
    pulseState.mode = pulseMode;
    pulseState.x = pulseX;
    pulseState.y = pulseY;

    if (pulseMode === 'copy') {
      if (elapsed >= COPY_PULSE_MS) {
        pulseAt = 0;
        pulseState.active = false;
        pulseState.r1 = 0;
        pulseState.a1 = 0;
        pulseState.r2 = 0;
        pulseState.a2 = 0;
        return;
      }
      const u1 = Math.min(1, elapsed / COPY_PULSE_MS);
      const r1MaxCss = coarse ? R1_MAX_MOBILE : R1_MAX_DESKTOP;
      const inv1 = 1 - u1;
      pulseState.active = true;
      pulseState.u1 = u1;
      pulseState.r1MaxCss = r1MaxCss;
      pulseState.r1 = (18 + (r1MaxCss - 18) * (1 - inv1 * inv1 * inv1)) * dpr;
      pulseState.a1 = Math.pow(inv1, 1.35) * (coarse ? 0.72 : 0.62);
      if (elapsed >= R2_DELAY_MS) {
        const u2 = Math.min(1, (elapsed - R2_DELAY_MS) / R2_DUR_MS);
        const r2MaxCss = coarse ? R2_MAX_MOBILE : R2_MAX_DESKTOP;
        const inv2 = 1 - u2;
        pulseState.r2 = (14 + (r2MaxCss - 14) * (1 - Math.pow(inv2, 2.6))) * dpr;
        pulseState.a2 = Math.pow(inv2, 1.5) * (coarse ? 0.44 : 0.36);
      } else {
        pulseState.r2 = 0;
        pulseState.a2 = 0;
      }
      return;
    }

    // Ambient single-ring link cut
    if (elapsed >= AMBIENT_PULSE_MS) {
      pulseAt = 0;
      pulseState.active = false;
      pulseState.r1 = 0;
      pulseState.a1 = 0;
      pulseState.r2 = 0;
      pulseState.a2 = 0;
      return;
    }
    const u1 = Math.min(1, elapsed / AMBIENT_PULSE_MS);
    pulseState.active = true;
    pulseState.u1 = u1;
    pulseState.r1MaxCss = BLAST_RADIUS;
    pulseState.r1 = BLAST_RADIUS * dpr * u1;
    pulseState.a1 = (1 - u1) * 0.5;
    pulseState.r2 = 0;
    pulseState.a2 = 0;
  }

  function updatePointerNearest(): void {
    ptrNearIdx[0] = -1;
    ptrNearIdx[1] = -1;
    ptrNearIdx[2] = -1;
    ptrNearProx[0] = 0;
    ptrNearProx[1] = 0;
    ptrNearProx[2] = 0;
    pointerState.x = ptrX;
    pointerState.y = ptrY;
    pointerState.presence = ptrPresence;

    if (coarse || ptrPresence <= 0.002) return;

    const ptrR = PTR_LINK_RADIUS * dpr;
    const ptrR2 = ptrR * ptrR;
    let i0 = -1;
    let i1 = -1;
    let i2 = -1;
    let d0 = ptrR2;
    let d1 = ptrR2;
    let d2 = ptrR2;

    for (let i = 0; i < stars.length; i++) {
      const s = stars[i];
      if (s.fade < 0.05) continue;
      const dx = s.x - ptrX;
      const dy = s.y - ptrY;
      const dSq = dx * dx + dy * dy;
      if (dSq >= d2) continue;
      if (dSq < d0) {
        d2 = d1;
        i2 = i1;
        d1 = d0;
        i1 = i0;
        d0 = dSq;
        i0 = i;
      } else if (dSq < d1) {
        d2 = d1;
        i2 = i1;
        d1 = dSq;
        i1 = i;
      } else {
        d2 = dSq;
        i2 = i;
      }
    }

    ptrNearIdx[0] = i0;
    ptrNearIdx[1] = i1;
    ptrNearIdx[2] = i2;
    if (i0 >= 0) ptrNearProx[0] = Math.max(0, 1 - Math.sqrt(d0) / ptrR);
    if (i1 >= 0) ptrNearProx[1] = Math.max(0, 1 - Math.sqrt(d1) / ptrR);
    if (i2 >= 0) ptrNearProx[2] = Math.max(0, 1 - Math.sqrt(d2) / ptrR);
  }

  function renderStaticFrame(): void {
    if (!renderReady || contextLost || disposed) return;
    const now = performance.now();
    prevStepT = 0;
    step(now);
    render(now);
  }

  function pauseLoop(): void {
    running = false;
    prevStepT = 0;
    last = 0;
    cancelAnimationFrame(raf);
  }

  function maybeStartLoop(): void {
    if (running || disposed || !renderReady || reduced || document.hidden || contextLost || overlayOpen) {
      return;
    }
    prevStepT = 0;
    last = 0;
    nextShootAt = Math.max(nextShootAt, performance.now() + 2500);
    running = true;
    raf = requestAnimationFrame(frame);
  }

  function resize(): void {
    const rawW = Math.max(1, window.innerWidth);
    const rawH = Math.max(1, window.innerHeight);
    let scale = coarse ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    const maxTexDim = gpuMaxTexDim;

    const pixels = rawW * rawH * scale * scale;
    if (pixels > MAX_BACKING_PIXELS) scale *= Math.sqrt(MAX_BACKING_PIXELS / pixels);
    if (rawW * scale > maxTexDim) scale = Math.min(scale, maxTexDim / rawW);
    if (rawH * scale > maxTexDim) scale = Math.min(scale, maxTexDim / rawH);

    const w = Math.max(1, Math.min(maxTexDim, Math.floor(rawW * scale)));
    const h = Math.max(1, Math.min(maxTexDim, Math.floor(rawH * scale)));

    if (
      coarse &&
      stars.length > 0 &&
      canvas.width === w &&
      Math.abs(canvas.height - h) < 120 * scale &&
      canvas.height > 0
    ) {
      return;
    }

    const prevW = canvas.width;
    const prevH = canvas.height;
    const prevDpr = dpr;

    dpr = scale;
    linkR = LINK_RADIUS * dpr;
    linkR2 = linkR * linkR;
    canvas.width = w;
    canvas.height = h;

    if (stars.length === 0) {
      seed();
    } else if (!coarse && prevW > 0 && prevH > 0) {
      // Proportionally rescale existing desktop stars so window resize never teleports the field.
      const sx = w / prevW;
      const sy = h / prevH;
      const dprRatio = prevDpr > 0 ? dpr / prevDpr : 1;
      for (const s of stars) {
        s.x *= sx;
        s.y *= sy;
        s.size *= dprRatio;
        s.ivx *= dprRatio;
        s.ivy *= dprRatio;
        s.fade = edgeFade(s);
      }
      if (pulseAt > 0) {
        pulseX *= sx;
        pulseY *= sy;
        prevR1 *= dprRatio;
      }
      if (shooting) {
        shooting.x *= sx;
        shooting.y *= sy;
        shooting.vx *= dprRatio;
        shooting.vy *= dprRatio;
      }
      ptrX *= sx;
      ptrY *= sy;
    } else {
      seed();
    }

    if (reduced && renderReady && !contextLost) {
      renderStaticFrame();
    }
  }

  function triggerPulse(cx: number, cy: number, mode: PulseMode = 'copy'): void {
    if (disposed || !renderReady || reduced || overlayOpen || document.hidden || contextLost) return;
    pulseId++;
    pulseAt = performance.now();
    pulseMode = mode;
    pulseX = cx * dpr;
    pulseY = cy * dpr;
    prevR1 = 0;
  }

  function step(t: number): void {
    const time = t / 1000;
    const dt = prevStepT ? Math.min(50, Math.max(0, t - prevStepT)) : 16.667;
    prevStepT = t;
    const dtSec = dt / 1000;
    const k = dt / 16.667;
    const m = SPAWN_MARGIN * dpr;

    updatePulseState(t);

    if (!coarse) {
      if (overlayOpen || reduced) {
        ptrPresence = 0;
      } else if (ptrInside && t - ptrLastMove < 3500) {
        ptrPresence += (1 - ptrPresence) * (1 - Math.exp(-10 * dtSec));
        if (ptrPresence > 0.999) ptrPresence = 1;
      } else if (ptrPresence > 0) {
        ptrPresence *= Math.exp(-4.5 * dtSec);
        if (ptrPresence < 0.002) ptrPresence = 0;
      }
    }

    const decay = Math.exp(-IMPULSE_DRAG * dtSec);
    const invDragScale = (1 - decay) / IMPULSE_DRAG;
    const pulseActive = pulseState.active;
    const prevR1Sq = prevR1 * prevR1;
    const r1Sq = pulseState.r1 * pulseState.r1;
    const r1MaxPx = pulseState.r1MaxCss * dpr;
    const kickBase = (pulseState.mode === 'copy' ? 78 : 36) * dpr;

    for (const s of stars) {
      if (pulseActive && s.lastPulseId !== pulseId) {
        const dx = s.x - pulseX;
        const dy = s.y - pulseY;
        const d2 = dx * dx + dy * dy;
        if (d2 > 0.25 && d2 > prevR1Sq && d2 <= r1Sq) {
          const d = Math.sqrt(d2);
          const strength = Math.pow(Math.max(0, 1 - d / r1MaxPx), 0.85);
          const kick = kickBase * strength;
          s.ivx += (dx / d) * kick;
          s.ivy += (dy / d) * kick;
          s.lastPulseId = pulseId;
        }
      }

      if (s.ivx !== 0 || s.ivy !== 0) {
        s.x += s.ivx * invDragScale;
        s.y += s.ivy * invDragScale;
        s.ivx *= decay;
        s.ivy *= decay;
        if (Math.abs(s.ivx) < 0.05 && Math.abs(s.ivy) < 0.05) {
          s.ivx = 0;
          s.ivy = 0;
        }
      }

      const wx = Math.cos(time * 0.55 + s.wander) * 0.12;
      const wy = Math.sin(time * 0.42 + s.wander * 1.7) * 0.05;
      s.x += (DRIFT_X * s.drift + wx) * dpr * k;
      s.y += (DRIFT_Y * s.drift + wy) * dpr * k;

      if (s.x < -m) {
        respawn(s);
      } else if (s.y > canvas.height + m) {
        s.y = -m;
        s.x = Math.random() * canvas.width;
        s.ivx = 0;
        s.ivy = 0;
        s.lastPulseId = 0;
        randomizeLook(s);
      }
      s.fade = edgeFade(s);
    }

    prevR1 = pulseActive ? pulseState.r1 : 0;

    if (!shooting && t > nextShootAt) {
      const fromLeft = Math.random() > 0.5;
      shooting = {
        x: fromLeft ? -20 * dpr : canvas.width + 20 * dpr,
        y: Math.random() * canvas.height * 0.5,
        vx: (fromLeft ? 1 : -1) * (14 + Math.random() * 8) * dpr,
        vy: (2.5 + Math.random() * 2) * dpr,
        life: 1,
      };
      nextShootAt = t + 4500 + Math.random() * 7000;
    }
    if (shooting) {
      shooting.x += shooting.vx * k;
      shooting.y += shooting.vy * k;
      shooting.life -= 0.012 * k;
      const tailMargin = 160 * dpr;
      if (
        shooting.life <= 0 ||
        shooting.x < -tailMargin ||
        shooting.x > canvas.width + tailMargin ||
        shooting.y > canvas.height + tailMargin
      ) {
        shooting = null;
      }
    }

    updatePointerNearest();
  }

  // ------------------------------------------------------------------------
  // Canvas2D context-loss lifecycle
  // ------------------------------------------------------------------------
  function onContextLost(e: Event): void {
    e.preventDefault();
    log('Constellation', 'Canvas2D context lost');
    contextLost = true;
    pauseLoop();
  }

  function onContextRestored(): void {
    log('Constellation', 'Canvas2D context restored');
    contextLost = false;
    if (disposed) return;
    if (!initCanvas2D()) {
      render = () => {};
      renderReady = false;
      return;
    }
    resize();
    if (reduced) {
      renderStaticFrame();
      return;
    }
    maybeStartLoop();
  }

  function detachContextListeners(): void {
    if (!contextCanvas) return;
    contextCanvas.removeEventListener('contextlost', onContextLost);
    contextCanvas.removeEventListener('contextrestored', onContextRestored);
    contextCanvas = null;
  }

  function attachContextListeners(): void {
    if (contextCanvas === canvas) return;
    detachContextListeners();
    contextCanvas = canvas;
    canvas.addEventListener('contextlost', onContextLost);
    canvas.addEventListener('contextrestored', onContextRestored);
  }

  // ------------------------------------------------------------------------
  // Canvas2D backend
  // ------------------------------------------------------------------------
  function initCanvas2D(): boolean {
    log('Constellation', 'attempting Canvas2D path...');
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) {
      logError('Constellation', 'Canvas2D getContext failed');
      return false;
    }
    attachContextListeners();
    log('Constellation', 'Canvas2D path active');

    // 8 standard phosphor-teal buckets + 2 pre-allocated bright-cyan wave-front buckets
    const BASE_LINK_BUCKETS = 8;
    const TOTAL_LINK_BUCKETS = BASE_LINK_BUCKETS + 2;
    const linkStyles = [
      ...Array.from({ length: BASE_LINK_BUCKETS }, (_, i) =>
        `rgba(45, 226, 230, ${(((i + 0.5) / BASE_LINK_BUCKETS) * 0.32).toFixed(3)})`,
      ),
      'rgba(123, 243, 246, 0.520)',
      'rgba(123, 243, 246, 0.780)',
    ];
    const maxPairs = (count * (count - 1)) / 2 + 3;
    const segCoords = new Float32Array(maxPairs * 4);
    const segBucket = new Uint8Array(maxPairs);
    const bucketCounts = new Int32Array(TOTAL_LINK_BUCKETS);

    // 3 hues x 6 alpha buckets + 1 crest-flash bucket = 19 total fill() slots (<= 20)
    const TW_BUCKETS = 6;
    const CREST_SLOT = COLORS.length * TW_BUCKETS;
    const TOTAL_STAR_SLOTS = CREST_SLOT + 1;
    const starStyles: string[] = [];
    for (const [r, g, b] of COLORS) {
      for (let i = 0; i < TW_BUCKETS; i++) {
        starStyles.push(`rgba(${r}, ${g}, ${b}, ${((i + 0.5) / TW_BUCKETS).toFixed(3)})`);
      }
    }
    starStyles.push('rgba(123, 243, 246, 0.950)');

    const starDrawX = new Float32Array(count);
    const starDrawY = new Float32Array(count);
    const starDrawR = new Float32Array(count);
    const starDrawSlot = new Uint8Array(count);
    const starSlotCounts = new Int32Array(TOTAL_STAR_SLOTS);

    const haloSprite = coarse ? null : createHaloSprite();

    render = (t) => {
      const time = t / 1000;
      const ambientCut = pulseState.active && pulseState.mode === 'ambient';
      const copyPulse = pulseState.active && pulseState.mode === 'copy';
      const burstR = BLAST_RADIUS * dpr;
      const burstR2 = burstR * burstR;
      const linkBand = 48 * dpr;
      const starBand = 34 * dpr;

      ctx.clearRect(0, 0, canvas.width, canvas.height);

      // Links — flat segment buffer + pre-allocated style buckets (zero per-frame strings)
      let segCount = 0;
      bucketCounts.fill(0);
      for (let i = 0; i < stars.length; i++) {
        const a = stars[i];
        for (let j = i + 1; j < stars.length; j++) {
          const b = stars[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const d2 = dx * dx + dy * dy;
          if (d2 > linkR2) continue;
          if (ambientCut) {
            const adx = a.x - pulseX;
            const ady = a.y - pulseY;
            const bdx = b.x - pulseX;
            const bdy = b.y - pulseY;
            if (adx * adx + ady * ady < burstR2 || bdx * bdx + bdy * bdy < burstR2) continue;
          }
          const strength = (1 - d2 / linkR2) * Math.min(a.fade, b.fade);
          if (strength <= 0.001) continue;

          let bucket = Math.min(BASE_LINK_BUCKETS - 1, Math.floor(strength * BASE_LINK_BUCKETS));
          if (copyPulse) {
            const mx = (a.x + b.x) * 0.5;
            const my = (a.y + b.y) * 0.5;
            const dm = Math.hypot(mx - pulseX, my - pulseY);
            const dist = Math.abs(dm - pulseState.r1);
            if (dist < linkBand) {
              const boost = (1 - dist / linkBand) * (1 - pulseState.u1);
              if (boost > 0.65) {
                bucket = BASE_LINK_BUCKETS + 1;
              } else if (boost > 0.35) {
                bucket = BASE_LINK_BUCKETS;
              } else {
                bucket = Math.min(
                  BASE_LINK_BUCKETS - 1,
                  Math.floor((strength + boost * 0.45) * BASE_LINK_BUCKETS),
                );
              }
            }
          }

          const o = segCount * 4;
          segCoords[o] = a.x;
          segCoords[o + 1] = a.y;
          segCoords[o + 2] = b.x;
          segCoords[o + 3] = b.y;
          segBucket[segCount] = bucket;
          segCount++;
          bucketCounts[bucket]++;
        }
      }

      // Desktop K=3 pointer-magnetic bridge lines routed into existing link buckets
      const i0 = ptrNearIdx[0];
      const i1 = ptrNearIdx[1];
      const i2 = ptrNearIdx[2];
      const p0 = ptrNearProx[0];
      const p1 = ptrNearProx[1];
      const p2 = ptrNearProx[2];
      if (!coarse && ptrPresence > 0.002) {
        for (let k = 0; k < 3; k++) {
          const idx = ptrNearIdx[k];
          if (idx < 0 || idx >= stars.length) continue;
          const s = stars[idx];
          const prox = ptrNearProx[k];
          const alpha = Math.pow(prox, 1.6) * 0.28 * ptrPresence * s.fade;
          if (alpha <= 0.001) continue;
          const bucket = Math.min(BASE_LINK_BUCKETS - 1, Math.floor((alpha / 0.32) * BASE_LINK_BUCKETS));
          const o = segCount * 4;
          segCoords[o] = ptrX;
          segCoords[o + 1] = ptrY;
          segCoords[o + 2] = s.x;
          segCoords[o + 3] = s.y;
          segBucket[segCount] = bucket;
          segCount++;
          bucketCounts[bucket]++;
        }
      }

      ctx.lineWidth = 1 * dpr;
      for (let k = 0; k < TOTAL_LINK_BUCKETS; k++) {
        if (!bucketCounts[k]) continue;
        ctx.strokeStyle = linkStyles[k];
        ctx.beginPath();
        for (let i = 0; i < segCount; i++) {
          if (segBucket[i] !== k) continue;
          const o = i * 4;
          ctx.moveTo(segCoords[o], segCoords[o + 1]);
          ctx.lineTo(segCoords[o + 2], segCoords[o + 3]);
        }
        ctx.stroke();
      }

      // Desktop pointer halo sprite (pre-rendered 64x64 offscreen canvas, integer coords)
      if (haloSprite && ptrPresence > 0.002) {
        const hr = 34 * dpr;
        const size = Math.floor(hr * 2);
        ctx.globalAlpha = ptrPresence;
        ctx.drawImage(haloSprite, Math.floor(ptrX - hr), Math.floor(ptrY - hr), size, size);
        ctx.globalAlpha = 1;
      }

      // Dual/primary shockwave rings (clamped >= 0 radii prevent IndexSizeError)
      if (pulseState.active) {
        const r1 = Math.max(0, pulseState.r1);
        if (r1 > 0 && pulseState.a1 > 0.001) {
          ctx.strokeStyle = copyPulse && pulseState.u1 < 0.25 ? '#7bf3f6' : '#2de2e6';
          ctx.globalAlpha = pulseState.a1;
          ctx.lineWidth = (copyPulse ? 2.4 : 2) * dpr;
          ctx.beginPath();
          ctx.arc(pulseX, pulseY, r1, 0, Math.PI * 2);
          ctx.stroke();
        }
        const r2 = Math.max(0, pulseState.r2);
        if (copyPulse && r2 > 0 && pulseState.a2 > 0.001) {
          ctx.strokeStyle = '#a8e0f0';
          ctx.globalAlpha = pulseState.a2;
          ctx.lineWidth = 1.5 * dpr;
          ctx.beginPath();
          ctx.arc(pulseX, pulseY, r2, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
        ctx.lineWidth = 1 * dpr;
      }

      // Batched stars by (hue, alphaBucket) — <= 19 fill() calls instead of 110
      let starDrawCount = 0;
      starSlotCounts.fill(0);
      for (let i = 0; i < stars.length; i++) {
        const s = stars[i];
        let tw = (0.35 + 0.65 * (0.5 + 0.5 * Math.sin(s.phase + time * s.speed))) * s.fade;
        if (tw < 0.02) continue;

        let sizeScale = 1;
        if (!coarse && ptrPresence > 0.002) {
          let ptrProx = 0;
          if (i === i0) {
            ptrProx = p0;
          } else if (i === i1) {
            ptrProx = p1;
          } else if (i === i2) {
            ptrProx = p2;
          }
          if (ptrProx > 0) {
            tw = Math.min(1, tw + 0.15 * ptrProx * ptrPresence);
            sizeScale *= 1 + 0.18 * ptrProx * ptrPresence;
          }
        }

        let crestFlash = false;
        if (copyPulse) {
          const d = Math.hypot(s.x - pulseX, s.y - pulseY);
          const dist = Math.abs(d - pulseState.r1);
          if (dist < starBand) {
            const starBoost = (1 - dist / starBand) * (1 - pulseState.u1);
            sizeScale *= 1 + 0.35 * starBoost;
            tw = Math.min(1, tw + (1 - tw) * 0.85 * starBoost);
            crestFlash = starBoost > 0.55;
          }
        }

        const bucket = Math.min(TW_BUCKETS - 1, Math.floor(tw * TW_BUCKETS));
        const slot = crestFlash ? CREST_SLOT : s.hue * TW_BUCKETS + bucket;
        starDrawX[starDrawCount] = s.x;
        starDrawY[starDrawCount] = s.y;
        starDrawR[starDrawCount] = Math.max(0, s.size * (0.8 + tw * 0.4) * sizeScale);
        starDrawSlot[starDrawCount] = slot;
        starDrawCount++;
        starSlotCounts[slot]++;
      }

      for (let slot = 0; slot < TOTAL_STAR_SLOTS; slot++) {
        if (!starSlotCounts[slot]) continue;
        ctx.fillStyle = starStyles[slot];
        ctx.beginPath();
        for (let i = 0; i < starDrawCount; i++) {
          if (starDrawSlot[i] !== slot) continue;
          const sx = starDrawX[i];
          const sy = starDrawY[i];
          const sr = Math.max(0, starDrawR[i]);
          ctx.moveTo(sx + sr, sy);
          ctx.arc(sx, sy, sr, 0, Math.PI * 2);
        }
        ctx.fill();
      }

      // Shooting star
      if (shooting) {
        const grad = ctx.createLinearGradient(
          shooting.x,
          shooting.y,
          shooting.x - shooting.vx * 6,
          shooting.y - shooting.vy * 6,
        );
        grad.addColorStop(0, `rgba(242, 240, 231, ${(shooting.life * 0.9).toFixed(3)})`);
        grad.addColorStop(1, 'rgba(242, 240, 231, 0)');
        ctx.strokeStyle = grad;
        ctx.lineWidth = 1.6 * dpr;
        ctx.beginPath();
        ctx.moveTo(shooting.x, shooting.y);
        ctx.lineTo(shooting.x - shooting.vx * 6, shooting.y - shooting.vy * 6);
        ctx.stroke();
        ctx.lineWidth = 1 * dpr;
      }
    };
    renderReady = true;
    return true;
  }

  // ------------------------------------------------------------------------
  // Desktop lazy WebGPU backend + fallback
  // ------------------------------------------------------------------------
  function disposeGpuBackend(): void {
    gpuBackend?.dispose();
    gpuBackend = null;
  }

  function recoverCanvasIfNeeded(): boolean {
    if (!recoverCanvasFn) return false;
    const next = recoverCanvasFn(canvas);
    if (next === canvas) return false;
    canvas = next;
    return true;
  }

  function fallbackToCanvas2D(reason: string): void {
    if (gpuDead || disposed) return;
    gpuDead = true;
    pauseLoop();
    logError('Constellation', 'falling back to Canvas2D (%s)', reason);
    renderReady = false;
    disposeGpuBackend();
    stopRender = null;
    detachContextListeners();
    recoverCanvasIfNeeded();
    resize();
    if (!initCanvas2D()) {
      render = () => {};
      return;
    }
    if (reduced) {
      renderStaticFrame();
      return;
    }
    maybeStartLoop();
  }

  async function initDesktopWebGPU(): Promise<boolean> {
    const mod = await import('./constellation-webgpu');
    if (disposed || gpuDead) return false;
    recoverCanvasFn = mod.recoverCanvasAfterWebGPU;

    const backend = await mod.createConstellationWebGPU({
      canvas,
      count,
      isDisposed: () => disposed || gpuDead,
      onMaxDimClamp: (maxDim) => {
        gpuMaxTexDim = maxDim;
        resize();
      },
      onDeviceLost: (reason) => {
        if (renderReady && !gpuDead) {
          fallbackToCanvas2D(reason);
        }
      },
    });

    if (disposed || gpuDead || !backend) {
      backend?.dispose();
      return false;
    }

    gpuBackend = backend;
    gpuMaxTexDim = backend.getMaxTextureDimension();
    render = (t) => {
      if (gpuDead || !gpuBackend) return;
      gpuFrameState.timeSec = t / 1000;
      gpuFrameState.dpr = dpr;
      gpuFrameState.linkR2 = linkR2;
      gpuFrameState.blastRadiusPx = BLAST_RADIUS * dpr;
      gpuFrameState.stars = stars;
      gpuFrameState.shooting = shooting;
      try {
        gpuBackend.render(gpuFrameState);
      } catch (e) {
        logError('Constellation', 'WebGPU render failed', e);
        fallbackToCanvas2D('render exception');
      }
    };
    stopRender = () => disposeGpuBackend();
    renderReady = true;
    return true;
  }

  // ------------------------------------------------------------------------
  // Animation loop & listeners
  // ------------------------------------------------------------------------
  function frame(t: number): void {
    if (!running || disposed) return;
    if (document.hidden || contextLost || overlayOpen || reduced) {
      pauseLoop();
      return;
    }
    raf = requestAnimationFrame(frame);
    if (last === 0) {
      last = t;
    } else {
      if (t - last < paceThreshold) return;
      last = Math.max(last + targetInterval, t - targetInterval);
    }
    step(t);
    render(t);
  }

  function onPointerDown(e: PointerEvent): void {
    if (reduced || overlayOpen || disposed || !renderReady || document.hidden || contextLost) return;
    if (!(e.target instanceof Element)) return;
    if (e.target.closest('button, a, input, select, .modal-content, .script-card, nav')) return;
    triggerPulse(e.clientX, e.clientY, 'ambient');
  }

  function onCopyPulse(e: Event): void {
    if (!(e instanceof CustomEvent)) return;
    const detail = e.detail as CopyPulseDetail | null | undefined;
    if (!detail || !Number.isFinite(detail.x) || !Number.isFinite(detail.y)) return;
    triggerPulse(detail.x, detail.y, 'copy');
  }

  function onPtrMove(e: PointerEvent): void {
    if (e.pointerType === 'touch') return;
    if (reduced || overlayOpen || disposed || document.hidden) return;
    ptrX = e.clientX * dpr;
    ptrY = e.clientY * dpr;
    ptrInside = true;
    ptrLastMove = performance.now();
  }

  function onPtrLeave(): void {
    ptrInside = false;
  }

  function onVisibility(): void {
    if (document.hidden) {
      pauseLoop();
    } else {
      maybeStartLoop();
    }
  }

  function onReducedChange(e: MediaQueryListEvent): void {
    if (disposed) return;
    reduced = e.matches;
    if (reduced) {
      ptrPresence = 0;
      ptrInside = false;
      pauseLoop();
      renderStaticFrame();
    } else {
      maybeStartLoop();
    }
  }

  const overlayObserver = new MutationObserver(() => {
    const next = document.body.classList.contains('overlay-open');
    if (next === overlayOpen) return;
    overlayOpen = next;
    if (overlayOpen) {
      ptrPresence = 0;
      ptrInside = false;
      pauseLoop();
    } else {
      maybeStartLoop();
    }
  });
  overlayObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });

  activePulseTrigger = triggerPulse;
  resize();
  window.addEventListener('resize', resize, { passive: true });
  window.addEventListener('xlam:copy-pulse', onCopyPulse);
  document.addEventListener('pointerdown', onPointerDown, { passive: true });
  document.addEventListener('visibilitychange', onVisibility);
  reducedMql.addEventListener('change', onReducedChange);

  if (!coarse) {
    document.addEventListener('pointermove', onPtrMove, { passive: true });
    document.documentElement.addEventListener('pointerleave', onPtrLeave);
    window.addEventListener('blur', onPtrLeave);
  }

  if (coarse) {
    if (initCanvas2D()) {
      if (reduced) {
        renderStaticFrame();
      } else {
        maybeStartLoop();
      }
    }
  } else {
    void (async () => {
      let ok = false;
      try {
        ok = await initDesktopWebGPU();
      } catch (e) {
        logError('Constellation', 'WebGPU init threw', e);
        disposeGpuBackend();
      }
      if (disposed || gpuDead) return;
      if (!ok) {
        if (recoverCanvasIfNeeded()) {
          resize();
        }
        if (!initCanvas2D()) return;
      }
      if (reduced) {
        renderStaticFrame();
        return;
      }
      maybeStartLoop();
    })();
  }

  return () => {
    disposed = true;
    renderReady = false;
    if (activePulseTrigger === triggerPulse) {
      activePulseTrigger = null;
    }
    pauseLoop();
    overlayObserver.disconnect();
    detachContextListeners();
    window.removeEventListener('resize', resize);
    window.removeEventListener('xlam:copy-pulse', onCopyPulse);
    document.removeEventListener('pointerdown', onPointerDown);
    document.removeEventListener('visibilitychange', onVisibility);
    reducedMql.removeEventListener('change', onReducedChange);
    if (!coarse) {
      document.removeEventListener('pointermove', onPtrMove);
      document.documentElement.removeEventListener('pointerleave', onPtrLeave);
      window.removeEventListener('blur', onPtrLeave);
    }
    stopRender?.();
    disposeGpuBackend();
  };
}
