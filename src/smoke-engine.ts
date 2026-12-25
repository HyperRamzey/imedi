/**
 * Volumetric domain-warped FBM pointer smoke engine (lazy desktop-only chunk).
 *
 * WebGPU first with a WebGL1 fallback. Renders at half resolution into a
 * CSS-upscaled canvas; smoke fades out ~2.5s after the pointer stops, renders
 * a clean zero-intensity clear frame, and suspends the rAF loop so idle cost
 * is zero.
 */
import { tryInitWebGPU, recreateCanvas, canvasTouchedWebGPU } from './gpu';
import { log, logError } from './logger';

// ---------------------------------------------------------------- WGSL ----
const FULLSCREEN_VERT_WGSL = /* wgsl */ `@vertex fn vs_main(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{var p=array<vec2f,3>(vec2f(-1.0,-1.0),vec2f(3.0,-1.0),vec2f(-1.0,3.0));return vec4f(p[i],0.0,1.0);}`;

const SMOKE_WGSL = /* wgsl */ `struct U{r:vec2f,m:vec2f,t:f32,i:f32};@group(0)@binding(0)var<uniform> u:U;fn hash2(p:vec2f)->vec2f{var q=fract(vec3f(p.x,p.y,p.x)*vec3f(0.1031,0.1030,0.0973));q+=vec3f(fract(dot(q,q.yzx+vec3f(3.33))));return -1.0+2.0*fract((q.xx+q.yz)*q.zy);}fn vnoise(p:vec2f)->f32{let i=floor(p);let f=fract(p);let s=f*f*(3.0-2.0*f);let a=dot(hash2(i),f);let b=dot(hash2(i+vec2f(1.0,0.0)),f-vec2f(1.0,0.0));let c=dot(hash2(i+vec2f(0.0,1.0)),f-vec2f(0.0,1.0));let d=dot(hash2(i+vec2f(1.0,1.0)),f-vec2f(1.0,1.0));return mix(mix(a,b,s.x),mix(c,d,s.x),s.y);}fn fbm(p:vec2f,t:f32)->f32{var v=0.0;var a=0.5;var q=p;let rot=mat2x2f(0.8775,0.4794,-0.4794,0.8775);for(var i=0;i<3;i+=1){v+=a*vnoise(q+vec2f(t*0.15,-t*0.1));q=rot*q*2.0+vec2f(100.0);a*=0.45;}return v*0.5+0.5;}@fragment fn fs_main(@builtin(position) f:vec4f)->@location(0) vec4f{if(u.i<0.01){return vec4f(0.0);}let r=u.r;let mn=min(r.x,r.y);let uv=(f.xy-0.5*r)/mn;let mo=(u.m-0.5)*r/mn;let d=length(uv-mo);if(d>0.85){return vec4f(0.0);}let n1=fbm(uv*3.0+mo,u.t);let n2=fbm(uv*3.0+vec2f(n1*1.5)-mo*0.5,u.t*1.3);let pl=(1.0-smoothstep(0.0,0.85,d))*(0.35+0.65*n2);let mt=clamp(d*1.4+n1*0.35,0.0,1.0);let col=mix(mix(vec3f(0.482,0.953,0.965),vec3f(0.176,0.886,0.902),clamp(mt*1.6,0.0,1.0)),vec3f(0.075,0.231,0.290),smoothstep(0.35,1.0,mt));let a=pl*u.i*0.55;return vec4f(col*a,a);}`;

