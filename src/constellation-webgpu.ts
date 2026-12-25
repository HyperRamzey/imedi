/**
 * Desktop WebGPU renderer for the living constellation (lazy chunk).
 *
 * Uses a single interleaved dynamic vertex buffer (lines + quads) uploaded once
 * per frame. Loaded dynamically by constellation.ts only on non-coarse desktop
 * viewports so mobile never fetches gpu.ts or WGSL shaders.
 */
import { tryInitWebGPU, recreateCanvas, canvasTouchedWebGPU } from './gpu';
import { log, logError } from './logger';

export type PulseMode = 'copy' | 'ambient';

export interface ConstellationStar {
  x: number;
  y: number;
  phase: number;
  speed: number;
  wander: number;
  drift: number;
  fade: number;
  size: number;
  hue: number; // 0 soft paper, 1 phosphor teal, 2 cool ice
  ivx: number;
  ivy: number;
  lastPulseId: number;
}

export interface ConstellationShooting {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
}

export interface PulseState {
  active: boolean;
  mode: PulseMode;
  x: number;
  y: number;
  u1: number;
  r1: number;
  a1: number;
  r2: number;
  a2: number;
  r1MaxCss: number;
}

export interface PointerState {
  x: number;
  y: number;
  presence: number;
  nearIdx: Int32Array;
  nearProx: Float32Array;
}

export interface WebGPUFrameState {
  timeSec: number;
  dpr: number;
  linkR2: number;
  blastRadiusPx: number;
  stars: ConstellationStar[];
  shooting: ConstellationShooting | null;
  pulse: PulseState;
  pointer: PointerState;
  colors: readonly (readonly [number, number, number])[];
}

export interface WebGPUConstellationBackend {
  render: (state: WebGPUFrameState) => void;
  getMaxTextureDimension: () => number;
  dispose: () => void;
}

export interface CreateWebGPUOptions {
  canvas: HTMLCanvasElement;
  count: number;
  isDisposed: () => boolean;
  onMaxDimClamp: (maxDim: number) => void;
  onDeviceLost: (reason: string) => void;
}

const FLOATS = 9;
const VBO_HEADROOM_VERTS = 32;

const TEAL_R = 45 / 255;
const TEAL_G = 226 / 255;
const TEAL_B = 230 / 255;

const CORE_R = 123 / 255;
const CORE_G = 243 / 255;
const CORE_B = 246 / 255;

const ICE_R = 168 / 255;
const ICE_G = 224 / 255;
const ICE_B = 240 / 255;

const PAPER_R = 242 / 255;
const PAPER_G = 240 / 255;
const PAPER_B = 231 / 255;

// Uniformity-safe WGSL: dpdx/dpdy are hoisted above all varying branches so
// Chrome/Dawn Uniformity Analysis compiles cleanly on every GPU.
// shape encodings: >=2.0 crisp ring (2.0 + strokePx), >1.25 pointer halo, >0.5 star, 0.0 line.
const CONSTELLATION_WGSL = /* wgsl */ `struct U{r:vec2f,_p:vec2f};@group(0)@binding(0)var<uniform> u:U;struct V{@builtin(position) p:vec4f,@location(0) c:vec4f,@location(1) l:vec2f,@location(2) s:f32};@vertex fn vs_main(@location(0) p:vec2f,@location(1) c:vec4f,@location(2) l:vec2f,@location(3) s:f32)->V{return V(vec4f(p.x/u.r.x*2.0-1.0,1.0-p.y/u.r.y*2.0,0.0,1.0),c,l,s);}@fragment fn fs_main(i:V)->@location(0) vec4f{let d=length(i.l);let px=max(length(vec2f(dpdx(d),dpdy(d))),0.0015);var a=i.c.a;if(i.s>=2.0){let hw=max(1.5,i.s-2.0)*0.5*px;let aa=1.25*px;let r0=clamp(1.0-hw-aa,0.01,0.995);let ring=1.0-smoothstep(hw,hw+aa,abs(d-r0));let trail=smoothstep(max(0.0,r0-0.14),r0,d)*(1.0-smoothstep(r0,1.0,d))*0.2;a*=min(1.0,ring+trail);}else if(i.s>1.25){let g=max(0.0,1.0-d);a*=g*g;}else if(i.s>0.5){a*=1.0-smoothstep(0.55,1.0,d);}return vec4f(i.c.rgb*a,a);}`;

