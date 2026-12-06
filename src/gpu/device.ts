/**
 * Renderer checks and device limits.
 *
 * @packageDocumentation
 */

import type { WebGPURenderer } from 'three/webgpu'

/** The subset of `GPUSupportedLimits` this library checks before allocating buffers. */
export interface DeviceLimits {
  /** Largest buffer size in bytes. */
  readonly maxBufferSize: number
  /** Largest storage buffer binding in bytes. */
  readonly maxStorageBufferBindingSize: number
  /** Largest storage buffer count per shader stage. */
  readonly maxStorageBuffersPerShaderStage: number
  /** Largest workgroup count per dispatch dimension. */
  readonly maxComputeWorkgroupsPerDimension: number
}

/** Workgroup size used by every compute shader in this library. */
export const WORKGROUP_SIZE = 64

/**
 * Checks that a renderer has been initialised with the WebGPU backend and returns the device limits.
 *
 * @param renderer - The renderer passed by the application.
 * @returns The limits of the renderer's `GPUDevice`.
 * @throws Error when the renderer is missing, not initialised or uses the WebGL fallback backend.
 */
export function requireWebGPU(renderer: WebGPURenderer): DeviceLimits {
  if (!renderer || typeof renderer !== 'object') throw new Error('a WebGPURenderer is required')
  if (renderer.initialized !== true) {
    throw new Error('the renderer is not initialised; call `await renderer.init()` first')
  }
  const backend = renderer.backend as unknown as { isWebGPUBackend?: boolean; device?: { limits: DeviceLimits } }
  if (backend.isWebGPUBackend !== true || !backend.device) {
    throw new Error('the renderer uses the WebGL backend; dynamic meshes need the WebGPU backend')
  }
  return backend.device.limits
}

/**
 * Checks that a set of storage buffers and a dispatch fit within the device limits.
 *
 * @param limits - Device limits from {@link requireWebGPU}.
 * @param bufferBytes - Byte size of the largest storage buffer.
 * @param storageBuffers - Number of storage buffers bound in the compute shader.
 * @param invocations - Number of compute invocations in one dispatch.
 * @param what - Description used in the error message.
 * @throws RangeError when any limit is exceeded.
 */
export function checkLimits(
  limits: DeviceLimits,
  bufferBytes: number,
  storageBuffers: number,
  invocations: number,
  what: string,
): void {
  if (!Number.isSafeInteger(bufferBytes) || bufferBytes > limits.maxBufferSize) {
    throw new RangeError(`${what}: a buffer of ${bufferBytes} bytes exceeds maxBufferSize (${limits.maxBufferSize})`)
  }
  if (bufferBytes > limits.maxStorageBufferBindingSize) {
    throw new RangeError(
      `${what}: a buffer of ${bufferBytes} bytes exceeds maxStorageBufferBindingSize (${limits.maxStorageBufferBindingSize})`,
    )
  }
  if (storageBuffers > limits.maxStorageBuffersPerShaderStage) {
    throw new RangeError(
      `${what}: ${storageBuffers} storage buffers exceed maxStorageBuffersPerShaderStage (${limits.maxStorageBuffersPerShaderStage})`,
    )
  }
  const workgroups = Math.ceil(invocations / WORKGROUP_SIZE)
  const maxGroups = limits.maxComputeWorkgroupsPerDimension
  // three.js splits large dispatches over two dimensions.
  if (workgroups > maxGroups * maxGroups || invocations > 0xffffffff) {
    throw new RangeError(`${what}: ${invocations} invocations exceed the compute dispatch limits`)
  }
}
