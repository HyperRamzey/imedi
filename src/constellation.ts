/**
 * Starry night with living constellations.
 *
 * The field streams steadily across the screen: stars drift left with a small
 * per-star speed variance, fade in at the right edge, and are recycled as
 * fresh stars when they leave the left (or bottom) edge, so the pattern never
 * repeats and never empties. Any two stars closer than the link radius draw a
 * constellation line whose opacity follows proximity. Clicking (or tapping)
 * briefly cuts the links inside a burst radius and flashes a ring; the links
 * reconnect on their own. The click never displaces the stars, so nothing
 * bounces back home.
 *
 * Physics is CPU-side either way (≤120 bodies — trivial). Rendering goes
 * WebGPU (instanced quads for stars + line list, one small vertex upload per
 * frame) with a Canvas2D fallback that works in every Android WebView and
 * iOS WKWebView. Honour prefers-reduced-motion with a static render, cap
 * mobile at 30fps, and pause when the tab is hidden.
 */
import { tryInitWebGPU, recreateCanvas } from './gpu';
import { log, logError } from './logger';

interface Star {
  x: number; y: number;    // current position (px, canvas space)
  phase: number;           // twinkle phase
  speed: number;           // twinkle speed
  wander: number;          // wander phase offset
  drift: number;           // per-star drift multiplier (parallax)
  fade: number;            // 0-1 edge fade for recycling
  size: number;
  hue: number;             // 0 white, 1 teal, 2 magenta
}

interface Shooting {
  x: number; y: number; vx: number; vy: number; life: number;
}

const LINK_RADIUS = 105;        // px @ dpr 1, scaled by dpr at runtime
// Stream leftward (with a slight downward slope) at roughly 37 CSS px/s.
const DRIFT_X = -0.62;          // css px per 60 fps frame
const DRIFT_Y = 0.16;
const SPAWN_MARGIN = 16;        // css px past the edge before a star counts as gone
const EDGE_FADE = 48;           // css px of fade-in/out at every edge
const BLAST_RADIUS = 150;       // link-cut radius of the click burst
const BREAK_FLASH_MS = 450;     // links stay cut this long, then reconnect
// M4: cap the canvas backing store. A 4K dpr-2 desktop is an 8.3M-pixel
// clearRect + arc pass every frame; ~4.2M keeps the field sharp and bounded.
// Star sizes/radii are scale-relative, so only sampling resolution drops.
const MAX_BACKING_PIXELS = 4_200_000;

const COLORS: [number, number, number][] = [
  [255, 255, 255],
  [45, 226, 230],
  [246, 1, 157],
];

