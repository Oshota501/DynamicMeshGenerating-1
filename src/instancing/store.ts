/**
 * GPU resources of a set of instances, shared by {@link DynamicInstances} and its batches.
 *
 * @packageDocumentation
 */

import { storage, uniform } from 'three/tsl'
import { StorageBufferAttribute, type BufferAttribute, type WebGPURenderer } from 'three/webgpu'
import type { DeviceLimits, TslNode } from '../gpu/index.js'
import type { InstanceLayout } from './layout.js'
import type { InstanceSources } from './nodes.js'

/** The part of `GPUQueue` used here (the WebGPU types are not part of TypeScript's DOM library). */
interface GpuQueueLike {
  /** `GPUQueue.writeBuffer()`; offsets and sizes of typed arrays count elements. */
  writeBuffer(buffer: unknown, bufferOffset: number, data: ArrayBufferView, dataOffset: number, size: number): void
}

/**
 * Returns the `GPUBuffer` of an attribute if the renderer has created it already.
 *
 * @param renderer - Renderer on the WebGPU backend.
 * @param attribute - The attribute.
 * @returns The `GPUBuffer`, or `undefined` before the attribute's first use.
 */
export function gpuBufferOf(renderer: WebGPURenderer, attribute: BufferAttribute): unknown {
  const backend = renderer.backend as unknown as { get(object: object): { buffer?: unknown } }
  return backend.get(attribute).buffer
}

/**
 * Copies a range of an attribute's CPU array to its GPU buffer at once, when the buffer exists.
 * Before the first use the renderer uploads the whole array, so the CPU copy is enough then.
 * Unlike `needsUpdate`, this never uploads other parts of the array, which the GPU may have changed.
 *
 * @param renderer - Renderer on the WebGPU backend.
 * @param attribute - Attribute whose `array` holds the new values.
 * @param start - First array element to copy.
 * @param count - Number of array elements to copy.
 */
export function writeRange(renderer: WebGPURenderer, attribute: BufferAttribute, start: number, count: number): void {
  const buffer = gpuBufferOf(renderer, attribute)
  if (!buffer) return
  const device = (renderer.backend as unknown as { device: { queue: GpuQueueLike } }).device
  const array = attribute.array as Float32Array | Uint32Array
  device.queue.writeBuffer(buffer, start * array.BYTES_PER_ELEMENT, array, start, count)
}

/** The GPU side of a set of instances. */
export class InstanceStore {
  /** Renderer for compute dispatches. */
  readonly renderer: WebGPURenderer
  /** Device limits. */
  readonly limits: DeviceLimits
  /** Memory layout. */
  readonly layout: InstanceLayout
  /** Instance buffer, `vec4` elements. */
  readonly data: StorageBufferAttribute
  /** IDs, `uint` elements, or `null` when the index is the ID. */
  readonly ids: StorageBufferAttribute | null
  /** Time uniform in seconds. */
  readonly time: TslNode = uniform(0)
  /** Time step uniform in seconds. */
  readonly delta: TslNode = uniform(0)
  /** Read-write storage node of {@link data}, for the update shader. */
  private readonly dataWrite: TslNode
  /** Read-only storage node of {@link data}, for every other shader. */
  private readonly dataRead: TslNode
  /** Read-only storage node of {@link ids}. */
  private readonly idsRead: TslNode | null

  /**
   * Creates the buffers. Nothing is uploaded until a shader first uses them.
   *
   * @param renderer - Initialised WebGPU renderer.
   * @param limits - Its device limits.
   * @param layout - Memory layout.
   * @param data - Initial instance buffer contents.
   * @param ids - IDs, or `null`.
   */
  constructor(renderer: WebGPURenderer, limits: DeviceLimits, layout: InstanceLayout, data: Float32Array, ids: Uint32Array | null) {
    this.renderer = renderer
    this.limits = limits
    this.layout = layout
    this.data = new StorageBufferAttribute(data, 4)
    this.ids = ids ? new StorageBufferAttribute(ids, 1) : null
    const elements = layout.slots * layout.count
    this.dataWrite = storage(this.data, 'vec4', elements)
    this.dataRead = storage(this.data, 'vec4', elements).toReadOnly()
    this.idsRead = this.ids ? storage(this.ids, 'uint', layout.count).toReadOnly() : null
  }

  /**
   * Returns the sources a shader reads instances from.
   *
   * @param writable - `true` for the update shader, which binds the instance buffer read-write.
   * @returns Storage nodes and uniforms.
   */
  sources(writable: boolean): InstanceSources {
    return { layout: this.layout, data: writable ? this.dataWrite : this.dataRead, ids: this.idsRead, time: this.time, delta: this.delta }
  }

  /** Frees the buffers. */
  dispose(): void {
    this.data.dispose()
    this.ids?.dispose()
  }
}