// --------------------------------------------------------------- GLSL -----
const SMOKE_FRAG_GL = `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 u_resolution;uniform vec2 u_mouse;uniform float u_time;uniform float u_intensity;vec2 hash2(vec2 p){vec3 q=fract(vec3(p.xyx)*vec3(0.1031,0.1030,0.0973));q+=fract(dot(q,q.yzx+3.33));return -1.0+2.0*fract((q.xx+q.yz)*q.zy);}float vnoise(vec2 p){vec2 i=floor(p);vec2 f=fract(p);vec2 s=f*f*(3.0-2.0*f);float a=dot(hash2(i),f);float b=dot(hash2(i+vec2(1.0,0.0)),f-vec2(1.0,0.0));float c=dot(hash2(i+vec2(0.0,1.0)),f-vec2(0.0,1.0));float d=dot(hash2(i+vec2(1.0,1.0)),f-vec2(1.0,1.0));return mix(mix(a,b,s.x),mix(c,d,s.x),s.y);}float fbm(vec2 p,float t){float v=0.0;float a=0.5;mat2 rot=mat2(0.8775,0.4794,-0.4794,0.8775);for(int i=0;i<3;i++){v+=a*vnoise(p+vec2(t*0.15,-t*0.1));p=rot*p*2.0+vec2(100.0);a*=0.45;}return v*0.5+0.5;}void main(){if(u_intensity<0.01){gl_FragColor=vec4(0.0);return;}vec2 r=u_resolution;float mn=min(r.x,r.y);vec2 uv=(gl_FragCoord.xy-0.5*r)/mn;vec2 mo=(u_mouse-0.5)*r/mn;float d=length(uv-mo);if(d>0.85){gl_FragColor=vec4(0.0);return;}float n1=fbm(uv*3.0+mo,u_time);float n2=fbm(uv*3.0+vec2(n1*1.5)-mo*0.5,u_time*1.3);float pl=(1.0-smoothstep(0.0,0.85,d))*(0.35+0.65*n2);float mt=clamp(d*1.4+n1*0.35,0.0,1.0);vec3 col=mix(mix(vec3(0.482,0.953,0.965),vec3(0.176,0.886,0.902),clamp(mt*1.6,0.0,1.0)),vec3(0.075,0.231,0.290),smoothstep(0.35,1.0,mt));float a=pl*u_intensity*0.55;gl_FragColor=vec4(col*a,a);}`;

const SMOKE_VERT_GL = `attribute vec2 a_pos;void main(){gl_Position=vec4(a_pos,0.0,1.0);}`;

// ------------------------------------------------------------- driver -----
const RES_SCALE = 0.5;
const MAX_BUF_W = 1600;
const MAX_BUF_H = 1000;
const RESIZE_DEBOUNCE_MS = 100;
const TIME_WRAP_SECONDS = 3600;

interface PointerState {
  x: number;
  y: number;
  tx: number;
  ty: number;
  intensity: number;
  lastMove: number;
}

interface WebGLPipeline {
  prog: WebGLProgram;
  buf: WebGLBuffer;
  uRes: WebGLUniformLocation | null;
  uMouse: WebGLUniformLocation | null;
  uTime: WebGLUniformLocation | null;
  uIntensity: WebGLUniformLocation | null;
}

function makePointerState(initial?: { x: number; y: number }): PointerState {
  const w = window.innerWidth;
  const h = window.innerHeight;
  if (initial && w > 0 && h > 0) {
    const nx = Math.min(1, Math.max(0, initial.x / w));
    const ny = Math.min(1, Math.max(0, initial.y / h));
    return { x: nx, y: ny, tx: nx, ty: ny, intensity: 0.25, lastMove: performance.now() };
  }
  return { x: 0.5, y: 0.5, tx: 0.5, ty: 0.5, intensity: 0, lastMove: 0 };
}

function stepPointer(p: PointerState, now: number, dt: number): void {
  const smooth = 1 - Math.exp(-5 * dt);
  p.x += (p.tx - p.x) * smooth;
  p.y += (p.ty - p.y) * smooth;
  const idleFor = now - p.lastMove;
  if (idleFor < 100) {
    p.intensity = Math.min(1, p.intensity + 3.6 * dt);
  } else if (idleFor > 2500) {
    p.intensity = Math.max(0, p.intensity - 1.2 * dt);
  }
}

function buildWebGLPipeline(gl: WebGLRenderingContext): WebGLPipeline | null {
  const compile = (type: number, src: string): WebGLShader | null => {
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const info = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      logError('Smoke', `${type === gl.VERTEX_SHADER ? 'vertex' : 'fragment'} shader compile failed: ${info}`);
      return null;
    }
    return sh;
  };

  const vs = compile(gl.VERTEX_SHADER, SMOKE_VERT_GL);
  if (!vs) return null;
  const fs = compile(gl.FRAGMENT_SHADER, SMOKE_FRAG_GL);
  if (!fs) {
    gl.deleteShader(vs);
    return null;
  }
  const prog = gl.createProgram();
  if (!prog) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    logError('Smoke', 'Program link failed: %s', info);
    return null;
  }

  const buf = gl.createBuffer();
  if (!buf) {
    gl.deleteProgram(prog);
    return null;
  }
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'a_pos');
  if (loc < 0) {
    gl.deleteBuffer(buf);
    gl.deleteProgram(prog);
    return null;
  }
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  gl.disable(gl.BLEND);

  return {
    prog,
    buf,
    uRes: gl.getUniformLocation(prog, 'u_resolution'),
    uMouse: gl.getUniformLocation(prog, 'u_mouse'),
    uTime: gl.getUniformLocation(prog, 'u_time'),
    uIntensity: gl.getUniformLocation(prog, 'u_intensity'),
  };
}