export function startConstellation(canvas: HTMLCanvasElement): () => void {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const coarse = window.matchMedia('(hover: none) and (pointer: coarse)').matches;
  // dpr 1 on mobile: a dpr-2 canvas on a 1080×2400 phone is a ~40 MB
  // framebuffer; at dpr 1 the stars/lines still look fine over a dark bg.
  const count = coarse ? 40 : 110;
  const frameBudget = coarse ? 33 : 16; // 30fps mobile, 60fps desktop
  // Mutable: resize() lowers it on huge canvases to honour MAX_BACKING_PIXELS.
  let dpr = coarse ? 1 : Math.min(window.devicePixelRatio || 1, 2);
  let linkR = LINK_RADIUS * dpr;
  let linkR2 = linkR * linkR;

  log('Constellation', 'init — reduced: %s, coarse: %s, dpr: %s, stars: %d', reduced, coarse, dpr, count);

  let stars: Star[] = [];
  let shooting: Shooting | null = null;
  let nextShootAt = performance.now() + 6000 + Math.random() * 8000;
  let blastAt = 0;                     // timestamp of last shockwave (for flash)
  let blastX = 0, blastY = 0;
  let raf = 0;
  let running = true;
  let disposed = false;
  let last = 0;
  let prevStepT = 0;
  let renderReady = false;
  let gpuDead = false;
  let gpuDevice: GPUDevice | null = null;
  let contextCanvas: HTMLCanvasElement | null = null;

  function randomizeLook(s: Star): void {
    s.phase = Math.random() * Math.PI * 2;
    s.speed = 0.4 + Math.random() * 0.9;
    s.wander = Math.random() * Math.PI * 2;
    s.drift = 0.6 + Math.random() * 0.8;
    s.size = (Math.random() > 0.8 ? 2 : 1.4) * dpr;
    const roll = Math.random();
    s.hue = roll > 0.85 ? 1 : roll > 0.72 ? 2 : 0;
  }

  /** Old stars leave the left (or bottom) edge; a brand-new star enters at
   *  the right (or top) so the field keeps generating while it streams. */
  function respawn(s: Star): void {
    s.x = canvas.width + Math.random() * SPAWN_MARGIN * dpr;
    s.y = Math.random() * canvas.height;
    randomizeLook(s);
  }

  function seed(): void {
    stars = Array.from({ length: count }, () => {
      const star: Star = {
        x: Math.random() * canvas.width,
        y: Math.random() * canvas.height,
        phase: 0, speed: 0, wander: 0, drift: 1, fade: 1,
        size: 1.4 * dpr, hue: 0,
      };
      randomizeLook(star);
      return star;
    });
  }

  /** Soft fade at every edge so recycled stars never pop in or out. */
  function edgeFade(s: Star): number {
    const m = SPAWN_MARGIN * dpr;
    const e = EDGE_FADE * dpr;
    return Math.max(0, Math.min(
      1,
      (s.x + m) / e,
      (canvas.width + m - s.x) / e,
      (s.y + m) / e,
      (canvas.height + m - s.y) / e,
    ));
  }

  function resize(): void {
    const rawW = Math.max(1, window.innerWidth);
    const rawH = Math.max(1, window.innerHeight);
    let scale = coarse ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    // M4: cap the backing store. Everything drawn is expressed in scale units,
    // so the CSS upscale keeps the apparent star/link sizes identical.
    const pixels = rawW * rawH * scale * scale;
    if (pixels > MAX_BACKING_PIXELS) scale *= Math.sqrt(MAX_BACKING_PIXELS / pixels);
    const w = Math.max(1, Math.floor(rawW * scale));
    const h = Math.max(1, Math.floor(rawH * scale));
    // Mobile browsers fire resize when the address bar slides in/out while
    // scrolling — width is unchanged and height shifts by <~120px. Reseeding
    // there makes every star visibly jump mid-scroll; skip it.
    if (canvas.width === w && Math.abs(canvas.height - h) < 120 * scale && canvas.height > 0) {
      return;
    }
    dpr = scale;
    linkR = LINK_RADIUS * dpr;
    linkR2 = linkR * linkR;
    canvas.width = w;
    canvas.height = h;
    seed();
    // M3: the reduced-motion path draws one static frame. Resizing clears the
    // backing store, so redraw it or the whole field goes blank.
    if (reduced && renderReady) {
      const now = performance.now();
      step(now);
      render(now);
    }
  }

  /** Cut the links around the tap: no force on the stars, so nothing springs
   *  back. The links reconnect by themselves once the flash expires. */
  function shockwave(cx: number, cy: number): void {
    blastAt = performance.now();
    blastX = cx * dpr;
    blastY = cy * dpr;
  }

  function step(t: number): void {
    const time = t / 1000;
    // Frame-rate independent drift: same speed at 30 and 60 fps.
    const dt = prevStepT ? Math.min(50, t - prevStepT) : 16.667;
    prevStepT = t;
    const k = dt / 16.667;
    const m = SPAWN_MARGIN * dpr;
    for (const s of stars) {
      const wx = Math.cos(time * 0.55 + s.wander) * 0.12;
      const wy = Math.sin(time * 0.42 + s.wander * 1.7) * 0.05;
      s.x += (DRIFT_X * s.drift + wx) * dpr * k;
      s.y += (DRIFT_Y * s.drift + wy) * dpr * k;

      if (s.x < -m) {
        respawn(s);
      } else if (s.y > canvas.height + m) {
        // Sink out of the bottom, re-enter from the top as a new star.
        s.y = -m;
        s.x = Math.random() * canvas.width;
        randomizeLook(s);
      }
      s.fade = edgeFade(s);
    }
    // occasional shooting star
    if (!shooting && t > nextShootAt) {
      const fromLeft = Math.random() > 0.5;
      shooting = {
        x: fromLeft ? -20 : canvas.width + 20,
        y: Math.random() * canvas.height * 0.5,
        vx: (fromLeft ? 1 : -1) * (14 + Math.random() * 8) * dpr,
        vy: (2.5 + Math.random() * 2) * dpr,
        life: 1,
      };
      nextShootAt = t + 4500 + Math.random() * 7000;
    }
    if (shooting) {
      shooting.x += shooting.vx;
      shooting.y += shooting.vy;
      shooting.life -= 0.012;
      if (shooting.life <= 0 || shooting.x < -60 || shooting.x > canvas.width + 60) shooting = null;
    }
  }

  // ------------------------------------------------------------------------
  // Render backends. Both consume the same star/link state each frame.
  // ------------------------------------------------------------------------
  type RenderFn = (t: number) => void;
  let render: RenderFn = () => {}; // replaced by initWebGPU or initCanvas2D
  let stopRender: (() => void) | null = null;

  /**
   * M1: a lost Canvas2D context is fatal unless handled. preventDefault()
   * allows restoration; the canvas is transparent over the body gradient, so
   * alpha stays on. desynchronized is a free Chrome/Edge low-latency hint.
   */
  function attachContextListeners(): void {
    if (contextCanvas === canvas) return;
    contextCanvas = canvas;
    canvas.addEventListener('contextlost', (e) => {
      e.preventDefault();
      log('Constellation', 'Canvas2D context lost');
      running = false;
      cancelAnimationFrame(raf);
    });
    canvas.addEventListener('contextrestored', () => {
      log('Constellation', 'Canvas2D context restored');
      if (disposed) return;
      if (!initCanvas2D()) {
        render = () => {};
        return;
      }
      // The restored bitmap is blank; redraw (reseed only if size changed).
      resize();
      if (reduced) {
        const now = performance.now();
        step(now);
        render(now);
        return;
      }
      running = true;
      last = 0;
      raf = requestAnimationFrame(frame);
    });
  }

  /** Canvas2D backend — the universal fallback. */
  function initCanvas2D(): boolean {
    log('Constellation', 'attempting Canvas2D fallback...');
    const ctx = canvas.getContext('2d', { alpha: true, desynchronized: true });
    if (!ctx) {
      logError('Constellation', 'Canvas2D getContext failed');
      return false;
    }
    attachContextListeners();
    log('Constellation', 'Canvas2D path active');
    // Pre-bucketed link styles: one stroke() per alpha bucket per frame
    // instead of one beginPath/stroke + rgba-string allocation per link.
    // Segment coords are binned into reusable arrays in a single O(n²) pass.
    const LINK_BUCKETS = 8;
    const linkStyles = Array.from({ length: LINK_BUCKETS }, (_, i) =>
      `rgba(45, 226, 230, ${(((i + 0.5) / LINK_BUCKETS) * 0.32).toFixed(3)})`);
    const maxPairs = (count * (count - 1)) / 2;
    const bucketSegs = Array.from({ length: LINK_BUCKETS }, () => new Float32Array(maxPairs * 4));
    const bucketLen = new Int32Array(LINK_BUCKETS);
    // Twinkle alpha buckets per hue for star fills (hue-major index).
    const TW_BUCKETS = 10;
    const starStyles = COLORS.map(([r, g, b]) =>
      Array.from({ length: TW_BUCKETS }, (_, i) =>
        `rgba(${r}, ${g}, ${b}, ${((i + 0.5) / TW_BUCKETS).toFixed(3)})`));
    render = (t) => {
      const time = t / 1000;
      const flash = Math.max(0, 1 - (t - blastAt) / BREAK_FLASH_MS);
      const burstR = BLAST_RADIUS * dpr;
      const burstR2 = burstR * burstR;
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      // links — single pair pass bins segments, then one stroke per bucket
      bucketLen.fill(0);
      for (let i = 0; i < stars.length; i++) {
        const a = stars[i];
        for (let j = i + 1; j < stars.length; j++) {
          const b = stars[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const d2 = dx * dx + dy * dy;
          if (d2 > linkR2) continue;
          // A tap cuts the links around the burst; they reconnect after the flash.
          if (flash > 0) {
            const adx = a.x - blastX;
            const ady = a.y - blastY;
            const bdx = b.x - blastX;
            const bdy = b.y - blastY;
            if (adx * adx + ady * ady < burstR2 || bdx * bdx + bdy * bdy < burstR2) continue;
          }
          const strength = (1 - d2 / linkR2) * Math.min(a.fade, b.fade);
          if (strength <= 0.001) continue;
          const k = Math.min(LINK_BUCKETS - 1, Math.floor(strength * LINK_BUCKETS));
          const seg = bucketSegs[k];
          const o = bucketLen[k] * 4;
          seg[o] = a.x; seg[o + 1] = a.y; seg[o + 2] = b.x; seg[o + 3] = b.y;
          bucketLen[k]++;
        }
      }
      ctx.lineWidth = 1 * dpr;
      for (let k = 0; k < LINK_BUCKETS; k++) {
        const m = bucketLen[k];
        if (!m) continue;
        const seg = bucketSegs[k];
        ctx.strokeStyle = linkStyles[k];
        ctx.beginPath();
        for (let i = 0; i < m; i++) {
          const o = i * 4;
          ctx.moveTo(seg[o], seg[o + 1]);
          ctx.lineTo(seg[o + 2], seg[o + 3]);
        }
        ctx.stroke();
      }

      // blast flash ring
      if (flash > 0) {
        const age = (t - blastAt) / BREAK_FLASH_MS;
        ctx.strokeStyle = `rgba(246, 1, 157, ${(flash * 0.5).toFixed(3)})`;
        ctx.lineWidth = 2 * dpr;
        ctx.beginPath();
        ctx.arc(blastX, blastY, BLAST_RADIUS * dpr * age, 0, Math.PI * 2);
        ctx.stroke();
        ctx.lineWidth = 1 * dpr;
      }

      // stars — bucketed fillStyle, no per-star string allocation
      for (const s of stars) {
        const tw = (0.35 + 0.65 * (0.5 + 0.5 * Math.sin(s.phase + time * s.speed))) * s.fade;
        if (tw < 0.02) continue;
        const bucket = Math.min(TW_BUCKETS - 1, Math.floor(tw * TW_BUCKETS));
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.size * (0.8 + tw * 0.4), 0, Math.PI * 2);
        ctx.fillStyle = starStyles[s.hue][bucket];
        ctx.fill();
      }

      // shooting star
      if (shooting) {
        const grad = ctx.createLinearGradient(
          shooting.x, shooting.y,
          shooting.x - shooting.vx * 6, shooting.y - shooting.vy * 6,
        );
        grad.addColorStop(0, `rgba(255, 255, 255, ${(shooting.life * 0.9).toFixed(3)})`);
        grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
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

  /** WebGPU backend — lines + point-quads from one dynamic vertex buffer. */
  async function initWebGPU(): Promise<boolean> {
    log('Constellation', 'attempting WebGPU init...');
    const gpuCtx = await tryInitWebGPU(canvas);
    if (!gpuCtx || disposed) {
      log('Constellation', 'WebGPU init failed or disposed');
      return false;
    }
    log('Constellation', 'WebGPU path active (format: %s)', gpuCtx.format);
    const { device, context, format } = gpuCtx;
    gpuDevice = device;

    // M2: WGSL/pipeline errors surface asynchronously and would otherwise
    // leave a blank canvas. Capture them and let the caller fall back.
    device.pushErrorScope('validation');
    const shader = device.createShaderModule({
      code: /* wgsl */ `
struct U { resolution: vec2f, _pad: vec2f };
@group(0) @binding(0) var<uniform> u: U;

struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) color: vec4f,
  @location(1) local: vec2f,
  @location(2) shape: f32,
};

// vertex layout: x, y, r, g, b, a, localx, localy, shape
@vertex
fn vs_main(
  @location(0) pos: vec2f,
  @location(1) color: vec4f,
  @location(2) local: vec2f,
  @location(3) shape: f32,
) -> VOut {
  var o: VOut;
  let clip = vec2f(pos.x / u.resolution.x * 2.0 - 1.0, 1.0 - pos.y / u.resolution.y * 2.0);
  o.pos = vec4f(clip, 0.0, 1.0);
  o.color = color;
  o.local = local;
  o.shape = shape;
  return o;
}

@fragment
fn fs_main(in: VOut) -> @location(0) vec4f {
  var a = in.color.a;
  if (in.shape > 0.5) {
    // soft round point sprite
    let d = length(in.local);
    a = a * smoothstep(1.0, 0.55, d);
  }
  return vec4f(in.color.rgb * a, a);
}
`,
    });

    const FLOATS = 9;
    const maxLinks = (count * (count - 1)) / 2;
    const maxVerts = maxLinks * 2 + count * 6 + 8; // links + star quads + shooting star line
    const vbo = device.createBuffer({
      size: maxVerts * FLOATS * 4,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    const ubo = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

    const vertexLayout: GPUVertexBufferLayout = {
      arrayStride: FLOATS * 4,
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x2' },
        { shaderLocation: 1, offset: 8, format: 'float32x4' },
        { shaderLocation: 2, offset: 24, format: 'float32x2' },
        { shaderLocation: 3, offset: 32, format: 'float32' },
      ],
    };
    const blend: GPUBlendState = {
      color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
    };
    const mkPipeline = (topology: GPUPrimitiveTopology): GPURenderPipeline =>
      device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: shader, entryPoint: 'vs_main', buffers: [vertexLayout] },
        fragment: { module: shader, entryPoint: 'fs_main', targets: [{ format, blend }] },
        primitive: { topology },
      });
    const linePipe = mkPipeline('line-list');
    const triPipe = mkPipeline('triangle-list');
    const lineBind = device.createBindGroup({
      layout: linePipe.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: ubo } }],
    });
    const triBind = device.createBindGroup({
      layout: triPipe.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: ubo } }],
    });

    const validationError = await device.popErrorScope();
    if (disposed || gpuDead) {
      try { device.destroy(); } catch { /* already lost */ }
      return false;
    }
    if (validationError) {
      logError('Constellation', 'WebGPU pipeline validation failed: %s', validationError.message);
      disposeGpuDevice();
      return false;
    }

    const verts = new Float32Array(maxVerts * FLOATS);
    const uniformArr = new Float32Array(4); // reused every frame
    let n = 0;
    const push = (
      x: number, y: number, r: number, g: number, b: number, a: number,
      lx: number, ly: number, shape: number,
    ): void => {
      const o = n * FLOATS;
      verts[o] = x; verts[o + 1] = y;
      verts[o + 2] = r; verts[o + 3] = g; verts[o + 4] = b; verts[o + 5] = a;
      verts[o + 6] = lx; verts[o + 7] = ly; verts[o + 8] = shape;
      n++;
    };

    const gpuRender: RenderFn = (t) => {
      const time = t / 1000;
      const flash = Math.max(0, 1 - (t - blastAt) / BREAK_FLASH_MS);
      const burstR = BLAST_RADIUS * dpr;
      const burstR2 = burstR * burstR;
      n = 0;

      // -- link lines --
      for (let i = 0; i < stars.length; i++) {
        const a = stars[i];
        for (let j = i + 1; j < stars.length; j++) {
          const b = stars[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const d2 = dx * dx + dy * dy;
          if (d2 > linkR2) continue;
          // A tap cuts the links around the burst; they reconnect after the flash.
          if (flash > 0) {
            const adx = a.x - blastX;
            const ady = a.y - blastY;
            const bdx = b.x - blastX;
            const bdy = b.y - blastY;
            if (adx * adx + ady * ady < burstR2 || bdx * bdx + bdy * bdy < burstR2) continue;
          }
          const alpha = (1 - d2 / linkR2) * Math.min(a.fade, b.fade) * 0.32;
          if (alpha <= 0.001) continue;
          push(a.x, a.y, 45 / 255, 226 / 255, 230 / 255, alpha, 0, 0, 0);
          push(b.x, b.y, 45 / 255, 226 / 255, 230 / 255, alpha, 0, 0, 0);
        }
      }
      // -- shooting star trail --
      if (shooting) {
        const al = shooting.life * 0.9;
        push(shooting.x, shooting.y, 1, 1, 1, al, 0, 0, 0);
        push(shooting.x - shooting.vx * 6, shooting.y - shooting.vy * 6, 1, 1, 1, 0, 0, 0, 0);
      }
      const lineVerts = n;

      // -- star quads (2 triangles each) --
      for (const s of stars) {
        const tw = (0.35 + 0.65 * (0.5 + 0.5 * Math.sin(s.phase + time * s.speed))) * s.fade;
        if (tw < 0.02) continue;
        const [cr, cg, cb] = COLORS[s.hue];
        const r = cr / 255, g = cg / 255, b = cb / 255;
        const hs = s.size * (0.8 + tw * 0.4) * 1.6; // half-size incl. soft edge
        const x0 = s.x - hs, x1 = s.x + hs, y0 = s.y - hs, y1 = s.y + hs;
        push(x0, y0, r, g, b, tw, -1, -1, 1);
        push(x1, y0, r, g, b, tw, 1, -1, 1);
        push(x1, y1, r, g, b, tw, 1, 1, 1);
        push(x0, y0, r, g, b, tw, -1, -1, 1);
        push(x1, y1, r, g, b, tw, 1, 1, 1);
        push(x0, y1, r, g, b, tw, -1, 1, 1);
      }
      // -- blast flash: reuse quad path as a magenta glow burst --
      if (flash > 0) {
        const age = (t - blastAt) / BREAK_FLASH_MS;
        const hs = BLAST_RADIUS * dpr * age;
        const al = flash * 0.28;
        const x0 = blastX - hs, x1 = blastX + hs, y0 = blastY - hs, y1 = blastY + hs;
        push(x0, y0, 246 / 255, 1 / 255, 157 / 255, al, -1, -1, 1);
        push(x1, y0, 246 / 255, 1 / 255, 157 / 255, al, 1, -1, 1);
        push(x1, y1, 246 / 255, 1 / 255, 157 / 255, al, 1, 1, 1);
        push(x0, y0, 246 / 255, 1 / 255, 157 / 255, al, -1, -1, 1);
        push(x1, y1, 246 / 255, 1 / 255, 157 / 255, al, 1, 1, 1);
        push(x0, y1, 246 / 255, 1 / 255, 157 / 255, al, -1, 1, 1);
      }
      const triVerts = n - lineVerts;

      device.queue.writeBuffer(vbo, 0, verts, 0, n * FLOATS);
      uniformArr[0] = canvas.width;
      uniformArr[1] = canvas.height;
      device.queue.writeBuffer(ubo, 0, uniformArr);

      const enc = device.createCommandEncoder();
      const pass = enc.beginRenderPass({
        colorAttachments: [
          {
            view: context.getCurrentTexture().createView(),
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      });
      pass.setVertexBuffer(0, vbo);
      if (lineVerts > 0) {
        pass.setPipeline(linePipe);
        pass.setBindGroup(0, lineBind);
        pass.draw(lineVerts);
      }
      if (triVerts > 0) {
        pass.setPipeline(triPipe);
        pass.setBindGroup(0, triBind);
        pass.draw(triVerts, 1, lineVerts);
      }
      pass.end();
      device.queue.submit([enc.finish()]);
    };
    // M1: after a device loss getCurrentTexture/queue throw. Catch once and
    // fall back instead of letting the rAF loop repeat the exception forever.
    render = (t) => {
      if (gpuDead) return;
      try {
        gpuRender(t);
      } catch (e) {
        logError('Constellation', 'WebGPU render failed', e);
        fallbackToCanvas2D('render exception');
      }
    };
    gpuCtx.onLost = (reason) => {
      logError('Constellation', 'WebGPU device lost: %s', reason);
      fallbackToCanvas2D(reason || 'device lost');
    };
    stopRender = () => {
      try { device.destroy(); } catch { /* already lost */ }
    };
    renderReady = true;
    return true;
  }

  /** Destroy the GPU device once, ignoring an already-lost one. */
  function disposeGpuDevice(): void {
    try { gpuDevice?.destroy(); } catch { /* already lost */ }
    gpuDevice = null;
  }

  /**
   * M1: swap the (lost) WebGPU canvas for a Canvas2D one and resume. Idempotent
   * — safe from device.lost and from the per-frame render try/catch.
   */
  function fallbackToCanvas2D(reason: string): void {
    if (gpuDead || disposed) return;
    gpuDead = true;
    running = false;
    cancelAnimationFrame(raf);
    logError('Constellation', 'falling back to Canvas2D (%s)', reason);
    renderReady = false;
    disposeGpuDevice();
    stopRender = null;
    // A canvas that held a 'webgpu' context refuses getContext('2d').
    canvas = recreateCanvas(canvas);
    resize();
    if (!initCanvas2D()) {
      render = () => {};
      return;
    }
    if (reduced) {
      const now = performance.now();
      step(now);
      render(now);
      return;
    }
    running = true;
    last = 0;
    raf = requestAnimationFrame(frame);
  }

  // ------------------------------------------------------------------------
  function frame(t: number): void {
    if (!running || disposed) return;
    raf = requestAnimationFrame(frame);
    // H4: while a full-viewport overlay is open nothing behind it is visible;
    // drawing would only feed the backdrop blur. Resume when the class clears.
    if (document.body.classList.contains('overlay-open')) return;
    if (t - last < frameBudget) return;
    last = t;
    step(t);
    render?.(t);
  }

  function onPointer(e: PointerEvent): void {
    // ignore clicks on interactive elements — only ambient background taps
    const target = e.target as HTMLElement;
    if (target.closest('button, a, input, select, .modal-content, .script-card, nav')) return;
    shockwave(e.clientX, e.clientY);
  }

  function onVisibility(): void {
    if (document.hidden) {
      running = false;
      cancelAnimationFrame(raf);
    } else if (!running && !reduced && !disposed) {
      running = true;
      last = 0;
      raf = requestAnimationFrame(frame);
    }
  }

  resize();
  window.addEventListener('resize', resize, { passive: true });

  void (async () => {
    // Mobile: never touch WebGPU — adapter/device init allocates GPU memory
    // and often fails into the fallback anyway. Canvas2D directly.
    let ok = false;
    try {
      ok = coarse ? false : await initWebGPU();
    } catch (e) {
      // A driver/Dawn throw must not become an unhandled rejection or strand
      // the background: drop the device and take the Canvas2D path.
      logError('Constellation', 'WebGPU init threw', e);
      disposeGpuDevice();
    }
    if (disposed || gpuDead) return;
    if (!ok) {
      if (!coarse) {
        // A failed WebGPU attempt may have claimed the canvas context; swap in
        // a fresh element so getContext('2d') is allowed again.
        canvas = recreateCanvas(canvas);
        resize();
      }
      if (!initCanvas2D()) return;
    }
    if (reduced) {
      const now = performance.now();
      step(now);
      render(now);
      return;
    }
    document.addEventListener('pointerdown', onPointer, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);
    raf = requestAnimationFrame(frame);
  })();

  return () => {
    disposed = true;
    running = false;
    renderReady = false;
    cancelAnimationFrame(raf);
    window.removeEventListener('resize', resize);
    document.removeEventListener('pointerdown', onPointer);
    document.removeEventListener('visibilitychange', onVisibility);
    stopRender?.();
    gpuDevice = null;
  };
}
