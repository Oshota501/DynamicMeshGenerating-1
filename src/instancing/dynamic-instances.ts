/**
 * The `DynamicInstances` class: per-instance data in GPU memory, updated by a TSL compute shader
 * and drawn by {@link DynamicInstanceBatch} meshes.
 *
 * @packageDocumentation
 */

import { Fn, If, Return, instanceIndex } from 'three/tsl'
import type { Camera, Node, WebGPURenderer } from 'three/webgpu'
import { checkLimits, requireWebGPU, WORKGROUP_SIZE, type TslNode } from '../gpu/index.js'
import { DynamicInstanceBatch } from './instance-batch.js'
import { buildInstanceData, planInstanceLayout, SLOT_FLOATS, writeInstance, type FieldSlot } from './layout.js'
import { fieldElement, fromSlot, readInstance, toSlot, uintIndex } from './nodes.js'
import { InstanceStore, writeRange } from './store.js'
import type {
  DynamicInstancesOptions,
  InstanceBatchOptions,
  InstanceFieldSpecs,
  InstanceNodes,
  InstanceUpdateContext,
  InstanceValues,
} from './types.js'

/** Storage buffers the selection shader binds: instances, IDs, list and indirect arguments. */
const MAX_STORAGE_BUFFERS = 4

/**
 * Many instances that share their update code and their draw calls. Each instance has an ID, a
 * pose (position, orientation, scale), constant attributes and state, all stored in one GPU buffer.
 * A TSL update function written in TypeScript runs once per instance on the GPU; whatever it writes
 * stays in GPU memory for the next frame and for drawing, so no coordinates are read back to the CPU.
 * {@link createBatch} turns the instances into `Mesh` objects that draw them with one shared
 * geometry and material.
 *
 * **Update order, once per frame:**
 *
 * 1. {@link setInstance} (optional, any time): CPU writes of single instances, uploaded at once.
 * 2. {@link update}`(time)`: sets `time` and `delta` and queues the update shader (if any) over every instance.
 * 3. {@link select}`(camera)`: queues the selection shader of every batch that has a `select` predicate.
 *    The predicates see the positions written in step 2.
 * 4. `renderer.render(scene, camera)`: each batch draws its instances with one draw call per render
 *    pass, using the poses and state from step 2 and the selection from step 3.
 *
 * {@link tick}`(time, camera)` performs steps 2 and 3 in one compute submission.
 *
 * **Releasing resources:** {@link dispose} frees the instance buffers and disposes every batch made
 * by {@link createBatch} (which restores their materials). Remove the batches from the scene too.
 * Geometries and materials passed to batches belong to the caller and are never disposed.
 *
 * @example
 * ```ts
 * import { MeshStandardNodeMaterial, ConeGeometry } from 'three/webgpu'
 * import { sin, vec3 } from 'three/tsl'
 *
 * const trees = new DynamicInstances({
 *   renderer,
 *   count: 1000,
 *   positions, // 3000 numbers
 *   attributes: { phase: { type: 'float', values: phases } },
 * })
 * const batch = trees.createBatch({
 *   geometry: new ConeGeometry(1, 4),
 *   material: new MeshStandardNodeMaterial({ color: 0x2f6b3a }),
 *   // Sway from the time and the per-tree phase; the root (y = -2) stays put.
 *   vertex: ({ geometryPosition, objectPosition, time, attributes }) => {
 *     const height = geometryPosition.y.add(2).div(4)
 *     const sway = sin(time.mul(1.7).add(attributes.phase)).mul(0.3).mul(height.mul(height))
 *     return { position: objectPosition.add(vec3(sway, 0, 0)) }
 *   },
 * })
 * scene.add(batch)
 * renderer.setAnimationLoop((ms) => {
 *   trees.tick(ms / 1000, camera)
 *   renderer.render(scene, camera)
 * })
 * ```
 *
 * @typeParam A - Constant per-instance attributes.
 * @typeParam S - Per-instance state written by the update shader.
 */
export class DynamicInstances<
  A extends InstanceFieldSpecs = Record<never, never>,
  S extends InstanceFieldSpecs = Record<never, never>,