function destroyDevice(device: GPUDevice | null | undefined): void {
  if (!device) return;
  try {
    device.destroy();
  } catch {
    /* already lost */
  }
}

export function startSmokeEngine(
  canvas: HTMLCanvasElement,
  initialPointer?: { x: number; y: number },
): () => void {
  const reducedMql = window.matchMedia('(prefers-reduced-motion: reduce)');
  let reduced = reducedMql.matches;

  log('Smoke', 'engine init — reduced motion: %s', reduced);

  const p = makePointerState(initialPointer);
  let raf = 0;
  let running = false;
  let disposed = false;
  let loaded = false;
  let backendStarted = false;
  let listenersAttached = false;
  let webglLost = false;
  let overlayOpen = document.body.classList.contains('overlay-open');
  let resizeTimer = 0;
  let prevT = 0;
  let activeGpuDevice: GPUDevice | null = null;
  let stopRender: (() => void) | null = null;
  let renderFrame: ((time: number) => void) | null = null;
  let backend: 'webgpu' | 'webgl' | null = null;
  let glCanvas: HTMLCanvasElement | null = null;
  let glCtx: WebGLRenderingContext | null = null;

  function resize(): void {
    const rawW = Math.max(1, window.innerWidth);
    const rawH = Math.max(1, window.innerHeight);
    const scale = Math.min(RES_SCALE, MAX_BUF_W / rawW, MAX_BUF_H / rawH);
    canvas.width = Math.max(1, Math.floor(rawW * scale));
    canvas.height = Math.max(1, Math.floor(rawH * scale));
  }

  function stopLoop(): void {
    running = false;
    prevT = 0;
    cancelAnimationFrame(raf);
  }

  function clearSurface(): void {
    if (!loaded || disposed || webglLost) return;
    const saved = p.intensity;
    p.intensity = 0;
    try {
      renderFrame?.((performance.now() / 1000) % TIME_WRAP_SECONDS);
    } catch {
      /* ignore clear errors on lost device */
    }
    p.intensity = saved;
  }

  function renderSafe(time: number): boolean {
    if (webglLost) return false;
    try {
      renderFrame?.(time);
      return true;
    } catch (e) {
      logError('Smoke', 'render failed', e);
      if (backend === 'webgpu' && initWebGL()) {
        return true;
      }
      teardown();
      return false;
    }
  }

  function onMove(e: PointerEvent): void {
    if (e.pointerType === 'touch') return;
    if (!loaded || disposed || overlayOpen || reduced || webglLost || document.hidden) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (!w || !h) return;
    p.tx = e.clientX / w;
    p.ty = e.clientY / h;
    p.lastMove = performance.now();
    if (!running) {
      prevT = 0;
      running = true;
      raf = requestAnimationFrame(loop);
    }
  }

  function loop(t: number): void {
    if (disposed || !loaded || !running) return;
    if (overlayOpen || reduced || webglLost || document.hidden) {
      stopLoop();
      return;
    }
    const dt = prevT ? Math.min(0.05, Math.max(0, (t - prevT) / 1000)) : 1 / 60;
    prevT = t;
    stepPointer(p, t, dt);
    const wrappedTime = (t / 1000) % TIME_WRAP_SECONDS;
    if (p.intensity <= 0 && t - p.lastMove > 2500) {
      p.intensity = 0;
      renderSafe(wrappedTime);
      stopLoop();
      return;
    }
    if (!renderSafe(wrappedTime)) return;
    raf = requestAnimationFrame(loop);
  }

  function onResize(): void {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      resizeTimer = 0;
      if (!disposed) resize();
    }, RESIZE_DEBOUNCE_MS);
  }

  function onVisibility(): void {
    if (document.hidden) {
      stopLoop();
    } else if (p.intensity > 0 && !running && !overlayOpen && !reduced && !disposed && loaded && !webglLost) {
      prevT = 0;
      running = true;
      raf = requestAnimationFrame(loop);
    }
  }

  const overlayObserver = new MutationObserver(() => {
    const next = document.body.classList.contains('overlay-open');
    if (next === overlayOpen) return;
    overlayOpen = next;
    if (overlayOpen) {
      stopLoop();
      p.intensity = 0;
      clearSurface();
    }
  });
  overlayObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });

  function onReducedChange(e: MediaQueryListEvent): void {
    if (disposed) return;
    reduced = e.matches;
    if (reduced) {
      stopLoop();
      p.intensity = 0;
      clearSurface();
      canvas.hidden = true;
    } else {
      canvas.hidden = false;
      resize();
      if (!backendStarted) {
        startBackends();
      }
    }
  }
  reducedMql.addEventListener('change', onReducedChange);

  function ready(): void {
    loaded = true;
    canvas.hidden = reduced;
    resize();
    if (!listenersAttached) {
      listenersAttached = true;
      window.addEventListener('resize', onResize, { passive: true });
      document.addEventListener('pointermove', onMove, { passive: true });
      document.addEventListener('visibilitychange', onVisibility);
    }
    if (p.lastMove > 0 && !running && !overlayOpen && !reduced && !webglLost && !document.hidden) {
      prevT = 0;
      running = true;
      raf = requestAnimationFrame(loop);
    }
  }

  function onWebGLLost(e: Event): void {
    e.preventDefault();
    log('Smoke', 'WebGL context lost');
    webglLost = true;
    stopLoop();
  }

  function onWebGLRestored(): void {
    log('Smoke', 'WebGL context restored');
    webglLost = false;
    if (disposed || !glCtx) return;
    if (!installWebGLPipeline(glCtx)) {
      teardown();
      return;
    }
    resize();
    if (p.intensity > 0 && !document.hidden && !overlayOpen && !reduced && !running) {
      prevT = 0;
      running = true;
      raf = requestAnimationFrame(loop);
    }
  }

  function detachWebGLListeners(): void {
    if (!glCanvas) return;
    glCanvas.removeEventListener('webglcontextlost', onWebGLLost);
    glCanvas.removeEventListener('webglcontextrestored', onWebGLRestored);
    glCanvas = null;
    glCtx = null;
  }

  function installWebGLPipeline(gl: WebGLRenderingContext): boolean {
    const pipe = buildWebGLPipeline(gl);
    if (!pipe) return false;
    renderFrame = (time) => {
      if (gl.isContextLost()) return;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(pipe.uRes, canvas.width, canvas.height);
      gl.uniform2f(pipe.uMouse, p.x, 1.0 - p.y);
      gl.uniform1f(pipe.uTime, time % TIME_WRAP_SECONDS);
      gl.uniform1f(pipe.uIntensity, p.intensity);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    return true;
  }

  function destroyActiveGpu(): void {
    destroyDevice(activeGpuDevice);
    activeGpuDevice = null;
  }

  function teardown(): void {
    cleanup();
    stopRender?.();
    stopRender = null;
    renderFrame = null;
    backend = null;
    loaded = false;
    canvas.hidden = true;
  }

  function cleanup(): void {
    disposed = true;
    stopLoop();
    if (resizeTimer) {
      window.clearTimeout(resizeTimer);
      resizeTimer = 0;
    }
    overlayObserver.disconnect();
    reducedMql.removeEventListener('change', onReducedChange);
    detachWebGLListeners();
    window.removeEventListener('resize', onResize);
    document.removeEventListener('pointermove', onMove);
    document.removeEventListener('visibilitychange', onVisibility);
    destroyActiveGpu();
  }

  function initWebGL(): boolean {
    backend = null;
    webglLost = false;
    stopRender?.();
    stopRender = null;
    renderFrame = null;
    detachWebGLListeners();
    destroyActiveGpu();

    if (canvasTouchedWebGPU(canvas)) {
      canvas = recreateCanvas(canvas);
    }
    resize();

    const gl = canvas.getContext('webgl', {
      alpha: true,
      antialias: false,
      premultipliedAlpha: true,
    });
    if (!gl) {
      logError('Smoke', 'WebGL context creation failed');
      return false;
    }
    if (!installWebGLPipeline(gl)) {
      return false;
    }
    glCanvas = canvas;
    glCtx = gl;
    canvas.addEventListener('webglcontextlost', onWebGLLost);
    canvas.addEventListener('webglcontextrestored', onWebGLRestored);

    log('Smoke', 'WebGL1 path active');
    stopRender = () => {
      detachWebGLListeners();
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    };
    backend = 'webgl';
    return true;
  }

  function onGpuLost(reason: string): void {
    if (disposed || backend !== 'webgpu') return;
    logError('Smoke', 'WebGPU device lost (%s) — falling back to WebGL1', reason);
    stopLoop();
    if (!initWebGL()) {
      teardown();
    } else if (p.intensity > 0 && !document.hidden && !overlayOpen && !reduced) {
      running = true;
      raf = requestAnimationFrame(loop);
    }
  }

  async function initBackends(): Promise<void> {
    log('Smoke', 'attempting WebGPU init...');
    let gpuInitFailed = false;
    const handleGpuLoss = (reason: string): void => {
      if (backend === 'webgpu') {
        onGpuLost(reason);
      } else {
        gpuInitFailed = true;
      }
    };

    const gpuCtx = await tryInitWebGPU(canvas, {
      onLost: (reason) => handleGpuLoss(reason || 'device lost'),
      onUncapturedError: (error) => handleGpuLoss(`uncaptured: ${error.message}`),
    });

    if (disposed) {
      destroyDevice(gpuCtx?.device);
      return;
    }

    if (gpuCtx && !gpuInitFailed) {
      log('Smoke', 'WebGPU path active (format: %s)', gpuCtx.format);
      const { device, context, format } = gpuCtx;
      activeGpuDevice = device;

      device.pushErrorScope('out-of-memory');
      device.pushErrorScope('internal');
      device.pushErrorScope('validation');

      const module = device.createShaderModule({ code: SMOKE_WGSL + FULLSCREEN_VERT_WGSL });
      const pipeline = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module, entryPoint: 'vs_main' },
        fragment: {
          module,
          entryPoint: 'fs_main',
          targets: [{ format }],
        },
      });
      const ubo = device.createBuffer({
        size: 32,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      const bindGroup = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: ubo } }],
      });

      const valErr = await device.popErrorScope();
      const intErr = await device.popErrorScope();
      const oomErr = await device.popErrorScope();
      const initErr = valErr ?? intErr ?? oomErr;

      if (disposed) {
        destroyActiveGpu();
        return;
      }

      if (!initErr && !gpuInitFailed) {
        const uniforms = new Float32Array(8);
        let colorAttachment: GPURenderPassColorAttachment | null = null;
        let passDesc: GPURenderPassDescriptor | null = null;

        renderFrame = (time) => {
          uniforms[0] = canvas.width;
          uniforms[1] = canvas.height;
          uniforms[2] = p.x;
          uniforms[3] = p.y;
          uniforms[4] = time % TIME_WRAP_SECONDS;
          uniforms[5] = p.intensity;
          device.queue.writeBuffer(ubo, 0, uniforms);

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
          pass.setPipeline(pipeline);
          pass.setBindGroup(0, bindGroup);
          pass.draw(3);
          pass.end();
          device.queue.submit([enc.finish()]);
        };
        stopRender = () => destroyActiveGpu();
        backend = 'webgpu';
        ready();
        return;
      }
      if (initErr) {
        logError('Smoke', 'WebGPU pipeline validation failed: %s', initErr.message);
      }
      destroyActiveGpu();
    } else if (gpuCtx) {
      destroyDevice(gpuCtx.device);
    }

    log('Smoke', 'WebGPU unavailable, falling back to WebGL1...');
    if (!initWebGL()) {
      teardown();
      return;
    }
    ready();
  }

  function startBackends(): void {
    if (backendStarted || disposed) return;
    backendStarted = true;
    resize();
    void initBackends().catch((e) => {
      logError('Smoke', 'backend setup threw', e);
      destroyActiveGpu();
      if (disposed || loaded) return;
      if (!initWebGL()) teardown();
      else ready();
    });
  }

  if (reduced) {
    log('Smoke', 'deferred: prefers-reduced-motion enabled');
    canvas.hidden = true;
  } else {
    startBackends();
  }

  return () => {
    cleanup();
    stopRender?.();
    stopRender = null;
    renderFrame = null;
    backend = null;
    loaded = false;
  };
}
