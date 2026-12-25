/**
 * Shared WebGPU bootstrap. Every effect calls tryInitWebGPU() first and falls
 * back to WebGL1/Canvas2D when it returns null — WebGPU is still absent or
 * broken in many Android WebViews and iOS WKWebViews, so the fallback path is
 * a first-class citizen, not an afterthought.
 */
import { log, logError } from './logger';

export interface TryInitWebGPUOptions {
  onLost?: (reason: string, info: GPUDeviceLostInfo) => void;
  onUncapturedError?: (error: GPUError) => void;
}

export interface GpuCtx {
  device: GPUDevice;
  context: GPUCanvasContext;
  format: GPUTextureFormat;
  /**
   * Optional device-loss hook. Called once if the GPU device is lost after
   * init for an unexpected reason (driver reset, GPU-process crash,
   * sleep/resume). Intentional device.destroy() ('destroyed') is ignored.
   * Assigning after loss already occurred invokes the callback immediately.
   */
  onLost?: (reason: string, info: GPUDeviceLostInfo) => void;
  /** Optional runtime uncaptured-error hook. */
  onUncapturedError?: (error: GPUError) => void;
}

const webgpuTouched = new WeakSet<HTMLCanvasElement>();

/**
 * Returns true if canvas.getContext('webgpu') was invoked on this element.
 * Callers only need recreateCanvas() before requesting a 2D/WebGL context when
 * this returns true, avoiding unnecessary DOM churn when WebGPU is absent.
 */
export function canvasTouchedWebGPU(canvas: HTMLCanvasElement): boolean {
  return webgpuTouched.has(canvas);
}

export async function tryInitWebGPU(
  canvas: HTMLCanvasElement,
  options?: TryInitWebGPUOptions,
): Promise<GpuCtx | null> {
  let device: GPUDevice | null = null;
  try {
    if (!('gpu' in navigator)) {
      log('WebGPU', 'navigator.gpu not available');
      return null;
    }
    const gpu = navigator.gpu as GPU;
    log('WebGPU', 'requesting adapter...');
    // Never reuse an adapter across device requests and request the device
    // immediately after a fresh adapter — a device can come back already lost
    // after a GPU-process reset.
    const adapter = await gpu.requestAdapter({ powerPreference: 'low-power' });
    if (!adapter) {
      log('WebGPU', 'no adapter found');
      return null;
    }
    log('WebGPU', 'adapter found, requesting device...');
    device = await adapter.requestDevice();
    webgpuTouched.add(canvas);
    const context = canvas.getContext('webgpu') as GPUCanvasContext | null;
    if (!context) {
      log('WebGPU', 'getContext("webgpu") failed');
      try { device.destroy(); } catch { /* already lost */ }
      return null;
    }
    const format = gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: 'premultiplied' });
    log('WebGPU', 'context configured (format: %s)', format);

    let onLostCb = options?.onLost;
    let onUncapturedErrorCb = options?.onUncapturedError;
    let lostInfo: GPUDeviceLostInfo | null = null;
    let lostNotified = false;

    const ctx: GpuCtx = {
      device,
      format,
      context,
      get onLost() {
        return onLostCb;
      },
      set onLost(cb: ((reason: string, info: GPUDeviceLostInfo) => void) | undefined) {
        onLostCb = cb;
        if (cb && lostInfo && !lostNotified) {
          lostNotified = true;
          cb(lostInfo.reason, lostInfo);
        }
      },
      get onUncapturedError() {
        return onUncapturedErrorCb;
      },
      set onUncapturedError(cb: ((error: GPUError) => void) | undefined) {
        onUncapturedErrorCb = cb;
      },
    };

    device.addEventListener('uncapturederror', (event) => {
      logError('WebGPU', 'uncaptured error: %s', event.error.message);
      onUncapturedErrorCb?.(event.error);
    });

    // Surface unexpected device loss to the caller. Intentional destroy()
    // resolves with reason === 'destroyed' and must not trigger fallback.
    device.lost.then((info) => {
      if (info.reason === 'destroyed') return;
      logError('WebGPU', 'device lost: %s (%s)', info.reason, info.message);
      lostInfo = info;
      if (onLostCb && !lostNotified) {
        lostNotified = true;
        onLostCb(info.reason, info);
      }
    }).catch(() => { /* the lost promise should not reject */ });

    return ctx;
  } catch (e) {
    logError('WebGPU', 'exception during init', e);
    if (device) {
      try { device.destroy(); } catch { /* already lost */ }
    }
    return null;
  }
}

/**
 * A canvas that ever held a 'webgpu' context refuses other context types, so
 * a fallback after failed pipeline validation needs a fresh element. Clones
 * the node (id/class/size come along) and swaps it in place when connected.
 */
export function recreateCanvas(old: HTMLCanvasElement): HTMLCanvasElement {
  if (!old.isConnected) return old;
  const fresh = old.cloneNode(false) as HTMLCanvasElement;
  old.replaceWith(fresh);
  return fresh;
}