function destroyDevice(device: GPUDevice | null | undefined): void {
  if (!device) return;
  try {
    device.destroy();
  } catch {
    /* already lost */
  }
}

export function recoverCanvasAfterWebGPU(canvas: HTMLCanvasElement): HTMLCanvasElement {
  return canvasTouchedWebGPU(canvas) ? recreateCanvas(canvas) : canvas;
}

export async function createConstellationWebGPU(
  options: CreateWebGPUOptions,
): Promise<WebGPUConstellationBackend | null> {
  const { canvas, count, isDisposed, onMaxDimClamp, onDeviceLost } = options;
  log('Constellation', 'attempting WebGPU init...');

  let ready = false;
  let initLost = false;
  const handleLoss = (reason: string): void => {
    if (ready) {
      onDeviceLost(reason);
    } else {
      initLost = true;
    }
  };

  const gpuCtx = await tryInitWebGPU(canvas, {
    onLost: (reason) => handleLoss(reason || 'device lost'),
    onUncapturedError: (error) => handleLoss(`uncaptured: ${error.message}`),
  });

  if (isDisposed()) {
    destroyDevice(gpuCtx?.device);
    return null;
  }
  if (!gpuCtx || initLost) {
    destroyDevice(gpuCtx?.device);
    log('Constellation', 'WebGPU init failed or lost during init');
    return null;
  }

  log('Constellation', 'WebGPU path active (format: %s)', gpuCtx.format);
  const { device, context, format } = gpuCtx;
  const maxDim = device.limits.maxTextureDimension2D;
  if (canvas.width > maxDim || canvas.height > maxDim) {
    onMaxDimClamp(maxDim);
  }

  device.pushErrorScope('out-of-memory');
  device.pushErrorScope('internal');
  device.pushErrorScope('validation');

  const shader = device.createShaderModule({ code: CONSTELLATION_WGSL });
  const maxLinks = (count * (count - 1)) / 2;
  const maxVerts = maxLinks * 2 + 2 + 6 + count * 6 + 12 + 6 + VBO_HEADROOM_VERTS;
  const vbo = device.createBuffer({
    size: maxVerts * FLOATS * 4,
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
  });
  const ubo = device.createBuffer({
    size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });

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

  const valErr = await device.popErrorScope();
  const intErr = await device.popErrorScope();
  const oomErr = await device.popErrorScope();
  const initErr = valErr ?? intErr ?? oomErr;

  if (isDisposed() || initLost) {
    destroyDevice(device);
    return null;
  }
  if (initErr) {
    logError('Constellation', 'WebGPU pipeline init failed: %s', initErr.message);
    destroyDevice(device);
    return null;
  }

  const verts = new Float32Array(maxVerts * FLOATS);
  const uniformArr = new Float32Array(4);
  let lastUboW = -1;
  let lastUboH = -1;
  let colorAttachment: GPURenderPassColorAttachment | null = null;
  let passDesc: GPURenderPassDescriptor | null = null;
  let n = 0;

  const push = (
    x: number,
    y: number,
    r: number,
    g: number,
    b: number,
    a: number,
    lx: number,
    ly: number,
    kind: number,
  ): void => {
    if (n >= maxVerts) return;
    const o = n * FLOATS;
    verts[o] = x;
    verts[o + 1] = y;
    verts[o + 2] = r;
    verts[o + 3] = g;
    verts[o + 4] = b;
    verts[o + 5] = a;
    verts[o + 6] = lx;
    verts[o + 7] = ly;
    verts[o + 8] = kind;
    n++;
  };

  const pushQuad = (
    cx: number,
    cy: number,
    hs: number,
    r: number,
    g: number,
    b: number,
    a: number,
    kind: number,
  ): void => {
    const x0 = cx - hs;
    const x1 = cx + hs;
    const y0 = cy - hs;
    const y1 = cy + hs;
    push(x0, y0, r, g, b, a, -1, -1, kind);
    push(x1, y0, r, g, b, a, 1, -1, kind);
    push(x1, y1, r, g, b, a, 1, 1, kind);
    push(x0, y0, r, g, b, a, -1, -1, kind);
    push(x1, y1, r, g, b, a, 1, 1, kind);
    push(x0, y1, r, g, b, a, -1, 1, kind);
  };

  const render = (state: WebGPUFrameState): void => {
    const { timeSec, dpr, linkR2, blastRadiusPx, stars, shooting, pulse, pointer, colors } = state;
    const ambientCut = pulse.active && pulse.mode === 'ambient';
    const copyPulse = pulse.active && pulse.mode === 'copy';
    const burstR2 = blastRadiusPx * blastRadiusPx;
    const linkBand = 48 * dpr;
    const starBand = 34 * dpr;
    n = 0;

    // 1. Constellation link lines
    for (let i = 0; i < stars.length; i++) {
      const a = stars[i];
      for (let j = i + 1; j < stars.length; j++) {
        const b = stars[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const d2 = dx * dx + dy * dy;
        if (d2 > linkR2) continue;
        if (ambientCut) {
          const adx = a.x - pulse.x;
          const ady = a.y - pulse.y;
          const bdx = b.x - pulse.x;
          const bdy = b.y - pulse.y;
          if (adx * adx + ady * ady < burstR2 || bdx * bdx + bdy * bdy < burstR2) continue;
        }
        const baseAlpha = (1 - d2 / linkR2) * Math.min(a.fade, b.fade) * 0.32;
        if (baseAlpha <= 0.001) continue;

        let alpha = baseAlpha;
        let lr = TEAL_R;
        let lg = TEAL_G;
        let lb = TEAL_B;
        if (copyPulse) {
          const mx = (a.x + b.x) * 0.5;
          const my = (a.y + b.y) * 0.5;
          const dm = Math.hypot(mx - pulse.x, my - pulse.y);
          const dist = Math.abs(dm - pulse.r1);
          if (dist < linkBand) {
            const boost = (1 - dist / linkBand) * (1 - pulse.u1);
            alpha = Math.min(0.78, baseAlpha + 0.42 * boost);
            lr = TEAL_R + (CORE_R - TEAL_R) * boost;
            lg = TEAL_G + (CORE_G - TEAL_G) * boost;
            lb = TEAL_B + (CORE_B - TEAL_B) * boost;
          }
        }
        push(a.x, a.y, lr, lg, lb, alpha, 0, 0, 0);
        push(b.x, b.y, lr, lg, lb, alpha, 0, 0, 0);
      }
    }

    // 2. Desktop K=3 pointer-magnetic bridge lines
    const ptrPresence = pointer.presence;
    const i0 = pointer.nearIdx[0];
    const i1 = pointer.nearIdx[1];
    const i2 = pointer.nearIdx[2];
    const p0 = pointer.nearProx[0];
    const p1 = pointer.nearProx[1];
    const p2 = pointer.nearProx[2];
    if (ptrPresence > 0.002) {
      for (let k = 0; k < 3; k++) {
        const idx = pointer.nearIdx[k];
        if (idx < 0 || idx >= stars.length) continue;
        const s = stars[idx];
        const prox = pointer.nearProx[k];
        const alpha = Math.pow(prox, 1.6) * 0.28 * ptrPresence * s.fade;
        if (alpha <= 0.001) continue;
        push(pointer.x, pointer.y, TEAL_R, TEAL_G, TEAL_B, alpha * 0.75, 0, 0, 0);
        push(s.x, s.y, TEAL_R, TEAL_G, TEAL_B, alpha, 0, 0, 0);
      }
    }

    // 3. Shooting star trail
    if (shooting) {
      const al = Math.min(1, Math.max(0, shooting.life * 0.9));
      push(shooting.x, shooting.y, PAPER_R, PAPER_G, PAPER_B, al, 0, 0, 0);
      push(
        shooting.x - shooting.vx * 6,
        shooting.y - shooting.vy * 6,
        PAPER_R,
        PAPER_G,
        PAPER_B,
        0,
        0,
        0,
        0,
      );
    }
    const lineVerts = n;

    // 4. Desktop pointer ambient halo quad (shape = 1.5)
    if (ptrPresence > 0.002) {
      pushQuad(pointer.x, pointer.y, 34 * dpr, TEAL_R, TEAL_G, TEAL_B, 0.085 * ptrPresence, 1.5);
    }

    // 5. Star quads (shape = 1.0)
    for (let i = 0; i < stars.length; i++) {
      const s = stars[i];
      let tw = (0.35 + 0.65 * (0.5 + 0.5 * Math.sin(s.phase + timeSec * s.speed))) * s.fade;
      if (tw < 0.02) continue;

      let sizeScale = 1;
      if (ptrPresence > 0.002) {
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

      const [cr, cg, cb] = colors[s.hue];
      let r = cr / 255;
      let g = cg / 255;
      let b = cb / 255;

      if (copyPulse) {
        const d = Math.hypot(s.x - pulse.x, s.y - pulse.y);
        const dist = Math.abs(d - pulse.r1);
        if (dist < starBand) {
          const starBoost = (1 - dist / starBand) * (1 - pulse.u1);
          sizeScale *= 1 + 0.35 * starBoost;
          tw = Math.min(1, tw + (1 - tw) * 0.85 * starBoost);
          r += (CORE_R - r) * starBoost * 0.7;
          g += (CORE_G - g) * starBoost * 0.7;
          b += (CORE_B - b) * starBoost * 0.7;
        }
      }

      const hs = s.size * (0.8 + tw * 0.4) * 1.6 * sizeScale;
      pushQuad(s.x, s.y, hs, r, g, b, tw, 1.0);
    }

    // 6. Dual/primary crisp shockwave ring quads (shape = 2.0 + strokePx)
    if (pulse.active) {
      if (pulse.r1 > 0.5 && pulse.a1 > 0.001) {
        const coreMix = copyPulse && pulse.u1 < 0.25 ? 1 - pulse.u1 / 0.25 : 0;
        const rr = TEAL_R + (CORE_R - TEAL_R) * coreMix;
        const rg = TEAL_G + (CORE_G - TEAL_G) * coreMix;
        const rb = TEAL_B + (CORE_B - TEAL_B) * coreMix;
        const strokePx = (copyPulse ? 2.4 : 2.0) * dpr;
        pushQuad(pulse.x, pulse.y, pulse.r1, rr, rg, rb, pulse.a1, 2.0 + strokePx);
      }
      if (copyPulse && pulse.r2 > 0.5 && pulse.a2 > 0.001) {
        pushQuad(pulse.x, pulse.y, pulse.r2, ICE_R, ICE_G, ICE_B, pulse.a2, 2.0 + 1.5 * dpr);
      }
    }
    const triVerts = n - lineVerts;

    if (n > 0) {
      device.queue.writeBuffer(vbo, 0, verts, 0, n * FLOATS);
    }
    if (canvas.width !== lastUboW || canvas.height !== lastUboH) {
      lastUboW = canvas.width;
      lastUboH = canvas.height;
      uniformArr[0] = lastUboW;
      uniformArr[1] = lastUboH;
      device.queue.writeBuffer(ubo, 0, uniformArr);
    }

    const view = context.getCurrentTexture().createView();
    if (!colorAttachment || !passDesc) {
      colorAttachment = {
        view,
        clearValue: { r: 0, g: 0, b: 0, a: 0 },
        loadOp: 'clear',
        storeOp: 'store',
      };
      passDesc = { colorAttachments: [colorAttachment] };
    } else {
      colorAttachment.view = view;
    }

    const enc = device.createCommandEncoder();
    const pass = enc.beginRenderPass(passDesc);
    if (n > 0) {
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
    }
    pass.end();
    device.queue.submit([enc.finish()]);
  };

  ready = true;
  return {
    render,
    getMaxTextureDimension: () => maxDim,
    dispose: () => destroyDevice(device),
  };
}