> {
  /** Marks instances of this class. */
  readonly isDynamicInstances = true
  /** Number of instances. */
  readonly count: number
  /** GPU buffers and uniforms. */
  private readonly store: InstanceStore
  /** Instance buffer contents at construction, for {@link reset}. */
  private readonly initial: Float32Array
  /** The update function from the options. */
  private readonly updateFn: DynamicInstancesOptions<A, S>['update']
  /** Update compute shader, built on first use. */
  private updateNode: TslNode | null = null
  /** Live batches. */
  private readonly batches = new Set<DynamicInstanceBatch>()
  /** Time of the previous {@link update}, or `null`. */
  private lastTime: number | null = null
  /** Whether {@link dispose} has been called. */
  private disposed = false

  /**
   * Validates the options and allocates the instance buffer. Nothing runs on the GPU until the
   * first {@link update}, {@link select} or render.
   *
   * @param options - Renderer, count, initial pose, attributes, state and update function.
   * @throws Error when the renderer is not initialised or does not use the WebGPU backend.
   * @throws RangeError when an option is invalid or the buffer exceeds the device limits.
   */
  constructor(options: DynamicInstancesOptions<A, S>) {
    if (typeof options !== 'object' || options === null) throw new RangeError('options must be an object')
    const limits = requireWebGPU(options.renderer)
    const generic = options as unknown as DynamicInstancesOptions<InstanceFieldSpecs, InstanceFieldSpecs>
    const layout = planInstanceLayout(generic)
    checkLimits(limits, layout.slots * layout.count * SLOT_FLOATS * 4, MAX_STORAGE_BUFFERS, layout.count, `${layout.count} instances`)
    const { data, ids } = buildInstanceData(layout, generic)
    this.count = layout.count
    this.initial = data.slice()
    this.store = new InstanceStore(options.renderer, limits, layout, data, ids)
    this.updateFn = options.update
  }

  /** Time in seconds passed to the latest {@link update}, or `0` before the first. */
  get time(): number {
    return this.lastTime ?? 0
  }

  /** The renderer the instances were created for. */
  get renderer(): WebGPURenderer {
    return this.store.renderer
  }

  /**
   * Creates a mesh that draws these instances with one geometry and one material (see
   * {@link DynamicInstanceBatch}). Make one batch per geometry and material combination, such as
   * one per tree species and level of detail; each draws with one draw call per render pass.
   *
   * @param options - Geometry, material, and the optional `select` and `vertex` callbacks.
   * @returns The batch. Add it to a scene; it is disposed together with these instances.
   * @throws Error when the instances have been disposed.
   * @throws RangeError when the options are invalid or the material already belongs to another batch.
   */
  createBatch(options: InstanceBatchOptions<A, S>): DynamicInstanceBatch<A, S> {
    this.assertAlive()
    const batch = new DynamicInstanceBatch<A, S>(this.store, options, (b) => this.batches.delete(b as DynamicInstanceBatch))
    this.batches.add(batch as unknown as DynamicInstanceBatch)
    return batch
  }

  /**
   * Builds read-only TSL nodes for one instance, for the application's own shaders: a material that
   * colours by state, or a compute shader that reads positions. The nodes stay valid until
   * {@link dispose}. Shaders that use them read the latest GPU values; do not use them inside the
   * update function, which has its own `read()`.
   *
   * @param index - `uint` or `int` node, or a non-negative integer, `0 … count - 1`.
   * @returns The instance nodes.
   * @throws Error when the instances have been disposed.
   * @throws RangeError when `index` is a number that is not a non-negative integer.
   */
  instanceNodes(index: Node<'uint'> | Node<'int'> | number): InstanceNodes<A, S> {
    this.assertAlive()
    return readInstance<A, S>(this.store.sources(false), uintIndex(index))
  }

  /**
   * Sets the time and queues the update shader over every instance. `delta` in the shader is
   * `timeSeconds` minus the time of the previous update (`0` on the first update and after
   * {@link reset}; negative when time goes backwards). Call once per simulation step; for fixed time
   * steps call it several times per frame. Instances without an update function only take the time,
   * which `vertex` callbacks read.
   *
   * @param timeSeconds - Finite time in seconds.
   * @throws Error when the instances have been disposed.
   * @throws RangeError when the time is not finite.
   */
  update(timeSeconds: number): void {
    const node = this.prepareUpdate(timeSeconds)
    if (node) void this.store.renderer.compute(node)
  }

  /**
   * Queues the selection shader of every batch with a `select` predicate. Each chooses its
   * instances on the GPU and writes the instance count of its indirect draw call. Batches without a
   * predicate draw every instance and need no selection. Call after {@link update} and before
   * rendering; until the first selection a selective batch draws every instance.
   *
   * @param camera - Camera for `distance`, `cameraPosition` and `inView()` in the predicates. Omit to
   * keep the camera of the previous call (before any camera, `inView()` is always `true`).
   * @throws Error when the instances have been disposed.
   */
  select(camera?: Camera): void {
    this.assertAlive()
    const nodes = this.prepareSelection(camera)
    if (nodes.length > 0) void this.store.renderer.compute(nodes)
  }

  /**
   * {@link update} followed by {@link select}, submitted together. Call once per frame before
   * `renderer.render()`.
   *
   * @param timeSeconds - Finite time in seconds.
   * @param camera - Camera for the selection predicates (see {@link select}).
   * @throws Error when the instances have been disposed.
   * @throws RangeError when the time is not finite.
   */
  tick(timeSeconds: number, camera?: Camera): void {
    const update = this.prepareUpdate(timeSeconds)
    const nodes = [...(update ? [update] : []), ...this.prepareSelection(camera)]
    if (nodes.length > 0) void this.store.renderer.compute(nodes)
  }

  /**
   * Overwrites some fields of one instance from the CPU, for spawning, teleporting or changing an
   * attribute. The values reach GPU memory at once, before any later update or render, and only the
   * given fields change; the GPU keeps the rest of its state. For changes to many instances every
   * frame, use the update shader instead.
   *
   * @param index - Instance index, `0 … count - 1`.
   * @param values - New position, orientation, scale, attributes or state.
   * @throws Error when the instances have been disposed.
   * @throws RangeError when the index, a field name or a value is invalid. Nothing changes then.
   */
  setInstance(index: number, values: InstanceValues<A, S>): void {
    this.assertAlive()
    const data = this.store.data
    const offsets = writeInstance(
      data.array as Float32Array,
      this.store.layout,
      index,
      values as InstanceValues<InstanceFieldSpecs, InstanceFieldSpecs>,
    )
    for (const offset of offsets) writeRange(this.store.renderer, data, offset, SLOT_FLOATS)
  }

  /**
   * Restores every instance to the values given at construction (pose, attributes and state) and
   * forgets the previous update time, so the next `delta` is `0`. Use it to replay a simulation.
   *
   * @throws Error when the instances have been disposed.
   */
  reset(): void {
    this.assertAlive()
    const data = this.store.data
    ;(data.array as Float32Array).set(this.initial)
    writeRange(this.store.renderer, data, 0, this.initial.length)
    this.lastTime = null
    this.store.delta.value = 0
  }

  /**
   * Frees the instance buffers and the update shader and disposes every batch created by
   * {@link createBatch}. Safe to call more than once. Remove the batches from the scene as well.
   */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const batch of [...this.batches]) batch.dispose()
    this.updateNode?.dispose?.()
    this.store.dispose()
  }

  /**
   * Validates the time, sets the uniforms and returns the update shader to dispatch.
   *
   * @param timeSeconds - Time in seconds.
   * @returns The compute node, or `null` without an update function.
   * @throws Error when disposed.
   * @throws RangeError when the time is not finite.
   */
  private prepareUpdate(timeSeconds: number): TslNode | null {
    this.assertAlive()
    if (typeof timeSeconds !== 'number' || !Number.isFinite(timeSeconds)) {
      throw new RangeError(`timeSeconds must be a finite number, got ${String(timeSeconds)}`)
    }
    this.store.delta.value = this.lastTime === null ? 0 : timeSeconds - this.lastTime
    this.store.time.value = timeSeconds
    this.lastTime = timeSeconds
    if (!this.updateFn) return null
    this.updateNode ??= this.buildUpdate()
    return this.updateNode
  }

  /**
   * Prepares every selective batch for a selection.
   *
   * @param camera - Camera, or `undefined` to keep the previous one.
   * @returns The compute nodes to dispatch.
   * @throws Error when disposed.
   */
  private prepareSelection(camera: Camera | undefined): TslNode[] {
    this.assertAlive()
    const nodes: TslNode[] = []
    for (const batch of this.batches) {
      const node = batch.prepareSelection(camera)
      if (node) nodes.push(node)
    }
    return nodes
  }

  /**
   * Builds the update compute shader: loads the writable fields into variables, runs the update
   * function and stores the variables back.
   *
   * @returns The compute node.
   */
  private buildUpdate(): TslNode {
    const sources = this.store.sources(true)
    const layout = this.store.layout
    const update = this.updateFn as NonNullable<DynamicInstancesOptions<A, S>['update']>
    return Fn(() => {
      If(instanceIndex.greaterThanEqual(layout.count), () => {
        Return()
      })
      const index = instanceIndex
      const writable: FieldSlot[] = [...layout.pose, ...layout.state.values()]
      const vars = new Map<FieldSlot, TslNode>(writable.map((field) => [field, fromSlot(fieldElement(sources, field, index), field).toVar()]))
      const [position, orientation, scale] = layout.pose as [FieldSlot, FieldSlot, FieldSlot]
      const state: Record<string, TslNode> = {}
      for (const [name, field] of layout.state) state[name] = vars.get(field)
      const context: InstanceUpdateContext<A, S> = Object.freeze({
        ...readInstance<A, S>(sources, index),
        position: vars.get(position),
        orientation: vars.get(orientation),
        scale: vars.get(scale),
        state: Object.freeze(state) as InstanceUpdateContext<A, S>['state'],
        count: layout.count,
        read: (other: TslNode | number) => readInstance<A, S>(sources, uintIndex(other)),
      })
      update(context)
      for (const field of writable) fieldElement(sources, field, index).assign(toSlot(vars.get(field), field))
    })().compute(layout.count, [WORKGROUP_SIZE])
  }

  /**
   * Throws if the instances have been disposed.
   *
   * @throws Error when disposed.
   */
  private assertAlive(): void {
    if (this.disposed) throw new Error('these DynamicInstances have been disposed')
  }
}
